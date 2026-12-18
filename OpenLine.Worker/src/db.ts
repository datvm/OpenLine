export type UserRole = "owner" | "member";

export type UserRow = {
  email: string;
  name: string | null;
  agent_prompt: string | null;
  notify_sms: number;
  notify_calls: number;
  do_not_ring: number;
  ring_timeout_sec: number;
  created_at: string;
  role: UserRole | string;
};

export type AppTokenRow = {
  id: string;
  user_email: string;
  token_hash: string;
  label: string | null;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
  revoked_at: string | null;
};

export type ClientRow = {
  id: string;
  user_email: string;
  identity: string;
  label: string | null;
  push_endpoint: string | null;
  push_p256dh: string | null;
  push_auth: string | null;
  last_seen: string | null;
  revoked_at: string | null;
  voice_active_at: string | null;
  fabric_address?: string | null;
};

export type ConversationRow = {
  id: string;
  peer_e164: string;
  last_message_at: string | null;
  last_body: string | null;
  /** Household seen. Null until someone opens the thread or sends a reply. */
  last_read_at: string | null;
  /** Present when the row was selected with the unread expression. 1 = unread. */
  unread?: number;
};

export type MessageDeliveryStatus =
  | "queued"
  | "sending"
  | "sent"
  | "delivered"
  | "undelivered"
  | "failed"
  | "received";

export type MessageRow = {
  id: string;
  conversation_id: string;
  direction: "inbound" | "outbound";
  from_e164: string;
  to_e164: string;
  body: string | null;
  twilio_sid: string | null;
  delivery_status: MessageDeliveryStatus;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
};

export type CallRow = {
  id: string;
  twilio_call_sid: string;
  direction: "inbound" | "outbound";
  from_e164: string | null;
  to_e164: string | null;
  status: "ringing" | "in-progress" | "completed" | "canceled" | "no-answer" | "voicemail" | "bot";
  answered_by_email: string | null;
  answered_by_identity: string | null;
  started_at: string | null;
  ended_at: string | null;
  duration_sec: number | null;
  updated_at: string;
  /** Twilio or SignalWire. Stays on the row so REST after cutover uses the original host. */
  provider?: "twilio" | "signalwire";
  /** Present on list/sync queries. Not a column. */
  agent_turn_count?: number;
};

export type VoicemailRow = {
  id: string;
  call_id: string;
  r2_key: string;
  duration_sec: number | null;
  created_at: string;
  listened_at: string | null;
  updated_at: string;
};

export type MeJson = {
  email: string;
  name: string | null;
  agentPrompt: string | null;
  notifySms: boolean;
  notifyCalls: boolean;
  doNotRing: boolean;
  ringTimeoutSec: number;
  holdMusicUrl: string;
  role: UserRole;
  isOwner: boolean;
};

export type ClientJson = {
  id: string;
  identity: string;
  label: string | null;
  userEmail: string;
  lastSeen: string | null;
  revokedAt: string | null;
};

export type ConversationJson = {
  id: string;
  peerE164: string;
  lastMessageAt: string | null;
  lastBody: string | null;
  lastReadAt: string | null;
  /** True when an inbound message is newer than the household last_read_at. */
  unread: boolean;
};

