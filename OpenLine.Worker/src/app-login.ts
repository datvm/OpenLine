import { APP_TOKEN_PREFIX, authenticateAccess, type AccessUser } from "./auth";
import { insertAppToken, nowIso, sha256Hex, upsertUser } from "./db";

export const APP_LOGIN_PATHS = new Set(["/login/app", "/api/app-login"]);
export const APP_REDIRECT_URI = "openline://auth";
export const APP_TOKEN_TTL_MS = 400 * 24 * 60 * 60 * 1000;

const STATE_MAX = 128;

function html(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const byte of bytes) {
    bin += String.fromCharCode(byte);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function mintAppTokenValue(): string {
  return APP_TOKEN_PREFIX + bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function sanitizeState(raw: string | null): string {
  const value = (raw ?? "").trim();
  if (!value || value.length > STATE_MAX) {
    return "";
  }
  if (!/^[A-Za-z0-9._~-]+$/.test(value)) {
    return "";
  }
  return value;
}

function page(title: string, inner: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0e1412; color: #e7f2ec; margin: 0; padding: 32px 20px; line-height: 1.45; }
    a { color: #3ddc97; }
    p { max-width: 36rem; }
  </style>
</head>
<body>
${inner}
</body>
</html>`;
}

function missingIdentityPage(): Response {
  return html(
    401,
    page(
      "OpenLine sign-in",
      `<p>Cloudflare Access did not pass a household login to this page.</p>
<p>Open this from the OpenLine app. Sign in with your passkey when Cloudflare asks. If API bypass is on, Access must still protect <code>/login/app</code>.</p>`,
    ),
  );
}

function successPage(redirectUrl: string): Response {
  const href = escapeHtml(redirectUrl);
  const body = page(
    "OpenLine",
    `<p>Opening OpenLine…</p>
<p><a id="open" href="${href}">Open the OpenLine app</a></p>
<script>
  location.replace(${JSON.stringify(redirectUrl)});
</script>`,
  );
  return new Response(body, {
    status: 302,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      Location: redirectUrl,
    },
  });
}

export function buildAppLoginRedirect(
  token: string,
  state: string,
  accessClientId: string,
  accessClientSecret: string,
): string {
  const params = new URLSearchParams();
  params.set("token", token);
  if (state) {
    params.set("state", state);
  }
  if (accessClientId && accessClientSecret) {
    params.set("access_id", accessClientId);
    params.set("access_secret", accessClientSecret);
  }
  return `${APP_REDIRECT_URI}?${params.toString()}`;
}

export async function issueAppToken(
  env: Env,
  identity: AccessUser,
  label: string | null,
): Promise<string> {
  const token = mintAppTokenValue();
  const created = nowIso();
  const expires = new Date(Date.now() + APP_TOKEN_TTL_MS).toISOString();
  await upsertUser(env.DB, identity.email, identity.name);
  await insertAppToken(env.DB, {
    id: crypto.randomUUID(),
    user_email: identity.email,
    token_hash: await sha256Hex(token),
    label,
    created_at: created,
    expires_at: expires,
  });
  return token;
}

function accessPair(env: Env): { id: string; secret: string } {
  const id = env.ACCESS_CLIENT_ID?.trim() ?? "";
  const secret = env.ACCESS_CLIENT_SECRET?.trim() ?? "";
  if (!id || !secret) {
    return { id: "", secret: "" };
  }
  return { id, secret };
}

export async function handleAppLogin(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const identity = await authenticateAccess(request, env, ctx);
  if (!identity) {
    return missingIdentityPage();
  }

  const url = new URL(request.url);
  const state = sanitizeState(url.searchParams.get("state"));
  const token = await issueAppToken(env, identity, "Android");
  const pair = accessPair(env);
  const redirectUrl = buildAppLoginRedirect(token, state, pair.id, pair.secret);
  if (request.method === "HEAD") {
    return new Response(null, {
      status: 302,
      headers: { "Cache-Control": "no-store", Location: redirectUrl },
    });
  }
  return successPage(redirectUrl);
}
