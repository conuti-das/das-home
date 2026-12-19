/**
 * Parity tests for the client-side insights port. Cases mirror
 * backend/tests/test_insights_helpers.py so both lanes stay in step.
 */
import { describe, expect, it } from "vitest";
import {
  computeKpiAggregates,
  dailyValues,
  detectAnomalies,
  discoverKpiEntities,
  filterMonitoredEntities,
  oneYearEarlier,
  severityForDeviation,
  type HassEntityLike,
  type StatRow,
} from "../logic";

const DAY = 24 * 60 * 60 * 1000;

function state(
  entity_id: string,
  attrs: { device_class?: string; unit?: string; friendly_name?: string } = {},
): HassEntityLike {
  const attributes: Record<string, unknown> = {};
  if (attrs.device_class) attributes.device_class = attrs.device_class;
  if (attrs.unit) attributes.unit_of_measurement = attrs.unit;
  if (attrs.friendly_name) attributes.friendly_name = attrs.friendly_name;
  return { entity_id, attributes };
}

const dayRow = (d: Date, value: number): StatRow => ({ start: d.toISOString(), state: value });
const daysBefore = (d: Date, n: number) => new Date(d.getTime() - n * DAY);

describe("discoverKpiEntities", () => {
  it("finds entities by device_class", () => {
    const r = discoverKpiEntities([
      state("sensor.kitchen_temp", { device_class: "temperature" }),
      state("sensor.power_meter", { device_class: "energy", unit: "kWh" }),
      state("binary_sensor.hall", { device_class: "motion" }),
      state("switch.lamp"),
    ]);
    expect(r).toEqual({
      energy: "sensor.power_meter",
      occupancy: "binary_sensor.hall",
      uptime_entities: ["switch.lamp"],
    });
  });

  it("finds energy by kWh unit without device_class", () => {
    expect(discoverKpiEntities([state("sensor.heatpump", { unit: "kWh" })]).energy).toBe(
      "sensor.heatpump",
    );
  });

  it("returns empty map when nothing matches", () => {
    expect(discoverKpiEntities([state("sensor.misc", { device_class: "pressure" })])).toEqual({
      energy: null,
      occupancy: null,
      uptime_entities: [],
    });
  });

  it("lets overrides win", () => {
    const r = discoverKpiEntities([state("sensor.one", { device_class: "energy" })], {
      energy: "sensor.chosen",
      occupancy: "binary_sensor.chosen",
      uptime_entities: ["switch.a", "switch.b"],
    });
    expect(r).toEqual({
      energy: "sensor.chosen",
      occupancy: "binary_sensor.chosen",
      uptime_entities: ["switch.a", "switch.b"],
    });
  });

  it("sorts and caps uptime candidates at 10", () => {
    const states = Array.from({ length: 12 }, (_, i) => state(`switch.s${String(12 - i).padStart(2, "0")}`));
    const r = discoverKpiEntities(states);
    expect(r.uptime_entities).toHaveLength(10);
    expect(r.uptime_entities[0]).toBe("switch.s01");
  });
});

describe("dailyValues", () => {
  it("prefers change over sum so the first row is not the cumulative total", () => {
    const rows: StatRow[] = [
      { start: Date.UTC(2026, 3, 20), sum: 1000, change: 4 },
      { start: Date.UTC(2026, 3, 21), sum: 1006, change: 6 },
    ];
    expect(dailyValues(rows)).toEqual([
      ["2026-04-20", 4],
      ["2026-04-21", 6],
    ]);
  });

  it("falls back to sum deltas, then state, then mean", () => {
    expect(
      dailyValues([
        { start: "2026-04-20T00:00:00Z", sum: 10 },
        { start: "2026-04-21T00:00:00Z", sum: 13 },
      ]),
    ).toEqual([
      ["2026-04-20", 10],
      ["2026-04-21", 3],
    ]);
    expect(dailyValues([{ start: "2026-04-20T00:00:00Z", mean: 2.5 }])).toEqual([["2026-04-20", 2.5]]);
  });

  it("skips rows without start, bad dates and NaN values", () => {
    expect(
      dailyValues([
        { start: null, state: 1 },
        { start: "garbage", state: 1 },
        { start: "2026-04-20T00:00:00Z", state: Number.NaN },
      ]),
    ).toEqual([]);
  });
});

