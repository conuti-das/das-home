/**
 * Pure HTML renderer for the Lovelace Briefing card.
 *
 * Returns strings for the card's shadow root. Every value that can come from
 * Home Assistant (friendly names, descriptions, units) goes through `esc()`.
 * Colours use Home Assistant theme variables so the card follows the user's
 * light/dark theme without own theming code.
 */
import type {
  InsightsAnomaly,
  InsightsKPI,
  InsightsResponse,
  InsightsTrendPoint,
} from "@/services/api";

export function esc(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "\u2014";
  if (Math.abs(value) >= 1000) return value.toFixed(0);
  if (Math.abs(value) >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

function points(values: number[], width: number, height: number, max: number): string {
  if (values.length === 0) return "";
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  return values
    .map((v, i) => {
      const safe = Number.isFinite(v) ? v : 0;
      const y = max > 0 ? height - (safe / max) * height : height;
      return `${(i * step).toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export function sparkline(values: number[], color: string): string {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0 || finite.every((v) => v === 0)) return "";
  const max = Math.max(...finite);
  return `<svg class="spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true"><polyline fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" points="${points(values, 100, 24, max)}"/></svg>`;
}

export function trendChart(trend: InsightsTrendPoint[]): string {
  if (trend.length === 0 || trend.every((p) => !p.value && !p.yoy_value)) {
    return `<div class="muted" data-testid="trend-empty">Keine Verlaufsdaten</div>`;
  }
  const current = trend.map((p) => p.value);
  const hasYoy = trend.some((p) => p.yoy_value !== null && p.yoy_value !== undefined);
  const yoy = trend.map((p) => p.yoy_value ?? 0);
  const max = Math.max(...current.filter(Number.isFinite), ...(hasYoy ? yoy : []), 0);
  const yoyLine = hasYoy
    ? `<polyline class="yoy" fill="none" stroke="var(--secondary-text-color)" stroke-dasharray="4 3" stroke-width="1.5" vector-effect="non-scaling-stroke" points="${points(yoy, 300, 80, max)}"/>`
    : "";
  const labels = trend
    .map((p) => `<span>${esc(p.date.slice(8, 10))}.${esc(p.date.slice(5, 7))}.</span>`)
    .join("");
  return `<svg class="trend" viewBox="0 0 300 80" preserveAspectRatio="none" role="img" aria-label="7-Tage-Trend Energiekosten">${yoyLine}<polyline fill="none" stroke="var(--primary-color)" stroke-width="2" vector-effect="non-scaling-stroke" points="${points(current, 300, 80, max)}"/></svg><div class="axis">${labels}</div>`;
}

export function kpiTile(label: string, kpi: InsightsKPI): string {
  if (!kpi.available) {
    return `<div class="tile tile--empty" data-testid="kpi" data-available="false"><div class="label">${esc(label)}</div><div class="muted">Nicht konfiguriert</div></div>`;
  }
  const color = kpi.anomaly_flag ? "var(--warning-color, #f59e0b)" : "var(--primary-color)";
  const dot = kpi.anomaly_flag ? `<span class="dot" aria-label="Anomalie erkannt"></span>` : "";
  const unit = kpi.unit && kpi.unit !== "count" ? `<span class="unit">${esc(kpi.unit)}</span>` : "";
  return `<div class="tile${kpi.anomaly_flag ? " tile--anomaly" : ""}" data-testid="kpi" data-available="true"><div class="label">${esc(label)}${dot}</div><div class="value"><span class="metric">${esc(kpi.unit === "count" && kpi.value !== null && Number.isFinite(kpi.value) ? String(Math.round(kpi.value)) : formatValue(kpi.value))}</span>${unit}</div>${sparkline(kpi.trend_7d ?? [], color)}</div>`;
}

const SEVERITY_LABELS: Record<string, string> = { low: "gering", medium: "mittel", high: "hoch" };

export function anomalyList(anomalies: InsightsAnomaly[], limit = 10): string {
  if (anomalies.length === 0) {
    return `<div class="ok" data-testid="anomaly-empty">\u2713 Alles normal</div>`;
  }
  const items = anomalies
    .slice(0, limit)
    .map(
      (a) =>
        `<li data-severity="${esc(a.severity)}"><span class="sev sev--${esc(a.severity)}" aria-label="Schweregrad: ${esc(SEVERITY_LABELS[a.severity] ?? a.severity)}"></span><div><div class="name">${esc(a.friendly_name)}</div><div class="muted">${esc(a.description)}</div></div></li>`,
    )
    .join("");
  const more =
    anomalies.length > limit
      ? `<li class="muted">${anomalies.length - limit} weitere</li>`
      : "";
  return `<ul class="anomalies" data-testid="anomaly-list">${items}${more}</ul>`;
}

export interface RenderState {
  title: string;
  data: InsightsResponse | null;
  error: string | null;
  loading: boolean;
}

export function renderBody(state: RenderState): string {
  const title = `<div class="title">${esc(state.title)}</div>`;
  if (state.loading && !state.data) {
    return `${title}<div class="muted" data-testid="loading">Lade Daten \u2026</div>`;
  }
  if (state.error && !state.data) {
    return `${title}<div class="error" data-testid="error">Laden fehlgeschlagen: ${esc(state.error)}</div>`;
  }
  if (!state.data) return title;

  const { kpis, anomalies, trends } = state.data;
  // anomaly_count is always "available", so judge emptiness by the data KPIs.
  if (![kpis.energy_cost_today, kpis.occupancy_hours_today, kpis.device_uptime_pct].some((k) => k.available)) {
    return `${title}<div class="muted" data-testid="empty">Keine KPIs verf\u00fcgbar. Setze energy_entity, occupancy_entity oder uptime_entities in der Kartenkonfiguration.</div>`;
  }
  const trend = trends?.energy_daily_7d ?? [];
  const yoyHint = trend.some((p) => p.yoy_value !== null) ? " (aktuell vs. Vorjahr)" : "";
  return `${title}<div class="grid">${kpiTile("Energiekosten heute", kpis.energy_cost_today)}${kpiTile("Anwesenheit heute", kpis.occupancy_hours_today)}${kpiTile("Ger\u00e4te-Uptime", kpis.device_uptime_pct)}${kpiTile("Anomalien", kpis.anomaly_count)}</div><div class="section">7-Tage-Trend \u2013 Energiekosten${yoyHint}</div>${trendChart(trend)}<div class="section">Anomalien heute</div>${anomalyList(anomalies)}`;
}

export const CARD_STYLES = `
:host { display: block; }
ha-card { display: block; padding: 16px; }
.title { font-size: 1.1em; font-weight: 600; color: var(--primary-text-color); margin-bottom: 12px; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; }
.tile { border: 1px solid var(--divider-color, rgba(127,127,127,.25)); border-radius: 10px; padding: 8px 10px; min-height: 70px; }
.tile--anomaly { border-color: var(--warning-color, #f59e0b); }
.label { font-size: .8em; color: var(--secondary-text-color); display: flex; align-items: center; gap: 6px; }
.value { margin-top: 4px; color: var(--primary-text-color); }
.metric { font-size: 1.4em; font-weight: 600; }
.unit { font-size: .8em; margin-left: 4px; color: var(--secondary-text-color); }
.dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--warning-color, #f59e0b); }
.spark { width: 100%; height: 24px; margin-top: 4px; display: block; }
.section { margin: 16px 0 6px; font-size: .85em; font-weight: 600; color: var(--secondary-text-color); }
.trend { width: 100%; height: 80px; display: block; }
.axis { display: flex; justify-content: space-between; font-size: .7em; color: var(--secondary-text-color); }
.muted { color: var(--secondary-text-color); font-size: .85em; }
.error { color: var(--error-color, #ef4444); font-size: .9em; }
.ok { color: var(--success-color, #16a34a); font-size: .9em; }
.anomalies { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.anomalies li { display: flex; gap: 8px; align-items: flex-start; }
.name { color: var(--primary-text-color); font-size: .9em; }
.sev { width: 8px; height: 8px; border-radius: 50%; margin-top: 6px; flex: none; background: #9ca3af; }
.sev--medium { background: var(--warning-color, #f59e0b); }
.sev--high { background: var(--error-color, #ef4444); }
`;
