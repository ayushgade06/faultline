import { neon } from "@neondatabase/serverless";
import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import { env } from "@/env";
import * as schema from "./schema";

let db: NeonHttpDatabase<typeof schema> | undefined;

export class DbNotConfiguredError extends Error {
  constructor() {
    super("DATABASE_URL is not set");
  }
}

export function getDb() {
  if (!env.DATABASE_URL) throw new DbNotConfiguredError();
  db ??= drizzle(neon(env.DATABASE_URL), { schema });
  return db;
}
