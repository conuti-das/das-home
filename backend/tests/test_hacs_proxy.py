"""Tests for /api/hacs/proxy/{path}: allowlist and path-traversal protection.

The upstream HA instance is replaced by an httpx.MockTransport, so every test
can assert whether (and with which URL) an upstream request was made.
"""
import httpx
import pytest
from fastapi.testclient import TestClient

from app.api import hacs_routes
from app.main import app

FAKE_BASE = "http://ha.test:8123"
FAKE_TOKEN = "test-token"


def _install_fake_ha(monkeypatch, response: httpx.Response) -> list[httpx.Request]:
    """Replace HA with a MockTransport that records requests and returns `response`."""
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return response

    real_client = httpx.AsyncClient

    def fake_client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_client(*args, **kwargs)

    async def fake_base():
        return FAKE_BASE

    async def fake_token():
        return FAKE_TOKEN

    monkeypatch.setattr(hacs_routes.httpx, "AsyncClient", fake_client)
    monkeypatch.setattr(hacs_routes, "_get_ha_base_url", fake_base)
    monkeypatch.setattr(hacs_routes, "_get_ha_token", fake_token)
    return calls


@pytest.fixture
def upstream(monkeypatch):
    """Fake HA answering 200 with a JS body; yields the recorded requests."""
    return _install_fake_ha(
        monkeypatch,
        httpx.Response(
            200,
            content=b"console.log('ok');",
            headers={"content-type": "application/javascript"},
        ),
    )


@pytest.fixture
def client():
    return TestClient(app)


# --- allowed paths ----------------------------------------------------------

@pytest.mark.parametrize(
    "path",
    [
        "hacsfiles/mushroom/mushroom.js",
        "hacsfiles/button-card/button-card.js",
        "hacsfiles/some-card/chunks/chunk-1a2b.mjs",
        "hacsfiles/some-card/some-card.js.map",
        "hacsfiles/some-card/translations/de.json",
        "hacsfiles/some-card/style.css",
        "local/community/mini-graph-card/mini-graph-card-bundle.js",
        "local/my_card@1.2.0/card+extra.js",
    ],
)
def test_allowed_paths_are_proxied(client, upstream, path):
    resp = client.get(f"/api/hacs/proxy/{path}")
    assert resp.status_code == 200
    assert resp.text == "console.log('ok');"
    assert len(upstream) == 1
    assert str(upstream[0].url) == f"{FAKE_BASE}/{path}"
    assert upstream[0].headers["authorization"] == f"Bearer {FAKE_TOKEN}"


def test_query_string_is_not_forwarded(client, upstream):
    # Lovelace resource URLs often carry ?hacstag=...; it is a cache buster only.
    resp = client.get("/api/hacs/proxy/hacsfiles/mushroom/mushroom.js?hacstag=123")
    assert resp.status_code == 200
    assert str(upstream[0].url) == f"{FAKE_BASE}/hacsfiles/mushroom/mushroom.js"


def test_upstream_status_is_passed_through(client, monkeypatch):
    calls = _install_fake_ha(monkeypatch, httpx.Response(404, content=b"not found"))
    resp = client.get("/api/hacs/proxy/hacsfiles/missing/missing.js")
    assert resp.status_code == 404
    assert len(calls) == 1


def test_redirects_are_not_followed(client, monkeypatch):
    calls = _install_fake_ha(
        monkeypatch,
        httpx.Response(302, headers={"location": f"{FAKE_BASE}/api/config"}),
    )
    resp = client.get("/api/hacs/proxy/hacsfiles/x/x.js", follow_redirects=False)
    assert resp.status_code == 302
    assert [str(r.url) for r in calls] == [f"{FAKE_BASE}/hacsfiles/x/x.js"]


# --- rejected paths: no upstream call ----------------------------------------

@pytest.mark.parametrize(
    "path",
    [
        # HA API and other non-static roots
        "api/states",
        "api/config",
        "api/lovelace/resources",
        "auth/token",
        "hacsfiles",
        "local",
        "hacsfiles/",
        # wrong file type below an allowed root
        "hacsfiles/card/secrets.yaml",
        "local/backup.tar",
        "local/camera/snapshot.jpg",
        "hacsfiles/card/",
        # encoded traversal / separators (decoded once by Starlette)
        "hacsfiles/%2e%2e/api/states.js",
        "hacsfiles/%2E%2E/%2E%2E/api/states.js",
        "hacsfiles/card%2f..%2f..%2fapi/x.js",
        "hacsfiles/%252e%252e/api/x.js",
        "hacsfiles/card/%00.js",
        "hacsfiles/..%5c..%5capi/x.js",
        # absolute URLs / schemes / host switching
        "http://evil.test/x.js",
        "https:/evil.test/x.js",
        "%2F%2Fevil.test/hacsfiles/x.js",
        "hacsfiles/@evil.test:80/x.js",
    ],
)
def test_rejected_paths_do_not_reach_upstream(client, upstream, path):
    resp = client.get(f"/api/hacs/proxy/{path}")
    assert resp.status_code in (403, 404)
    assert upstream == []


@pytest.mark.parametrize(
    "path",
    [
        "../api/states",
        "hacsfiles/../api/states.js",
        "hacsfiles/./card.js",
        "hacsfiles//card.js",
        "/hacsfiles/card.js",
        "hacsfiles\\..\\api\\x.js",
        "hacsfiles/card/x.js?x=1",
        "hacsfiles/card/x.js#frag",
        "http://evil.test/hacsfiles/x.js",
        "hacsfiles/a b/x.js",
        "hacsfiles/" + "a" * 600 + ".js",
        "",
    ],
)
def test_validate_proxy_path_rejects(path):
    # Raw paths that an HTTP client would normalise away; checked directly.
    assert hacs_routes._validate_proxy_path(path) is None


def test_validate_proxy_path_accepts_normal_path():
    assert (
        hacs_routes._validate_proxy_path("hacsfiles/mushroom/mushroom.js")
        == "hacsfiles/mushroom/mushroom.js"
    )


def test_rejected_path_checked_before_token(client, monkeypatch):
    # Even without a token configured, a forbidden path is 403, not 400.
    async def no_token():
        return ""

    monkeypatch.setattr(hacs_routes, "_get_ha_token", no_token)
    resp = client.get("/api/hacs/proxy/api/states")
    assert resp.status_code == 403
