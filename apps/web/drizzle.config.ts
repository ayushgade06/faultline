import { defineConfig } from "drizzle-kit";

// Run with DATABASE_URL in the environment, e.g. from the repo root:
//   set -a; . ./.env; set +a; pnpm --filter @faultline/web db:migrate
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
  strict: true,
});
