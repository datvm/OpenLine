import { isE164, nowIso } from "./db";
import { parseServiceAccountJson } from "./fcm";
import { parseGoogleServicesJson } from "./firebase-android";

const FIELDS = {
  telephonyProvider: { env: "TELEPHONY_PROVIDER", secret: false },
  twilioAccountSid: { env: "TWILIO_ACCOUNT_SID", secret: false },
  twilioAuthToken: { env: "TWILIO_AUTH_TOKEN", secret: true },
  twilioApiKey: { env: "TWILIO_API_KEY", secret: false },
  twilioApiSecret: { env: "TWILIO_API_SECRET", secret: true },
  twilioTwimlAppSid: { env: "TWILIO_TWIML_APP_SID", secret: false },
  twilioPhoneNumber: { env: "TWILIO_PHONE_NUMBER", secret: false },
  twilioPublicOrigin: { env: "TWILIO_PUBLIC_ORIGIN", secret: false },
  twilioPushCredentialSid: { env: "TWILIO_PUSH_CREDENTIAL_SID", secret: false },
  firebaseGoogleServicesJson: { env: "FIREBASE_GOOGLE_SERVICES_JSON", secret: false },
  firebaseServiceAccountJson: { env: "FIREBASE_SERVICE_ACCOUNT_JSON", secret: true },
  signalwireSpace: { env: "SIGNALWIRE_SPACE", secret: false },
  signalwireProjectId: { env: "SIGNALWIRE_PROJECT_ID", secret: false },
  signalwireApiToken: { env: "SIGNALWIRE_API_TOKEN", secret: true },
  signalwireSigningKey: { env: "SIGNALWIRE_SIGNING_KEY", secret: true },
  signalwirePhoneNumber: { env: "SIGNALWIRE_PHONE_NUMBER", secret: false },
  signalwireApplicationSid: { env: "SIGNALWIRE_APPLICATION_SID", secret: false },
  signalwirePublicOrigin: { env: "SIGNALWIRE_PUBLIC_ORIGIN", secret: false },
  vapidPublicKey: { env: "VAPID_PUBLIC_KEY", secret: false },
  vapidPrivateKey: { env: "VAPID_PRIVATE_KEY", secret: true },
  vapidSubject: { env: "VAPID_SUBJECT", secret: false },
  geminiApiKey: { env: "GEMINI_API_KEY", secret: true },
} as const satisfies Record<string, { env: keyof Env; secret: boolean }>;

export type OperatorField = keyof typeof FIELDS;
type OperatorEnvKey = (typeof FIELDS)[OperatorField]["env"];
type SecretField = { [K in OperatorField]: (typeof FIELDS)[K]["secret"] extends true ? K : never }[OperatorField];
type PublicField = Exclude<OperatorField, SecretField>;

export const OPERATOR_FIELDS = Object.keys(FIELDS) as OperatorField[];

export function isSecretField(field: OperatorField): field is SecretField {
  return FIELDS[field].secret;
}

function isOperatorField(value: string): value is OperatorField {
  return Object.prototype.hasOwnProperty.call(FIELDS, value);
}

function fieldMaxLen(field: OperatorField): number {
  return field === "firebaseGoogleServicesJson" || field === "firebaseServiceAccountJson"
    ? OPERATOR_JSON_MAX_LEN
    : OPERATOR_VALUE_MAX_LEN;
}

/** Webhooks hit D1 for config at most this often per isolate. Other isolates see a save within this window. */
export const OPERATOR_CACHE_TTL_MS = 30_000;
export const OPERATOR_VALUE_MAX_LEN = 4096;
/** google-services.json can include extra iOS/web clients. */
export const OPERATOR_JSON_MAX_LEN = 32_768;
/** `openssl rand -base64 32` is 44 characters. */
export const OPERATOR_SECRET_KEY_MIN_LEN = 32;

export type OperatorSource = "env" | "db" | "unset";

export type OperatorState = {
  values: Partial<Record<OperatorField, string>>;
  /** Secret rows that exist in D1 but cannot be decrypted with the current OPERATOR_SECRET_KEY. */
  unreadable: OperatorField[];
};

type PublicValues = { [K in PublicField]: string };
type SecretFlags = { [K in SecretField as `${K}Set`]: boolean };

export type OperatorPublic = PublicValues &
  SecretFlags & {
    sources: Record<OperatorField, OperatorSource>;
    secretKeyConfigured: boolean;
    unreadableSecrets: OperatorField[];
  };

export type OperatorPatch = {
  set: Partial<Record<OperatorField, string>>;
  clear: OperatorField[];
};

export type OperatorWrite = { field: OperatorField; value: string | null };

// ---------- encryption ----------

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let keyCache: { secret: string; key: Promise<CryptoKey> } | null = null;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function secretKeyString(env: Env): string {
  const raw = typeof env.OPERATOR_SECRET_KEY === "string" ? env.OPERATOR_SECRET_KEY.trim() : "";
  return raw.length >= OPERATOR_SECRET_KEY_MIN_LEN ? raw : "";
}