describe("computeKpiAggregates", () => {
  const now = new Date(Date.UTC(2026, 3, 22, 12));

  it("builds the happy path with YoY", () => {
    const trend = Array.from({ length: 7 }, (_, k) => dayRow(daysBefore(now, 6 - k), 3 + (6 - k) * 0.1));
    const yoyRef = oneYearEarlier(now);
    const yoy = Array.from({ length: 7 }, (_, k) => dayRow(daysBefore(yoyRef, k), 2));
    const kpis = computeKpiAggregates(
      { energy: "sensor.energy", occupancy: null, uptime_entities: [] },
      { "sensor.energy": [dayRow(now, 5)] },
      { "sensor.energy": trend },
      { "sensor.energy": yoy },
      now,
    );
    const e = kpis.energy_cost_today;
    expect(e.available).toBe(true);
    expect(e.value).toBe(5);
    expect(e.unit).toBe("EUR");
    expect(e.trend_7d).toHaveLength(7);
    expect(e.yoy_7d).toEqual([2, 2, 2, 2, 2, 2, 2]);
  });

  it("fills missing days with 0 and has no YoY without rows", () => {
    const kpis = computeKpiAggregates(
      { energy: "sensor.energy", occupancy: null, uptime_entities: [] },
      { "sensor.energy": [dayRow(now, 1)] },
      { "sensor.energy": [dayRow(daysBefore(now, 3), 4), dayRow(now, 1)] },
      {},
      now,
    );
    expect(kpis.energy_cost_today.trend_7d).toEqual([0, 0, 0, 4, 0, 0, 1]);
    expect(kpis.energy_cost_today.yoy_7d).toBeNull();
  });

  it("marks missing entities and empty stats", () => {
    const kpis = computeKpiAggregates(
      { energy: "sensor.energy", occupancy: null, uptime_entities: [] },
      {},
      {},
      {},
      now,
    );
    expect(kpis.energy_cost_today).toMatchObject({ available: false, reason: "no_data", value: null });
    expect(kpis.occupancy_hours_today).toMatchObject({ available: false, reason: "no_entity_found" });
    expect(kpis.device_uptime_pct).toMatchObject({ available: false, reason: "no_entity_found" });
    expect(kpis.anomaly_count).toMatchObject({ available: true, value: 0 });
  });

  it("computes uptime as share of reporting entities", () => {
    const kpis = computeKpiAggregates(
      { energy: null, occupancy: null, uptime_entities: ["switch.a", "switch.b", "switch.c", "switch.d"] },
      { "switch.a": [dayRow(now, 1)], "switch.b": [dayRow(now, 1)], "switch.c": [dayRow(now, 1)] },
      {},
      {},
      now,
    );
    expect(kpis.device_uptime_pct.value).toBe(75);
  });
});

describe("detectAnomalies", () => {
  const now = new Date(Date.UTC(2026, 3, 21, 12)); // Tuesday
  const ent = state("climate.thermostat", { friendly_name: "Thermostat" });
  const history = (today: number, base = 5) => [
    dayRow(daysBefore(now, 7), base),
    dayRow(daysBefore(now, 14), base),
    dayRow(daysBefore(now, 21), base),
    dayRow(daysBefore(now, 28), base),
    dayRow(now, today),
  ];

  it("flags > 50 % higher", () => {
    const a = detectAnomalies([ent], { "climate.thermostat": history(9) }, now);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ entity_id: "climate.thermostat", friendly_name: "Thermostat" });
    expect(a[0].description).toBe("Thermostat ran 9.0 vs typical 5.0 on Tuesday (80% higher)");
  });

  it("flags > 50 % lower", () => {
    const a = detectAnomalies([ent], { "climate.thermostat": history(1) }, now);
    expect(a[0].description).toContain("80% lower");
  });

  it("ignores deviations up to 50 %", () => {
    expect(detectAnomalies([ent], { "climate.thermostat": history(7) }, now)).toEqual([]);
  });

  it("needs at least 4 same-weekday samples", () => {
    const rows = history(9).slice(1);
    expect(detectAnomalies([ent], { "climate.thermostat": rows }, now)).toEqual([]);
  });

  it("guards against a zero baseline", () => {
    expect(detectAnomalies([ent], { "climate.thermostat": history(9, 0) }, now)).toEqual([]);
  });

  it("scales severity", () => {
    expect(severityForDeviation(0.6)).toBe("low");
    expect(severityForDeviation(1.0)).toBe("medium");
    expect(severityForDeviation(1.5)).toBe("high");
  });
});

describe("filterMonitoredEntities", () => {
  it("picks climate, matching binary_sensors and energy/power sensors", () => {
    const picked = filterMonitoredEntities([
      state("climate.living"),
      state("binary_sensor.door", { device_class: "door" }),
      state("binary_sensor.smoke", { device_class: "smoke" }),
      state("sensor.power", { device_class: "power" }),
      state("sensor.temp", { device_class: "temperature" }),
      state("switch.lamp"),
    ]).map((s) => s.entity_id);
    expect(picked).toEqual(["climate.living", "binary_sensor.door", "sensor.power"]);
  });
});

describe("oneYearEarlier", () => {
  it("maps Feb 29 to Feb 28", () => {
    expect(oneYearEarlier(new Date(Date.UTC(2028, 1, 29, 5))).toISOString()).toBe(
      "2027-02-28T05:00:00.000Z",
    );
  });
});
