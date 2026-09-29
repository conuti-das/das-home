# TODOS-Archiv

Erledigte Aufgaben, aus `TODOS.md` ausgelagert (Skript `todos-archive.py`). Neueste oben. Nur bei Bedarf lesen — z. B. `grep id:xxxxxx TODOS-archiv.md`.

## Done (archiviert)

<!-- archiviert 2026-09-29 -->
- [x] media_player/special unavailable → `entityFriendlyName` (kein roher `entity_id` mehr)
- [x] UI5-Icon „shower" (ungültig) → „blur"
- [x] `/api/media/artwork` 500 (Kamera) → graceful 404 bei Upstream-Fehler
- [x] ClimateCard unavailable → „—" statt rohem State; `current_temperature` finite-geprüft
- [x] AreaCard temp/humidity → NaN-Schutz via `numericState`
- [x] AreaCardV2 Area-Name kleingeschrieben → `titleize`-Fallback (z. B. „Wohnzimmer")
- [x] AreaCardV2 toter Media-Button → mit `handleMediaToggle` verdrahtet
- [x] Wetter „Bewolkt" → „Bewölkt" (i18n, 3 Dateien)
- [x] Neuer Helfer `frontend/src/utils/formatEntityState.ts` + 12 Unit-Tests (grün)

### Review-Session 2026-06-02 — verifizierte Verbesserungen
- [x] device_class-basierte Sensor-Auswahl in AreaCardV2/AreaCard (liefert Temp/Feuchte statt Fehlgriff)
- [x] ClimateCard Detail-Popup (Ist-/Soll-Temp ±, HVAC-Modi) — Card öffnete vorher nichts
- [x] unavailable-Karten visuell gedimmt (opacity 0.55) via PillCard `muted`
- [x] Sensor-Sparkline (24h-Verlauf): neuer `/api/history`-Endpoint + `useSensorHistory`-Hook + `Sparkline`-SVG in SensorCard (live verifiziert, 41 Punkte)

---

# Legacy Notes

_Long-Form-Backlog vor der Migration. Hier liegen die Details zu den oben aufgelisteten Backlog-Tasks._

# Backlog / Deferred Work

Projekt-weites Backlog von Arbeit die bewusst verschoben wurde. Pro Eintrag: **What / Why / Pros / Cons / Context / Depends-on**.

---
