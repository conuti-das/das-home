"""Tests for /api/calendar/events/{entity_id} and the host-resolution helper."""
import socket

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api import calendar_routes
from app.main import app
from tests.conftest import HA_URL, TEST_TOKEN

EVENTS = [
    {"summary": "Demo event", "start": {"dateTime": "2026-12-08T10:00:00+01:00"},
     "end": {"dateTime": "2026-12-08T11:00:00+01:00"}},
]
RANGE = {"start": "2026-12-08T00:00:00Z", "end": "2026-12-09T00:00:00Z"}


@pytest.fixture
def client():
    return TestClient(app, raise_server_exceptions=False)


@pytest.fixture
def no_dns(monkeypatch):
    """Keep the route off the real resolver: host lookups fail -> URL unchanged."""
    def fail(*args, **kwargs):
        raise socket.gaierror("no DNS in tests")

    monkeypatch.setattr(calendar_routes.socket, "getaddrinfo", fail)


# --- GET /api/calendar/events/{entity_id} --------------------------------------


def test_events_returns_ha_payload(client, ha_env, mock_http, no_dns):
    mock_http.handler = lambda req: httpx.Response(200, json=EVENTS)
    resp = client.get("/api/calendar/events/calendar.demo", params=RANGE)
    assert resp.status_code == 200
    assert resp.json() == EVENTS

    [req] = mock_http.requests
    assert req.url.path == "/api/calendars/calendar.demo"
    assert str(req.url).startswith(HA_URL)
    assert req.url.params["start"] == RANGE["start"]
    assert req.url.params["end"] == RANGE["end"]
    assert req.headers["authorization"] == f"Bearer {TEST_TOKEN}"
    assert req.headers["host"] == "ha.test"


def test_events_upstream_error_passes_status(client, ha_env, mock_http, no_dns):
    mock_http.handler = lambda req: httpx.Response(401)
    resp = client.get("/api/calendar/events/calendar.demo", params=RANGE)
    assert resp.status_code == 401
    assert resp.json()["detail"] == "HA calendar API failed"


def test_events_network_error_returns_502(client, ha_env, mock_http, no_dns):
    def handler(request):
        raise httpx.ConnectTimeout("timeout", request=request)

    mock_http.handler = handler
    resp = client.get("/api/calendar/events/calendar.demo", params=RANGE)
    assert resp.status_code == 502


def test_events_without_token_returns_400(client, no_token, mock_http, no_dns):
    resp = client.get("/api/calendar/events/calendar.demo", params=RANGE)
    assert resp.status_code == 400
    assert mock_http.requests == []


def test_events_requires_start_and_end(client, ha_env, mock_http, no_dns):
    resp = client.get("/api/calendar/events/calendar.demo", params={"start": RANGE["start"]})
    assert resp.status_code == 422
    assert mock_http.requests == []


# --- _resolve_base_url ---------------------------------------------------------


def _addrinfo(*entries):
    return lambda *a, **kw: list(entries)


V6_LINK_LOCAL = (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("fe80::1", 8123, 0, 2))
V6_GLOBAL = (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("2001:db8::10", 8123, 0, 0))
V4 = (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("192.0.2.10", 8123))


def test_resolve_prefers_global_ipv6(monkeypatch):
    monkeypatch.setattr(calendar_routes.socket, "getaddrinfo",
                        _addrinfo(V6_LINK_LOCAL, V4, V6_GLOBAL))
    assert calendar_routes._resolve_base_url(HA_URL) == "http://[2001:db8::10]:8123"


def test_resolve_skips_link_local_and_uses_ipv4(monkeypatch):
    monkeypatch.setattr(calendar_routes.socket, "getaddrinfo", _addrinfo(V6_LINK_LOCAL, V4))
    assert calendar_routes._resolve_base_url(HA_URL) == "http://192.0.2.10:8123"


def test_resolve_keeps_url_when_lookup_fails(monkeypatch, no_dns):
    assert calendar_routes._resolve_base_url(HA_URL) == HA_URL


def test_resolve_defaults_port_by_scheme(monkeypatch):
    seen = {}

    def fake(host, port, *args, **kwargs):
        seen["port"] = port
        return []

    monkeypatch.setattr(calendar_routes.socket, "getaddrinfo", fake)
    assert calendar_routes._resolve_base_url("https://ha.test") == "https://ha.test"
    assert seen["port"] == 443


def test_resolve_without_host_returns_input():
    assert calendar_routes._resolve_base_url("not-a-url") == "not-a-url"
