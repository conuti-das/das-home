# das-home Briefing as a Lovelace card (`das-home-insights`)

The Home Operations Briefing as a standalone Lovelace custom card. It runs
entirely in the Home Assistant frontend: no das-home add-on and no FastAPI
server. States come from `hass.states`, history from Home Assistant's
long-term statistics (`recorder/statistics_during_period`).

## Build

```bash
cd frontend
pnpm build:lovelace   # -> frontend/dist-lovelace/das-home-insights.js (single ES module, ~18 kB)
```

## Manual install

1. Copy `das-home-insights.js` to `/config/www/das-home-insights.js`.
2. Settings → Dashboards → ⋮ → Resources → Add resource:
   URL `/local/das-home-insights.js`, type *JavaScript module*.
3. Add the card to a dashboard:

```yaml
type: custom:das-home-insights-card
title: Briefing                    # optional
energy_entity: sensor.my_energy    # optional, otherwise auto-discovered
occupancy_entity: binary_sensor.my_motion
uptime_entities:                   # list or comma-separated string
  - switch.my_switch
refresh_minutes: 5                 # optional, minimum 1
```

HACS distribution is not set up yet (needs a release asset or a dedicated
repository).

## How it relates to the add-on

`logic.ts` is a TypeScript port of `backend/app/services/insights.py`;
`briefing.ts` mirrors `backend/app/api/insights_routes.py`. Both produce the
same `InsightsResponse` shape (`frontend/src/services/api.ts`). Change one,
change the other; the parity tests in `__tests__/logic.test.ts` follow
`backend/tests/test_insights_helpers.py`.

Differences to the backend:

- Statistic rows with `change` use that value directly. The backend derives
  daily values from consecutive `sum` rows, which counts the full cumulative
  total on the first row of a window.
- No server cache. The card refetches at most every `refresh_minutes`.
- An empty hint is shown when energy, occupancy and uptime are all
  unavailable (the add-on card checks all four KPIs, and `anomaly_count` is
  always available, so its empty state never shows).
