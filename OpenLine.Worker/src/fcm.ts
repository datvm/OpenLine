/** Firebase Cloud Messaging HTTP v1. Data-only high-priority messages wake Android after a swipe-kill. */

export type FirebaseServiceAccount = {
  projectId: string;
  clientEmail: string;
  privateKey: string;
};

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const encoder = new TextEncoder();

let cachedAccess: { token: string; expMs: number } | null = null;

export function parseServiceAccountJson(
  raw: string,
): { ok: true; account: FirebaseServiceAccount } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Firebase service-account JSON must be valid JSON." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Firebase service-account JSON must be an object." };
  }
  const row = parsed as Record<string, unknown>;
  const type = typeof row.type === "string" ? row.type.trim() : "";
  const projectId = typeof row.project_id === "string" ? row.project_id.trim() : "";
  const clientEmail = typeof row.client_email === "string" ? row.client_email.trim() : "";
  const privateKey = typeof row.private_key === "string" ? row.private_key : "";
  if (type && type !== "service_account") {
    return { ok: false, error: "Paste the Firebase service-account JSON, not google-services.json." };
  }
  if (!projectId || !clientEmail || !privateKey.includes("BEGIN PRIVATE KEY")) {
    return {
      ok: false,
      error: "Firebase service-account JSON needs project_id, client_email, and a PKCS8 private_key.",
    };
  }
  return { ok: true, account: { projectId, clientEmail, privateKey } };
}

export function serviceAccountFromEnv(env: Env): FirebaseServiceAccount | null {
  const raw = env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ?? "";
  if (!raw) return null;
  const parsed = parseServiceAccountJson(raw);
  return parsed.ok ? parsed.account : null;
}

export function androidWakePush(env: Env): boolean {
  return serviceAccountFromEnv(env) !== null;
}

export function fcmEndpoint(token: string): string {
  const value = token.trim();
  return value.startsWith("fcm:") ? value : `fcm:${value}`;
}

export function fcmTokenFromEndpoint(endpoint: string): string | null {
  if (!endpoint.startsWith("fcm:")) return null;
  const token = endpoint.slice(4).trim();
  return token || null;
}

export async function sendFcmData(
  env: Env,
  token: string,
  data: Record<string, string>,
): Promise<void> {
  const account = serviceAccountFromEnv(env);
  if (!account) {
    throw new Error("Firebase service-account JSON is not configured.");
  }
  const access = await accessToken(account);
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.projectId)}/messages:send`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${access}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token,
          data,
          android: { priority: "high" },
        },
      }),
    },
  );
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`FCM ${response.status}: ${body.slice(0, 300)}`);
  }
}

async function accessToken(account: FirebaseServiceAccount): Promise<string> {
  const now = Date.now();
  if (cachedAccess && cachedAccess.expMs - 60_000 > now) {
    return cachedAccess.token;
  }
  const assertion = await signJwt(account);
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${encodeURIComponent(assertion)}`,
  });
  const payload = (await response.json()) as { access_token?: unknown; expires_in?: unknown; error?: unknown };
  if (!response.ok || typeof payload.access_token !== "string") {
    throw new Error(`Google OAuth failed (${response.status}).`);
  }
  const ttlSec = typeof payload.expires_in === "number" ? payload.expires_in : 3600;
  cachedAccess = { token: payload.access_token, expMs: now + ttlSec * 1000 };
  return payload.access_token;
}

async function signJwt(account: FirebaseServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = b64url(
    encoder.encode(
      JSON.stringify({
        iss: account.clientEmail,
        scope: FCM_SCOPE,
        aud: TOKEN_URL,
        iat: now,
        exp: now + 3600,
      }),
    ),
  );
  const unsigned = `${header}.${claims}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(account.privateKey),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned));
  return `${unsigned}.${b64url(new Uint8Array(signature))}`;
}

function pemToDer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
