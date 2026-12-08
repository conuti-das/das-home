"""Tests for the /ws browser endpoint and the shared HA WebSocket in app.ws.proxy.

The HA side is the scripted ``fake_ha`` from conftest. All clients share one
TestClient portal (one event loop), like browsers share one uvicorn loop.
"""
import time

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.ws import proxy
from app.ws.manager import ws_manager
from tests.conftest import HA_WS_URL, TEST_TOKEN, fail, ok

STATES = [{"entity_id": "light.demo", "state": "on", "attributes": {}}]


def _reset_proxy_state():
    proxy._ha_connection = None
    proxy._ha_listen_task = None
    proxy._subscribed = False
    proxy._connect_lock = None
    proxy._pending.clear()
    proxy._pending_queues.clear()
    ws_manager.clients.clear()


@pytest.fixture
def client(fake_ha, ha_env):
    _reset_proxy_state()
    with TestClient(app) as c:
        yield c
        # Close fake HA sockets inside the app loop so the listener task ends.
        for conn in fake_ha.connections:
            c.portal.call(conn.close)
    _reset_proxy_state()


def _state_changed_event(entity_id="light.demo", new="off", old="on"):
    return {
        "id": 1,  # HA reuses the subscription id for events
        "type": "event",
        "event": {
            "event_type": "state_changed",
            "data": {
                "entity_id": entity_id,
                "new_state": {"entity_id": entity_id, "state": new},
                "old_state": {"entity_id": entity_id, "state": old},
            },
        },
    }


def _roundtrip(ws):
    """Ping/pong to make sure every earlier client message was processed."""
    ws.send_json({"type": "ping"})
    assert ws.receive_json() == {"type": "pong"}


# --- connection setup ------------------------------------------------------------


def test_connect_authenticates_and_subscribes(client, fake_ha):
    with client.websocket_connect("/ws") as ws:
        assert ws.receive_json() == {"type": "connected", "ha_connected": True}

    url, kwargs = fake_ha.connect_calls[0]
    assert url == HA_WS_URL
    assert kwargs.get("max_size") is None
    assert fake_ha.sent[0] == {"type": "auth", "access_token": TEST_TOKEN}
    [sub] = fake_ha.commands("subscribe_events")
    assert sub["event_type"] == "state_changed"


def test_second_client_reuses_ha_connection(client, fake_ha):
    with client.websocket_connect("/ws") as ws1, client.websocket_connect("/ws") as ws2:
        ws1.receive_json()
        ws2.receive_json()
        assert len(fake_ha.connections) == 1
        assert len(fake_ha.commands("subscribe_events")) == 1
        assert len(ws_manager.clients) == 2
    assert ws_manager.clients == []


def test_reconnects_when_ha_connection_dropped(client, fake_ha):
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
    client.portal.call(fake_ha.connections[0].close)

    with client.websocket_connect("/ws") as ws:
        assert ws.receive_json()["ha_connected"] is True
    assert len(fake_ha.connections) == 2
    assert len(fake_ha.commands("subscribe_events")) == 2


def _wait_until(condition, timeout=2.0):
    deadline = time.monotonic() + timeout
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError("condition not reached in time")
        time.sleep(0.01)


# The endpoint returns without sending a close frame or error message when HA
# cannot be reached; uvicorn then closes the socket. The TestClient cannot see
# that implicit close, so these tests wait for the handler to clean up instead.


def test_ha_auth_failure_ends_client_session(client, fake_ha):
    fake_ha.auth_ok = False
    with client.websocket_connect("/ws"):
        _wait_until(lambda: fake_ha.connections and fake_ha.connections[0].closed)
        _wait_until(lambda: ws_manager.clients == [])
    assert proxy._ha_connection is None


def test_ha_unreachable_ends_client_session(client, fake_ha):
    fake_ha.connect_error = OSError("Connection refused")
    with client.websocket_connect("/ws"):
        _wait_until(lambda: len(fake_ha.connect_calls) == 1)
        _wait_until(lambda: ws_manager.clients == [])
    assert proxy._ha_connection is None


# --- client commands -------------------------------------------------------------


def test_ping_pong(client):
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        _roundtrip(ws)


def test_get_states_returns_ha_states(client, fake_ha):
    fake_ha.on("get_states", ok(STATES))
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        ws.send_json({"type": "get_states"})
        assert ws.receive_json() == {"type": "states_result", "result": STATES}


