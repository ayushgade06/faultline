// Auth.js (next-auth v5) with GitHub. Enabled only when AUTH_SECRET + AUTH_GITHUB_ID + AUTH_GITHUB_SECRET are set;
// otherwise the app is anonymous and `currentUser()` is always null. JWT sessions, no adapter: the users table is ours.
import NextAuth from "next-auth";
import GitHub from "next-auth/providers/github";
import { eq } from "drizzle-orm";
import { authEnabled, env } from "@/env";
import { getDb } from "@/db";
import { users } from "@/db/schema";

const nextAuth = authEnabled
  ? NextAuth({
      secret: env.AUTH_SECRET,
      trustHost: true,
      session: { strategy: "jwt" },
      providers: [GitHub({ clientId: env.AUTH_GITHUB_ID, clientSecret: env.AUTH_GITHUB_SECRET })],
      callbacks: {
        async jwt({ token, account, profile }) {
          if (account?.provider === "github" && profile) {
            const githubId = String(profile.id);
            const login = String((profile as { login?: string }).login ?? profile.name ?? githubId);
            const [u] = await getDb().insert(users).values({ githubId, login })
              .onConflictDoUpdate({ target: users.githubId, set: { login } }).returning({ id: users.id });
            token.uid = u!.id;
            token.login = login;
          }
          return token;
        },
        session({ session, token }) {
          (session as unknown as { userId?: unknown }).userId = token.uid;
          return session;
        },
      },
    })
  : null;

export const handlers = nextAuth?.handlers;
export const signIn = nextAuth?.signIn;
export const signOut = nextAuth?.signOut;

export interface CurrentUser { id: string; login: string }

/** The signed-in user, or null (anonymous, or auth not configured). Call only in a request context. */
export async function currentUser(): Promise<CurrentUser | null> {
  if (!nextAuth) return null;
  const session = await nextAuth.auth();
  const uid = (session as unknown as { userId?: string } | null)?.userId;
  if (!uid) return null;
  const [u] = await getDb().select({ id: users.id, login: users.login }).from(users).where(eq(users.id, uid)).limit(1);
  return u ?? null;
}
