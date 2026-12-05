// Run a command with the monorepo root .env loaded (DATABASE_URL contains '&', so shell `source` breaks it).
// usage: node scripts/with-env.mjs next dev
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const file = new URL("../../../.env", import.meta.url);
if (existsSync(file)) process.loadEnvFile(file);
const [cmd, ...args] = process.argv.slice(2);
const r = spawnSync(cmd, args, { stdio: "inherit", shell: true });
process.exit(r.status ?? 1);
