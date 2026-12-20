import { useMemo, useState, type ComponentType } from "react";
import { PopupModal } from "@/components/layout/PopupModal";
import { useEntity } from "@/hooks/useEntity";
import { useEntityHistory } from "@/hooks/useSensorHistory";
import { getDomainStyle } from "@/utils/domainColors";
import {
  entityFriendlyName,
  formatStateValue,
  isUnavailable,
  numericState,
} from "@/utils/formatEntityState";
import { formatDuration, stateLabel } from "@/utils/historyChart";
import { NumericHistoryChart, StateTimeline } from "./HistoryChart";
import { ClimateControls } from "./ClimateDetailPopup";
import { LightControls } from "./LightDetailPopup";
import type { DetailControlsProps, PopupProps } from "./PopupRegistry";
import "./EntityDetailPopup.css";

/** Domain-specific control sections shown above the history. */
const DOMAIN_CONTROLS: Record<string, ComponentType<DetailControlsProps>> = {
  light: LightControls,
  climate: ClimateControls,
};

/** UI5 icon per domain (only names already used elsewhere in the app). */
const DOMAIN_ICONS: Record<string, string> = {
  light: "lightbulb",
  switch: "switch-classes",
  input_boolean: "switch-classes",
  climate: "temperature",
  sensor: "measurement-document",
  binary_sensor: "alert",
  person: "person-placeholder",
  camera: "camera",
  timer: "fob-watch",
  number: "number-sign",
  input_number: "number-sign",
  select: "dropdown",
  update: "download",
  automation: "process",
  script: "process",
  scene: "palette",
  button: "action",
  media_player: "play",
  cover: "inventory",
  fan: "blur",
  humidifier: "blur",
  lock: "locked",
  vacuum: "action",
  alarm_control_panel: "alert",
  weather: "weather-proofing",
};

/** Domains whose state is a measurement → line chart instead of timeline. */
const NUMERIC_DOMAINS = new Set(["sensor", "number", "input_number", "counter"]);

/** Attributes that are noise in a detail view. */
const HIDDEN_ATTRIBUTES = new Set([
  "friendly_name",
  "icon",
  "entity_picture",
  "supported_features",
  "supported_color_modes",
  "effect_list",
  "hvac_modes",
  "attribution",
  "editable",
  "id",
  "user_id",
  "device_trackers",
  "access_token",
  "unit_of_measurement",
]);

const RANGES = [
  { hours: 24, label: "24 h" },
  { hours: 168, label: "7 Tage" },
];

function formatAttr(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") return Number.isFinite(v) ? v.toLocaleString("de-DE") : "—";
  if (typeof v === "boolean") return v ? "ja" : "nein";
  if (Array.isArray(v)) return v.map(formatAttr).join(", ");
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return "—";
    }
  }
  return String(v);
}

function sinceLabel(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return undefined;
  const secs = (Date.now() - t) / 1000;
  if (secs < 0) return undefined;
  if (secs < 60) return "gerade eben";
  if (secs > 7 * 86400) {
    return `seit ${new Date(t).toLocaleDateString("de-DE", { day: "numeric", month: "numeric", year: "numeric" })}`;
  }
  return `seit ${formatDuration(secs)}`;
}

/**
 * Unified "more-info" popup for every entity card: current state, history
 * chart (line for numeric, timeline otherwise), domain controls where they
 * exist (light, climate) and the remaining attributes.
 *
 * Registered as "entity-detail" plus the legacy ids "light-detail" and
 * "climate-detail" so existing cards and saved configs keep working.
 */