export type MessageJson = {
  id: string;
  conversationId: string;
  direction: "inbound" | "outbound";
  fromE164: string;
  toE164: string;
  body: string | null;
  twilioSid: string | null;
  deliveryStatus: MessageDeliveryStatus;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CallJson = {
  id: string;
  twilioCallSid: string;
  direction: "inbound" | "outbound";
  fromE164: string | null;
  toE164: string | null;
  status: CallRow["status"];
  answeredByEmail: string | null;
  answeredByIdentity: string | null;
  startedAt: string | null;
  endedAt: string | null;
  durationSec: number | null;
  updatedAt: string;
  agentTurnCount: number;
  provider?: "twilio" | "signalwire";
};

export type AgentTurnRow = {
  id: string;
  call_id: string;
  role: "caller" | "agent";
  body: string;
  created_at: string;
};

export type AgentTurnJson = {
  role: "caller" | "agent";
  text: string;
  createdAt: string;
};

export type VoicemailJson = {
  id: string;
  callId: string;
  durationSec: number | null;
  createdAt: string;
  listenedAt: string | null;
};

export type VoicemailListJson = VoicemailJson & {
  fromE164: string | null;
};

export type NumberRow = {
  e164: string;
  label: string | null;
  is_default: number;
  created_at: string;
};

export type NumberJson = {
  e164: string;
  label: string | null;
  isDefault: boolean;
};

export const E164_PATTERN = /^\+[1-9]\d{7,14}$/;
export const NUMBER_LABEL_MAX_LEN = 80;

export function isE164(value: string): boolean {
  return E164_PATTERN.test(value.trim());
}

export function toNumber(row: NumberRow): NumberJson {
  return {
    e164: row.e164,
    label: row.label,
    isDefault: row.is_default !== 0,
  };
}

export function nowIso(): string {
  return new Date().toISOString();
}

export const DEFAULT_HOLD_MUSIC_URL =
  "https://s3.amazonaws.com/com.twilio.sounds.music/BusyStrings.mp3";
export const HOLD_MUSIC_URL_MAX_LEN = 2048;

export function toMe(row: UserRow, holdMusicUrl: string): MeJson {
  const role = normalizeRole(row.role);
  return {
    email: row.email,
    name: row.name,
    notifySms: row.notify_sms !== 0,
    notifyCalls: row.notify_calls !== 0,
    doNotRing: row.do_not_ring !== 0,
    ringTimeoutSec: row.ring_timeout_sec,
    holdMusicUrl,
    agentPrompt: row.agent_prompt,
    role,
    isOwner: role === "owner",
  };
}

export function normalizeRole(value: string | null | undefined): UserRole {
  return value === "owner" ? "owner" : "member";
}

export function isOwner(row: Pick<UserRow, "role">): boolean {
  return normalizeRole(row.role) === "owner";
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function isEmail(value: string): boolean {
  return EMAIL_PATTERN.test(normalizeEmail(value));
}

export async function countOwners(db: D1Database): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'owner'`).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

export async function listUsers(db: D1Database): Promise<UserRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM users
       ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC, email ASC`,
    )
    .all<UserRow>();
  return result.results;
}

export type HouseholdUserJson = {
  email: string;
  name: string | null;
  role: UserRole;
  createdAt: string;
};

export function toHouseholdUser(row: UserRow): HouseholdUserJson {
  return {
    email: row.email,
    name: row.name,
    role: normalizeRole(row.role),
    createdAt: row.created_at,
  };
}

/** Synthetic users for Access service tokens whose name is not an email (see auth.ts). */
export const SERVICE_TOKEN_EMAIL_DOMAIN = "@access-token.openline";

export function isServiceTokenEmail(email: string): boolean {
  return email.endsWith(SERVICE_TOKEN_EMAIL_DOMAIN);
}

export type SetRoleResult =
  | { ok: true; user: UserRow }
  | { ok: false; status: number; error: string };

export async function setUserRole(db: D1Database, email: string, role: UserRole): Promise<SetRoleResult> {
  const normalized = normalizeEmail(email);
  if (!isEmail(normalized)) {
    return { ok: false, status: 400, error: "Email is not valid." };
  }
  if (role === "owner" && isServiceTokenEmail(normalized)) {
    return { ok: false, status: 400, error: "A service token cannot be an owner." };
  }
  let user = await getUser(db, normalized);
  if (!user) {
    user = await upsertUser(db, normalized, null);
  }
  if (normalizeRole(user.role) === role) {
    return { ok: true, user };
  }
  if (role === "owner") {
    await db.prepare(`UPDATE users SET role = 'owner' WHERE email = ?`).bind(normalized).run();
  } else {
    // One statement so two owners demoting each other at once cannot leave zero owners.
    const result = await db
      .prepare(
        `UPDATE users SET role = 'member'
         WHERE email = ? AND role = 'owner'
           AND (SELECT COUNT(*) FROM users WHERE role = 'owner') > 1`,
      )
      .bind(normalized)
      .run();
    if ((result.meta.changes ?? 0) === 0) {
      return { ok: false, status: 409, error: "At least one owner must remain." };
    }
  }
  const updated = await getUser(db, normalized);
  if (!updated) {
    return { ok: false, status: 500, error: "Could not update role." };
  }
  return { ok: true, user: updated };
}

export function toClient(row: ClientRow): ClientJson {
  return {
    id: row.id,
    identity: row.identity,
    label: row.label,
    userEmail: row.user_email,
    lastSeen: row.last_seen,
    revokedAt: row.revoked_at,
  };
}

export function toConversation(row: ConversationRow): ConversationJson {
  return {
    id: row.id,
    peerE164: row.peer_e164,
    lastMessageAt: row.last_message_at,
    lastBody: row.last_body,
    lastReadAt: row.last_read_at,
    unread: row.unread === 1,
  };
}

