import type { HistoryPoint, StatePoint } from "@/hooks/useSensorHistory";
import {
  buildTimeline,
  formatDuration,
  formatNumber,
  isActiveState,
  linePath,
  numericStats,
  stateDurations,
  stateLabel,
} from "@/utils/historyChart";
import "./HistoryChart.css";

const W = 320;
const H = 120;

function timeLabel(t: number, hours: number): string {
  const d = new Date(t * 1000);
  return hours > 24
    ? d.toLocaleDateString("de-DE", { weekday: "short", day: "numeric" })
    : d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
}

interface NumericChartProps {
  points: HistoryPoint[];
  start: number;
  end: number;
  hours: number;
  unit: string;
  color: string;
}

/** Line + area chart for numeric history with min/Ø/max summary. */
export function NumericHistoryChart({ points, start, end, hours, unit, color }: NumericChartProps) {
  const path = linePath(points, start, end, W, H);
  const stats = numericStats(points);
  if (!path || !stats) return null;
  const area = `${path} L${W},${H} L0,${H} Z`;
  const u = unit ? ` ${unit}` : "";
  return (
    <div className="history-chart" data-testid="history-chart-numeric">
      <svg
        className="history-chart__svg"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Verlauf: min ${formatNumber(stats.min)}${u}, max ${formatNumber(stats.max)}${u}`}
      >
        <line x1="0" x2={W} y1={H / 2} y2={H / 2} className="history-chart__grid" />
        <path d={area} fill={color} opacity={0.14} />
        <path
          d={path}
          fill="none"
          stroke={color}
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="history-chart__axis">
        <span>{timeLabel(start, hours)}</span>
        <span>jetzt</span>
      </div>
      <div className="history-chart__stats">
        <div><span>Min</span><strong>{formatNumber(stats.min)}{u}</strong></div>
        <div><span>Ø</span><strong>{formatNumber(stats.avg)}{u}</strong></div>
        <div><span>Max</span><strong>{formatNumber(stats.max)}{u}</strong></div>
      </div>
    </div>
  );
}

interface TimelineProps {
  states: StatePoint[];
  start: number;
  end: number;
  hours: number;
  color: string;
}

/** Horizontal state timeline (on/off, open/closed, …) with time per state. */
export function StateTimeline({ states, start, end, hours, color }: TimelineProps) {
  const segs = buildTimeline(states, start, end);
  if (segs.length === 0) return null;
  const durations = stateDurations(segs).slice(0, 4);
  const fill = (state: string, unavailable: boolean) =>
    unavailable ? "var(--dh-fill-tertiary, rgba(128,128,128,0.25))" : isActiveState(state) ? color : "var(--dh-fill, rgba(128,128,128,0.4))";

  return (
    <div className="history-chart" data-testid="history-chart-timeline">
      <div className="history-timeline" role="img" aria-label="Zustandsverlauf">
        {segs.map((s, i) => (
          <div
            key={`${s.from}-${i}`}
            className={`history-timeline__seg${s.unavailable ? " history-timeline__seg--na" : ""}`}
            style={{ flexGrow: s.fraction, background: fill(s.state, s.unavailable) }}
            title={`${stateLabel(s.state)} · ${formatDuration(s.to - s.from)}`}
          />
        ))}
      </div>
      <div className="history-chart__axis">
        <span>{timeLabel(start, hours)}</span>
        <span>jetzt</span>
      </div>
      <ul className="history-timeline__legend">
        {durations.map((d) => (
          <li key={d.state}>
            <span
              className="history-timeline__dot"
              style={{ background: fill(d.state, segs.find((s) => s.state === d.state)!.unavailable) }}
            />
            {stateLabel(d.state)}
            <span className="history-timeline__dur">{formatDuration(d.seconds)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