def test_call_service_is_forwarded(client, fake_ha):
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        ws.send_json({
            "type": "call_service",
            "domain": "light",
            "service": "turn_on",
            "data": {"brightness": 128},
            "target": {"entity_id": "light.demo"},
        })
        _roundtrip(ws)

    [cmd] = fake_ha.commands("call_service")
    assert cmd["domain"] == "light"
    assert cmd["service"] == "turn_on"
    assert cmd["service_data"] == {"brightness": 128}
    assert cmd["target"] == {"entity_id": "light.demo"}


def test_call_service_error_keeps_socket_open(client, fake_ha):
    fake_ha.on("call_service", fail("Service not found", code="not_found"))
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        ws.send_json({"type": "call_service", "domain": "light", "service": "nope"})
        _roundtrip(ws)


def test_unknown_message_type_is_ignored(client):
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        ws.send_json({"type": "something_new"})
        _roundtrip(ws)


# --- HA events -------------------------------------------------------------------


def test_state_changed_is_broadcast_to_all_clients(client, fake_ha):
    with client.websocket_connect("/ws") as ws1, client.websocket_connect("/ws") as ws2:
        ws1.receive_json()
        ws2.receive_json()
        client.portal.call(fake_ha.connections[0].push, _state_changed_event())

        expected = {
            "type": "state_changed",
            "entity_id": "light.demo",
            "new_state": {"entity_id": "light.demo", "state": "off"},
            "old_state": {"entity_id": "light.demo", "state": "on"},
        }
        assert ws1.receive_json() == expected
        assert ws2.receive_json() == expected


def test_other_events_are_not_broadcast(client, fake_ha):
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        other = {"id": 1, "type": "event", "event": {"event_type": "call_service", "data": {}}}
        client.portal.call(fake_ha.connections[0].push, other)
        # the next frame the client sees is the pong, not the event
        _roundtrip(ws)


# --- weather forecast (subscribe once) -------------------------------------------


def _forecast_handler(payload):
    forecast = [{"datetime": "2026-12-08T12:00:00Z", "temperature": 4.0,
                 "condition": payload["forecast_type"]}]
    return [ok(), {"type": "event", "event": {"type": payload["forecast_type"],
                                               "forecast": forecast}}]


def test_weather_forecast_returns_hourly_and_daily(client, fake_ha):
    fake_ha.on("weather/subscribe_forecast", _forecast_handler)
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        ws.send_json({"type": "weather_forecast", "entity_id": "weather.demo", "id": "req-1"})
        resp = ws.receive_json()

    assert resp["type"] == "weather_forecast_result"
    assert resp["id"] == "req-1"
    assert [f["condition"] for f in resp["hourly"]] == ["hourly"]
    assert [f["condition"] for f in resp["daily"]] == ["daily"]

    subs = fake_ha.commands("weather/subscribe_forecast")
    assert [(s["entity_id"], s["forecast_type"]) for s in subs] == [
        ("weather.demo", "hourly"), ("weather.demo", "daily")]
    # each one-shot subscription is cleaned up again
    unsubs = fake_ha.commands("unsubscribe_events")
    assert sorted(u["subscription"] for u in unsubs) == sorted(s["id"] for s in subs)


def test_weather_forecast_subscribe_failure_returns_empty_lists(client, fake_ha):
    fake_ha.on("weather/subscribe_forecast", fail("Entity not found"))
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        ws.send_json({"type": "weather_forecast", "entity_id": "weather.missing", "id": 7})
        resp = ws.receive_json()
    assert resp == {"type": "weather_forecast_result", "hourly": [], "daily": [], "id": 7}


# --- module helpers --------------------------------------------------------------


async def test_ha_send_without_connection_raises():
    _reset_proxy_state()
    with pytest.raises(ConnectionError):
        await proxy._ha_send("get_states")
    with pytest.raises(ConnectionError):
        await proxy._ha_subscribe_once("weather/subscribe_forecast")


async def test_get_ha_url_converts_scheme(ha_env):
    ha_env.load_app_config().connection.hass_url = "https://secure.ha.test/"
    assert await proxy._get_ha_url() == "wss://secure.ha.test/api/websocket"


async def test_get_ha_url_in_addon_mode(addon_env):
    assert await proxy._get_ha_url() == "ws://supervisor/core/websocket"
