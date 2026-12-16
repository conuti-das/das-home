import type { HistoryPoint, StatePoint } from "@/hooks/useSensorHistory";
import { isUnavailable } from "./formatEntityState";

export interface NumericStats {
  min: number;
  max: number;
  avg: number;
  last: number;
}

/** Keep only finite points, sorted by time. */
export function cleanPoints(points: HistoryPoint[]): HistoryPoint[] {
  return points
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v))
    .sort((a, b) => a.t - b.t);
}

/** Min/max/avg/last over finite points, or undefined when there are none. */
export function numericStats(points: HistoryPoint[]): NumericStats | undefined {
  const pts = cleanPoints(points);
  if (pts.length === 0) return undefined;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const p of pts) {
    if (p.v < min) min = p.v;
    if (p.v > max) max = p.v;
    sum += p.v;
  }
  return { min, max, avg: sum / pts.length, last: pts[pts.length - 1].v };
}

/**
 * SVG path ("M…L…") for a step-less line over [start, end] in a width×height
 * box. Returns "" for fewer than two finite points. A flat series is drawn in
 * the vertical middle instead of dividing by zero.
 */
export function linePath(
  points: HistoryPoint[],
  start: number,
  end: number,
  width: number,
  height: number,
): string {
  const pts = cleanPoints(points);
  if (pts.length < 2 || !(end > start)) return "";
  const stats = numericStats(pts)!;
  const range = stats.max - stats.min;
  const pad = height * 0.08;
  const y = (v: number) =>
    range === 0 ? height / 2 : pad + (height - 2 * pad) * (1 - (v - stats.min) / range);
  const x = (t: number) => ((Math.min(end, Math.max(start, t)) - start) / (end - start)) * width;
  return pts
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`)
    .join(" ");
}

export interface TimelineSegment {
  state: string;
  /** Segment start/end in unix seconds, clipped to the window. */
  from: number;
  to: number;
  /** Share of the window, 0..1. */
  fraction: number;
  unavailable: boolean;
}

/**
 * Turn raw state changes into contiguous segments over [start, end].
 * Consecutive identical states are merged; changes outside the window are
 * clipped. The last known state before `start` carries into the window.
 */
export function buildTimeline(states: StatePoint[], start: number, end: number): TimelineSegment[] {
  if (!(end > start)) return [];
  const sorted = states
    .filter((s) => Number.isFinite(s.t) && typeof s.s === "string")
    .sort((a, b) => a.t - b.t);
  if (sorted.length === 0) return [];

  const total = end - start;
  const segs: TimelineSegment[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const from = Math.max(start, sorted[i].t);
    const to = Math.min(end, i + 1 < sorted.length ? sorted[i + 1].t : end);
    if (to <= from) continue;
    const prev = segs[segs.length - 1];
    if (prev && prev.state === sorted[i].s) {
      prev.to = to;
      prev.fraction = (prev.to - prev.from) / total;
      continue;
    }
    segs.push({
      state: sorted[i].s,
      from,
      to,
      fraction: (to - from) / total,
      unavailable: isUnavailable(sorted[i].s),
    });
  }
  return segs;
}

/** Total duration (seconds) per state, largest first. */
export function stateDurations(segs: TimelineSegment[]): Array<{ state: string; seconds: number }> {
  const acc = new Map<string, number>();
  for (const s of segs) acc.set(s.state, (acc.get(s.state) ?? 0) + (s.to - s.from));
  return [...acc.entries()]
    .map(([state, seconds]) => ({ state, seconds }))
    .sort((a, b) => b.seconds - a.seconds);
}

/** "3 h 20 min", "45 min", "2 T 4 h". */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} T ${h % 24} h` : `${d} T`;
}

/** Locale number with at most `digits` decimals; "—" for non-finite. */
export function formatNumber(v: number | undefined, digits = 1): string {
  if (v === undefined || !Number.isFinite(v)) return "—";
  return v.toLocaleString("de-DE", { maximumFractionDigits: digits });
}

/** German labels for common HA states shown in the timeline legend. */
const STATE_LABELS: Record<string, string> = {
  on: "An",
  off: "Aus",
  open: "Offen",
  closed: "Geschlossen",
  opening: "Öffnet",
  closing: "Schließt",
  locked: "Verriegelt",
  unlocked: "Entriegelt",
  home: "Zuhause",
  not_home: "Abwesend",
  playing: "Spielt",
  paused: "Pausiert",
  idle: "Bereit",
  heat: "Heizen",
  cool: "Kühlen",
  auto: "Auto",
  cleaning: "Reinigt",
  docked: "Angedockt",
  returning: "Kehrt zurück",
  armed_away: "Scharf (abwesend)",
  armed_home: "Scharf (zuhause)",
  disarmed: "Unscharf",
  triggered: "Ausgelöst",
  active: "Aktiv",
  unavailable: "Nicht verfügbar",
  unknown: "Unbekannt",
};

export function stateLabel(state: string): string {
  return STATE_LABELS[state.toLowerCase()] ?? state;
}

/** States that count as "active" (drawn in the domain colour). */
const ACTIVE_STATES = new Set([
  "on", "open", "opening", "unlocked", "home", "playing", "heat", "cool", "auto",
  "cleaning", "armed_away", "armed_home", "triggered", "active", "heat_cool", "dry", "fan_only",
]);

export function isActiveState(state: string): boolean {
  return ACTIVE_STATES.has(state.toLowerCase());
}
