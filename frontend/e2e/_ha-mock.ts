/**
 * Shared HA/backend mock for the resilience + config-override E2E specs.
 *
 * Everything the browser talks to is intercepted: REST calls via
 * `page.route()`, the `/ws` proxy via `page.routeWebSocket()`. No backend,
 * no Home Assistant. All entity ids are neutral demo names.
 *
 * `/api/insights` mirrors the backend contract in
 * `backend/app/api/insights_routes.py`:
 *   - HA up                      -> 200, fresh payload (cache_age_seconds small)
 *   - HA down, cached payload    -> 200, same payload, cache_age_seconds large
 *   - HA down, nothing cached    -> 503 "HA unavailable and no cached data"
 */
import type { Page, WebSocketRoute } from "@playwright/test";

export const DEFAULT_ENERGY_ENTITY = "sensor.demo_energy_cost";
export const OVERRIDE_ENERGY_ENTITY = "sensor.demo_energy_cost_alt";

/** Energy value served per entity, so the UI shows which entity was used. */
const ENERGY_VALUES: Record<string, number> = {
  [DEFAULT_ENERGY_ENTITY]: 2.73,
  [OVERRIDE_ENERGY_ENTITY]: 4.56,
};

export function insightsFixture(energyEntity: string, cacheAgeSeconds: number) {
  const energy = ENERGY_VALUES[energyEntity] ?? 1.11;
  return {
    generated_at: "2026-01-05T12:00:00+00:00",
    cache_age_seconds: cacheAgeSeconds,
    kpis: {
      energy_cost_today: {
        value: energy,
        unit: "€",
        available: true,
        entity_id: energyEntity,
        trend_7d: [2.1, 2.4, 2.3, 2.5, 2.6, 2.7, energy],
        yoy_7d: null,
        anomaly_flag: false,
      },
      occupancy_hours_today: {
        value: 8.5,
        unit: "h",
        available: true,
        entity_id: "binary_sensor.demo_presence",
        trend_7d: [7, 8, 7.5, 9, 8, 8.5, 8.5],
        yoy_7d: null,
        anomaly_flag: false,
      },
      device_uptime_pct: {
        value: 99.7,
        unit: "%",
        available: true,
        entity_id: null,
        trend_7d: [99.5, 99.8, 100, 99.7, 99.9, 99.8, 99.7],
        yoy_7d: null,
        anomaly_flag: false,
      },
      anomaly_count: {
        value: 0,
        unit: "",
        available: true,
        entity_id: null,
        trend_7d: [0, 0, 0, 1, 0, 0, 0],
        yoy_7d: null,
        anomaly_flag: false,
      },
    },
    anomalies: [],
    trends: {
      energy_daily_7d: Array.from({ length: 7 }, (_, i) => ({
        date: `2026-01-0${i + 1}`,
        value: 2 + i * 0.15,
        yoy_value: null,
      })),
    },
    missing_kpis: [],
  };
}

export function dashboardFixture(cardConfig: Record<string, unknown> = {}) {
  return {
    version: 1,
    theme: "light",
    accent_color: "#0854a0",
    auto_theme: false,
    sidebar_visible: false,
    default_view: "home",
    views: [
      {
        id: "home",
        name: "Home",
        icon: "home",
        type: "grid" as const,
        area: "",
        header: { show_badges: false, badges: [] },
        layout: {},
        sections: [
          {
            id: "main",
            title: "Main",
            icon: "list",
            items: [
              {
                id: "hob-1",
                type: "home_ops_briefing",
                entity: "",
                size: "2x2",
                config: cardConfig,
                gridCol: 0,
                gridRow: 0,
                colSpan: 2,
                rowSpan: 2,
              },
            ],
            subsections: [],
          },
        ],
      },
    ],
  };
}

const CONFIG_FIXTURE = {
  version: 1,
  connection: { hass_url: "http://ha.invalid:8123", token_stored: true },
  locale: "de",
  custom_js_enabled: false,
  hacs_cards: [],
  sidebar: {
    width: 280,
    visible: false,
    show_clock: false,
    show_weather: false,
    weather_entity: "",
  },
};

