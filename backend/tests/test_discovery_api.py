"""Tests for /api/discovery and /api/discovery/suggest (HA WebSocket mocked)."""
import pytest
from fastapi.testclient import TestClient

from app.main import app, __version__
from tests.conftest import HA_WS_URL, TEST_TOKEN, ok

STATES = [
    {"entity_id": "light.kitchen_ceiling", "state": "on", "attributes": {}},
    {"entity_id": "light.living_lamp", "state": "off", "attributes": {}},
    {"entity_id": "sensor.living_temperature", "state": "21.5", "attributes": {}},
    {"entity_id": "sensor.trash_next_pickup", "state": "2026-12-10", "attributes": {}},
    {"entity_id": "weather.forecast_home", "state": "sunny", "attributes": {}},
    {"entity_id": "weather.forecast_other", "state": "rainy", "attributes": {}},
    {"entity_id": "zone.home", "state": "0", "attributes": {}},  # no card type
]
AREAS = [
    {"area_id": "kitchen", "name": "Kitchen"},
    {"area_id": "living", "name": "Living Room"},
]
DEVICES = [
    {"id": "dev_lamp", "area_id": "living"},
    {"id": "dev_no_area", "area_id": None},
]
ENTITY_REGISTRY = [
    # direct area assignment
    {"entity_id": "light.kitchen_ceiling", "area_id": "kitchen", "device_id": None},
    # area inherited from the device
    {"entity_id": "light.living_lamp", "area_id": None, "device_id": "dev_lamp"},
    {"entity_id": "sensor.living_temperature", "area_id": None, "device_id": "dev_lamp"},
    # no area at all
    {"entity_id": "sensor.trash_next_pickup", "area_id": None, "device_id": "dev_no_area"},
]
FLOORS = [{"floor_id": "ground", "name": "Ground floor"}]


@pytest.fixture
def client():
    return TestClient(app, raise_server_exceptions=False)


@pytest.fixture
def ha_registry(fake_ha, ha_env):
    fake_ha.on("get_states", ok(STATES))
    fake_ha.on("config/area_registry/list", ok(AREAS))
    fake_ha.on("config/device_registry/list", ok(DEVICES))
    fake_ha.on("config/entity_registry/list", ok(ENTITY_REGISTRY))
    fake_ha.on("config/floor_registry/list", ok(FLOORS))
    return fake_ha


# --- GET /api/discovery --------------------------------------------------------


def test_discover_returns_registries_and_area_map(client, ha_registry):
    resp = client.get("/api/discovery")
    assert resp.status_code == 200, resp.text
    data = resp.json()

    assert data["states"] == STATES
    assert data["areas"] == AREAS
    assert data["devices"] == DEVICES
    assert data["entity_registry"] == ENTITY_REGISTRY
    assert data["floors"] == FLOORS
    assert data["entity_area_map"] == {
        "light.kitchen_ceiling": "kitchen",
        "light.living_lamp": "living",
        "sensor.living_temperature": "living",
    }
    assert data["summary"] == {
        "entity_count": len(STATES),
        "area_count": 2,
        "device_count": 2,
        "floor_count": 1,
    }


def test_discover_authenticates_and_closes_connection(client, ha_registry):
    client.get("/api/discovery")

    url, kwargs = ha_registry.connect_calls[0]
    assert url == HA_WS_URL
    assert kwargs.get("max_size") is None  # large state dumps must not hit the 1 MiB limit
    assert ha_registry.sent[0] == {"type": "auth", "access_token": TEST_TOKEN}
    assert [c["type"] for c in ha_registry.commands()] == [
        "get_states",
        "config/area_registry/list",
        "config/device_registry/list",
        "config/entity_registry/list",
        "config/floor_registry/list",
    ]
    ids = [c["id"] for c in ha_registry.commands()]
    assert ids == sorted(set(ids)), "message ids must be unique and increasing"
    assert ha_registry.connections[0].closed


