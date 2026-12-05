// Dev/test helper: create a project + API token directly in the DB (OAuth not needed). Writes the token to the file given
// as argv[2] and never prints it. usage: node scripts/with-env.mjs node scripts/create-token.mjs <out-file> [slug]
import { neon } from "@neondatabase/serverless";
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const [out, slug = "faultline-dev"] = process.argv.slice(2);
if (!out) throw new Error("usage: create-token.mjs <out-file> [slug]");
const sql = neon(process.env.DATABASE_URL);
const [u] = await sql`insert into users (github_id, login) values ('local-dev', 'local-dev') on conflict (github_id) do update set login = excluded.login returning id`;
const [p] = await sql`insert into projects (owner_id, name, slug, public) values (${u.id}, ${slug}, ${slug}, true) on conflict (slug) do update set name = excluded.name returning id`;
const token = "flt_" + randomBytes(24).toString("base64url");
await sql`insert into api_tokens (project_id, token_hash, label) values (${p.id}, ${createHash("sha256").update(token).digest("hex")}, 'local test')`;
writeFileSync(out, token);
console.log(`project ${slug} (${p.id}) token written to ${out}`);
