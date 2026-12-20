/**
 * Client-side port of `backend/app/services/insights.py`.
 *
 * The Lovelace card has no das-home server behind it, so KPI discovery,
 * aggregation and anomaly detection run in the browser on data fetched via
 * the `hass` object. The functions mirror the Python helpers one-to-one so
 * both lanes produce the same `InsightsResponse` shape.
 *
 * Deliberate difference: statistic rows that carry `change` (HA >= 2023.x,
 * requested via `types: ["change", ...]`) use that value directly. The Python
 * helper derives the delta from consecutive `sum` rows, which counts the full
 * cumulative total on the first row of a window.
 *
 * Day buckets are UTC dates, same as the backend.
 */
import type {
  InsightsAnomaly,
  InsightsKPI,
  InsightsResponse,
} from "@/services/api";

export interface HassEntityLike {
  entity_id: string;
  state?: string;
  attributes?: Record<string, unknown>;
}

export interface StatRow {
  start?: string | number | null;
  change?: number | null;
  sum?: number | null;
  state?: number | null;
  mean?: number | null;
}

export type StatsByEntity = Record<string, StatRow[]>;

export interface KpiOverrides {
  energy?: string | null;
  occupancy?: string | null;
  uptime_entities?: string[] | null;
}

export interface EntityMap {
  energy: string | null;
  occupancy: string | null;
  uptime_entities: string[];
}

export type KpiName = keyof InsightsResponse["kpis"];

const ENERGY_DEVICE_CLASSES = new Set(["energy", "monetary"]);
const OCCUPANCY_DEVICE_CLASSES = new Set(["occupancy", "motion", "presence"]);
const ANOMALY_ENERGY_CLASSES = new Set(["energy", "power"]);
const ANOMALY_BINARY_CLASSES = new Set(["occupancy", "motion", "door", "window"]);
const UPTIME_DOMAINS = new Set(["switch", "input_boolean", "light"]);

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS_EN = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

function attr(state: HassEntityLike, key: string): unknown {
  return state.attributes ? state.attributes[key] : undefined;
}

