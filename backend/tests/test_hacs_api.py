"""Tests for /api/hacs (Lovelace resource scan + JS resource proxy)."""
import httpx
import pytest
from fastapi.testclient import TestClient

from app.api.hacs_routes import _extract_card_name
from app.main import app
from tests.conftest import HA_URL, SUPERVISOR_TEST_TOKEN, TEST_TOKEN

RESOURCES = [
    {"id": "1", "type": "module", "url": "/hacsfiles/mushroom-cards/mushroom.js"},
    {"id": "2", "type": "module", "url": "/local/community/button-card/button-card.js?v=4"},
    {"id": "3", "type": "css", "url": "/hacsfiles/some-theme/theme.css"},
    {"id": "4", "type": "module", "url": "/local/my-card.js"},
]


@pytest.fixture
def client():
    return TestClient(app, raise_server_exceptions=False)


# --- GET /api/hacs/scan --------------------------------------------------------


def test_scan_lists_module_resources(client, ha_env, mock_http):
    mock_http.handler = lambda req: httpx.Response(200, json=RESOURCES)
    resp = client.get("/api/hacs/scan")
    assert resp.status_code == 200
    data = resp.json()
    assert data["count"] == 3
    assert [c["id"] for c in data["cards"]] == ["1", "2", "4"]
    assert [c["name"] for c in data["cards"]] == ["mushroom-cards", "button-card", "my-card"]
    assert all(c["type"] == "module" for c in data["cards"])

    [req] = mock_http.requests
    assert str(req.url) == f"{HA_URL}/api/lovelace/resources"
    assert req.headers["authorization"] == f"Bearer {TEST_TOKEN}"


def test_scan_uses_supervisor_in_addon_mode(client, addon_env, mock_http):
    mock_http.handler = lambda req: httpx.Response(200, json=[])
    resp = client.get("/api/hacs/scan")
    assert resp.status_code == 200
    [req] = mock_http.requests
    assert str(req.url) == "http://supervisor/core/api/lovelace/resources"
    assert req.headers["authorization"] == f"Bearer {SUPERVISOR_TEST_TOKEN}"


def test_scan_non_200_returns_empty_list_with_error(client, ha_env, mock_http):
    mock_http.handler = lambda req: httpx.Response(404)
    resp = client.get("/api/hacs/scan")
    assert resp.status_code == 200
    assert resp.json() == {"cards": [], "count": 0, "error": "HA returned 404"}


def test_scan_network_error_returns_502(client, ha_env, mock_http):
    def handler(request):
        raise httpx.ConnectError("Connection refused", request=request)

    mock_http.handler = handler
    assert client.get("/api/hacs/scan").status_code == 502


def test_scan_without_token_returns_400(client, no_token, mock_http):
    assert client.get("/api/hacs/scan").status_code == 400
    assert mock_http.requests == []


@pytest.mark.parametrize("url,expected", [
    ("/hacsfiles/mushroom-cards/mushroom.js", "mushroom-cards"),
    ("/local/community/button-card/button-card.js", "button-card"),
    ("/local/www/foo/foo.js", "foo"),
    ("/local/my-card.js", "my-card"),
    ("/hacsfiles", "hacsfiles"),
])
def test_extract_card_name(url, expected):
    assert _extract_card_name(url) == expected


# --- GET /api/hacs/proxy/{path} ------------------------------------------------


def test_proxy_returns_upstream_body_and_type(client, ha_env, mock_http):
    js = b"customElements.define('x-card', class extends HTMLElement {});"
    mock_http.handler = lambda req: httpx.Response(
        200, content=js, headers={"content-type": "application/javascript; charset=utf-8"})
    resp = client.get("/api/hacs/proxy/hacsfiles/x-card/x-card.js")
    assert resp.status_code == 200
    assert resp.content == js
    assert resp.headers["content-type"].startswith("application/javascript")

    [req] = mock_http.requests
    assert str(req.url) == f"{HA_URL}/hacsfiles/x-card/x-card.js"
    assert req.headers["authorization"] == f"Bearer {TEST_TOKEN}"


def test_proxy_passes_upstream_error_status(client, ha_env, mock_http):
    mock_http.handler = lambda req: httpx.Response(404, content=b"Not found")
    resp = client.get("/api/hacs/proxy/hacsfiles/missing.js")
    assert resp.status_code == 404


def test_proxy_network_error_returns_502(client, ha_env, mock_http):
    def handler(request):
        raise httpx.ConnectError("Connection refused", request=request)

    mock_http.handler = handler
    assert client.get("/api/hacs/proxy/hacsfiles/x.js").status_code == 502


def test_proxy_without_token_returns_400(client, no_token, mock_http):
    assert client.get("/api/hacs/proxy/hacsfiles/x.js").status_code == 400
    assert mock_http.requests == []
