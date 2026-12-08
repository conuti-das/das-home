/**
 * Card-Smoke-Tests: jede registrierte Card wird mit kaputten Entity-Zuständen
 * gerendert (unavailable, unknown, NaN). Erwartung je Fall:
 *   - die Card stürzt nicht ab (kein CardErrorBoundary-Fallback, kein Throw),
 *   - im sichtbaren Text steht weder "NaN" noch "undefined".
 *
 * Neue Cards werden automatisch erfasst (Iteration über die Registry).
 * Bekannte Bugs stehen in KNOWN_FAILURES und laufen als it.todo, bis sie
 * im Produktivcode behoben sind.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { CardItem, EntityState } from "@/types";
import { useEntityStore } from "@/stores/entityStore";
import { CardErrorBoundary } from "../CardErrorBoundary";
import { getCardComponent, getRegisteredTypes } from "../CardRegistry";
import "../index";

type Variant = "unavailable" | "unknown" | "nan";

const VARIANTS: Variant[] = ["unavailable", "unknown", "nan"];

/** Domains mit numerischem State: im NaN-Fall ist der State selbst "NaN". */
const NUMERIC_STATE_DOMAINS = new Set(["sensor", "number", "input_number"]);

/** Numerische Attribute, die Cards typischerweise lesen. Im NaN-Fall alle NaN. */
const NUMERIC_ATTRIBUTE_KEYS = [
  "brightness",
  "color_temp",
  "color_temp_kelvin",
  "min_color_temp_kelvin",
  "max_color_temp_kelvin",
  "current_temperature",
  "temperature",
  "target_temp_high",
  "target_temp_low",
  "min_temp",
  "max_temp",
  "current_humidity",
  "humidity",
  "min_humidity",
  "max_humidity",
  "pressure",
  "wind_speed",
  "wind_bearing",
  "percentage",
  "percentage_step",
  "current_position",
  "current_tilt_position",
  "volume_level",
  "media_position",
  "media_duration",
  "battery_level",
  "fan_speed",
  "min",
  "max",
  "step",
  "latitude",
  "longitude",
  "gps_accuracy",
];

/**
 * Aktiver Zustand je nicht-numerischer Domain: im NaN-Fall bleibt der State gültig
 * und nur die numerischen Attribute sind NaN, damit die Wertanzeige der Card greift.
 */
const ACTIVE_STATE: Record<string, string> = {
  light: "on",
  switch: "on",
  input_boolean: "on",
  fan: "on",
  humidifier: "on",
  climate: "heat",
  cover: "open",
  media_player: "playing",
  vacuum: "cleaning",
  alarm_control_panel: "armed_home",
  lock: "locked",
  timer: "active",
  person: "home",
  device_tracker: "home",
  binary_sensor: "on",
  automation: "on",
  update: "on",
  weather: "sunny",
  calendar: "on",
  camera: "idle",
  select: "a",
  input_select: "a",
  group: "on",
};

interface Fixture {
  /** Entity der Card (card.entity); leer bei Cards ohne Haupt-Entity. */
  entity: string;
  config?: Record<string, unknown>;
  /** Zusätzliche Entities, die über die Config referenziert werden. */
  extra?: string[];
  size?: string;
}

const AREA_CONFIG = {
  area_id: "demo_area",
  temperature_entity: "sensor.demo_temperature",
  light_entity: "light.demo",
  media_player_entity: "media_player.demo",
  special_entity: "binary_sensor.demo",
  camera_entity: "camera.demo",
};

