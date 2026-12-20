/**
 * Tests for the standalone Lovelace card: data flow through a mocked `hass`,
 * rendering states, escaping, throttling and registration.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildBriefing, type HassLike } from "../briefing";
import { CARD_TAG, DasHomeInsightsCard, normalizeConfig, registerCard } from "../card";
import { esc, renderBody } from "../render";
import type { HassEntityLike, StatsByEntity } from "../logic";

const NOW = new Date(Date.UTC(2026, 3, 22, 12)); // Wednesday
const DAY = 24 * 60 * 60 * 1000;

function makeHass(
  states: HassEntityLike[],
  stats: (ids: string[], start: string) => StatsByEntity | Promise<StatsByEntity>,
): HassLike & { callWS: ReturnType<typeof vi.fn> } {
  const callWS = vi.fn(async (msg: Record<string, unknown>) =>
    stats(msg.statistic_ids as string[], msg.start_time as string),
  );
  return {
    states: Object.fromEntries(states.map((s) => [s.entity_id, s])),
    callWS,
  } as HassLike & { callWS: ReturnType<typeof vi.fn> };
}

const demoStates: HassEntityLike[] = [
  { entity_id: "sensor.demo_energy", attributes: { device_class: "energy", unit_of_measurement: "kWh", friendly_name: "Demo Energie" } },
  { entity_id: "binary_sensor.demo_motion", attributes: { device_class: "motion" } },
  { entity_id: "switch.demo_a", attributes: {} },
  { entity_id: "switch.demo_b", attributes: {} },
];

function demoStats(ids: string[]): StatsByEntity {
  const out: StatsByEntity = {};
  for (const id of ids) {
    if (id === "switch.demo_b") {
      out[id] = [];
      continue;
    }
    out[id] = Array.from({ length: 7 }, (_, k) => ({
      start: NOW.getTime() - (6 - k) * DAY,
      change: 2 + k,
    }));
  }
  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("buildBriefing", () => {
  it("queries daily statistics with change type and builds all KPIs", async () => {
    const hass = makeHass(demoStates, demoStats);
    const data = await buildBriefing(hass, {}, NOW);

    const first = hass.callWS.mock.calls[0][0];
    expect(first).toMatchObject({ type: "recorder/statistics_during_period", period: "day" });
    expect(first.types).toContain("change");

    expect(data.kpis.energy_cost_today).toMatchObject({ available: true, value: 8, entity_id: "sensor.demo_energy" });
    expect(data.kpis.occupancy_hours_today.available).toBe(true);
    expect(data.kpis.device_uptime_pct.value).toBe(50);
    expect(data.trends.energy_daily_7d.map((p) => p.value)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(data.trends.energy_daily_7d[0].date).toBe("2026-04-16");
    expect(data.missing_kpis).toEqual([]);
  });

  it("marks KPIs with entity as error when HA statistics fail", async () => {
    const hass = makeHass(demoStates, () => {
      throw new Error("boom");
    });
    const data = await buildBriefing(hass, {}, NOW);
    expect(data.kpis.energy_cost_today).toMatchObject({ available: false, reason: "error" });
    expect(data.missing_kpis).toContain("energy_cost_today");
  });

  it("counts anomalies and flags the matching KPI", async () => {
    const hass = makeHass(demoStates, (ids, start) => {
      // 35-day anomaly window: 4 Wednesdays at 5, today at 20.
      if (Date.parse(start) < NOW.getTime() - 10 * DAY) {
        const out: StatsByEntity = {};
        for (const id of ids) {
          out[id] = [28, 21, 14, 7].map((d) => ({ start: NOW.getTime() - d * DAY, change: 5 }));
          out[id].push({ start: NOW.getTime(), change: 20 });
        }
        return out;
      }
      return demoStats(ids);
    });
    const data = await buildBriefing(hass, { energy: "sensor.demo_energy" }, NOW);
    // energy (device_class energy) and motion sensor are both monitored
    expect(data.anomalies.map((a) => a.entity_id)).toEqual(["sensor.demo_energy", "binary_sensor.demo_motion"]);
    expect(data.kpis.anomaly_count.value).toBe(2);
    expect(data.kpis.energy_cost_today.anomaly_flag).toBe(true);
    expect(data.kpis.occupancy_hours_today.anomaly_flag).toBe(true);
    expect(data.kpis.device_uptime_pct.anomaly_flag).toBe(false);
  });
});

describe("normalizeConfig", () => {
  it("accepts lists and comma strings and applies defaults", () => {
    expect(normalizeConfig({ type: "x", uptime_entities: "switch.a, light.b" })).toEqual({
      title: "Home Operations Briefing",
      refresh_minutes: 5,
      overrides: { energy: null, occupancy: null, uptime_entities: ["switch.a", "light.b"] },
    });
    expect(normalizeConfig({ type: "x", refresh_minutes: 0, title: " Haus " })).toMatchObject({
      title: "Haus",
      refresh_minutes: 5,
    });
  });

  it("rejects non-objects", () => {
    expect(() => normalizeConfig(null)).toThrow();
  });
});

describe("renderBody", () => {
  it("escapes values coming from Home Assistant", () => {
    expect(esc(`<img src=x onerror="a">`)).toBe("&lt;img src=x onerror=&quot;a&quot;&gt;");
    const html = renderBody({
      title: "<b>T</b>",
      loading: false,
      error: null,
      data: {
        generated_at: NOW.toISOString(),
        cache_age_seconds: 0,
        kpis: {
          energy_cost_today: { value: 1, unit: "EUR", available: true, entity_id: "sensor.e", trend_7d: [0, 0, 0, 0, 0, 0, 1], yoy_7d: null, anomaly_flag: true },
          occupancy_hours_today: { value: null, unit: "h", available: false, entity_id: null, trend_7d: [], yoy_7d: null, anomaly_flag: false },
          device_uptime_pct: { value: Number.NaN, unit: "%", available: true, entity_id: null, trend_7d: [Number.NaN], yoy_7d: null, anomaly_flag: false },
          anomaly_count: { value: 1, unit: "count", available: true, entity_id: null, trend_7d: [], yoy_7d: null, anomaly_flag: false },
        },
        anomalies: [
          { entity_id: "sensor.e", friendly_name: "<script>x</script>", description: "d", severity: "high", detected_at: "" },
        ],
        trends: { energy_daily_7d: [] },
        missing_kpis: [],
      },
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>T</b>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("Nicht konfiguriert");
    expect(html).not.toContain("NaN");
    expect(html).toMatch(/<span class="metric">1<\/span>/); // anomaly count as integer
  });

  it("shows loading, error and empty states", () => {
    expect(renderBody({ title: "T", loading: true, error: null, data: null })).toContain('data-testid="loading"');
    expect(renderBody({ title: "T", loading: false, error: "nope", data: null })).toContain("nope");
  });
});

describe("DasHomeInsightsCard", () => {
  it("registers once as custom element and in window.customCards", () => {
    registerCard();
    registerCard();
    expect(customElements.get(CARD_TAG)).toBe(DasHomeInsightsCard);
    const cards = (window as unknown as { customCards: Array<{ type: string }> }).customCards;
    expect(cards.filter((c) => c.type === CARD_TAG)).toHaveLength(1);
  });

  it("renders KPIs from hass and throttles refreshes", async () => {
    registerCard();
    const card = document.createElement(CARD_TAG) as DasHomeInsightsCard;
    let t = NOW.getTime();
    card.now = () => t;
    card.setConfig({ type: `custom:${CARD_TAG}`, refresh_minutes: 5 });
    const hass = makeHass(demoStates, demoStats);

    card.hass = hass;
    await card.refresh();
    const html = card.shadowRoot!.innerHTML;
    expect(html).toContain("Energiekosten heute");
    expect(html).toContain("8.00");
    expect(card.shadowRoot!.querySelectorAll('[data-testid="kpi"]')).toHaveLength(4);

    const calls = hass.callWS.mock.calls.length;
    t += 60_000;
    card.hass = hass; // state update one minute later: no refetch
    expect(hass.callWS.mock.calls.length).toBe(calls);

    t += 5 * 60_000;
    card.hass = hass; // past the interval: refetch
    await card.refresh();
    expect(hass.callWS.mock.calls.length).toBeGreaterThan(calls);
  });

  it("shows the empty hint when nothing can be discovered", async () => {
    const card = new DasHomeInsightsCard();
    card.setConfig({ type: "x" });
    card.hass = makeHass([], () => ({}));
    await card.refresh();
    expect(card.shadowRoot!.querySelector('[data-testid="empty"]')).not.toBeNull();
  });
});
