import { useState, useEffect } from "react";
import { apiUrl } from "@/utils/basePath";

export interface HistoryPoint {
  t: number; // unix seconds
  v: number;
}

export interface StatePoint {
  t: number; // unix seconds
  s: string;
}

export interface EntityHistory {
  /** Numeric samples (non-numeric/NaN states dropped). */
  points: HistoryPoint[];
  /** Every raw state change incl. "unavailable"/"unknown", oldest first. */
  states: StatePoint[];
  loading: boolean;
  /** True when the fetch failed (HA down, 5xx, network). */
  error: boolean;
}

interface CacheEntry {
  at: number;
  points: HistoryPoint[];
  states: StatePoint[];
}

const cache = new Map<string, CacheEntry>();
const TTL_MS = 5 * 60 * 1000;

/** Test helper: forget all cached history. */
export function clearHistoryCache() {
  cache.clear();
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Defensive parse: drop anything that is not a finite {t, v} / {t, s}. */
function sanitize(data: unknown): Pick<CacheEntry, "points" | "states"> {
  const d = (data ?? {}) as { points?: unknown; states?: unknown };
  const points = Array.isArray(d.points)
    ? (d.points as Array<Record<string, unknown>>)
        .filter((p) => p && isFiniteNumber(p.t) && isFiniteNumber(p.v))
        .map((p) => ({ t: p.t as number, v: p.v as number }))
    : [];
  const states = Array.isArray(d.states)
    ? (d.states as Array<Record<string, unknown>>)
        .filter((p) => p && isFiniteNumber(p.t) && typeof p.s === "string")
        .map((p) => ({ t: p.t as number, s: p.s as string }))
    : [];
  return { points, states };
}

const EMPTY: EntityHistory = { points: [], states: [], loading: false, error: false };

/**
 * Fetch up to `hours` of history for one entity (numeric points + raw state
 * changes). Cached per entity+hours for 5 minutes so cards and the detail
 * popup share data. `entityId` undefined → no fetch, empty result.
 */
export function useEntityHistory(entityId: string | undefined, hours = 24): EntityHistory {
  const key = entityId ? `${entityId}:${hours}` : "";
  const [state, setState] = useState<EntityHistory>(() => {
    const c = cache.get(key);
    return c ? { points: c.points, states: c.states, loading: false, error: false } : EMPTY;
  });

  useEffect(() => {
    if (!entityId) {
      setState(EMPTY);
      return;
    }
    const k = `${entityId}:${hours}`;
    const cached = cache.get(k);
    if (cached && Date.now() - cached.at < TTL_MS) {
      setState({ points: cached.points, states: cached.states, loading: false, error: false });
      return;
    }
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: false }));
    fetch(apiUrl(`/api/history?entity_id=${encodeURIComponent(entityId)}&hours=${hours}`))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`history ${r.status}`))))
      .then((data) => {
        if (cancelled) return;
        const parsed = sanitize(data);
        cache.set(k, { at: Date.now(), ...parsed });
        setState({ ...parsed, loading: false, error: false });
      })
      .catch((err) => {
        if (cancelled) return;
        console.debug("[useEntityHistory]", entityId, err);
        setState({ points: [], states: [], loading: false, error: true });
      });
    return () => {
      cancelled = true;
    };
  }, [entityId, hours]);

  return state;
}

/**
 * Numeric history for card sparklines. History is decorative here: failures
 * degrade silently to "no sparkline".
 */
export function useSensorHistory(entityId: string | undefined, hours = 24): HistoryPoint[] {
  return useEntityHistory(entityId, hours).points;
}
