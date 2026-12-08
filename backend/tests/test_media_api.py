"""Tests for /api/media (artwork proxy, media browser) and /api/geo/reverse."""
import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from tests.conftest import HA_URL, HA_WS_URL, TEST_TOKEN, fail, ok

PNG_BYTES = b"\x89PNG\r\n\x1a\nfake"


@pytest.fixture
def client():
    return TestClient(app, raise_server_exceptions=False)


# --- GET /api/media/artwork ----------------------------------------------------


def _artwork_ha(entity_picture="/api/media_player_proxy/media_player.demo?token=x",
                image_status=200):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/states/media_player.demo":
            return httpx.Response(
                200, json={"entity_id": "media_player.demo",
                           "attributes": {"entity_picture": entity_picture}},
            )
        if request.url.path.startswith("/api/media_player_proxy/"):
            if image_status != 200:
                return httpx.Response(image_status)
            return httpx.Response(200, content=PNG_BYTES, headers={"content-type": "image/png"})
        return httpx.Response(404)

    return handler


def test_artwork_proxies_image_with_cache_header(client, ha_env, mock_http):
    mock_http.handler = _artwork_ha()
    resp = client.get("/api/media/artwork", params={"entity_id": "media_player.demo"})
    assert resp.status_code == 200
    assert resp.content == PNG_BYTES
    assert resp.headers["content-type"] == "image/png"
    assert resp.headers["cache-control"] == "public, max-age=300"

    state_req, image_req = mock_http.requests
    assert str(state_req.url) == f"{HA_URL}/api/states/media_player.demo"
    assert str(image_req.url).startswith(f"{HA_URL}/api/media_player_proxy/media_player.demo")
    for req in mock_http.requests:
        assert req.headers["authorization"] == f"Bearer {TEST_TOKEN}"


def test_artwork_uses_absolute_picture_url_as_is(client, ha_env, mock_http):
    def handler(request):
        if request.url.host == "cdn.example.com":
            return httpx.Response(200, content=PNG_BYTES, headers={"content-type": "image/png"})
        return httpx.Response(200, json={"attributes": {
            "entity_picture": "https://cdn.example.com/cover.png"}})

    mock_http.handler = handler
    resp = client.get("/api/media/artwork", params={"entity_id": "media_player.demo"})
    assert resp.status_code == 200
    assert str(mock_http.requests[1].url) == "https://cdn.example.com/cover.png"


def test_artwork_unknown_entity_passes_status_through(client, ha_env, mock_http):
    mock_http.handler = lambda req: httpx.Response(404)
    resp = client.get("/api/media/artwork", params={"entity_id": "media_player.missing"})
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Entity not found"


def test_artwork_without_entity_picture_returns_404(client, ha_env, mock_http):
    mock_http.handler = lambda req: httpx.Response(200, json={"attributes": {}})
    resp = client.get("/api/media/artwork", params={"entity_id": "media_player.demo"})
    assert resp.status_code == 404
    assert resp.json()["detail"] == "No artwork available"


def test_artwork_upstream_image_error_becomes_clean_404(client, ha_env, mock_http):
    mock_http.handler = _artwork_ha(image_status=500)
    resp = client.get("/api/media/artwork", params={"entity_id": "media_player.demo"})
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Artwork unavailable"


def test_artwork_network_error_returns_502(client, ha_env, mock_http):
    def handler(request):
        raise httpx.ConnectError("Connection refused", request=request)

    mock_http.handler = handler
    resp = client.get("/api/media/artwork", params={"entity_id": "media_player.demo"})
    assert resp.status_code == 502


def test_artwork_without_token_returns_400(client, no_token, mock_http):
    resp = client.get("/api/media/artwork", params={"entity_id": "media_player.demo"})
    assert resp.status_code == 400
    assert mock_http.requests == []


def test_artwork_requires_entity_id(client, ha_env, mock_http):
    assert client.get("/api/media/artwork").status_code == 422


# --- GET /api/media/browse -----------------------------------------------------

BROWSE_RESULT = {
    "title": "Library",
    "media_content_id": "library",
    "media_content_type": "library",
    "can_expand": True,
    "children": [{"title": "Album A", "media_content_id": "album/1"}],
}


