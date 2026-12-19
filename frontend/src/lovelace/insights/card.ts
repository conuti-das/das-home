/**
 * `das-home-insights-card` — the Home Operations Briefing as a standalone
 * Lovelace custom card. Runs entirely in the Home Assistant frontend: no
 * das-home add-on, no FastAPI server.
 *
 * Lovelace YAML:
 *
 *   type: custom:das-home-insights-card
 *   title: Briefing                 # optional
 *   energy_entity: sensor.x         # optional override
 *   occupancy_entity: binary_sensor.y
 *   uptime_entities: [switch.a, light.b]
 *   refresh_minutes: 5              # optional, minimum 1
 */
import type { InsightsResponse } from "@/services/api";
import { buildBriefing, type HassLike } from "./briefing";
import type { KpiOverrides } from "./logic";
import { CARD_STYLES, renderBody } from "./render";

export const CARD_TAG = "das-home-insights-card";
const DEFAULT_TITLE = "Home Operations Briefing";
const DEFAULT_REFRESH_MINUTES = 5;

export interface InsightsCardConfig {
  type: string;
  title?: string;
  energy_entity?: string;
  occupancy_entity?: string;
  uptime_entities?: string[] | string;
  refresh_minutes?: number;
}

export function normalizeConfig(raw: unknown): Required<Pick<InsightsCardConfig, "title" | "refresh_minutes">> & {
  overrides: KpiOverrides;
} {
  if (!raw || typeof raw !== "object") {
    throw new Error("Ungültige Konfiguration");
  }
  const c = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

  let uptime: string[] | null = null;
  if (Array.isArray(c.uptime_entities)) {
    uptime = c.uptime_entities.filter((e): e is string => typeof e === "string" && e.trim() !== "");
  } else if (typeof c.uptime_entities === "string") {
    uptime = c.uptime_entities.split(",").map((e) => e.trim()).filter(Boolean);
  }

  const minutes = Number(c.refresh_minutes);
  return {
    title: str(c.title) ?? DEFAULT_TITLE,
    refresh_minutes: Number.isFinite(minutes) && minutes >= 1 ? minutes : DEFAULT_REFRESH_MINUTES,
    overrides: {
      energy: str(c.energy_entity),
      occupancy: str(c.occupancy_entity),
      uptime_entities: uptime && uptime.length > 0 ? uptime : null,
    },
  };
}

export class DasHomeInsightsCard extends HTMLElement {
  private _config: ReturnType<typeof normalizeConfig> | null = null;
  private _hass: HassLike | null = null;
  private _data: InsightsResponse | null = null;
  private _error: string | null = null;
  private _inflight: Promise<void> | null = null;
  private _lastFetch = 0;

  /** Clock, overridable in tests. */
  now: () => number = () => Date.now();

  setConfig(config: unknown): void {
    this._config = normalizeConfig(config);
    this._lastFetch = 0;
    this._data = null;
    this._render();
    if (this._hass) void this.refresh();
  }

  set hass(hass: HassLike) {
    this._hass = hass;
    if (!this._config) return;
    const intervalMs = this._config.refresh_minutes * 60_000;
    if (!this._inflight && this.now() - this._lastFetch >= intervalMs) {
      void this.refresh();
    }
  }

  get hass(): HassLike | null {
    return this._hass;
  }

  getCardSize(): number {
    return 6;
  }

  static getStubConfig(): Partial<InsightsCardConfig> {
    return {};
  }

  /** Fetch statistics and re-render. Resolves when done; never rejects. */
  refresh(): Promise<void> {
    if (!this._hass || !this._config) return Promise.resolve();
    if (this._inflight) return this._inflight;
    const hass = this._hass;
    const overrides = this._config.overrides;
    this._lastFetch = this.now();
    this._render();
    this._inflight = buildBriefing(hass, overrides, new Date(this.now()))
      .then((data) => {
        this._data = data;
        this._error = null;
      })
      .catch((e: unknown) => {
        this._error = e instanceof Error ? e.message : String(e);
      })
      .finally(() => {
        this._inflight = null;
        this._render();
      });
    return this._inflight;
  }

  private _render(): void {
    if (!this._config) return;
    const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${CARD_STYLES}</style><ha-card>${renderBody({
      title: this._config.title,
      data: this._data,
      error: this._error,
      loading: this._inflight !== null,
    })}</ha-card>`;
  }
}

interface CustomCardEntry {
  type: string;
  name: string;
  description: string;
  preview?: boolean;
}

export function registerCard(): void {
  if (!customElements.get(CARD_TAG)) {
    customElements.define(CARD_TAG, DasHomeInsightsCard);
  }
  const w = window as unknown as { customCards?: CustomCardEntry[] };
  w.customCards = w.customCards || [];
  if (!w.customCards.some((c) => c.type === CARD_TAG)) {
    w.customCards.push({
      type: CARD_TAG,
      name: "das-home Briefing",
      description: "Energiekosten, Anwesenheit, Geräte-Uptime und Anomalien aus den HA-Langzeitstatistiken.",
      preview: false,
    });
  }
}
