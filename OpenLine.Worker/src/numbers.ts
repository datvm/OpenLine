import {
  getNumber,
  insertNumber,
  isE164,
  listNumbers,
  nowIso,
  upsertInboundNumber,
  type NumberRow,
} from "./db";
import { bootstrapPhoneNumber } from "./telephony";

export async function ensureNumbers(env: Env): Promise<NumberRow[]> {
  const existing = await listNumbers(env.DB);
  if (existing.length > 0) {
    return existing;
  }
  const seed = bootstrapPhoneNumber(env);
  if (!seed || !isE164(seed)) {
    return [];
  }
  await insertNumber(env.DB, {
    e164: seed,
    label: null,
    isDefault: true,
    createdAt: nowIso(),
  });
  return listNumbers(env.DB);
}

export async function noteInboundTo(env: Env, to: string | undefined): Promise<string> {
  const trimmed = (to ?? "").trim();
  if (isE164(trimmed)) {
    await upsertInboundNumber(env.DB, trimmed, nowIso());
    return trimmed;
  }
  const fallback = await resolveDefaultFrom(env);
  return trimmed || fallback || "";
}

export async function resolveDefaultFrom(env: Env): Promise<string | null> {
  const rows = await ensureNumbers(env);
  const listed = rows.find((row) => row.is_default) ?? rows[0];
  if (listed) {
    return listed.e164;
  }
  const seed = bootstrapPhoneNumber(env);
  return seed && isE164(seed) ? seed : null;
}

export type FromResult = { ok: true; from: string } | { ok: false; error: string; status: number };

export async function requireOutboundFrom(env: Env, from: string | undefined): Promise<FromResult> {
  await ensureNumbers(env);
  const trimmed = (from ?? "").trim();
  if (!trimmed) {
    const fallback = await resolveDefaultFrom(env);
    if (!fallback) {
      return {
        ok: false,
        error: "No From number is configured. Open Settings, Admin Config, Provider, save credentials, and load numbers from your carrier.",
        status: 400,
      };
    }
    return { ok: true, from: fallback };
  }
  if (!isE164(trimmed)) {
    return { ok: false, error: "from must be an E.164 number.", status: 400 };
  }
  const row = await getNumber(env.DB, trimmed);
  if (!row) {
    return { ok: false, error: "from is not a household number.", status: 400 };
  }
  return { ok: true, from: row.e164 };
}

export async function defaultOrListedFrom(env: Env, candidate: string | undefined): Promise<string | null> {
  const trimmed = (candidate ?? "").trim();
  if (trimmed && isE164(trimmed)) {
    const row = await getNumber(env.DB, trimmed);
    if (row) {
      return row.e164;
    }
  }
  return resolveDefaultFrom(env);
}
