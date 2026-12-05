import { defineConfig } from "@playwright/test";

// E2E against a running app (pnpm dev:local or a deployment). Needs real campaign data:
//   E2E_CAMPAIGN_ID=<uuid of a completed campaign with >=1 counterexample> pnpm e2e
export default defineConfig({
  testDir: "./e2e",
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000" },
});