const FIXTURES: Record<string, Fixture> = {
  sensor: { entity: "sensor.demo" },
  binary_sensor: { entity: "binary_sensor.demo" },
  weather: {
    entity: "weather.demo",
    config: {
      tempEntity: "sensor.demo_temperature",
      humidityEntity: "sensor.demo_humidity",
      pressureEntity: "sensor.demo_pressure",
      windEntity: "sensor.demo_wind",
    },
    extra: ["sensor.demo_temperature", "sensor.demo_humidity", "sensor.demo_pressure", "sensor.demo_wind"],
    size: "2x2",
  },
  person: { entity: "person.demo" },
  calendar: { entity: "calendar.demo", size: "2x1" },
  update: { entity: "update.demo" },
  switch: { entity: "switch.demo" },
  input_boolean: { entity: "input_boolean.demo" },
  button: { entity: "button.demo" },
  automation: { entity: "automation.demo" },
  lock: { entity: "lock.demo" },
  script: { entity: "script.demo" },
  scene: { entity: "scene.demo" },
  light: { entity: "light.demo" },
  cover: { entity: "cover.demo" },
  fan: { entity: "fan.demo" },
  humidifier: { entity: "humidifier.demo" },
  number: { entity: "input_number.demo" },
  select: { entity: "input_select.demo" },
  climate: { entity: "climate.demo" },
  media_player: { entity: "media_player.demo" },
  vacuum: { entity: "vacuum.demo" },
  alarm: { entity: "alarm_control_panel.demo" },
  alarm_control_panel: { entity: "alarm_control_panel.demo" },
  camera: { entity: "camera.demo" },
  timer: { entity: "timer.demo" },
  iframe: { entity: "", config: { url: "about:blank" } },
  markdown: { entity: "", config: { content: "Demo" } },
  group: {
    entity: "group.demo",
    config: {
      items: [
        { id: "g1", type: "sensor", entity: "sensor.demo", size: "1x1", config: {} },
        { id: "g2", type: "light", entity: "light.demo", size: "1x1", config: {} },
      ],
    },
    extra: ["sensor.demo", "light.demo"],
  },
  hacs: { entity: "", config: {} },
  radar: { entity: "", config: {} },
  trash: { entity: "sensor.demo_trash" },
  area: { entity: "", config: AREA_CONFIG, extra: Object.values(AREA_CONFIG).filter((v) => v.includes(".")) },
  area_small: { entity: "", config: AREA_CONFIG, extra: Object.values(AREA_CONFIG).filter((v) => v.includes(".")) },
  area_v2: { entity: "", config: AREA_CONFIG, extra: Object.values(AREA_CONFIG).filter((v) => v.includes(".")) },
  vehicle: { entity: "device_tracker.demo", config: { vehicleName: "Demo" } },
  sonos_group: { entity: "media_player.demo" },
  // Ohne Entity-Overrides: mit Overrides läuft die Card in eine Fetch-Endlosschleife,
  // siehe it.todo unten. Die Werte kommen hier aus der gemockten /api/insights-Antwort.
  home_ops_briefing: { entity: "", config: {}, size: "2x2" },
};

/**
 * Bekannte Bugs: "type:variant" → Kurzbeschreibung. Diese Fälle laufen als
 * it.todo und sind im PR als Bug gemeldet. Nach dem Fix den Eintrag löschen.
 */
const KNOWN_FAILURES: Record<string, string> = {
  "sensor:nan": "SensorCard zeigt den State \"NaN\" ungefiltert an statt eines Platzhalters",
  "weather:unavailable": "WeatherCard: parseFloat auf Sensor-State ergibt NaN, Anzeige \"NaN°\" und \"NaN%\"",
  "weather:unknown": "WeatherCard: parseFloat auf Sensor-State ergibt NaN, Anzeige \"NaN°\" und \"NaN%\"",
  "weather:nan": "WeatherCard: NaN aus Sensor-State bzw. Attributen wird als \"NaN°\" und \"NaN%\" angezeigt",
  "cover:nan": "CoverCard zeigt current_position NaN als \"NaN%\"",
  "fan:nan": "FanCard zeigt percentage NaN als \"NaN%\"",
  "humidifier:nan": "HumidifierCard zeigt humidity NaN als \"NaN%\"",
  "number:nan": "NumberCard zeigt den State \"NaN\" ungefiltert an",
  "group:nan": "Folgefehler: GroupCard enthält eine SensorCard (siehe sensor:nan)",
  "trash:nan": "TrashCard zeigt den State \"NaN\" ungefiltert an",
};

function makeEntity(entityId: string, variant: Variant): EntityState {
  const domain = entityId.split(".")[0];
  const numericAttrs: Record<string, unknown> = {};
  if (variant === "nan") {
    for (const key of NUMERIC_ATTRIBUTE_KEYS) numericAttrs[key] = NaN;
  }
  let state: string;
  switch (variant) {
    case "unavailable":
      state = "unavailable";
      break;
    case "unknown":
      state = "unknown";
      break;
    case "nan":
      state = NUMERIC_STATE_DOMAINS.has(domain) ? "NaN" : (ACTIVE_STATE[domain] ?? "NaN");
      break;
  }
  return {
    entity_id: entityId,
    state,
    attributes: {
      friendly_name: `Demo ${domain}`,
      ...(variant === "unavailable" ? {} : numericAttrs),
      ...(variant !== "unavailable" && (domain === "select" || domain === "input_select")
        ? { options: ["a", "b"] }
        : {}),
    },
    last_changed: "2026-01-01T00:00:00Z",
    last_updated: "2026-01-01T00:00:00Z",
  };
}

function seed(fixture: Fixture, variant: Variant) {
  const ids = new Set([fixture.entity, ...(fixture.extra ?? [])].filter(Boolean));
  const entities = new Map<string, EntityState>();
  for (const id of ids) entities.set(id, makeEntity(id, variant));
  useEntityStore.setState({
    entities,
    areas: new Map([["demo_area", { area_id: "demo_area", name: "Demo Area", picture: null, floor_id: null }]]),
  });
}

