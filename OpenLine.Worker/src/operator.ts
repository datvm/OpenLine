import { getSetting, isE164, setSetting } from "./db";

export const OPERATOR_SETTING_KEY = "operator_json";

export type OperatorStored = {
  telephonyProvider?: string;
  twilioAccountSid?: string;
  twilioAuthToken?: string;
  twilioApiKey?: string;
  twilioApiSecret?: string;
  twilioTwimlAppSid?: string;
  twilioPhoneNumber?: string;
  twilioPublicOrigin?: string;
  twilioPushCredentialSid?: string;
  signalwireSpace?: string;
  signalwireProjectId?: string;
  signalwireApiToken?: string;
  signalwireSigningKey?: string;
  signalwirePhoneNumber?: string;
  signalwireApplicationSid?: string;
  signalwirePublicOrigin?: string;
  signalwireDial?: string;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  vapidSubject?: string;
  geminiApiKey?: string;
};

const FIELD_ENV = {
  telephonyProvider: "TELEPHONY_PROVIDER",
  twilioAccountSid: "TWILIO_ACCOUNT_SID",
  twilioAuthToken: "TWILIO_AUTH_TOKEN",
  twilioApiKey: "TWILIO_API_KEY",
  twilioApiSecret: "TWILIO_API_SECRET",
  twilioTwimlAppSid: "TWILIO_TWIML_APP_SID",
  twilioPhoneNumber: "TWILIO_PHONE_NUMBER",
  twilioPublicOrigin: "TWILIO_PUBLIC_ORIGIN",
  twilioPushCredentialSid: "TWILIO_PUSH_CREDENTIAL_SID",
  signalwireSpace: "SIGNALWIRE_SPACE",
  signalwireProjectId: "SIGNALWIRE_PROJECT_ID",
  signalwireApiToken: "SIGNALWIRE_API_TOKEN",
  signalwireSigningKey: "SIGNALWIRE_SIGNING_KEY",
  signalwirePhoneNumber: "SIGNALWIRE_PHONE_NUMBER",
  signalwireApplicationSid: "SIGNALWIRE_APPLICATION_SID",
  signalwirePublicOrigin: "SIGNALWIRE_PUBLIC_ORIGIN",
  signalwireDial: "SIGNALWIRE_DIAL",
  vapidPublicKey: "VAPID_PUBLIC_KEY",
  vapidPrivateKey: "VAPID_PRIVATE_KEY",
  vapidSubject: "VAPID_SUBJECT",
  geminiApiKey: "GEMINI_API_KEY",
} as const satisfies Record<keyof OperatorStored, keyof Env>;

type OperatorEnvKey = (typeof FIELD_ENV)[keyof typeof FIELD_ENV];

const SECRET_FIELDS = new Set<keyof OperatorStored>([
  "twilioAuthToken",
  "twilioApiSecret",
  "signalwireApiToken",
  "signalwireSigningKey",
  "vapidPrivateKey",
  "geminiApiKey",
]);

const PUBLIC_FIELDS = (Object.keys(FIELD_ENV) as Array<keyof OperatorStored>).filter(
  (field) => !SECRET_FIELDS.has(field),
);

export type OperatorPublic = {
  telephonyProvider: string;
  twilioAccountSid: string;
  twilioAuthTokenSet: boolean;
  twilioApiKey: string;
  twilioApiSecretSet: boolean;
  twilioTwimlAppSid: string;
  twilioPhoneNumber: string;
  twilioPublicOrigin: string;
  twilioPushCredentialSid: string;
  signalwireSpace: string;
  signalwireProjectId: string;
  signalwireApiTokenSet: boolean;
  signalwireSigningKeySet: boolean;
  signalwirePhoneNumber: string;
  signalwireApplicationSid: string;
  signalwirePublicOrigin: string;
  signalwireDial: string;
  vapidPublicKey: string;
  vapidPrivateKeySet: boolean;
  vapidSubject: string;
  geminiApiKeySet: boolean;
};

export type OperatorPatch = Partial<Record<keyof OperatorStored, string | null>>;

function envString(env: Env, key: OperatorEnvKey): string {
  const value = env[key];
  return typeof value === "string" ? value.trim() : "";
}

function resolvedValue(stored: OperatorStored, env: Env, field: keyof OperatorStored): string {
  const fromDb = stored[field]?.trim() ?? "";
  if (fromDb) {
    return fromDb;
  }
  return envString(env, FIELD_ENV[field]);
}

export async function readOperatorStored(db: D1Database): Promise<OperatorStored> {
  const raw = await getSetting(db, OPERATOR_SETTING_KEY);
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const stored: OperatorStored = {};
    for (const field of Object.keys(FIELD_ENV) as Array<keyof OperatorStored>) {
      const value = (parsed as Record<string, unknown>)[field];
      if (typeof value === "string") {
        stored[field] = value;
      }
    }
    return stored;
  } catch {
    return {};
  }
}

export async function writeOperatorStored(db: D1Database, stored: OperatorStored): Promise<void> {
  await setSetting(db, OPERATOR_SETTING_KEY, JSON.stringify(stored));
}

export async function withOperatorSecrets(env: Env): Promise<Env> {
  const stored = await readOperatorStored(env.DB);
  const overlay: Partial<Record<OperatorEnvKey, string>> = {};
  for (const field of Object.keys(FIELD_ENV) as Array<keyof OperatorStored>) {
    const value = stored[field]?.trim();
    if (value) {
      overlay[FIELD_ENV[field]] = value;
    }
  }
  return { ...env, ...overlay };
}