def test_browse_returns_ha_result(client, ha_env, fake_ha):
    fake_ha.on("media_player/browse_media", ok(BROWSE_RESULT))
    resp = client.get("/api/media/browse", params={"entity_id": "media_player.demo"})
    assert resp.status_code == 200
    assert resp.json() == BROWSE_RESULT

    assert fake_ha.connect_calls[0][0] == HA_WS_URL
    [cmd] = fake_ha.commands("media_player/browse_media")
    assert cmd == {"id": 1, "type": "media_player/browse_media", "entity_id": "media_player.demo"}
    assert fake_ha.connections[0].closed


def test_browse_forwards_content_id_and_type(client, ha_env, fake_ha):
    fake_ha.on("media_player/browse_media", ok(BROWSE_RESULT))
    client.get("/api/media/browse", params={
        "entity_id": "media_player.demo",
        "media_content_id": "album/1",
        "media_content_type": "album",
    })
    [cmd] = fake_ha.commands("media_player/browse_media")
    assert cmd["media_content_id"] == "album/1"
    assert cmd["media_content_type"] == "album"


def test_browse_forwards_content_id_without_type(client, ha_env, fake_ha):
    fake_ha.on("media_player/browse_media", ok(BROWSE_RESULT))
    client.get("/api/media/browse", params={
        "entity_id": "media_player.demo", "media_content_id": "album/1"})
    [cmd] = fake_ha.commands("media_player/browse_media")
    assert cmd["media_content_id"] == "album/1"
    assert "media_content_type" not in cmd


def test_browse_ha_error_returns_400_with_message(client, ha_env, fake_ha):
    fake_ha.on("media_player/browse_media", fail("Entity does not support browsing"))
    resp = client.get("/api/media/browse", params={"entity_id": "media_player.demo"})
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Entity does not support browsing"


def test_browse_auth_failure_returns_401(client, ha_env, fake_ha):
    fake_ha.auth_ok = False
    resp = client.get("/api/media/browse", params={"entity_id": "media_player.demo"})
    assert resp.status_code == 401


def test_browse_ha_unreachable_returns_502(client, ha_env, fake_ha):
    fake_ha.connect_error = OSError("Connection refused")
    resp = client.get("/api/media/browse", params={"entity_id": "media_player.demo"})
    assert resp.status_code == 502


def test_browse_without_token_returns_400(client, no_token, fake_ha):
    resp = client.get("/api/media/browse", params={"entity_id": "media_player.demo"})
    assert resp.status_code == 400
    assert fake_ha.connect_calls == []


# --- GET /api/geo/reverse ------------------------------------------------------

NOMINATIM = {
    "display_name": "1 Example Street, Exampletown, Testland",
    "address": {
        "road": "Example Street",
        "house_number": "1",
        "town": "Exampletown",
        "postcode": "12345",
        "country": "Testland",
    },
}


def test_reverse_geocode_maps_address_fields(client, mock_http):
    mock_http.handler = lambda req: httpx.Response(200, json=NOMINATIM)
    resp = client.get("/api/geo/reverse", params={"lat": 1.5, "lon": 2.5})
    assert resp.status_code == 200
    assert resp.json() == {
        "display_name": NOMINATIM["display_name"],
        "road": "Example Street",
        "house_number": "1",
        "city": "",
        "town": "Exampletown",
        "village": "",
        "postcode": "12345",
        "country": "Testland",
    }
    [req] = mock_http.requests
    assert req.url.host == "nominatim.openstreetmap.org"
    assert req.url.params["lat"] == "1.5"
    assert req.url.params["lon"] == "2.5"
    assert req.url.params["format"] == "json"
    assert req.headers["user-agent"].startswith("das-home")


def test_reverse_geocode_upstream_error_passes_status(client, mock_http):
    mock_http.handler = lambda req: httpx.Response(429)
    resp = client.get("/api/geo/reverse", params={"lat": 1.5, "lon": 2.5})
    assert resp.status_code == 429


def test_reverse_geocode_network_error_returns_502(client, mock_http):
    def handler(request):
        raise httpx.ReadTimeout("timeout", request=request)

    mock_http.handler = handler
    resp = client.get("/api/geo/reverse", params={"lat": 1.5, "lon": 2.5})
    assert resp.status_code == 502


def test_reverse_geocode_rejects_non_numeric_coordinates(client, mock_http):
    resp = client.get("/api/geo/reverse", params={"lat": "north", "lon": 2.5})
    assert resp.status_code == 422
    assert mock_http.requests == []
