import { test, expect, type Page } from "@playwright/test";
import { installHaMock, openHomeView } from "./_ha-mock";

/**
 * Resilience E2E: Home Assistant becomes unreachable.
 *
 * Mocked end to end (see `_ha-mock.ts`). The fake clock drives the briefing
 * card's 5-minute poll and the WebSocket reconnect backoff, so the test does
 * not wait in real time.
 */

const POLL = "05:05"; // just over the briefing card's 5-minute poll interval

function trackPageErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  return errors;
}

/** Advance fake time until the WS reconnect (exponential backoff) succeeded. */
async function waitForReconnect(page: Page) {
  const status = page.getByText(/^(Disconnected|Connecting\.\.\.)$/);
  await expect(async () => {
    await page.clock.fastForward("00:31");
    await expect(status).toBeHidden({ timeout: 500 });
  }).toPass({ timeout: 15000 });
}

test.describe("HA down", () => {
  test("mid-session: stale badge + disconnect indicator, then recovery", async ({ page }) => {
    const errors = trackPageErrors(page);
    const ha = await installHaMock(page);
    await page.clock.install();
    await openHomeView(page);

    const briefing = page.getByTestId("hob-briefing");
    const staleBadge = page.getByTestId("hob-stale-badge");
    const connStatus = page.getByText(/^(Disconnected|Connecting\.\.\.)$/);

    // Healthy baseline.
    await expect(briefing).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("hob-kpi-tile")).toHaveCount(4);
    await expect(briefing.getByText("2.73")).toBeVisible();
    await expect(staleBadge).toBeHidden();
    await expect(connStatus).toBeHidden();

    // HA goes down: socket drops, connection indicator appears.
    await ha.haDown();
    await expect(connStatus).toBeVisible();

    // Next poll gets the backend's stale cache: last data stays, badge shows age.
    await page.clock.fastForward(POLL);
    await expect(staleBadge).toBeVisible();
    await expect(staleBadge).toHaveText("Aktualisiert vor 10m");
    await expect(page.getByTestId("hob-kpi-tile")).toHaveCount(4);
    await expect(briefing.getByText("2.73")).toBeVisible();

    // HA is back: socket reconnects, next poll is fresh again.
    ha.haUpAgain();
    await waitForReconnect(page);
    await page.clock.fastForward(POLL);
    await expect(staleBadge).toBeHidden();
    await expect(briefing).toBeVisible();
    await expect(connStatus).toBeHidden();

    expect(ha.state.wsConnects).toBeGreaterThan(1);
    expect(errors).toEqual([]);
  });

  test("at load: error card with retry instead of a crash, recovers after retry", async ({ page }) => {
    const errors = trackPageErrors(page);
    const ha = await installHaMock(page, { haUp: false });
    await page.clock.install();
    await openHomeView(page);

    const errorCard = page.getByTestId("hob-error");
    const connStatus = page.getByText(/^(Disconnected|Connecting\.\.\.)$/);

    // Clean error state: message + 503 detail + retry, app chrome still usable.
    await expect(errorCard).toBeVisible({ timeout: 15000 });
    await expect(errorCard.getByText("Laden fehlgeschlagen")).toBeVisible();
    await expect(errorCard.getByText(/503/)).toBeVisible();
    await expect(page.getByTestId("hob-retry")).toBeVisible();
    await expect(connStatus).toBeVisible();
    await expect(page.locator(".bottom-toolbar")).toBeVisible();

    // HA comes back: WS reconnects on its own, the card on "Erneut versuchen".
    ha.haUpAgain();
    await waitForReconnect(page);
    await page.getByTestId("hob-retry").click();
    await expect(page.getByTestId("hob-briefing")).toBeVisible();
    await expect(page.getByTestId("hob-kpi-tile")).toHaveCount(4);
    await expect(page.getByTestId("hob-stale-badge")).toBeHidden();
    await expect(errorCard).toBeHidden();

    expect(errors).toEqual([]);
  });
});