export function hasOperatorSecretKey(env: Env): boolean {
  return secretKeyString(env) !== "";
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("openline-operator-config"),
      info: encoder.encode("aes-256-gcm v1"),
    },
    material,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function operatorKey(env: Env): Promise<CryptoKey> | null {
  const secret = secretKeyString(env);
  if (!secret) {
    return null;
  }
  if (keyCache?.secret !== secret) {
    keyCache = { secret, key: deriveKey(secret) };
  }
  return keyCache.key;
}

/** `v1.<iv>.<ciphertext>`; the field name is bound as AAD so rows cannot be swapped between fields. */
export async function encryptOperatorSecret(key: CryptoKey, field: OperatorField, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(field) },
    key,
    encoder.encode(plaintext),
  );
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
}

export async function decryptOperatorSecret(key: CryptoKey, field: OperatorField, stored: string): Promise<string> {
  const [version, iv, data] = stored.split(".");
  if (version !== "v1" || !iv || !data) {
    throw new Error("unknown operator secret format");
  }
  const opened = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(iv), additionalData: encoder.encode(field) },
    key,
    fromBase64(data),
  );
  return decoder.decode(opened);
}

// ---------- load + cache ----------

type CacheEntry = { at: number; secret: string; state: OperatorState };
let stateCache: CacheEntry | null = null;

export function clearOperatorCache(): void {
  stateCache = null;
}

async function readOperatorState(env: Env): Promise<OperatorState> {
  const result = await env.DB.prepare(`SELECT key, value, is_secret FROM operator_config`).all<{
    key: string;
    value: string;
    is_secret: number;
  }>();
  const values: OperatorState["values"] = {};
  const unreadable: OperatorField[] = [];
  const keyPromise = operatorKey(env);
  const key = keyPromise ? await keyPromise : null;
  for (const row of result.results) {
    if (!isOperatorField(row.key)) {
      continue;
    }
    if (!isSecretField(row.key)) {
      values[row.key] = row.value;
      continue;
    }
    if (!key) {
      unreadable.push(row.key);
      continue;
    }
    try {
      values[row.key] = await decryptOperatorSecret(key, row.key, row.value);
    } catch {
      unreadable.push(row.key);
    }
  }
  if (unreadable.length > 0) {
    console.error(
      JSON.stringify({
        message: "operator secrets unreadable; check OPERATOR_SECRET_KEY",
        fields: unreadable,
        keyConfigured: key !== null,
      }),
    );
  }
  return { values, unreadable };
}

export async function loadOperatorState(env: Env, options: { fresh?: boolean } = {}): Promise<OperatorState> {
  const secret = secretKeyString(env);
  const now = Date.now();
  const cached = stateCache;
  if (!options.fresh && cached && cached.secret === secret && now - cached.at < OPERATOR_CACHE_TTL_MS) {
    return cached.state;
  }
  try {
    const state = await readOperatorState(env);
    stateCache = { at: now, secret, state };
    return state;
  } catch (error) {
    if (cached && cached.secret === secret && !options.fresh) {
      console.error(
        JSON.stringify({
          message: "operator config reload failed; serving cached copy",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return cached.state;
    }
    throw error;
  }
}

function envValue(env: Env, key: OperatorEnvKey): string {
  const value = env[key];
  return typeof value === "string" ? value.trim() : "";
}

function sourceOf(env: Env, state: OperatorState, field: OperatorField): OperatorSource {
  if (envValue(env, FIELDS[field].env)) {
    return "env";
  }
  return state.values[field]?.trim() ? "db" : "unset";
}

function effective(env: Env, state: OperatorState, field: OperatorField): string {
  return envValue(env, FIELDS[field].env) || state.values[field]?.trim() || "";
}

/** Worker env/secrets win; D1 fills only the names the Worker leaves empty. */
export function applyOperatorState(env: Env, state: OperatorState): Env {
  const overlay: Partial<Record<OperatorEnvKey, string>> = {};
  for (const field of OPERATOR_FIELDS) {
    const key = FIELDS[field].env;
    if (envValue(env, key)) {
      continue;
    }
    const stored = state.values[field]?.trim();
    if (stored) {
      overlay[key] = stored;
    }
  }
  return { ...env, ...overlay };
}

export async function withOperatorConfig(env: Env): Promise<Env> {
  return applyOperatorState(env, await loadOperatorState(env));
}

export function toOperatorPublic(env: Env, state: OperatorState): OperatorPublic {
  const out: Record<string, unknown> = {};
  const sources = {} as Record<OperatorField, OperatorSource>;
  for (const field of OPERATOR_FIELDS) {
    sources[field] = sourceOf(env, state, field);
    if (isSecretField(field)) {
      out[`${field}Set`] = sources[field] !== "unset";
    } else {
      out[field] = effective(env, state, field);
    }
  }
  out.telephonyProvider = (out.telephonyProvider as string) || "twilio";
  out.sources = sources;
  out.secretKeyConfigured = hasOperatorSecretKey(env);
  out.unreadableSecrets = state.unreadable;
  return out as OperatorPublic;
}

// ---------- PUT ----------

export function parseOperatorPatch(body: unknown): { ok: true; patch: OperatorPatch } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Invalid JSON" };
  }
  const record = body as Record<string, unknown>;
  const patch: OperatorPatch = { set: {}, clear: [] };
  for (const field of OPERATOR_FIELDS) {
    const value = record[field];
    if (value === undefined || value === null) {
      continue;
    }
    if (typeof value !== "string") {
      return { ok: false, error: `${field} must be a string.` };
    }
    if (value.length > fieldMaxLen(field)) {
      return { ok: false, error: `${field} is too long.` };
    }
    patch.set[field] = value;
  }
  if (record.clear !== undefined && record.clear !== null) {
    if (!Array.isArray(record.clear)) {
      return { ok: false, error: "clear must be an array of field names." };
    }
    for (const name of record.clear) {
      if (typeof name !== "string" || !isOperatorField(name)) {
        return { ok: false, error: `Unknown field in clear: ${String(name)}` };
      }
      patch.clear.push(name);
    }
  }
  return { ok: true, patch };
}

function normalizeOrigin(raw: string, label: string): { ok: true; value: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: `${label} must be a valid http(s) URL.` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `${label} must be http or https.` };
  }
  return { ok: true, value: parsed.origin };
}

