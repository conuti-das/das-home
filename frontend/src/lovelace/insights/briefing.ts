/**
 * Builds the Briefing payload from a Home Assistant `hass` object.
 *
 * Mirrors the data flow of `backend/app/api/insights_routes.py`, but reads
 * states from `hass.states` and statistics via `hass.callWS` instead of the
 * das-home WebSocket proxy. No server, no cache: the card itself throttles.
 */
import type { InsightsResponse, InsightsTrendPoint } from "@/services/api";
import {
  computeKpiAggregates,
  detectAnomalies,
  discoverKpiEntities,
  filterMonitoredEntities,
  oneYearEarlier,
  utcDate,
  type HassEntityLike,
  type KpiOverrides,
  type StatsByEntity,
} from "./logic";

/** The subset of Home Assistant's frontend `hass` object we rely on. */
export interface HassLike {
  states: Record<string, HassEntityLike>;
  callWS<T = unknown>(msg: Record<string, unknown>): Promise<T>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const STAT_TYPES = ["change", "sum", "state", "mean"];

async function fetchStatistics(
  hass: HassLike,
  ids: string[],
  start: Date,
  end: Date,
): Promise<{ stats: StatsByEntity; errored: boolean }> {
  if (ids.length === 0) return { stats: {}, errored: false };
  try {
    const result = await hass.callWS<StatsByEntity>({
      type: "recorder/statistics_during_period",
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      statistic_ids: ids,
      period: "day",
      types: STAT_TYPES,
    });
    const stats: StatsByEntity = {};
    for (const id of ids) stats[id] = (result && result[id]) || [];
    return { stats, errored: false };
  } catch {
    const stats: StatsByEntity = {};
    for (const id of ids) stats[id] = [];
    return { stats, errored: true };
  }
}

export async function buildBriefing(
  hass: HassLike,
  overrides: KpiOverrides = {},
  now: Date = new Date(),
): Promise<InsightsResponse> {
  const states = Object.values(hass.states ?? {});
  const entityMap = discoverKpiEntities(states, overrides);

  const todayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const trendStart = new Date(todayStart.getTime() - 6 * DAY_MS);
  const yoyStart = oneYearEarlier(trendStart);
  const yoyEnd = oneYearEarlier(todayStart);

  const statIds = [
    entityMap.energy,
    entityMap.occupancy,
    ...entityMap.uptime_entities,
  ].filter((e): e is string => Boolean(e));

  const [trend, today, yoy] = await Promise.all([
    fetchStatistics(hass, statIds, trendStart, now),
    fetchStatistics(hass, statIds, todayStart, now),
    fetchStatistics(hass, statIds, yoyStart, yoyEnd),
  ]);

  const kpis = computeKpiAggregates(entityMap, today.stats, trend.stats, yoy.stats, now);

  if (today.errored || trend.errored) {
    for (const kpi of Object.values(kpis)) {
      if (kpi.entity_id && !kpi.available) kpi.reason = "error";
    }
  }

  const monitored = filterMonitoredEntities(states);
  const anomalyStart = new Date(todayStart.getTime() - 35 * DAY_MS);
  const history = await fetchStatistics(
    hass,
    monitored.map((s) => s.entity_id),
    anomalyStart,
    now,
  );
  const anomalies = detectAnomalies(monitored, history.stats, now);

  kpis.anomaly_count.value = anomalies.length;
  const anomalous = new Set(anomalies.map((a) => a.entity_id));
  for (const kpi of Object.values(kpis)) {
    if (kpi.entity_id && anomalous.has(kpi.entity_id)) kpi.anomaly_flag = true;
  }

  const energy = kpis.energy_cost_today;
  const trendPoints: InsightsTrendPoint[] = [];
  for (let i = 0; i < 7; i++) {
    trendPoints.push({
      date: utcDate(new Date(trendStart.getTime() + i * DAY_MS)),
      value: energy.trend_7d[i] ?? 0,
      yoy_value: energy.yoy_7d ? energy.yoy_7d[i] ?? null : null,
    });
  }

  return {
    generated_at: now.toISOString(),
    cache_age_seconds: 0,
    kpis,
    anomalies,
    trends: { energy_daily_7d: trendPoints },
    missing_kpis: Object.entries(kpis)
      .filter(([, k]) => !k.available)
      .map(([name]) => name),
  };
}