const DEMO_STATES = [
  {
    entity_id: DEFAULT_ENERGY_ENTITY,
    state: "2.73",
    attributes: { friendly_name: "Demo Energiekosten", unit_of_measurement: "€" },
    last_changed: "2026-01-05T12:00:00+00:00",
    last_updated: "2026-01-05T12:00:00+00:00",
  },
];

export interface HaMockOptions {
  /** Card config of the seeded briefing card (e.g. entity overrides). */
  cardConfig?: Record<string, unknown>;
  /** Whether HA is reachable when the page loads. Default: true. */
  haUp?: boolean;
}

/**
 * Installs all routes on `page` and returns a handle to flip HA up/down and
 * to inspect what the frontend requested.
 */
export async function installHaMock(page: Page, opts: HaMockOptions = {}) {
  const state = {
    haUp: opts.haUp ?? true,
    /** Payloads the "backend" has cached, per energy entity. */
    cache: new Map<string, ReturnType<typeof insightsFixture>>(),
    insightsUrls: [] as string[],
    dashboardPuts: [] as unknown[],
    sockets: new Set<WebSocketRoute>(),
    wsConnects: 0,
  };

  const json = (body: unknown) => ({
    contentType: "application/json",
    body: JSON.stringify(body),
  });

  await page.route("**/api/auth/status", (route) =>
    route.fulfill(json({ configured: true, mode: "standalone" })),
  );
  await page.route("**/api/config", (route) => route.fulfill(json(CONFIG_FIXTURE)));
  await page.route("**/api/dashboard", (route) => {
    if (route.request().method() === "PUT") {
      state.dashboardPuts.push(route.request().postDataJSON());
      return route.fulfill(json({ ok: true }));
    }
    return route.fulfill(json(dashboardFixture(opts.cardConfig)));
  });
  await page.route("**/api/health", (route) =>
    route.fulfill(json({ status: "ok", version: "0.0.0-e2e", mode: "standalone", releases_url: "" })),
  );
  await page.route("**/api/panel/info", (route) =>
    route.fulfill(json({ is_addon: false, message: "" })),
  );
  await page.route("**/api/discovery", (route) =>
    route.fulfill(json({ entity_area_map: {}, areas: [] })),
  );
  await page.route("**/api/insights*", (route) => {
    const url = new URL(route.request().url());
    state.insightsUrls.push(url.pathname + url.search);
    const energy = url.searchParams.get("energy_entity") ?? DEFAULT_ENERGY_ENTITY;
    if (state.haUp) {
      const payload = insightsFixture(energy, 5);
      state.cache.set(energy, payload);
      return route.fulfill(json(payload));
    }
    const cached = state.cache.get(energy);
    if (cached) {
      return route.fulfill(json({ ...cached, cache_age_seconds: 600 }));
    }
    return route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ detail: "HA unavailable and no cached data" }),
    });
  });

  await page.routeWebSocket(/\/ws$/, (ws) => {
    state.wsConnects += 1;
    if (!state.haUp) {
      // Backend can't reach HA -> drop the browser connection right away.
      ws.close({ code: 1011, reason: "HA unavailable" });
      return;
    }
    state.sockets.add(ws);
    ws.onClose(() => state.sockets.delete(ws));
    ws.onMessage((message) => {
      let msg: { type?: string };
      try {
        msg = JSON.parse(String(message));
      } catch {
        return;
      }
      if (msg.type === "get_states") {
        ws.send(JSON.stringify({ type: "states_result", result: DEMO_STATES }));
      }
    });
  });

  return {
    state,
    /** HA goes away: open sockets are closed, insights falls back to cache/503. */
    async haDown() {
      state.haUp = false;
      for (const ws of state.sockets) await ws.close({ code: 1011, reason: "HA unavailable" });
      state.sockets.clear();
    },
    haUpAgain() {
      state.haUp = true;
    },
  };
}

/** Loads the app and opens the seeded "Home" view from the launchpad. */
export async function openHomeView(page: Page) {
  await page.goto("/");
  await page.getByRole("main").getByRole("button", { name: "Home", exact: true }).first().click();
}
