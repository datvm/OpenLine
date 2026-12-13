export type UserRow = {
  email: string;
  name: string | null;
  agent_prompt: string | null;
  notify_sms: number;
  notify_calls: number;
  do_not_ring: number;
  ring_timeout_sec: number;
  created_at: string;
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
};

export type ConversationRow = {
  id: string;
  peer_e164: string;
  last_message_at: string | null;
  last_body: string | null;
};

export type MessageRow = {
  id: string;
  conversation_id: string;
  direction: "inbound" | "outbound";
  from_e164: string;
  to_e164: string;
  body: string | null;
  twilio_sid: string | null;
  created_at: string;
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
  /** Present on list/sync queries. Not a column. */
  agent_turn_count?: number;
};

export type VoicemailRow = {
  id: string;
  call_id: string;
  r2_key: string;
  duration_sec: number | null;
  created_at: string;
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
};

export type MessageJson = {
  id: string;
  conversationId: string;
  direction: "inbound" | "outbound";
  fromE164: string;
  toE164: string;
  body: string | null;
  twilioSid: string | null;
  createdAt: string;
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
};

export type VoicemailListJson = VoicemailJson & {
  fromE164: string | null;
};

export function nowIso(): string {
  return new Date().toISOString();
}

export const DEFAULT_HOLD_MUSIC_URL =
  "https://s3.amazonaws.com/com.twilio.sounds.music/BusyStrings.mp3";
export const HOLD_MUSIC_URL_MAX_LEN = 2048;

export function toMe(row: UserRow, holdMusicUrl: string): MeJson {
  return {
    email: row.email,
    name: row.name,
    notifySms: row.notify_sms !== 0,
    notifyCalls: row.notify_calls !== 0,
    doNotRing: row.do_not_ring !== 0,
    ringTimeoutSec: row.ring_timeout_sec,
    holdMusicUrl,
    agentPrompt: row.agent_prompt,
  };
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
    createdAt: row.created_at,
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
  };
}

export function toVoicemail(row: Pick<VoicemailRow, "id" | "call_id" | "duration_sec" | "created_at">): VoicemailJson {
  return {
    id: row.id,
    callId: row.call_id,
    durationSec: row.duration_sec,
    createdAt: row.created_at,
  };
}

export async function upsertUser(
  db: D1Database,
  email: string,
  name?: string | null,
): Promise<UserRow> {
  const created = nowIso();
  await db
    .prepare(
      `INSERT INTO users (email, name, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET
         name = CASE
           WHEN users.name IS NULL OR users.name = '' THEN COALESCE(excluded.name, users.name)
           ELSE users.name
         END`,
    )
    .bind(email, name ?? null, created)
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

export async function upsertConversation(
  db: D1Database,
  peerE164: string,
  lastMessageAt: string,
  lastBody: string,
): Promise<ConversationRow> {
  const id = crypto.randomUUID();
  const row = await db
    .prepare(
      `INSERT INTO conversations (id, peer_e164, last_message_at, last_body)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(peer_e164) DO UPDATE SET
         last_message_at = excluded.last_message_at,
         last_body = excluded.last_body
       RETURNING *`,
    )
    .bind(id, peerE164, lastMessageAt, lastBody)
    .first<ConversationRow>();
  if (!row) {
    throw new Error("conversation upsert failed");
  }
  return row;
}

export async function insertMessage(
  db: D1Database,
  row: Omit<MessageRow, "body"> & { body: string | null },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO messages (id, conversation_id, direction, from_e164, to_e164, body, twilio_sid, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.conversation_id,
      row.direction,
      row.from_e164,
      row.to_e164,
      row.body,
      row.twilio_sid,
      row.created_at,
    )
    .run();
}

export async function listConversations(db: D1Database): Promise<ConversationRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM conversations
       ORDER BY last_message_at IS NULL, last_message_at DESC`,
    )
    .all<ConversationRow>();
  return result.results;
}

export async function getConversation(db: D1Database, id: string): Promise<ConversationRow | null> {
  return db.prepare(`SELECT * FROM conversations WHERE id = ?`).bind(id).first<ConversationRow>();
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
  const result = await db
    .prepare(
      `INSERT INTO calls (
         id, twilio_call_sid, direction, from_e164, to_e164, status,
         answered_by_email, answered_by_identity, started_at, ended_at, duration_sec, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
 * Takeover is bot → in-progress, then Dial one Client. Park stays Play.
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

export async function insertVoicemail(
  db: D1Database,
  row: VoicemailRow,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO voicemails (id, call_id, r2_key, duration_sec, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(row.id, row.call_id, row.r2_key, row.duration_sec, row.created_at)
    .run();
}

export async function getVoicemail(db: D1Database, id: string): Promise<VoicemailRow | null> {
  return db.prepare(`SELECT * FROM voicemails WHERE id = ?`).bind(id).first<VoicemailRow>();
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

export async function syncSince(
  db: D1Database,
  since: string,
): Promise<{
  conversations: ConversationRow[];
  messages: MessageRow[];
  calls: CallRow[];
  voicemails: Array<VoicemailRow & { from_e164: string | null }>;
}> {
  const [conversations, messages, calls, voicemails] = await Promise.all([
    db
      .prepare(`SELECT * FROM conversations WHERE last_message_at > ? ORDER BY last_message_at ASC`)
      .bind(since)
      .all<ConversationRow>(),
    db
      .prepare(`SELECT * FROM messages WHERE created_at > ? ORDER BY created_at ASC`)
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
         WHERE v.created_at > ?
         ORDER BY v.created_at ASC`,
      )
      .bind(since)
      .all<VoicemailRow & { from_e164: string | null }>(),
  ]);
  return {
    conversations: conversations.results,
    messages: messages.results,
    calls: calls.results,
    voicemails: voicemails.results,
  };
}
