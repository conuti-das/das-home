"""Shared fixtures for route tests that talk to Home Assistant.

Nothing here reaches a real Home Assistant or the internet:

* ``fake_ha`` replaces ``websockets.connect`` with a scripted in-memory HA
  WebSocket (auth handshake, command/result, events).
* ``mock_http`` replaces ``httpx.AsyncClient`` with one that uses an
  ``httpx.MockTransport`` driven by a per-test handler.
* ``ha_env`` points every HA-facing module at a temp config and a dummy token
  in standalone mode; ``addon_env`` switches to add-on (Supervisor) mode.
"""
from __future__ import annotations

import asyncio
import json
from typing import Any, Callable

import httpx
import pytest
import websockets

from app.config.manager import ConfigManager
from app.config.models import AppConfiguration, ConnectionConfig
from app.settings import settings

HA_URL = "http://ha.test:8123"
HA_WS_URL = "ws://ha.test:8123/api/websocket"
TEST_TOKEN = "test-token"
SUPERVISOR_TEST_TOKEN = "supervisor-test-token"

# Modules that read ``config_manager`` to find the HA URL.
_HA_MODULES = (
    "app.api.discovery_routes",
    "app.api.panel_routes",
    "app.api.media_routes",
    "app.api.hacs_routes",
    "app.api.calendar_routes",
    "app.ws.proxy",
)


def ok(result: Any = None) -> dict:
    """A successful HA ``result`` frame (the id is filled in by FakeHA)."""
    return {"type": "result", "success": True, "result": result}


def fail(message: str = "boom", code: str = "unknown_error") -> dict:
    """A failed HA ``result`` frame."""
    return {"type": "result", "success": False, "error": {"code": code, "message": message}}


_CLOSED = object()


class FakeHAConnection:
    """One client connection to the fake HA WebSocket API."""

    def __init__(self, server: "FakeHA", url: str, kwargs: dict):
        self.server = server
        self.url = url
        self.kwargs = kwargs
        self.sent: list[dict] = []
        self.closed = False
        self._inbox: asyncio.Queue = asyncio.Queue()
        if server.send_auth_required:
            self._inbox.put_nowait({"type": "auth_required", "ha_version": "2026.12.0"})

    # -- websockets client API used by the app ---------------------------------
    async def send(self, raw: str) -> None:
        payload = json.loads(raw)
        self.sent.append(payload)
        self.server.sent.append(payload)

        if payload.get("type") == "auth":
            if payload.get("access_token") == self.server.expected_token and self.server.auth_ok:
                await self.push({"type": "auth_ok", "ha_version": "2026.12.0"})
            else:
                await self.push({"type": "auth_invalid", "message": "Invalid access token"})
            return

        handler = self.server.handlers.get(payload.get("type"))
        responses = handler(payload) if handler is not None else ok()
        if responses is None:  # handler chose to stay silent
            return
        if isinstance(responses, dict):
            responses = [responses]
        for resp in responses:
            resp = dict(resp)
            resp.setdefault("id", payload.get("id"))
            await self.push(resp)

    async def recv(self) -> str:
        item = await self._inbox.get()
        if item is _CLOSED:
            raise websockets.ConnectionClosedOK(None, None)
        return json.dumps(item)

    async def close(self) -> None:
        if not self.closed:
            self.closed = True
            self._inbox.put_nowait(_CLOSED)

    async def ping(self) -> None:
        if self.closed:
            raise websockets.ConnectionClosedOK(None, None)

    def __aiter__(self):
        return self

    async def __anext__(self) -> str:
        item = await self._inbox.get()
        if item is _CLOSED:
            raise StopAsyncIteration
        return json.dumps(item)

    # -- test helpers -----------------------------------------------------------
    async def push(self, msg: dict) -> None:
        """Queue a frame from 'HA' to the app (e.g. an unsolicited event)."""
        await self._inbox.put(msg)


class _Connect:
    """Return value of the fake ``websockets.connect``: awaitable and async-with-able."""

    def __init__(self, server: "FakeHA", url: str, kwargs: dict):
        self._server = server
        self._url = url
        self._kwargs = kwargs
        self._conn: FakeHAConnection | None = None

    async def _open(self) -> FakeHAConnection:
        self._server.connect_calls.append((self._url, self._kwargs))
        if self._server.connect_error is not None:
            raise self._server.connect_error
        conn = FakeHAConnection(self._server, self._url, self._kwargs)
        self._server.connections.append(conn)
        return conn

    def __await__(self):
        return self._open().__await__()

    async def __aenter__(self) -> FakeHAConnection:
        self._conn = await self._open()
        return self._conn

    async def __aexit__(self, *exc) -> None:
        if self._conn is not None:
            await self._conn.close()


class FakeHA:
    """Scripted Home Assistant WebSocket server.

    ``handlers`` maps a command type to ``fn(payload) -> dict | list[dict] | None``.
    Unknown commands get an empty success result.
    """

    def __init__(self) -> None:
        self.handlers: dict[str, Callable[[dict], Any]] = {}
        self.expected_token = TEST_TOKEN
        self.auth_ok = True
        self.send_auth_required = True
        self.connect_error: BaseException | None = None
        self.connect_calls: list[tuple[str, dict]] = []
        self.connections: list[FakeHAConnection] = []
        self.sent: list[dict] = []

    def connect(self, url: str, **kwargs) -> _Connect:
        return _Connect(self, url, kwargs)

    def on(self, msg_type: str, response: Any) -> None:
        """Answer ``msg_type`` with a fixed frame/list, or a callable."""
        self.handlers[msg_type] = response if callable(response) else (lambda _p, r=response: r)

    def commands(self, msg_type: str | None = None) -> list[dict]:
        """Payloads the app sent (auth frames excluded)."""
        return [
            p for p in self.sent
            if p.get("type") != "auth" and (msg_type is None or p.get("type") == msg_type)
        ]


@pytest.fixture
def fake_ha(monkeypatch) -> FakeHA:
    server = FakeHA()
    monkeypatch.setattr(websockets, "connect", server.connect)
    return server


class MockHttp:
    """Collects requests and answers them with ``handler(request)``."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.handler: Callable[[httpx.Request], httpx.Response] = (
            lambda req: httpx.Response(404)
        )

    def _dispatch(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.handler(request)


@pytest.fixture
def mock_http(monkeypatch) -> MockHttp:
    mock = MockHttp()
    real_async_client = httpx.AsyncClient

    def factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(mock._dispatch)
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", factory)
    return mock


@pytest.fixture
def ha_env(tmp_path, monkeypatch) -> ConfigManager:
    """Standalone mode: HA at ``HA_URL`` with ``TEST_TOKEN``."""
    manager = ConfigManager(data_dir=tmp_path)
    manager.save_app_config(AppConfiguration(connection=ConnectionConfig(hass_url=HA_URL + "/")))
    for module in _HA_MODULES:
        monkeypatch.setattr(f"{module}.config_manager", manager)
    monkeypatch.setattr("app.settings._is_addon", False)
    monkeypatch.setattr(settings, "hass_token", TEST_TOKEN)
    return manager


@pytest.fixture
def no_token(ha_env, monkeypatch) -> None:
    monkeypatch.setattr(settings, "hass_token", "")


@pytest.fixture
def addon_env(ha_env, monkeypatch) -> None:
    """Add-on mode: Supervisor token and Supervisor proxy URLs."""
    monkeypatch.setattr("app.settings._is_addon", True)
    monkeypatch.setenv("SUPERVISOR_TOKEN", SUPERVISOR_TEST_TOKEN)
    monkeypatch.setattr(settings, "hass_url", "http://supervisor/core")
