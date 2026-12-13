import { createRemoteJWKSet, jwtVerify } from "jose";
import { upsertUser, type UserRow } from "./db";

export type AccessUser = {
  email: string;
  name: string | null;
};

function jsonError(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

function teamIssuer(domain: string): string {
  const trimmed = domain.trim().replace(/\/$/, "");
  if (!trimmed) {
    return "";
  }
  return trimmed.startsWith("https://") ? trimmed : `https://${trimmed}`;
}

/**
 * Access service tokens authenticate with CF-Access-Client-Id/Secret.
 * The JWT has type "app" and common_name, and usually no email claim.
 * Name the token with the household member's email so this device is that user.
 * Any other token name becomes a stable synthetic user that still shares the household line.
 */
function stringField(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}

function serviceTokenUser(record: Record<string, unknown> | null | undefined): AccessUser | null {
  if (!record) {
    return null;
  }
  const type = stringField(record, "type");
  const serviceTokenId = stringField(record, "service_token_id", "serviceTokenId");
  if (type !== "app" && !serviceTokenId) {
    return null;
  }
  const common = stringField(record, "common_name", "commonName");
  if (!common) {
    return null;
  }
  if (common.includes("@") && !/\s/.test(common)) {
    return { email: common.toLowerCase(), name: null };
  }
  const slug = common.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "token";
  return { email: `${slug}@access-token.openline`, name: common };
}

async function identityFromAccess(ctx: ExecutionContext): Promise<AccessUser | null> {
  if (!ctx.access) {
    return null;
  }
  try {
    const identity = await ctx.access.getIdentity();
    const email = identity?.email?.trim().toLowerCase();
    if (email) {
      return { email, name: identity?.name?.trim() || null };
    }
    return serviceTokenUser(identity);
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "ctx.access getIdentity failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return null;
  }
}

async function identityFromJwt(request: Request, env: Env): Promise<AccessUser | null> {
  const aud = env.POLICY_AUD?.trim();
  const teamDomain = teamIssuer(env.TEAM_DOMAIN ?? "");
  if (!aud || !teamDomain) {
    return null;
  }

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) {
    return null;
  }

  try {
    const jwks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
    const { payload } = await jwtVerify(token, jwks, {
      issuer: teamDomain,
      audience: aud,
    });
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const name = typeof payload.name === "string" ? payload.name.trim() : null;
    if (email) {
      return { email, name };
    }
    return serviceTokenUser(payload as Record<string, unknown>);
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "access jwt verification failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return null;
  }
}

export async function authenticate(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<AccessUser | null> {
  return (await identityFromAccess(ctx)) ?? (await identityFromJwt(request, env));
}

export async function requireUser(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<UserRow | Response> {
  const identity = await authenticate(request, env, ctx);
  if (!identity) {
    return jsonError(401, "Unauthorized");
  }
  return upsertUser(env.DB, identity.email, identity.name);
}
