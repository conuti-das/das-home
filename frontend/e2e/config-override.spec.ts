import { test, expect } from "@playwright/test";
import {
  dashboardFixture,
  installHaMock,
  openHomeView,
  OVERRIDE_ENERGY_ENTITY,
} from "./_ha-mock";

/**
 * Config-override E2E for the Home Operations Briefing card.
 *
 * The card reads entity overrides from `card.config` (`energyEntity`,
 * `occupancyEntity`, `uptimeEntities`) and passes them to `/api/insights`.
 *
 * Note: CardEditPopup has no fields for these overrides yet (only Widget,
 * Size, Section, Styling, Entity). So the override is seeded via the
 * dashboard config, and the edit test checks that saving the card through
 * the popup keeps it.
 */

const OVERRIDE_CONFIG = { energyEntity: OVERRIDE_ENERGY_ENTITY };

test.describe("Config override (briefing card)", () => {
  test("energy override is sent to /api/insights and its value is shown", async ({ page }) => {
    const ha = await installHaMock(page, { cardConfig: OVERRIDE_CONFIG });
    await openHomeView(page);

    const briefing = page.getByTestId("hob-briefing");
    await expect(briefing).toBeVisible({ timeout: 15000 });

    // Value of the override entity (4.56), not the auto-discovered one (2.73).
    await expect(briefing.getByText("4.56")).toBeVisible();
    await expect(briefing.getByText("2.73")).toHaveCount(0);

    expect(ha.state.insightsUrls.length).toBeGreaterThan(0);
    for (const url of ha.state.insightsUrls) {
      expect(new URL(url, "http://x").searchParams.get("energy_entity")).toBe(OVERRIDE_ENERGY_ENTITY);
    }
  });

  test("without override no entity params are sent", async ({ page }) => {
    const ha = await installHaMock(page);
    await openHomeView(page);

    const briefing = page.getByTestId("hob-briefing");
    await expect(briefing).toBeVisible({ timeout: 15000 });
    await expect(briefing.getByText("2.73")).toBeVisible();
    expect(ha.state.insightsUrls[0]).toBe("/api/insights");
  });

  test("saving the card in the edit popup keeps the override", async ({ page }) => {
    const ha = await installHaMock(page, { cardConfig: OVERRIDE_CONFIG });
    await openHomeView(page);
    await expect(page.getByTestId("hob-briefing")).toBeVisible({ timeout: 15000 });

    // Edit mode -> card's "Bearbeiten" -> "Speichern".
    await page.locator(".bottom-toolbar").getByRole("button", { name: "Edit" }).click();
    await page.locator(".draggable-grid__edit-btn[title='Bearbeiten']").first().click();
    await expect(page.getByText("Karte bearbeiten")).toBeVisible();
    await page.getByRole("button", { name: "Speichern" }).click();

    await expect.poll(() => ha.state.dashboardPuts.length).toBeGreaterThan(0);
    const saved = ha.state.dashboardPuts[ha.state.dashboardPuts.length - 1] as ReturnType<typeof dashboardFixture>;
    const card = saved.views[0].sections[0].items[0];
    expect(card.id).toBe("hob-1");
    expect(card.config).toEqual(OVERRIDE_CONFIG);

    // Card keeps showing the override entity's data after the save.
    await expect(page.getByTestId("hob-briefing").getByText("4.56")).toBeVisible();
  });

  // Known bug on main: with an override set, `extractOverrides` returns a new
  // object each render, so `load` changes and the effect refetches in a loop.
  // Fix is open in PR #5 (fix/briefing-loop). Once it is merged this test
  // starts passing -> Playwright reports it as "unexpectedly passed": then
  // remove `test.fail`.
  test("override does not cause a request loop", async ({ page }) => {
    test.fail(true, "Briefing request loop with overrides, fixed by PR #5 (fix/briefing-loop)");
    const ha = await installHaMock(page, { cardConfig: OVERRIDE_CONFIG });
    await openHomeView(page);
    await expect(page.getByTestId("hob-briefing")).toBeVisible({ timeout: 15000 });

    await page.waitForTimeout(2000);
    // Initial fetch, plus at most one from React StrictMode double-mount.
    expect(ha.state.insightsUrls.length).toBeLessThanOrEqual(2);
  });
});
