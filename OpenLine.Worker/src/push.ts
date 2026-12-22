import { listPushClients, type PushClientRow } from "./db";
import { androidWakePush, fcmTokenFromEndpoint, sendFcmData } from "./fcm";

export type PushKind = "incoming_call" | "call_ended" | "sms" | "voicemail" | "agent_message";

export type PushPayload = {
  type: PushKind;
  title?: string;
  body?: string;
  url?: string;
  [key: string]: unknown;
};

type NotifyPrefs = Pick<PushClientRow, "notify_sms" | "notify_calls" | "do_not_ring">;

/**
 * Per-user fanout. Do-not-ring mutes this user's devices only:
 * other household members still receive incoming-call push.
 * Voicemail stays on notify_calls — the call is already over.
 */
export function userReceivesPush(prefs: NotifyPrefs, kind: PushKind): boolean {
  if (kind === "sms") {
    return prefs.notify_sms !== 0;
  }
  if (kind === "voicemail" || kind === "agent_message") {
    return prefs.notify_calls !== 0;
  }
  // incoming_call and call_ended: same devices that were ringing.
  return prefs.notify_calls !== 0 && prefs.do_not_ring === 0;
}

type Subscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

type Vapid = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

const encoder = new TextEncoder();
const MAX_PLAINTEXT = 3993;

function toB64u(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64u(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  return Uint8Array.from(atob(padded + pad), (char) => char.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function signVapidJwt(
  claims: { aud: string; exp: number; sub: string },
  vapid: Vapid,
): Promise<string> {
  const pub = fromB64u(vapid.publicKey);
  if (pub.length !== 65 || pub[0] !== 4) {
    throw new Error("VAPID public key must be a 65-byte uncompressed P-256 point");
  }
  const key = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: toB64u(pub.slice(1, 33)),
      y: toB64u(pub.slice(33)),
      d: vapid.privateKey,
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const unsigned = `${toB64u(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })))}.${toB64u(
    encoder.encode(JSON.stringify(claims)),
  )}`;
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(unsigned));
  return `${unsigned}.${toB64u(new Uint8Array(sig))}`;
}

async function vapidAuthorization(endpoint: string, vapid: Vapid): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
  const jwt = await signVapidJwt({ aud: new URL(endpoint).origin, exp, sub: vapid.subject }, vapid);
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8),
  );
}

async function encryptPayload(plaintext: Uint8Array, sub: Subscription): Promise<Uint8Array> {
  if (plaintext.length > MAX_PLAINTEXT) {
    throw new Error(`payload is ${plaintext.length} bytes, max ${MAX_PLAINTEXT}`);
  }
  const uaPublic = fromB64u(sub.keys.p256dh);
  const authSecret = fromB64u(sub.keys.auth);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const as = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  if (!("privateKey" in as) || !("publicKey" in as)) {
    throw new Error("expected ECDH key pair");
  }
  const rawPublic = await crypto.subtle.exportKey("raw", as.publicKey);
  if (!(rawPublic instanceof ArrayBuffer)) {
    throw new Error("expected raw ECDH public key");
  }
  const asPublic = new Uint8Array(rawPublic);
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = { name: "ECDH", $public: uaKey, public: uaKey } as SubtleCryptoDeriveKeyAlgorithm;
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(ecdh, as.privateKey, 256));

  const ikm = await hkdf(authSecret, ecdhSecret, concat(encoder.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    aes,
    concat(plaintext, new Uint8Array([2])),
  );

  const header = new Uint8Array(86);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = 65;
  header.set(asPublic, 21);
  return concat(header, new Uint8Array(ciphertext));
}

async function sendPush(sub: Subscription, payload: string, vapid: Vapid): Promise<void> {
  const body = await encryptPayload(encoder.encode(payload), sub);
  const response = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidAuthorization(sub.endpoint, vapid),
      TTL: "86400",
      Urgency: "high",
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
    },
    body,
  });
  if (!response.ok && response.status !== 201) {
    console.error(
      JSON.stringify({
        message: "web push rejected",
        status: response.status,
        endpoint: sub.endpoint,
      }),
    );
  }
}

