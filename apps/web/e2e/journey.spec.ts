import { test, expect } from "@playwright/test";

// J1 dashboard journey: campaign → counterexample → step through the trace → hardening.
// Activated once real data exists: set E2E_CAMPAIGN_ID to a completed campaign with a counterexample.
const campaignId = process.env.E2E_CAMPAIGN_ID;

test.describe("campaign journey", () => {
  test.skip(!campaignId, "E2E_CAMPAIGN_ID not set (needs a real persisted campaign)");

  test("campaign → counterexample → step → hardening", async ({ page }) => {
    await page.goto(`/campaigns/${campaignId}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("img", { name: /Resilience score|Score not available/ })).toBeVisible();

    // open the first counterexample
    await page.locator('a[href^="/counterexamples/"]').first().click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Violates");

    // step through the trace with the keyboard and the buttons
    const status = page.getByText(/^Step \d+ of \d+/);
    const before = await status.textContent();
    await page.keyboard.press("Home");
    await expect(status).toContainText("Step 1 of");
    await page.keyboard.press("ArrowRight");
    await expect(status).toContainText("Step 2 of");
    await page.getByRole("button", { name: "Previous step" }).click();
    await expect(status).toContainText("Step 1 of");
    expect(before).toBeTruthy();

    await expect(page.getByText(`npx faultline replay`)).toBeVisible();

    // hardening view
    await page.goto(`/campaigns/${campaignId}/harden`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Harden");
  });
});