def test_discover_tolerates_missing_floor_registry(client, ha_registry):
    def boom(_payload):
        raise RuntimeError("unknown command")

    ha_registry.on("config/floor_registry/list", boom)
    resp = client.get("/api/discovery")
    assert resp.status_code == 200
    assert resp.json()["floors"] == []
    assert resp.json()["summary"]["floor_count"] == 0


def test_discover_without_token_returns_400(client, fake_ha, no_token):
    resp = client.get("/api/discovery")
    assert resp.status_code == 400
    assert resp.json()["detail"] == "No HA token configured"
    assert fake_ha.connect_calls == []


def test_discover_with_rejected_token_returns_401(client, ha_registry):
    ha_registry.auth_ok = False
    resp = client.get("/api/discovery")
    assert resp.status_code == 401
    assert "HA authentication failed" in resp.json()["detail"]
    assert ha_registry.connections[0].closed


def test_discover_with_ha_unreachable_returns_500(client, ha_registry):
    # Characterises current behaviour: a connection error is not mapped to
    # 502/503 but surfaces as an unhandled 500.
    ha_registry.connect_error = OSError("Connection refused")
    resp = client.get("/api/discovery")
    assert resp.status_code == 500


# --- POST /api/discovery/suggest -------------------------------------------------


def _section(view, section_id):
    return next(s for s in view["sections"] if s["id"] == section_id)


def test_suggest_builds_overview_and_area_views(client, ha_registry):
    resp = client.post("/api/discovery/suggest")
    assert resp.status_code == 200, resp.text
    data = resp.json()

    assert data["default_view"] == "overview"
    assert data["generated_with_version"] == __version__
    view_ids = [v["id"] for v in data["views"]]
    assert view_ids == ["overview", "kitchen", "living"]

    overview = data["views"][0]
    section_ids = [s["id"] for s in overview["sections"]]
    assert section_ids == [
        "overview_weather",
        "overview_radar",
        "overview_trash",
        "overview_areas",
        "overview_light",
        "overview_sensor",
    ]
    # only the first weather entity gets a card
    weather_items = _section(overview, "overview_weather")["items"]
    assert [i["entity"] for i in weather_items] == ["weather.forecast_home"]
    assert _section(overview, "overview_trash")["items"][0]["entity"] == "sensor.trash_next_pickup"
    area_items = _section(overview, "overview_areas")["items"]
    assert [i["config"]["area_id"] for i in area_items] == ["kitchen", "living"]

    living = data["views"][2]
    assert living["name"] == "Living Room"
    assert living["type"] == "object_page"
    assert living["area"] == "living"
    assert {s["id"] for s in living["sections"]} == {"living_light", "living_sensor"}

    # card ids are unique across the whole dashboard
    all_ids = [i["id"] for v in data["views"] for s in v["sections"] for i in s["items"]]
    assert len(all_ids) == len(set(all_ids))


def test_suggest_limits_overview_sections_to_eight_cards(client, ha_registry):
    many_lights = [{"entity_id": f"light.l{i}", "state": "on", "attributes": {}} for i in range(12)]
    ha_registry.on("get_states", ok(many_lights))
    resp = client.post("/api/discovery/suggest")
    assert resp.status_code == 200
    overview = resp.json()["views"][0]
    assert len(_section(overview, "overview_light")["items"]) == 8


def test_suggest_with_empty_instance_still_has_radar_overview(client, fake_ha, ha_env):
    for cmd in ("get_states", "config/area_registry/list",
                "config/device_registry/list", "config/entity_registry/list"):
        fake_ha.on(cmd, ok([]))
    resp = client.post("/api/discovery/suggest")
    assert resp.status_code == 200
    data = resp.json()
    assert [v["id"] for v in data["views"]] == ["overview"]
    assert [s["id"] for s in data["views"][0]["sections"]] == ["overview_radar"]


def test_suggest_without_token_returns_400(client, fake_ha, no_token):
    resp = client.post("/api/discovery/suggest")
    assert resp.status_code == 400
    assert fake_ha.connect_calls == []


def test_suggest_with_rejected_token_returns_401(client, ha_registry):
    ha_registry.auth_ok = False
    resp = client.post("/api/discovery/suggest")
    assert resp.status_code == 401