function formatPhone(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    return "Unknown";
  }
  const trimmed = value.trim();
  if (/^client:/i.test(trimmed)) {
    return trimmed.replace(/^client:/i, "") || "OpenLine";
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    return `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  return value.trim();
}

function preview(value: unknown, fallback: string): string {
  if (typeof value !== "string") {
    return fallback;
  }
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) {
    return fallback;
  }
  return text.length > 180 ? `${text.slice(0, 177)}…` : text;
}

function messageUrl(conversationId: unknown): string {
  if (typeof conversationId !== "string" || !/^[0-9a-f-]{36}$/i.test(conversationId)) {
    return "/messages";
  }
  return `/messages/${conversationId}`;
}

function voicemailBody(payload: PushPayload): string {
  const who = formatPhone(payload.fromE164);
  const duration = payload.durationSec;
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) {
    return who;
  }
  const total = Math.floor(duration);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  const clock = mins > 0 ? `${mins}:${secs.toString().padStart(2, "0")}` : `${secs}s`;
  return `${who} · ${clock}`;
}

/** Fields the service worker reads: title, body, and a same-origin deep link. */
export function notificationFields(payload: PushPayload): { title: string; body: string; url: string } {
  if (payload.type === "sms") {
    const who = formatPhone(payload.fromE164);
    return {
      title: who === "Unknown" ? "New message" : `Text from ${who}`,
      body: preview(payload.body, "New text message"),
      url: messageUrl(payload.conversationId),
    };
  }
  if (payload.type === "voicemail") {
    return {
      title: "New voicemail",
      body: voicemailBody(payload),
      url: "/voicemail",
    };
  }
  if (payload.type === "agent_message") {
    return {
      title: preview(payload.title, "OpenLine assistant"),
      body: preview(payload.body, "Assistant finished a call."),
      url: typeof payload.url === "string" && payload.url.startsWith("/") ? payload.url : "/calls",
    };
  }
  if (payload.type === "call_ended") {
    return {
      title: "Call ended",
      body: formatPhone(payload.fromE164),
      url: "/calls",
    };
  }
  return {
    title: "Incoming call",
    body: formatPhone(payload.fromE164),
    url: "/calls",
  };
}

export function pushJson(payload: PushPayload): PushPayload {
  return { ...payload, ...notificationFields(payload) };
}

function vapidFromEnv(env: Env): Vapid | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) {
    return null;
  }
  return { publicKey, privateKey, subject };
}

export async function notifyAll(env: Env, payload: PushPayload, exceptIdentity?: string | null): Promise<void> {
  const vapid = vapidFromEnv(env);
  const canFcm = androidWakePush(env);
  if (!vapid && !canFcm) {
    console.error(JSON.stringify({ message: "push skipped: missing VAPID secrets and Firebase service account" }));
    return;
  }

  let clients;
  try {
    const skip = (exceptIdentity ?? "").trim();
    const subscribed = await listPushClients(env.DB);
    clients = subscribed.filter(
      (client) => userReceivesPush(client, payload.type) && (!skip || client.identity !== skip),
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "push client list failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return;
  }

  const filled = pushJson(payload);
  const body = JSON.stringify(filled);
  const data = fcmData(filled);
  await Promise.all(
    clients.map(async (client) => {
      const endpoint = client.push_endpoint as string;
      const token = fcmTokenFromEndpoint(endpoint);
      try {
        if (token) {
          if (!canFcm) {
            console.error(JSON.stringify({ message: "fcm skipped: missing Firebase service-account JSON" }));
            return;
          }
          await sendFcmData(env, token, data);
          return;
        }
        if (!vapid) {
          console.error(JSON.stringify({ message: "web push skipped: missing VAPID secrets" }));
          return;
        }
        await sendPush(
          {
            endpoint,
            keys: {
              p256dh: client.push_p256dh as string,
              auth: client.push_auth as string,
            },
          },
          body,
          vapid,
        );
      } catch (error) {
        console.error(
          JSON.stringify({
            message: token ? "fcm send failed" : "web push send failed",
            identity: client.identity,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }),
  );
}

function fcmData(payload: PushPayload): Record<string, string> {
  const data: Record<string, string> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value == null) continue;
    data[key] = typeof value === "string" ? value : String(value);
  }
  return data;
}