/** Sichtbarer Text plus Attribute, die als Text erscheinen (title, aria-label, alt, placeholder). */
function visibleText(container: HTMLElement): string {
  const parts = [container.textContent ?? ""];
  container.querySelectorAll("[title],[aria-label],[alt],[placeholder]").forEach((el) => {
    for (const attr of ["title", "aria-label", "alt", "placeholder"]) {
      const v = el.getAttribute(attr);
      if (v) parts.push(v);
    }
  });
  return parts.join(" \n ");
}

function fakeResponse(body: unknown) {
  return Promise.resolve({
    ok: true,
    status: 200,
    statusText: "OK",
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as unknown as Response);
}

let currentVariant: Variant = "unavailable";

/**
 * Insights-Antwort des Backends passend zum Testfall (für home_ops_briefing).
 * JSON kennt kein NaN, deshalb ist der NaN-Fall hier der Grenzfall, den das
 * Backend-Schema zulässt: "KPI verfügbar, aber value null" (KPI.value: float | None).
 * Trendpunkte haben laut Schema immer einen float-Wert, daher 7 × 0.0.
 */
function insightsResponse(variant: Variant) {
  const isNan = variant === "nan";
  const kpi = (unit: string) => ({
    value: null,
    unit,
    available: isNan,
    entity_id: isNan ? "sensor.demo" : null,
    trend_7d: [0, 0, 0, 0, 0, 0, 0],
    yoy_7d: null,
    anomaly_flag: false,
    ...(isNan ? {} : { reason: variant === "unknown" ? "error" : "no_data" }),
  });
  return {
    generated_at: "2026-01-01T00:00:00Z",
    cache_age_seconds: 0,
    kpis: {
      energy_cost_today: kpi("EUR"),
      occupancy_hours_today: kpi("h"),
      device_uptime_pct: kpi("%"),
      anomaly_count: kpi(""),
    },
    anomalies: [],
    trends: {
      energy_daily_7d: Array.from({ length: 7 }, (_, i) => ({
        date: `2026-01-0${i + 1}`,
        value: 0,
        yoy_value: null,
      })),
    },
    missing_kpis: isNan ? [] : ["energy_cost_today", "occupancy_hours_today", "device_uptime_pct", "anomaly_count"],
  };
}

beforeAll(async () => {
  // Lazy-Chunk der HomeOpsBriefing-Card vorab laden, damit Suspense sofort auflöst.
  await import("../HomeOpsBriefing");
  // Keine echten Requests: Insights bekommt eine zum Testfall passende Antwort,
  // alles andere (Kalender, Geo, Verlauf) eine leere Liste.
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/insights")) return fakeResponse(insightsResponse(currentVariant));
      return fakeResponse([]);
    }),
  );
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Card-Smoke-Tests", () => {
  it("hat für jede registrierte Card ein Fixture", () => {
    const missing = getRegisteredTypes().filter((t) => !(t in FIXTURES));
    expect(missing).toEqual([]);
  });

  it.todo(
    "home_ops_briefing: BUG – mit Entity-Overrides (energyEntity, occupancyEntity, uptimeEntities) " +
      "erzeugt extractOverrides() bei jedem Render ein neues Objekt, load() und der useEffect laufen " +
      "neu an, /api/insights wird in einer Endlosschleife abgefragt",
  );

  for (const type of getRegisteredTypes()) {
    const fixture = FIXTURES[type];
    if (!fixture) continue;

    describe(type, () => {
      for (const variant of VARIANTS) {
        const key = `${type}:${variant}`;
        if (KNOWN_FAILURES[key]) {
          it.todo(`${variant}: BUG – ${KNOWN_FAILURES[key]}`);
          continue;
        }

        it(`${variant}: rendert ohne Absturz und ohne NaN/undefined`, async () => {
          currentVariant = variant;
          seed(fixture, variant);
          const Comp = getCardComponent(type)!;
          const card: CardItem = {
            id: `smoke-${type}`,
            type,
            entity: fixture.entity,
            size: fixture.size ?? "1x1",
            config: fixture.config ?? {},
          };

          let container!: HTMLElement;
          await act(async () => {
            ({ container } = render(
              <CardErrorBoundary cardType={type}>
                <Comp card={card} callService={vi.fn()} onCardAction={vi.fn()} />
              </CardErrorBoundary>,
            ));
          });
          // Asynchrone Effekte (fetch, lazy imports) abwarten.
          await waitFor(() => expect(container.textContent).not.toMatch(/wird geladen/));
          await act(async () => {
            await new Promise((r) => setTimeout(r, 20));
          });

          const text = visibleText(container);
          expect(text, "CardErrorBoundary hat einen Absturz abgefangen").not.toContain(`Error: ${type}`);
          // Ohne Wortgrenze: textContent klebt benachbarte Elemente zusammen ("Demo sensorNaN").
          expect(text).not.toContain("NaN");
          expect(text).not.toContain("undefined");
        });
      }
    });
  }
});