export function toMessage(row: MessageRow): MessageJson {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    direction: row.direction,
    fromE164: row.from_e164,
    toE164: row.to_e164,
    body: row.body,
    twilioSid: row.twilio_sid,
    deliveryStatus: row.delivery_status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toCall(row: CallRow): CallJson {
  return {
    id: row.id,
    twilioCallSid: row.twilio_call_sid,
    direction: row.direction,
    fromE164: row.from_e164,
    toE164: row.to_e164,
    status: row.status,
    answeredByEmail: row.answered_by_email,
    answeredByIdentity: row.answered_by_identity,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    durationSec: row.duration_sec,
    updatedAt: row.updated_at,
    agentTurnCount: row.agent_turn_count ?? 0,
    provider: row.provider === "signalwire" ? "signalwire" : "twilio",
  };
}

export function toVoicemail(
  row: Pick<VoicemailRow, "id" | "call_id" | "duration_sec" | "created_at" | "listened_at">,
): VoicemailJson {
  return {
    id: row.id,
    callId: row.call_id,
    durationSec: row.duration_sec,
    createdAt: row.created_at,
    listenedAt: row.listened_at,
  };
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function insertAppToken(
  db: D1Database,
  row: {
    id: string;
    user_email: string;
    token_hash: string;
    label: string | null;
    created_at: string;
    expires_at: string;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO app_tokens (id, user_email, token_hash, label, created_at, last_used_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, NULL)`,
    )
    .bind(row.id, row.user_email, row.token_hash, row.label, row.created_at, row.expires_at)
    .run();
}

export async function findValidAppTokenByHash(db: D1Database, tokenHash: string): Promise<AppTokenRow | null> {
  return db
    .prepare(
      `SELECT * FROM app_tokens
       WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?
       LIMIT 1`,
    )
    .bind(tokenHash, nowIso())
    .first<AppTokenRow>();
}

export async function revokeAppTokenByHash(db: D1Database, tokenHash: string, at: string): Promise<boolean> {
  const result = await db
    .prepare(`UPDATE app_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL`)
    .bind(at, tokenHash)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function upsertUser(
  db: D1Database,
  email: string,
  name?: string | null,
): Promise<UserRow> {
  const created = nowIso();
  // The first real user to appear claims owner in the same statement that inserts them,
  // so two simultaneous first logins cannot both become owner. Existing rows keep their role.
  await db
    .prepare(
      `INSERT INTO users (email, name, role, created_at)
       VALUES (
         ?1, ?2,
         CASE
           WHEN ?3 = 0 AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner') THEN 'owner'
           ELSE 'member'
         END,
         ?4
       )
       ON CONFLICT(email) DO UPDATE SET
         name = CASE
           WHEN users.name IS NULL OR users.name = '' THEN COALESCE(excluded.name, users.name)
           ELSE users.name
         END`,
    )
    .bind(email, name ?? null, isServiceTokenEmail(email) ? 1 : 0, created)
    .run();
  const row = await db.prepare(`SELECT * FROM users WHERE email = ?`).bind(email).first<UserRow>();
  if (!row) {
    throw new Error("user upsert failed");
  }
  return row;
}

export async function getUser(db: D1Database, email: string): Promise<UserRow | null> {
  return db.prepare(`SELECT * FROM users WHERE email = ?`).bind(email).first<UserRow>();
}

export async function updateUser(
  db: D1Database,
  email: string,
  patch: {
    name?: string;
    notifySms?: boolean;
    notifyCalls?: boolean;
    doNotRing?: boolean;
    ringTimeoutSec?: number;
    agentPrompt?: string | null;
  },
): Promise<UserRow> {
  const current = await getUser(db, email);
  if (!current) {
    throw new Error("user not found");
  }
  const name = patch.name !== undefined ? patch.name : current.name;
  const notifySms = patch.notifySms !== undefined ? (patch.notifySms ? 1 : 0) : current.notify_sms;
  const notifyCalls = patch.notifyCalls !== undefined ? (patch.notifyCalls ? 1 : 0) : current.notify_calls;
  const doNotRing = patch.doNotRing !== undefined ? (patch.doNotRing ? 1 : 0) : current.do_not_ring;
  const ringTimeoutSec =
    patch.ringTimeoutSec !== undefined ? patch.ringTimeoutSec : current.ring_timeout_sec;
  const agentPrompt = patch.agentPrompt !== undefined ? patch.agentPrompt : current.agent_prompt;

  await db
    .prepare(
      `UPDATE users
       SET name = ?, notify_sms = ?, notify_calls = ?, do_not_ring = ?, ring_timeout_sec = ?, agent_prompt = ?
       WHERE email = ?`,
    )
    .bind(name, notifySms, notifyCalls, doNotRing, ringTimeoutSec, agentPrompt, email)
    .run();

  if (patch.ringTimeoutSec !== undefined) {
    await db
      .prepare(
        `INSERT INTO settings (key, value) VALUES ('ring_timeout_sec', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .bind(String(patch.ringTimeoutSec))
      .run();
  }

  const updated = await getUser(db, email);
  if (!updated) {
    throw new Error("user update failed");
  }
  return updated;
}

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function getRingTimeoutSec(db: D1Database): Promise<number> {
  const raw = await getSetting(db, "ring_timeout_sec");
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 25;
}

export async function setSetting(db: D1Database, key: string, value: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .bind(key, value)
    .run();
}

export async function getHoldMusicUrl(db: D1Database): Promise<string> {
  const raw = (await getSetting(db, "hold_music_url"))?.trim() ?? "";
  return raw || DEFAULT_HOLD_MUSIC_URL;
}

export async function setHoldMusicUrl(db: D1Database, url: string): Promise<void> {
  const value = url.trim() || DEFAULT_HOLD_MUSIC_URL;
  await setSetting(db, "hold_music_url", value);
}

export async function insertClient(
  db: D1Database,
  row: Pick<ClientRow, "id" | "user_email" | "identity" | "label" | "last_seen">,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO clients (id, user_email, identity, label, last_seen)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(row.id, row.user_email, row.identity, row.label, row.last_seen)
    .run();
}

export async function listClients(db: D1Database): Promise<ClientRow[]> {
  const result = await db
    .prepare(`SELECT * FROM clients ORDER BY last_seen IS NULL, last_seen DESC, identity ASC`)
    .all<ClientRow>();
  return result.results;
}

export async function getClientById(db: D1Database, id: string): Promise<ClientRow | null> {
  return db.prepare(`SELECT * FROM clients WHERE id = ?`).bind(id).first<ClientRow>();
}

export async function getClientByIdentity(db: D1Database, identity: string): Promise<ClientRow | null> {
  return db.prepare(`SELECT * FROM clients WHERE identity = ?`).bind(identity).first<ClientRow>();
}

export async function revokeClient(db: D1Database, id: string, revokedAt: string): Promise<boolean> {
  const result = await db
    .prepare(`UPDATE clients SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
    .bind(revokedAt, id)
    .run();
  if ((result.meta.changes ?? 0) > 0) {
    return true;
  }
  const existing = await getClientById(db, id);
  return existing !== null;
}

export async function saveClientPush(
  db: D1Database,
  id: string,
  endpoint: string,
  p256dh: string,
  auth: string,
  lastSeen: string,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE clients
       SET push_endpoint = ?, push_p256dh = ?, push_auth = ?, last_seen = ?
       WHERE id = ? AND revoked_at IS NULL`,
    )
    .bind(endpoint, p256dh, auth, lastSeen, id)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function touchClient(db: D1Database, identity: string, lastSeen: string): Promise<void> {
  await db
    .prepare(`UPDATE clients SET last_seen = ? WHERE identity = ? AND revoked_at IS NULL`)
    .bind(lastSeen, identity)
    .run();
}

export async function setClientFabricAddress(
  db: D1Database,
  identity: string,
  fabricAddress: string | null,
): Promise<void> {
  await db
    .prepare(`UPDATE clients SET fabric_address = ? WHERE identity = ?`)
    .bind(fabricAddress, identity)
    .run();
}

/** Voice SDK registration heartbeat window. Incoming park does not require this. */
export const VOICE_ACTIVE_WINDOW_MS = 45_000;

export async function setClientVoiceActive(
  db: D1Database,
  id: string,
  userEmail: string,
  voiceActiveAt: string | null,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE clients
       SET voice_active_at = ?
       WHERE id = ? AND user_email = ? AND revoked_at IS NULL`,
    )
    .bind(voiceActiveAt, id, userEmail)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

/** Presence helper. Incoming park does not Dial this list. */
export async function listRingableIdentities(db: D1Database): Promise<string[]> {
  const cutoff = new Date(Date.now() - VOICE_ACTIVE_WINDOW_MS).toISOString();
  const result = await db
    .prepare(
      `SELECT c.identity AS identity
       FROM clients c
       JOIN users u ON u.email = c.user_email
       WHERE c.revoked_at IS NULL
         AND u.do_not_ring = 0
         AND c.voice_active_at IS NOT NULL
         AND c.voice_active_at >= ?
       ORDER BY c.last_seen IS NULL, c.last_seen DESC
       LIMIT 10`,
    )
    .bind(cutoff)
    .all<{ identity: string }>();
  return result.results.map((row) => row.identity);
}

export type PushClientRow = ClientRow & {
  notify_sms: number;
  notify_calls: number;
  do_not_ring: number;
};

/** Push subscriptions joined to the owning user's notification prefs. */
export async function listPushClients(db: D1Database): Promise<PushClientRow[]> {
  const result = await db
    .prepare(
      `SELECT c.*,
              u.notify_sms AS notify_sms,
              u.notify_calls AS notify_calls,
              u.do_not_ring AS do_not_ring
       FROM clients c
       JOIN users u ON u.email = c.user_email
       WHERE c.revoked_at IS NULL
         AND c.push_endpoint IS NOT NULL
         AND c.push_p256dh IS NOT NULL
         AND c.push_auth IS NOT NULL`,
    )
    .all<PushClientRow>();
  return result.results;
}

/** Household unread: an inbound message newer than conversations.last_read_at. */
const CONVERSATION_UNREAD_SQL = `CASE WHEN EXISTS (
         SELECT 1 FROM messages m
         WHERE m.conversation_id = c.id
           AND m.direction = 'inbound'
           AND m.created_at > COALESCE(c.last_read_at, '')
       ) THEN 1 ELSE 0 END`;

const CONVERSATION_SELECT = `SELECT c.*, ${CONVERSATION_UNREAD_SQL} AS unread FROM conversations c`;

const DELIVERY_RANK: Record<MessageDeliveryStatus, number> = {
  queued: 1,
  sending: 2,
  sent: 3,
  delivered: 4,
  received: 4,
  undelivered: 5,
  failed: 5,
};

/** Map Twilio MessageStatus onto the stored set. Unknown values are ignored. */
export function normalizeDeliveryStatus(raw: string | null | undefined): MessageDeliveryStatus | null {
  switch ((raw ?? "").trim().toLowerCase()) {
    case "accepted":
    case "scheduled":
    case "queued":
      return "queued";
    case "sending":
      return "sending";
    case "sent":
      return "sent";
    case "delivered":
    case "read":
    case "partially_delivered":
      return "delivered";
    case "receiving":
    case "received":
      return "received";
    case "undelivered":
    case "canceled":
    case "cancelled":
      return "undelivered";
    case "failed":
      return "failed";
    default:
      return null;
  }
}

export async function upsertConversation(
  db: D1Database,
  peerE164: string,
  lastMessageAt: string,
  lastBody: string,
  options?: { markRead?: boolean },
): Promise<ConversationRow> {
  const markRead = options?.markRead ? 1 : 0;
  const id = crypto.randomUUID();
  const row = await db
    .prepare(
      `INSERT INTO conversations (id, peer_e164, last_message_at, last_body, last_read_at)
       VALUES (?, ?, ?, ?, CASE WHEN ? THEN ? ELSE NULL END)
       ON CONFLICT(peer_e164) DO UPDATE SET
         last_message_at = excluded.last_message_at,
         last_body = excluded.last_body,
         last_read_at = CASE WHEN ? THEN excluded.last_message_at ELSE conversations.last_read_at END
       RETURNING *`,
    )
    .bind(id, peerE164, lastMessageAt, lastBody, markRead, lastMessageAt, markRead)
    .first<ConversationRow>();
  if (!row) {
    throw new Error("conversation upsert failed");
  }
  return row;
}

export async function insertMessage(db: D1Database, row: MessageRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO messages (
         id, conversation_id, direction, from_e164, to_e164, body, twilio_sid,
         delivery_status, error_code, error_message, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.conversation_id,
      row.direction,
      row.from_e164,
      row.to_e164,
      row.body,
      row.twilio_sid,
      row.delivery_status,
      row.error_code,
      row.error_message,
      row.created_at,
      row.updated_at,
    )
    .run();
}

/**
 * Apply a Twilio status callback without moving a message backwards
 * (delivered stays delivered; a later queued callback is ignored).
 * Failures may replace an in-progress status. Inbound rows are left alone.
 */
export async function updateMessageDelivery(
  db: D1Database,
  twilioSid: string,
  status: MessageDeliveryStatus,
  errorCode: string | null,
  errorMessage: string | null,
  updatedAt: string,
): Promise<boolean> {
  const failure = status === "failed" || status === "undelivered" ? 1 : 0;
  const result = await db
    .prepare(
      `UPDATE messages
       SET delivery_status = ?,
           error_code = CASE WHEN ? THEN ? ELSE NULL END,
           error_message = CASE WHEN ? THEN ? ELSE NULL END,
           updated_at = ?
       WHERE twilio_sid = ?
         AND direction = 'outbound'
         AND (
           CASE delivery_status
             WHEN 'queued' THEN 1
             WHEN 'sending' THEN 2
             WHEN 'sent' THEN 3
             WHEN 'delivered' THEN 4
             WHEN 'received' THEN 4
             WHEN 'undelivered' THEN 5
             WHEN 'failed' THEN 5
             ELSE 0
           END
         ) <= ?`,
    )
    .bind(status, failure, errorCode, failure, errorMessage, updatedAt, twilioSid, DELIVERY_RANK[status])
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function listConversations(db: D1Database): Promise<ConversationRow[]> {
  const result = await db
    .prepare(
      `${CONVERSATION_SELECT}
       ORDER BY c.last_message_at IS NULL, c.last_message_at DESC`,
    )
    .all<ConversationRow>();
  return result.results;
}

export async function getConversation(db: D1Database, id: string): Promise<ConversationRow | null> {
  return db.prepare(`${CONVERSATION_SELECT} WHERE c.id = ?`).bind(id).first<ConversationRow>();
}

/** Any household member opening the thread marks it seen for everyone. */
export async function markConversationRead(
  db: D1Database,
  id: string,
  readAt: string,
): Promise<ConversationRow | null> {
  await db.prepare(`UPDATE conversations SET last_read_at = ? WHERE id = ?`).bind(readAt, id).run();
  return getConversation(db, id);
}

export async function listMessages(db: D1Database, conversationId: string): Promise<MessageRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM messages
       WHERE conversation_id = ?
       ORDER BY created_at ASC`,
    )
    .bind(conversationId)
    .all<MessageRow>();
  return result.results;
}

export async function insertCall(
  db: D1Database,
  row: CallRow,
): Promise<boolean> {
  const provider = row.provider === "signalwire" ? "signalwire" : "twilio";
  const result = await db
    .prepare(
      `INSERT INTO calls (
         id, twilio_call_sid, direction, from_e164, to_e164, status,
         answered_by_email, answered_by_identity, started_at, ended_at, duration_sec, updated_at, provider
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(twilio_call_sid) DO NOTHING`,
    )
    .bind(
      row.id,
      row.twilio_call_sid,
      row.direction,
      row.from_e164,
      row.to_e164,
      row.status,
      row.answered_by_email,
      row.answered_by_identity,
      row.started_at,
      row.ended_at,
      row.duration_sec,
      row.updated_at,
      provider,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function getCallByTwilioSid(db: D1Database, twilioCallSid: string): Promise<CallRow | null> {
  return db
    .prepare(`SELECT * FROM calls WHERE twilio_call_sid = ?`)
    .bind(twilioCallSid)
    .first<CallRow>();
}

export type CallTransitionExtras = {
  updatedAt: string;
  answeredByEmail?: string | null;
  answeredByIdentity?: string | null;
  endedAt?: string | null;
  durationSec?: number | null;
  /** Extra WHERE: this identity already owns the live call. Sibling legs fail closed. */
  requireAnsweredByIdentity?: string;
};

/**
 * First-writer-wins call state machine. One conditional UPDATE; true iff this
 * caller won the row (`meta.changes > 0`). Losers must fail closed (empty TwiML
 * or 204; no Record, R2, or push).
 *
 * Legal inbound transitions on the parent `twilio_call_sid`:
 *   ringing     → in-progress | no-answer | canceled | voicemail | bot
 *   bot         → in-progress | completed | canceled
 *   no-answer   → voicemail     (only after a recording is stored)
 *   in-progress → completed     (bridged winner, or Answer Dial that never connected)
 *
 * `bot` is ConversationRelay on the parent Call (Twilio STT/TTS, text model).
 * Takeover is bot → in-progress, then Dial one Client. Twilio inbound park is
 * Dial answerOnBridge of an empty Queue, not Play.
 */
export async function transitionCall(
  db: D1Database,
  twilioCallSid: string,
  fromStatuses: readonly CallRow["status"][],
  toStatus: CallRow["status"],
  extras: CallTransitionExtras,
): Promise<boolean> {
  if (fromStatuses.length === 0) {
    return false;
  }

  const setClauses = ["status = ?", "updated_at = ?"];
  const binds: Array<string | number | null> = [toStatus, extras.updatedAt];

  if (extras.answeredByEmail !== undefined) {
    setClauses.push("answered_by_email = ?");
    binds.push(extras.answeredByEmail);
  }
  if (extras.answeredByIdentity !== undefined) {
    setClauses.push("answered_by_identity = ?");
    binds.push(extras.answeredByIdentity);
  }
  if (extras.endedAt !== undefined) {
    setClauses.push("ended_at = ?");
    binds.push(extras.endedAt);
  }
  if (extras.durationSec !== undefined) {
    setClauses.push("duration_sec = COALESCE(?, duration_sec)");
    binds.push(extras.durationSec);
  }

  const fromPlaceholders = fromStatuses.map(() => "?").join(", ");
  let sql = `UPDATE calls SET ${setClauses.join(", ")} WHERE twilio_call_sid = ? AND status IN (${fromPlaceholders})`;
  binds.push(twilioCallSid, ...fromStatuses);

  if (extras.requireAnsweredByIdentity !== undefined) {
    sql += " AND answered_by_identity = ?";
    binds.push(extras.requireAnsweredByIdentity);
  }

  const result = await db.prepare(sql).bind(...binds).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function claimBotCall(
  db: D1Database,
  twilioCallSid: string,
  answeredByEmail: string | null,
  answeredByIdentity: string | null,
  updatedAt: string,
): Promise<boolean> {
  return transitionCall(db, twilioCallSid, ["ringing"], "bot", {
    updatedAt,
    answeredByEmail,
    answeredByIdentity,
  });
}

export async function claimRingingCall(
  db: D1Database,
  twilioCallSid: string,
  answeredByEmail: string | null,
  answeredByIdentity: string | null,
  updatedAt: string,
): Promise<boolean> {
  return transitionCall(db, twilioCallSid, ["ringing"], "in-progress", {
    updatedAt,
    answeredByEmail,
    answeredByIdentity,
  });
}

export async function markCallVoicemail(db: D1Database, twilioCallSid: string, updatedAt: string): Promise<boolean> {
  return transitionCall(db, twilioCallSid, ["no-answer"], "voicemail", { updatedAt });
}

const CALL_WITH_TURNS = `SELECT c.*,
       (SELECT COUNT(*) FROM agent_turns t WHERE t.call_id = c.id) AS agent_turn_count
       FROM calls c`;

export async function listCalls(db: D1Database, limit = 100): Promise<CallRow[]> {
  const result = await db
    .prepare(
      `${CALL_WITH_TURNS}
       ORDER BY COALESCE(c.started_at, c.updated_at) DESC
       LIMIT ?`,
    )
    .bind(limit)
    .all<CallRow>();
  return result.results;
}

export async function insertAgentTurn(
  db: D1Database,
  row: AgentTurnRow,
): Promise<string> {
  await db
    .prepare(
      `INSERT INTO agent_turns (id, call_id, role, body, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(row.id, row.call_id, row.role, row.body, row.created_at)
    .run();
  return row.id;
}

export async function updateAgentTurnBody(db: D1Database, id: string, body: string): Promise<void> {
  await db.prepare(`UPDATE agent_turns SET body = ? WHERE id = ?`).bind(body, id).run();
}

export async function listAgentTurns(db: D1Database, callId: string): Promise<AgentTurnRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM agent_turns
       WHERE call_id = ?
       ORDER BY created_at ASC`,
    )
    .bind(callId)
    .all<AgentTurnRow>();
  return result.results;
}

export function toAgentTurn(row: AgentTurnRow): AgentTurnJson {
  return {
    role: row.role,
    text: row.body,
    createdAt: row.created_at,
  };
}

export async function insertVoicemail(db: D1Database, row: VoicemailRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO voicemails (id, call_id, r2_key, duration_sec, created_at, listened_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(row.id, row.call_id, row.r2_key, row.duration_sec, row.created_at, row.listened_at, row.updated_at)
    .run();
}

export async function getVoicemail(db: D1Database, id: string): Promise<VoicemailRow | null> {
  return db.prepare(`SELECT * FROM voicemails WHERE id = ?`).bind(id).first<VoicemailRow>();
}

export async function getVoicemailByR2Key(db: D1Database, r2Key: string): Promise<VoicemailRow | null> {
  return db.prepare(`SELECT * FROM voicemails WHERE r2_key = ?`).bind(r2Key).first<VoicemailRow>();
}

export async function listVoicemails(db: D1Database): Promise<Array<VoicemailRow & { from_e164: string | null }>> {
  const result = await db
    .prepare(
      `SELECT v.*, c.from_e164 AS from_e164
       FROM voicemails v
       LEFT JOIN calls c ON c.id = v.call_id
       ORDER BY v.created_at DESC`,
    )
    .all<VoicemailRow & { from_e164: string | null }>();
  return result.results;
}

export async function getVoicemailDetail(
  db: D1Database,
  id: string,
): Promise<(VoicemailRow & { from_e164: string | null }) | null> {
  return db
    .prepare(
      `SELECT v.*, c.from_e164 AS from_e164
       FROM voicemails v
       LEFT JOIN calls c ON c.id = v.call_id
       WHERE v.id = ?`,
    )
    .bind(id)
    .first<VoicemailRow & { from_e164: string | null }>();
}

/** First play wins. Later calls keep the original listened_at. */
export async function markVoicemailListened(
  db: D1Database,
  id: string,
  listenedAt: string,
): Promise<(VoicemailRow & { from_e164: string | null }) | null> {
  await db
    .prepare(
      `UPDATE voicemails
       SET listened_at = COALESCE(listened_at, ?),
           updated_at = CASE WHEN listened_at IS NULL THEN ? ELSE updated_at END
       WHERE id = ?`,
    )
    .bind(listenedAt, listenedAt, id)
    .run();
  return getVoicemailDetail(db, id);
}

/**
 * Remove the D1 row and write a tombstone in one batch.
 * Caller deletes the R2 object first and only calls this after that succeeds.
 */
export async function deleteVoicemailRecord(db: D1Database, id: string, deletedAt: string): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM voicemails WHERE id = ?`).bind(id),
    db
      .prepare(
        `INSERT INTO voicemail_deletions (id, deleted_at)
         VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET deleted_at = excluded.deleted_at`,
      )
      .bind(id, deletedAt),
  ]);
}

export async function syncSince(
  db: D1Database,
  since: string,
): Promise<{
  conversations: ConversationRow[];
  messages: MessageRow[];
  calls: CallRow[];
  voicemails: Array<VoicemailRow & { from_e164: string | null }>;
  removedVoicemailIds: string[];
}> {
  const [conversations, messages, calls, voicemails, removed] = await Promise.all([
    db
      .prepare(
        `${CONVERSATION_SELECT}
         WHERE c.last_message_at > ? OR c.last_read_at > ?
         ORDER BY c.last_message_at ASC`,
      )
      .bind(since, since)
      .all<ConversationRow>(),
    db
      .prepare(`SELECT * FROM messages WHERE updated_at > ? ORDER BY updated_at ASC`)
      .bind(since)
      .all<MessageRow>(),
    db
      .prepare(
        `${CALL_WITH_TURNS}
         WHERE c.updated_at > ?
         ORDER BY c.updated_at ASC`,
      )
      .bind(since)
      .all<CallRow>(),
    db
      .prepare(
        `SELECT v.*, c.from_e164 AS from_e164
         FROM voicemails v
         LEFT JOIN calls c ON c.id = v.call_id
         WHERE v.updated_at > ?
         ORDER BY v.updated_at ASC`,
      )
      .bind(since)
      .all<VoicemailRow & { from_e164: string | null }>(),
    db
      .prepare(`SELECT id FROM voicemail_deletions WHERE deleted_at > ? ORDER BY deleted_at ASC`)
      .bind(since)
      .all<{ id: string }>(),
  ]);
  return {
    conversations: conversations.results,
    messages: messages.results,
    calls: calls.results,
    voicemails: voicemails.results,
    removedVoicemailIds: removed.results.map((row) => row.id),
  };
}

export async function listNumbers(db: D1Database): Promise<NumberRow[]> {
  const result = await db
    .prepare(`SELECT e164, label, is_default, created_at FROM numbers ORDER BY is_default DESC, created_at ASC`)
    .all<NumberRow>();
  return result.results;
}

export async function getDefaultNumber(db: D1Database): Promise<NumberRow | null> {
  return db
    .prepare(`SELECT e164, label, is_default, created_at FROM numbers WHERE is_default = 1 LIMIT 1`)
    .first<NumberRow>();
}

export async function getNumber(db: D1Database, e164: string): Promise<NumberRow | null> {
  return db
    .prepare(`SELECT e164, label, is_default, created_at FROM numbers WHERE e164 = ?`)
    .bind(e164)
    .first<NumberRow>();
}

export async function insertNumber(
  db: D1Database,
  row: { e164: string; label: string | null; isDefault: boolean; createdAt: string },
): Promise<void> {
  await db
    .prepare(`INSERT INTO numbers (e164, label, is_default, created_at) VALUES (?, ?, ?, ?)`)
    .bind(row.e164, row.label, row.isDefault ? 1 : 0, row.createdAt)
    .run();
}

export async function upsertInboundNumber(db: D1Database, e164: string, createdAt: string): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO numbers (e164, label, is_default, created_at)
         VALUES (?, NULL, CASE WHEN (SELECT COUNT(*) FROM numbers) = 0 THEN 1 ELSE 0 END, ?)
         ON CONFLICT(e164) DO NOTHING`,
      )
      .bind(e164, createdAt)
      .run();
  } catch {
    await db
      .prepare(
        `INSERT INTO numbers (e164, label, is_default, created_at)
         VALUES (?, NULL, 0, ?)
         ON CONFLICT(e164) DO NOTHING`,
      )
      .bind(e164, createdAt)
      .run();
  }
}

export async function replaceNumbers(
  db: D1Database,
  rows: Array<{ e164: string; label: string | null; isDefault: boolean }>,
  createdAt: string,
): Promise<NumberRow[]> {
  const statements = [
    db.prepare(`DELETE FROM numbers`),
    ...rows.map((row) =>
      db
        .prepare(`INSERT INTO numbers (e164, label, is_default, created_at) VALUES (?, ?, ?, ?)`)
        .bind(row.e164, row.label, row.isDefault ? 1 : 0, createdAt),
    ),
  ];
  await db.batch(statements);
  return listNumbers(db);
}
