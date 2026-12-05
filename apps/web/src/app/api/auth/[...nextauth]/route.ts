import { connection } from "next/server";
import { handlers } from "@/auth";
import { apiError } from "@/lib/api";

const off = () => apiError(404, "not_found", "sign-in is not configured on this deployment");

export async function GET(req: Request) {
  await connection();
  return handlers ? handlers.GET(req as never) : off();
}
export async function POST(req: Request) {
  await connection();
  return handlers ? handlers.POST(req as never) : off();
}
