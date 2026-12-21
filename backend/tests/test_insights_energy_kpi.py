"""Energy KPI: unit from the entity and correct handling of ``sum`` statistics.

Fixtures mimic HA ``recorder/statistics_during_period`` rows (period "day")
for a metered energy sensor (``state_class: total_increasing``). The meter
already shows a lifetime total of ~12 000 kWh, so any code path that counts
the running total instead of the difference is off by orders of magnitude.
"""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.api import insights_routes
from app.main import app
from app.services.insights import (
    _daily_values,
    compute_kpi_aggregates,
    entity_units,
)
from app.ws import proxy as ws_proxy

NOW = datetime(2026, 4, 22, 12, 0, 0, tzinfo=timezone.utc)
TODAY = NOW.replace(hour=0, minute=0, second=0, microsecond=0)
ENTITY = "sensor.demo_energy_meter"
ENTITY_MAP = {"energy": ENTITY, "occupancy": None, "uptime_entities": []}

# Daily consumption in kWh for the 7 days ending today (oldest first).
DAILY_KWH = [8.0, 9.5, 7.25, 10.0, 6.5, 11.0, 4.75]
LIFETIME_START = 12_000.0


def _sum_rows(start_day: datetime, consumption: list[float], *, with_change: bool):
    """Rows with running ``sum`` (end of period), optionally with ``change``."""
    rows = []
    total = LIFETIME_START
    for i, kwh in enumerate(consumption):
        total += kwh
        row = {
            "start": (start_day + timedelta(days=i)).isoformat(),
            "sum": total,
            "state": total,
        }
        if with_change:
            row["change"] = kwh
        rows.append(row)
    return rows


def _epoch_ms(dt: datetime) -> int:
    return int(dt.timestamp() * 1000)


# ---------- _daily_values ----------


def test_sum_window_counts_difference_not_lifetime_total():
    rows = _sum_rows(TODAY - timedelta(days=3), [1.0, 2.0, 3.0, 4.0], with_change=False)
    pairs = _daily_values(rows)
    # First row is only the baseline; the rest are differences.
    assert [v for _d, v in pairs] == [2.0, 3.0, 4.0]
    # Window total = last sum - first sum.
    assert sum(v for _d, v in pairs) == rows[-1]["sum"] - rows[0]["sum"]
    assert all(v < 100 for _d, v in pairs)


def test_change_is_preferred_over_sum():
    rows = _sum_rows(TODAY - timedelta(days=2), [1.5, 2.5, 3.5], with_change=True)
    assert [v for _d, v in _daily_values(rows)] == [1.5, 2.5, 3.5]


def test_sum_meter_reset_counts_zero():
    rows = [
        {"start": (TODAY - timedelta(days=2)).isoformat(), "sum": 500.0},
        {"start": (TODAY - timedelta(days=1)).isoformat(), "sum": 505.0},
        {"start": TODAY.isoformat(), "sum": 2.0},  # meter replaced
    ]
    assert [v for _d, v in _daily_values(rows)] == [5.0, 0.0]


def test_epoch_ms_start_is_supported():
    rows = [
        {"start": _epoch_ms(TODAY - timedelta(days=1)), "sum": 100.0},
        {"start": _epoch_ms(TODAY), "sum": 103.0},
    ]
    assert _daily_values(rows) == [(TODAY.date().isoformat(), 3.0)]


def test_state_rows_unchanged():
    rows = [{"start": TODAY.isoformat(), "state": 4.2}]
    assert _daily_values(rows) == [(TODAY.date().isoformat(), 4.2)]


# ---------- compute_kpi_aggregates ----------