export function EntityDetailPopup({ onClose, callService, props }: PopupProps) {
  const entityId = typeof props?.entityId === "string" ? props.entityId : "";
  const entity = useEntity(entityId);
  const domain = entityId.split(".")[0] || "";
  const name = entityId ? entityFriendlyName(entityId, entity) : "Details";
  const formatted = formatStateValue(entity);
  // A literal "NaN" state is no usable value either (cards still show it, see cardSmoke KNOWN_FAILURES).
  const isNaNState = (entity?.state ?? "").trim().toLowerCase() === "nan";
  const available = formatted.available && !isNaNState;
  const value = available ? formatted.value : "";
  const unit = available ? formatted.unit : "";
  const [hours, setHours] = useState(24);

  const history = useEntityHistory(entityId || undefined, hours);
  // Window end is pinned when the range or the data changes, not every render.
  const end = useMemo(() => Math.floor(Date.now() / 1000), [hours, history.points, history.states]);
  const start = end - hours * 3600;

  const historyUnit = (entity?.attributes?.unit_of_measurement as string) || "";
  const isNumeric =
    history.points.length >= 2 &&
    (NUMERIC_DOMAINS.has(domain) || numericState(entity) !== undefined);
  const color = getDomainStyle(entityId || domain).color;

  const Controls = DOMAIN_CONTROLS[domain];
  const displayValue =
    available && !NUMERIC_DOMAINS.has(domain) && numericState(entity) === undefined
      ? stateLabel(value)
      : value;

  const attrs = Object.entries(entity?.attributes ?? {}).filter(
    ([k]) => !HIDDEN_ATTRIBUTES.has(k),
  );

  let chart: React.ReactNode;
  if (!entityId) {
    chart = null;
  } else if (history.loading && history.points.length === 0 && history.states.length === 0) {
    chart = <div className="entity-detail__hint">Lade Verlauf …</div>;
  } else if (history.error) {
    chart = <div className="entity-detail__hint">Verlauf nicht verfügbar.</div>;
  } else if (isNumeric) {
    chart = (
      <NumericHistoryChart
        points={history.points}
        start={start}
        end={end}
        hours={hours}
        unit={historyUnit}
        color={color}
      />
    );
  } else if (history.states.length > 0) {
    chart = <StateTimeline states={history.states} start={start} end={end} hours={hours} color={color} />;
  } else {
    chart = <div className="entity-detail__hint">Keine Daten im Zeitraum.</div>;
  }

  return (
    <PopupModal
      open
      title={name}
      icon={DOMAIN_ICONS[domain] || "measurement-document"}
      onClose={onClose}
      className="entity-detail-modal"
    >
      <div className="entity-detail" data-testid="entity-detail">
        <div className={`entity-detail__state${available ? "" : " entity-detail__state--na"}`}>
          <span className="entity-detail__value" data-testid="entity-detail-value">
            {available
              ? displayValue
              : stateLabel(isNaNState || !entity?.state ? "unavailable" : entity.state)}
          </span>
          {unit && <span className="entity-detail__unit">{unit}</span>}
          {available && sinceLabel(entity?.last_changed) && (
            <span className="entity-detail__since">{sinceLabel(entity?.last_changed)}</span>
          )}
        </div>

        {Controls && entityId && !isUnavailable(entity?.state) && (
          <section className="entity-detail__section">
            <Controls entityId={entityId} callService={callService} />
          </section>
        )}

        {entityId && (
          <section className="entity-detail__section">
            <div className="entity-detail__section-head">
              <h3>Verlauf</h3>
              <div className="entity-detail__ranges" role="group" aria-label="Zeitraum">
                {RANGES.map((r) => (
                  <button
                    key={r.hours}
                    type="button"
                    className={`entity-detail__range${r.hours === hours ? " active" : ""}`}
                    aria-pressed={r.hours === hours}
                    onClick={() => setHours(r.hours)}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
            {chart}
          </section>
        )}

        {attrs.length > 0 && (
          <details className="entity-detail__section entity-detail__attrs">
            <summary>Attribute</summary>
            <dl>
              {attrs.map(([k, v]) => (
                <div key={k} className="entity-detail__attr">
                  <dt>{k.replace(/_/g, " ")}</dt>
                  <dd>{formatAttr(v)}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </div>
    </PopupModal>
  );
}
