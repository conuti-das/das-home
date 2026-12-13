"""Tests for /api/panel (HA panel lookup + default-panel registration)."""
import pytest
from fastapi.testclient import TestClient

from app.main import app
from tests.conftest import SUPERVISOR_TEST_TOKEN, fail, ok

DAS_PANEL = {
    "component_name": "custom",
    "title": "DAS Home",
    "config": {"addon": "local_das-home", "ingress": "/api/hassio_ingress/abc"},
}
OTHER_PANEL = {"component_name": "lovelace", "title": "Overview", "config": {}}


@pytest.fixture
def client():
    return TestClient(app, raise_server_exceptions=False)


@pytest.fixture
def supervisor_ha(fake_ha, addon_env):
    fake_ha.expected_token = SUPERVISOR_TEST_TOKEN
    fake_ha.on("get_panels", ok({"lovelace": OTHER_PANEL, "ingress_das_home": DAS_PANEL}))
    return fake_ha


# --- GET /api/panel/info -------------------------------------------------------


def test_info_in_standalone_mode_skips_ha(client, fake_ha, ha_env):
    resp = client.get("/api/panel/info")
    assert resp.status_code == 200
    assert resp.json()["is_addon"] is False
    assert fake_ha.connect_calls == []


def test_info_finds_das_home_panel_via_supervisor(client, supervisor_ha):
    resp = client.get("/api/panel/info")
    assert resp.status_code == 200
    assert resp.json() == {
        "is_addon": True,
        "panel_name": "ingress_das_home",
        "panel_url": "/ingress_das_home",
        "title": "DAS Home",
    }
    assert supervisor_ha.connect_calls[0][0] == "ws://supervisor/core/websocket"
    assert supervisor_ha.sent[0]["access_token"] == SUPERVISOR_TEST_TOKEN
    assert supervisor_ha.connections[0].closed


def test_info_falls_back_to_ingress_config_match(client, supervisor_ha, monkeypatch):
    monkeypatch.setenv("SUPERVISOR_ADDON", "1234abcd_dashboard")
    panel = {
        "component_name": "custom",
        "title": "Dashboard",
        "config": {"ingress": "1234abcd_dashboard"},
    }
    supervisor_ha.on("get_panels", ok({"lovelace": OTHER_PANEL, "abc123": panel}))
    resp = client.get("/api/panel/info")
    assert resp.json() == {"is_addon": True, "panel_name": "abc123", "panel_url": "/abc123"}


def test_info_reports_not_found_when_no_panel_matches(client, supervisor_ha):
    supervisor_ha.on("get_panels", ok({"lovelace": OTHER_PANEL}))
    resp = client.get("/api/panel/info")
    assert resp.status_code == 200
    assert resp.json() == {"is_addon": True, "panel_name": None, "message": "Panel not found"}


def test_info_swallows_ha_errors(client, supervisor_ha):
    supervisor_ha.connect_error = OSError("Connection refused")
    resp = client.get("/api/panel/info")
    assert resp.status_code == 200
    assert resp.json()["panel_name"] is None


# --- POST /api/panel/set-default -----------------------------------------------


def test_set_default_sets_core_default_panel(client, supervisor_ha):
    supervisor_ha.on("frontend/set_user_data", ok())
    resp = client.post("/api/panel/set-default")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "default_panel": "ingress_das_home"}

    [cmd] = supervisor_ha.commands("frontend/set_user_data")
    assert cmd["key"] == "core"
    assert cmd["value"] == {"defaultPanel": "ingress_das_home"}


def test_set_default_reports_partial_when_ha_rejects(client, supervisor_ha):
    supervisor_ha.on("frontend/set_user_data", fail("not allowed"))
    resp = client.post("/api/panel/set-default")
    assert resp.status_code == 200
    assert resp.json()["status"] == "partial"
    assert resp.json()["panel_name"] == "ingress_das_home"


def test_set_default_in_standalone_mode_returns_400(client, fake_ha, ha_env):
    resp = client.post("/api/panel/set-default")
    assert resp.status_code == 400
    assert fake_ha.connect_calls == []


def test_set_default_without_panel_returns_404(client, supervisor_ha):
    supervisor_ha.on("get_panels", ok({}))
    resp = client.post("/api/panel/set-default")
    assert resp.status_code == 404


def test_set_default_with_auth_failure_returns_500(client, supervisor_ha):
    # get_panels succeeds; the follow-up connection for set_user_data is rejected.
    def panels_then_reject_auth(_payload):
        supervisor_ha.auth_ok = False
        return ok({"ingress_das_home": DAS_PANEL})

    supervisor_ha.on("get_panels", panels_then_reject_auth)
    resp = client.post("/api/panel/set-default")
    # The 401 raised inside _ha_ws_command is caught by the route's generic
    # handler and re-raised as 500.
    assert resp.status_code == 500
    assert "HA auth failed" in resp.json()["detail"]