/**
 * Blank public fields delete the row. Blank secrets keep the stored value; name a secret in
 * `clear` to delete it.
 */
export function planOperatorWrites(patch: OperatorPatch): { ok: true; writes: OperatorWrite[] } | { ok: false; error: string } {
  const writes = new Map<OperatorField, string | null>();
  for (const field of OPERATOR_FIELDS) {
    const raw = patch.set[field];
    if (raw === undefined) {
      continue;
    }
    const value = raw.trim();
    if (!value) {
      if (!isSecretField(field)) {
        writes.set(field, null);
      }
      continue;
    }
    switch (field) {
      case "telephonyProvider": {
        const provider = value.toLowerCase();
        if (provider !== "twilio" && provider !== "signalwire") {
          return { ok: false, error: "Provider must be twilio or signalwire." };
        }
        writes.set(field, provider);
        break;
      }
      case "twilioPhoneNumber":
      case "signalwirePhoneNumber":
        if (!isE164(value)) {
          return { ok: false, error: `${field === "twilioPhoneNumber" ? "Twilio" : "SignalWire"} number must be E.164.` };
        }
        writes.set(field, value);
        break;
      case "twilioPublicOrigin":
      case "signalwirePublicOrigin": {
        const origin = normalizeOrigin(value, field === "twilioPublicOrigin" ? "Twilio public origin" : "SignalWire public origin");
        if (!origin.ok) {
          return origin;
        }
        writes.set(field, origin.value);
        break;
      }
      case "firebaseGoogleServicesJson": {
        const parsed = parseGoogleServicesJson(value);
        if (!parsed.ok) {
          return parsed;
        }
        writes.set(field, value);
        break;
      }
      case "firebaseServiceAccountJson": {
        const parsed = parseServiceAccountJson(value);
        if (!parsed.ok) {
          return parsed;
        }
        writes.set(field, value);
        break;
      }
      default:
        writes.set(field, value);
    }
  }
  for (const field of patch.clear) {
    writes.set(field, null);
  }
  return { ok: true, writes: [...writes].map(([field, value]) => ({ field, value })) };
}

export async function saveOperatorWrites(
  env: Env,
  writes: OperatorWrite[],
  updatedBy: string,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (writes.length === 0) {
    return { ok: true };
  }
  const needsKey = writes.some((write) => write.value !== null && isSecretField(write.field));
  const keyPromise = operatorKey(env);
  if (needsKey && !keyPromise) {
    return {
      ok: false,
      status: 503,
      error: "Set the OPERATOR_SECRET_KEY Worker secret (32+ characters) before saving secrets.",
    };
  }
  const key = keyPromise ? await keyPromise : null;
  const at = nowIso();
  const statements: D1PreparedStatement[] = [];
  for (const write of writes) {
    if (write.value === null) {
      statements.push(env.DB.prepare(`DELETE FROM operator_config WHERE key = ?`).bind(write.field));
      continue;
    }
    const secret = isSecretField(write.field);
    const stored = secret ? await encryptOperatorSecret(key!, write.field, write.value) : write.value;
    statements.push(
      env.DB
        .prepare(
          `INSERT INTO operator_config (key, value, is_secret, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             value = excluded.value,
             is_secret = excluded.is_secret,
             updated_at = excluded.updated_at,
             updated_by = excluded.updated_by`,
        )
        .bind(write.field, stored, secret ? 1 : 0, at, updatedBy),
    );
  }
  await env.DB.batch(statements);
  clearOperatorCache();
  return { ok: true };
}
