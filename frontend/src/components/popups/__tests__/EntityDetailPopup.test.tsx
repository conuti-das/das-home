/**
 * Unified detail popup: history from /api/history (fetch mocked, no real HA),
 * numeric chart vs. state timeline, domain controls, and robustness against
 * unavailable / unknown / NaN states.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEntityStore } from "@/stores/entityStore";
import { clearHistoryCache } from "@/hooks/useSensorHistory";
import type { EntityState } from "@/types";
import { EntityDetailPopup } from "../EntityDetailPopup";
import { getPopupComponent } from "../index";

const NOW = Math.floor(Date.now() / 1000);

function ent(entity_id: string, state: string, attributes: Record<string, unknown> = {}): EntityState {
  const ts = new Date((NOW - 2 * 3600) * 1000).toISOString();
  return { entity_id, state, attributes, last_changed: ts, last_updated: ts };
}

function seed(...entities: EntityState[]) {
  useEntityStore.setState({ entities: new Map(entities.map((e) => [e.entity_id, e])) });
}

type HistoryBody = { points?: Array<{ t: number; v: number }>; states?: Array<{ t: number; s: string }> };

function mockHistory(body: HistoryBody | ((url: string) => HistoryBody), status = 200) {
  const fn = vi.fn((url: RequestInfo | URL) => {
    const b = typeof body === "function" ? body(String(url)) : body;
    return Promise.resolve(
      new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } }),
    );
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function renderPopup(entityId: string | undefined, callService = vi.fn()) {
  return render(
    <EntityDetailPopup
      onClose={vi.fn()}
      callService={callService}
      props={entityId === undefined ? {} : { entityId }}
    />,
  );
}

function visibleText(): string {
  return document.body.textContent ?? "";
}

beforeEach(() => {
  clearHistoryCache();
  useEntityStore.setState({ entities: new Map() });
  vi.spyOn(console, "debug").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("EntityDetailPopup", () => {
  it("is registered for entity-detail and replaces the old light/climate popups", () => {
    expect(getPopupComponent("entity-detail")).toBe(EntityDetailPopup);
    expect(getPopupComponent("light-detail")).toBe(EntityDetailPopup);
    expect(getPopupComponent("climate-detail")).toBe(EntityDetailPopup);
  });

  it("numeric sensor: value, unit and a line chart with min/avg/max", async () => {
    seed(ent("sensor.demo_temp", "21.5", { friendly_name: "Demo Temperatur", unit_of_measurement: "°C" }));
    mockHistory({
      points: [
        { t: NOW - 3 * 3600, v: 19 },
        { t: NOW - 2 * 3600, v: 21 },
        { t: NOW - 3600, v: 23 },
      ],
      states: [],
    });
    renderPopup("sensor.demo_temp");
    expect(screen.getByText("Demo Temperatur")).toBeInTheDocument();
    expect(screen.getByTestId("entity-detail-value")).toHaveTextContent("21.5");
    const chart = await screen.findByTestId("history-chart-numeric");
    expect(chart).toHaveTextContent("19 °C");
    expect(chart).toHaveTextContent("21 °C");
    expect(chart).toHaveTextContent("23 °C");
    expect(chart.querySelector("path")?.getAttribute("d")).not.toMatch(/NaN/);
  });

  it("binary sensor: state timeline with German labels and durations", async () => {
    seed(ent("binary_sensor.demo_door", "off", { friendly_name: "Demo Tür", device_class: "door" }));
    mockHistory({
      points: [],
      states: [
        { t: NOW - 30 * 3600, s: "off" },
        { t: NOW - 4 * 3600, s: "on" },
        { t: NOW - 3 * 3600, s: "unavailable" },
        { t: NOW - 2 * 3600, s: "off" },
      ],
    });
    renderPopup("binary_sensor.demo_door");
    const tl = await screen.findByTestId("history-chart-timeline");
    expect(tl).toHaveTextContent("An");
    expect(tl).toHaveTextContent("Aus");
    expect(tl).toHaveTextContent("Nicht verfügbar");
    expect(tl.querySelectorAll(".history-timeline__seg")).toHaveLength(4);
    expect(screen.getByTestId("entity-detail-value")).toHaveTextContent("Aus");
  });

  it("switching the range refetches 7 days", async () => {
    seed(ent("sensor.demo_power", "120", { unit_of_measurement: "W" }));
    const fetchMock = mockHistory({ points: [{ t: NOW - 60, v: 1 }, { t: NOW - 30, v: 2 }], states: [] });
    renderPopup("sensor.demo_power");
    await screen.findByTestId("history-chart-numeric");
    fireEvent.click(screen.getByRole("button", { name: "7 Tage" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => String(u).includes("hours=168"))).toBe(true),
    );
    expect(screen.getByRole("button", { name: "7 Tage" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows a hint instead of breaking when HA history is down (503)", async () => {
    seed(ent("sensor.demo_temp", "21", { unit_of_measurement: "°C" }));
    mockHistory({}, 503);
    renderPopup("sensor.demo_temp");
    expect(await screen.findByText("Verlauf nicht verfügbar.")).toBeInTheDocument();
  });

  it("shows 'Keine Daten' for an empty history", async () => {
    seed(ent("sensor.demo_temp", "21"));
    mockHistory({ points: [], states: [] });
    renderPopup("sensor.demo_temp");
    expect(await screen.findByText("Keine Daten im Zeitraum.")).toBeInTheDocument();
  });

  it("light: renders the light controls inside the unified popup", async () => {
    seed(ent("light.demo_lamp", "on", {
      friendly_name: "Demo Lampe",
      brightness: 128,
      supported_color_modes: ["brightness"],
    }));
    mockHistory({ points: [], states: [{ t: NOW - 3600, s: "on" }] });
    const { container } = renderPopup("light.demo_lamp");
    expect(container.querySelector(".light-detail")).toBeTruthy();
    expect(screen.getAllByText("50%").length).toBeGreaterThan(0);
    await screen.findByTestId("history-chart-timeline");
  });

  it("climate: renders the climate controls and calls set_temperature", async () => {
    const callService = vi.fn();
    seed(ent("climate.demo", "heat", {
      friendly_name: "Demo Heizung",
      current_temperature: 20.5,
      temperature: 21,
      hvac_modes: ["off", "heat"],
    }));
    mockHistory({ points: [], states: [] });
    renderPopup("climate.demo", callService);
    expect(screen.getByText("20.5°")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Wärmer erhöhen"));
    expect(callService).toHaveBeenCalledWith(
      "climate", "set_temperature", { temperature: 21.5 }, { entity_id: "climate.demo" },
    );
    await screen.findByText("Keine Daten im Zeitraum.");
  });

  const BROKEN: Array<[string, EntityState]> = [
    ["sensor unavailable", ent("sensor.demo_x", "unavailable", { unit_of_measurement: "°C" })],
    ["sensor unknown", ent("sensor.demo_x", "unknown", { unit_of_measurement: "°C" })],
    ["sensor NaN", ent("sensor.demo_x", "NaN", { unit_of_measurement: "°C", foo: NaN })],
    ["light unavailable", ent("light.demo_x", "unavailable", {})],
    ["light NaN attrs", ent("light.demo_x", "on", {
      brightness: NaN, color_temp_kelvin: NaN, min_color_temp_kelvin: NaN, max_color_temp_kelvin: NaN,
      supported_color_modes: ["color_temp"],
    })],
    ["climate NaN attrs", ent("climate.demo_x", "heat", {
      current_temperature: NaN, current_humidity: NaN, temperature: NaN, min_temp: NaN, max_temp: NaN,
    })],
    ["climate unknown", ent("climate.demo_x", "unknown", {})],
  ];

  it.each(BROKEN)("%s: renders without crash, no NaN/undefined in text", async (_label, entity) => {
    seed(entity);
    mockHistory({
      points: [{ t: NOW - 60, v: NaN as unknown as number }, { t: NOW - 30, v: 3 }],
      states: [{ t: NOW - 60, s: "unavailable" }, { t: NOW - 30, s: "unknown" }],
    });
    renderPopup(entity.entity_id);
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByText("Lade Verlauf …")).toBeNull());
    expect(screen.getByTestId("entity-detail")).toBeInTheDocument();
    expect(visibleText()).not.toMatch(/NaN|undefined/);
    const paths = Array.from(document.querySelectorAll("path")).map((p) => p.getAttribute("d") ?? "");
    for (const d of paths) expect(d).not.toMatch(/NaN/);
  });

  it("missing entity and missing entityId: no crash", () => {
    mockHistory({ points: [], states: [] });
    renderPopup("sensor.does_not_exist");
    expect(screen.getByTestId("entity-detail-value")).toHaveTextContent("Nicht verfügbar");
    cleanup();
    const fetchMock = mockHistory({ points: [], states: [] });
    renderPopup(undefined);
    expect(screen.getByTestId("entity-detail")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(visibleText()).not.toMatch(/NaN|undefined/);
  });
});