export function toOperatorPublic(env: Env, stored: OperatorStored): OperatorPublic {
  return {
    telephonyProvider: resolvedValue(stored, env, "telephonyProvider") || "twilio",
    twilioAccountSid: resolvedValue(stored, env, "twilioAccountSid"),
    twilioAuthTokenSet: Boolean(resolvedValue(stored, env, "twilioAuthToken")),
    twilioApiKey: resolvedValue(stored, env, "twilioApiKey"),
    twilioApiSecretSet: Boolean(resolvedValue(stored, env, "twilioApiSecret")),
    twilioTwimlAppSid: resolvedValue(stored, env, "twilioTwimlAppSid"),
    twilioPhoneNumber: resolvedValue(stored, env, "twilioPhoneNumber"),
    twilioPublicOrigin: resolvedValue(stored, env, "twilioPublicOrigin"),
    twilioPushCredentialSid: resolvedValue(stored, env, "twilioPushCredentialSid"),
    signalwireSpace: resolvedValue(stored, env, "signalwireSpace"),
    signalwireProjectId: resolvedValue(stored, env, "signalwireProjectId"),
    signalwireApiTokenSet: Boolean(resolvedValue(stored, env, "signalwireApiToken")),
    signalwireSigningKeySet: Boolean(resolvedValue(stored, env, "signalwireSigningKey")),
    signalwirePhoneNumber: resolvedValue(stored, env, "signalwirePhoneNumber"),
    signalwireApplicationSid: resolvedValue(stored, env, "signalwireApplicationSid"),
    signalwirePublicOrigin: resolvedValue(stored, env, "signalwirePublicOrigin"),
    signalwireDial: resolvedValue(stored, env, "signalwireDial"),
    vapidPublicKey: resolvedValue(stored, env, "vapidPublicKey"),
    vapidPrivateKeySet: Boolean(resolvedValue(stored, env, "vapidPrivateKey")),
    vapidSubject: resolvedValue(stored, env, "vapidSubject"),
    geminiApiKeySet: Boolean(resolvedValue(stored, env, "geminiApiKey")),
  };
}

function parseHttpUrl(raw: string, label: string): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: "" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `${label} must be a valid http(s) URL.` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `${label} must be http or https.` };
  }
  return { ok: true, value: parsed.href.replace(/\/$/, "") };
}

export function applyOperatorPatch(
  stored: OperatorStored,
  patch: OperatorPatch,
): { ok: true; stored: OperatorStored } | { ok: false; error: string } {
  const next: OperatorStored = { ...stored };

  if ("telephonyProvider" in patch && patch.telephonyProvider !== undefined && patch.telephonyProvider !== null) {
    const value = patch.telephonyProvider.trim().toLowerCase();
    if (!value) {
      delete next.telephonyProvider;
    } else if (value === "twilio" || value === "signalwire") {
      next.telephonyProvider = value;
    } else {
      return { ok: false, error: "Provider must be twilio or signalwire." };
    }
  }

  for (const field of ["twilioPhoneNumber", "signalwirePhoneNumber"] as const) {
    if (!(field in patch) || patch[field] === undefined || patch[field] === null) {
      continue;
    }
    const value = patch[field]!.trim();
    if (!value) {
      delete next[field];
      continue;
    }
    if (!isE164(value)) {
      return { ok: false, error: `${field === "twilioPhoneNumber" ? "Twilio" : "SignalWire"} number must be E.164.` };
    }
    next[field] = value;
  }

  for (const field of ["twilioPublicOrigin", "signalwirePublicOrigin"] as const) {
    if (!(field in patch) || patch[field] === undefined || patch[field] === null) {
      continue;
    }
    const parsed = parseHttpUrl(patch[field]!, field === "twilioPublicOrigin" ? "Twilio public origin" : "SignalWire public origin");
    if (!parsed.ok) {
      return parsed;
    }
    if (!parsed.value) {
      delete next[field];
    } else {
      next[field] = parsed.value;
    }
  }

  const remainingPublic = PUBLIC_FIELDS.filter(
    (field) =>
      field !== "telephonyProvider" &&
      field !== "twilioPhoneNumber" &&
      field !== "signalwirePhoneNumber" &&
      field !== "twilioPublicOrigin" &&
      field !== "signalwirePublicOrigin",
  );
  for (const field of remainingPublic) {
    if (!(field in patch) || patch[field] === undefined || patch[field] === null) {
      continue;
    }
    const value = patch[field]!.trim();
    if (!value) {
      delete next[field];
    } else {
      next[field] = value;
    }
  }

  for (const field of SECRET_FIELDS) {
    if (!(field in patch) || patch[field] === undefined || patch[field] === null) {
      continue;
    }
    const value = patch[field]!.trim();
    if (!value) {
      continue;
    }
    next[field] = value;
  }

  return { ok: true, stored: next };
}

export function parseOperatorPatch(body: unknown): { ok: true; patch: OperatorPatch } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Invalid JSON" };
  }
  const patch: OperatorPatch = {};
  const record = body as Record<string, unknown>;
  for (const field of Object.keys(FIELD_ENV) as Array<keyof OperatorStored>) {
    if (!(field in record)) {
      continue;
    }
    const value = record[field];
    if (value === null) {
      patch[field] = null;
      continue;
    }
    if (typeof value !== "string") {
      return { ok: false, error: `${field} must be a string.` };
    }
    patch[field] = value;
  }
  return { ok: true, patch };
}