function domainOf(entityId: string): string {
  return entityId.split(".")[0];
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** ISO date (YYYY-MM-DD) of a Date in UTC. */
export function utcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

// ---------- Entity discovery ----------

export function discoverKpiEntities(
  states: HassEntityLike[],
  overrides: KpiOverrides = {},
): EntityMap {
  const result: EntityMap = { energy: null, occupancy: null, uptime_entities: [] };

  if (overrides.energy) result.energy = overrides.energy;
  if (overrides.occupancy) result.occupancy = overrides.occupancy;
  if (overrides.uptime_entities && overrides.uptime_entities.length > 0) {
    result.uptime_entities = [...overrides.uptime_entities];
  }

  let needEnergy = result.energy === null;
  let needOccupancy = result.occupancy === null;
  const needUptime = result.uptime_entities.length === 0;
  const uptimeCandidates: string[] = [];

  for (const state of states) {
    const entityId = state.entity_id;
    if (!entityId) continue;
    const deviceClass = attr(state, "device_class");
    const unit = attr(state, "unit_of_measurement");

    if (
      needEnergy &&
      ((typeof deviceClass === "string" && ENERGY_DEVICE_CLASSES.has(deviceClass)) ||
        (typeof unit === "string" && unit.toLowerCase().includes("kwh")))
    ) {
      result.energy = entityId;
      needEnergy = false;
    }

    if (
      needOccupancy &&
      entityId.startsWith("binary_sensor.") &&
      typeof deviceClass === "string" &&
      OCCUPANCY_DEVICE_CLASSES.has(deviceClass)
    ) {
      result.occupancy = entityId;
      needOccupancy = false;
    }

    if (needUptime && UPTIME_DOMAINS.has(domainOf(entityId))) {
      uptimeCandidates.push(entityId);
    }
  }

  if (needUptime && uptimeCandidates.length > 0) {
    result.uptime_entities = [...uptimeCandidates].sort().slice(0, 10);
  }
  return result;
}

// ---------- Aggregation ----------

function rowDate(start: StatRow["start"]): string | null {
  if (start === null || start === undefined || start === "") return null;
  const dt = typeof start === "number" ? new Date(start) : new Date(String(start));
  if (Number.isNaN(dt.getTime())) return null;
  return utcDate(dt);
}

/** Collapse statistic rows to sorted `[date, value]` pairs (UTC days). */
export function dailyValues(rows: StatRow[]): Array<[string, number]> {
  const perDay = new Map<string, number>();
  let prevSum: number | null = null;
  for (const row of rows) {
    const date = rowDate(row.start);
    if (!date) continue;
    let add: number | null = null;
    if (isFiniteNumber(row.change)) {
      add = Math.max(row.change, 0);
      if (isFiniteNumber(row.sum)) prevSum = row.sum;
    } else if (isFiniteNumber(row.sum)) {
      const delta = prevSum !== null ? row.sum - prevSum : row.sum;
      add = Math.max(delta, 0);
      prevSum = row.sum;
    } else if (isFiniteNumber(row.state)) {
      add = row.state;
    } else if (isFiniteNumber(row.mean)) {
      add = row.mean;
    }
    if (add === null) continue;
    perDay.set(date, (perDay.get(date) ?? 0) + add);
  }
  return [...perDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

/** Last 7 UTC dates ending at `reference`, missing days filled with 0. */
export function fillSevenDays(
  pairs: Array<[string, number]>,
  reference: Date,
): { dates: string[]; values: number[] } {
  const lookup = new Map(pairs);
  const dates: string[] = [];
  const values: number[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = utcDate(new Date(reference.getTime() - i * DAY_MS));
    dates.push(d);
    values.push(lookup.get(d) ?? 0);
  }
  return { dates, values };
}

export function emptyKpi(unit: string, reason: InsightsKPI["reason"]): InsightsKPI {
  return {
    value: null,
    unit,
    available: false,
    entity_id: null,
    trend_7d: [0, 0, 0, 0, 0, 0, 0],
    yoy_7d: null,
    anomaly_flag: false,
    reason,
  };
}

/** Same instant one year earlier (Feb 29 falls back to Feb 28). */
export function oneYearEarlier(d: Date): Date {
  const out = new Date(d.getTime());
  out.setUTCFullYear(d.getUTCFullYear() - 1);
  if (out.getUTCMonth() !== d.getUTCMonth()) out.setUTCDate(0);
  return out;
}

function buildKpi(args: {
  entityId: string | null;
  unit: string;
  todayRows: StatRow[];
  trendRows: StatRow[];
  yoyRows: StatRow[];
  now: Date;
}): InsightsKPI {
  const { entityId, unit, todayRows, trendRows, yoyRows, now } = args;
  if (!entityId) return emptyKpi(unit, "no_entity_found");

  const trendPairs = dailyValues(trendRows);
  const { values: trendValues } = fillSevenDays(trendPairs, now);
  const todayPairs = dailyValues(todayRows);
  const todayValue = todayPairs.length > 0 ? todayPairs[todayPairs.length - 1][1] : null;

  if (todayValue === null && trendPairs.length === 0) {
    return {
      value: null,
      unit,
      available: false,
      entity_id: entityId,
      trend_7d: trendValues,
      yoy_7d: null,
      anomaly_flag: false,
      reason: "no_data",
    };
  }

  let yoyValues: number[] | null = null;
  if (yoyRows.length > 0) {
    yoyValues = fillSevenDays(dailyValues(yoyRows), oneYearEarlier(now)).values;
  }

  return {
    value: todayValue !== null ? round(todayValue, 3) : 0,
    unit,
    available: true,
    entity_id: entityId,
    trend_7d: trendValues.map((v) => round(v, 3)),
    yoy_7d: yoyValues ? yoyValues.map((v) => round(v, 3)) : null,
    anomaly_flag: false,
  };
}

export function computeKpiAggregates(
  entityMap: EntityMap,
  statsToday: StatsByEntity,
  statsTrend: StatsByEntity,
  statsYoy: StatsByEntity = {},
  now: Date = new Date(),
): InsightsResponse["kpis"] {
  const rows = (stats: StatsByEntity, id: string | null) => (id ? stats[id] ?? [] : []);

  const energy = buildKpi({
    entityId: entityMap.energy,
    unit: "EUR",
    todayRows: rows(statsToday, entityMap.energy),
    trendRows: rows(statsTrend, entityMap.energy),
    yoyRows: rows(statsYoy, entityMap.energy),
    now,
  });
  const occupancy = buildKpi({
    entityId: entityMap.occupancy,
    unit: "h",
    todayRows: rows(statsToday, entityMap.occupancy),
    trendRows: rows(statsTrend, entityMap.occupancy),
    yoyRows: rows(statsYoy, entityMap.occupancy),
    now,
  });

  let uptime: InsightsKPI;
  if (entityMap.uptime_entities.length === 0) {
    uptime = emptyKpi("%", "no_entity_found");
  } else {
    const reporting = entityMap.uptime_entities.filter(
      (e) => (statsToday[e] ?? []).length > 0,
    ).length;
    const pct = (reporting / entityMap.uptime_entities.length) * 100;
    uptime = {
      value: round(pct, 1),
      unit: "%",
      available: true,
      entity_id: null,
      trend_7d: Array(7).fill(pct),
      yoy_7d: null,
      anomaly_flag: false,
    };
  }

  return {
    energy_cost_today: energy,
    occupancy_hours_today: occupancy,
    device_uptime_pct: uptime,
    anomaly_count: {
      value: 0,
      unit: "count",
      available: true,
      entity_id: null,
      trend_7d: [0, 0, 0, 0, 0, 0, 0],
      yoy_7d: null,
      anomaly_flag: false,
    },
  };
}

// ---------- Anomalies ----------

export function severityForDeviation(deviation: number): InsightsAnomaly["severity"] {
  if (deviation >= 1.5) return "high";
  if (deviation >= 1.0) return "medium";
  return "low";
}

export function filterMonitoredEntities(states: HassEntityLike[]): HassEntityLike[] {
  return states.filter((s) => {
    if (!s.entity_id) return false;
    const domain = domainOf(s.entity_id);
    if (domain === "climate") return true;
    const dc = attr(s, "device_class");
    if (typeof dc !== "string") return false;
    if (domain === "binary_sensor" && ANOMALY_BINARY_CLASSES.has(dc)) return true;
    return ANOMALY_ENERGY_CLASSES.has(dc);
  });
}

export function detectAnomalies(
  monitored: HassEntityLike[],
  historical: StatsByEntity,
  now: Date = new Date(),
  deviationThreshold = 0.5,
  minSamples = 4,
): InsightsAnomaly[] {
  const anomalies: InsightsAnomaly[] = [];
  const today = utcDate(now);
  const todayWeekday = now.getUTCDay();

  for (const ent of monitored) {
    const entityId = ent.entity_id;
    if (!entityId) continue;
    const rows = historical[entityId] ?? [];
    if (rows.length === 0) continue;

    const perDay = dailyValues(rows);
    const todayValue = perDay.find(([d]) => d === today)?.[1] ?? 0;

    let samples = perDay
      .filter(([d]) => d !== today && new Date(`${d}T00:00:00Z`).getUTCDay() === todayWeekday)
      .map(([, v]) => v);
    samples = samples.slice(-minSamples * 2);
    if (samples.length < minSamples) continue;

    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    if (mean === 0) continue;

    const deviation = Math.abs(todayValue - mean) / mean;
    if (deviation <= deviationThreshold) continue;

    const rawName = attr(ent, "friendly_name");
    const friendlyName = typeof rawName === "string" && rawName ? rawName : entityId;
    const weekday = WEEKDAYS_EN[todayWeekday];
    const pct = Math.round(deviation * 100);
    const description =
      todayValue > mean
        ? `${friendlyName} ran ${todayValue.toFixed(1)} vs typical ${mean.toFixed(1)} on ${weekday} (${pct}% higher)`
        : `${friendlyName} at ${todayValue.toFixed(1)} vs typical ${mean.toFixed(1)} on ${weekday} (${pct}% lower)`;

    anomalies.push({
      entity_id: entityId,
      friendly_name: friendlyName,
      description,
      severity: severityForDeviation(deviation),
      detected_at: now.toISOString(),
    });
  }
  return anomalies;
}