@pytest.mark.parametrize("with_change", [True, False])
def test_energy_kpi_from_sum_statistics(with_change):
    trend_start = TODAY - timedelta(days=6)
    trend = _sum_rows(trend_start, DAILY_KWH, with_change=with_change)
    today = [trend[-1]]

    kpi = compute_kpi_aggregates(
        ENTITY_MAP,
        stats_today={ENTITY: today},
        stats_trend={ENTITY: trend},
        now=NOW,
        units={ENTITY: "kWh"},
    )["energy_cost_today"]

    assert kpi["available"] is True
    assert kpi["unit"] == "kWh"
    assert kpi["value"] == pytest.approx(DAILY_KWH[-1])
    if with_change:
        assert kpi["trend_7d"] == pytest.approx(DAILY_KWH)
    else:
        # Without "change" the first day of the window is the baseline only.
        assert kpi["trend_7d"] == pytest.approx([0.0, *DAILY_KWH[1:]])
    assert max(kpi["trend_7d"]) < 100


def test_energy_kpi_unit_from_monetary_entity():
    kpi = compute_kpi_aggregates(
        ENTITY_MAP,
        stats_today={ENTITY: [{"start": TODAY.isoformat(), "change": 1.23}]},
        stats_trend={},
        now=NOW,
        units={ENTITY: "EUR"},
    )["energy_cost_today"]
    assert kpi["unit"] == "EUR"
    assert kpi["value"] == pytest.approx(1.23)


def test_energy_kpi_unknown_unit_is_empty_not_eur():
    kpi = compute_kpi_aggregates(
        ENTITY_MAP,
        stats_today={ENTITY: [{"start": TODAY.isoformat(), "state": 1.0}]},
        stats_trend={},
        now=NOW,
    )["energy_cost_today"]
    assert kpi["unit"] == ""


def test_entity_units_reads_unit_of_measurement():
    states = [
        {"entity_id": ENTITY, "attributes": {"unit_of_measurement": "kWh"}},
        {"entity_id": "sensor.demo_cost", "attributes": {"unit_of_measurement": "EUR"}},
        {"entity_id": "switch.demo", "attributes": {}},
    ]
    assert entity_units(states) == {ENTITY: "kWh", "sensor.demo_cost": "EUR"}


# ---------- /api/insights ----------


@pytest.fixture(autouse=True)
def _reset_cache():
    insights_routes.clear_cache()
    yield
    insights_routes.clear_cache()


def test_api_energy_kpi_uses_entity_unit_and_change(monkeypatch):
    calls: list[dict] = []
    now = datetime.now(timezone.utc)
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)

    states = [
        {
            "entity_id": ENTITY,
            "attributes": {
                "device_class": "energy",
                "state_class": "total_increasing",
                "unit_of_measurement": "kWh",
                "friendly_name": "Demo Meter",
            },
        }
    ]

    async def fake_ensure():
        return None

    async def fake_send(msg_type: str, **kwargs):
        if msg_type == "get_states":
            return {"success": True, "result": states}
        if msg_type == "recorder/statistics_during_period":
            calls.append(kwargs)
            start = datetime.fromisoformat(kwargs["start_time"])
            days = max((today - start).days + 1, 1)
            consumption = (DAILY_KWH * 6)[-days:]
            rows = _sum_rows(today - timedelta(days=days - 1), consumption, with_change=True)
            return {"success": True, "result": {ENTITY: rows}}
        return {"success": True, "result": {}}

    monkeypatch.setattr(ws_proxy, "_ensure_ha_connection", fake_ensure)
    monkeypatch.setattr(ws_proxy, "_ha_send", fake_send)
    monkeypatch.setattr(ws_proxy, "_ha_connection", object(), raising=False)

    resp = TestClient(app).get("/api/insights")
    assert resp.status_code == 200, resp.text
    energy = resp.json()["kpis"]["energy_cost_today"]

    assert energy["unit"] == "kWh"
    assert energy["value"] == pytest.approx(DAILY_KWH[-1])
    assert calls, "statistics were not requested"
    for kw in calls:
        assert "change" in kw["types"]
        assert "sum" in kw["types"]
