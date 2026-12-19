import { APP_LOGIN_PATHS, handleAppLogin } from "./app-login";
import { bearerToken, requireUser } from "./auth";
import {
  answerCall,
  handCallToBot,
  hangupCall,
  requireActingClient,
  sendCallToVoicemail,
} from "./call-actions";
import { handleConversationRelaySocket, handleRelayAction } from "./conversation-relay";
import {
  DEFAULT_HOLD_MUSIC_URL,
  HOLD_MUSIC_URL_MAX_LEN,
  deleteVoicemailRecord,
  revokeAppTokenByHash,
  sha256Hex,
  getCallByTwilioSid,
  getClientById,
  getConversation,
  getHoldMusicUrl,
  getVoicemail,
  listAgentTurns,
  insertCall,
  insertClient,
  insertMessage,
  isE164,
  isEmail,
  isOwner,
  NUMBER_LABEL_MAX_LEN,
  listCalls,
  listClients,
  listConversations,
  listMessages,
  listUsers,
  listVoicemails,
  markConversationRead,
  markVoicemailListened,
  normalizeEmail,
  nowIso,
  revokeClient,
  saveClientPush,
  setClientVoiceActive,
  setHoldMusicUrl,
  setUserRole,
  syncSince,
  toAgentTurn,
  toCall,
  toClient,
  toConversation,
  toHouseholdUser,
  toMe,
  toMessage,
  toNumber,
  toVoicemail,
  updateUser,
  upsertConversation,
  replaceNumbers,
  type UserRole,
  type UserRow,
} from "./db";
import { androidWakePush, fcmEndpoint } from "./fcm";
import { androidFirebaseClient } from "./firebase-android";
import {
  loadOperatorState,
  parseOperatorPatch,
  planOperatorWrites,
  saveOperatorWrites,
  toOperatorPublic,
  withOperatorConfig,
} from "./operator";
import { ensureNumbers, requireOutboundFrom } from "./numbers";
import { fromEnv, isFabricAddress, prefixFromPath, providerForPrefix, providerIdOf } from "./telephony";
import {
  handleDialComplete,
  handleIncomingSms,
  handleIncomingVoice,
  handleJoinDevice,
  handleOutboundVoice,
  handleRecording,
  handleSmsStatus,
  handleVoiceStatus,
  handleAnswerBridge,
  handleVoicemail,
  handleVoicemailComplete,
  parseFormParams,
  sendSms,
} from "./twilio";
import { AGENT_PROMPT_MAX_LEN } from "./voice-agent";
import { issueVoiceToken } from "./voice-token";

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1):(5\d{3}|7\d{3})$/;

function allowedOrigin(origin: string | null): string | null {
  if (!origin) {
    return null;
  }
  if (LOCAL_ORIGIN.test(origin)) {
    return origin;
  }
  return null;
}

function withCors(request: Request, response: Response): Response {
  const origin = allowedOrigin(request.headers.get("Origin"));
  if (!origin) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Credentials", "true");
  headers.set("Access-Control-Allow-Methods", "GET, PUT, POST, DELETE, OPTIONS");
  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, X-OpenLine-Client, Cf-Access-Jwt-Assertion, CF-Access-Client-Id, CF-Access-Client-Secret, Authorization",
  );
  headers.set("Access-Control-Expose-Headers", "Content-Type, Content-Length");
  headers.set("Vary", "Origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function corsPreflight(request: Request): Response {
  return withCors(request, new Response(null, { status: 204 }));
}

function json(request: Request, data: unknown, status = 200): Response {
  return withCors(request, Response.json(data, { status }));
}

function noContent(request: Request): Response {
  return withCors(request, new Response(null, { status: 204 }));
}

function parseHoldMusicUrl(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: DEFAULT_HOLD_MUSIC_URL };
  }
  if (trimmed.length > HOLD_MUSIC_URL_MAX_LEN) {
    return { ok: false, error: "Hold music URL is too long." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Hold music URL must be a valid http(s) URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Hold music URL must be http or https." };
  }
  return { ok: true, value: parsed.href };
}

function asBool(value: unknown): boolean | undefined {
  if (typeof value === "boolean") {
    return value;
  }
  if (value === 1 || value === "1" || value === "true") {
    return true;
  }
  if (value === 0 || value === "0" || value === "false") {
    return false;
  }
  return undefined;
}

function randomAlnum(length: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = "";
  for (const byte of bytes) {
    out += alphabet[byte % alphabet.length];
  }
  return out;
}

function makeClientIdentity(email: string): string {
  const local = (email.split("@")[0] ?? "user").replace(/[^A-Za-z0-9_]/g, "_");
  const collapsed = local.replace(/_+/g, "_").replace(/^_|_$/g, "") || "user";
  const suffix = randomAlnum(4);
  const prefixBudget = 121 - ("_web_" + suffix).length;
  const prefix = collapsed.slice(0, Math.max(1, prefixBudget));
  return `${prefix}_web_${suffix}`.replace(/[^A-Za-z0-9_]/g, "");
}

async function readJson<T>(request: Request): Promise<T> {
  return (await request.json()) as T;
}

function assistantAvailable(env: Env): boolean {
  return providerIdOf(env) !== "signalwire" && Boolean(env.GEMINI_API_KEY?.trim());
}

async function mePayload(env: Env, user: UserRow) {
  const holdMusicUrl = await getHoldMusicUrl(env.DB);
  const numbers = await ensureNumbers(env);
  const fallback = numbers.find((row) => row.is_default) ?? numbers[0];
  return {
    ...toMe(user, holdMusicUrl),
    provider: providerIdOf(env),
    defaultE164: fallback?.e164 ?? null,
    firebase: androidFirebaseClient(env),
    assistantAvailable: assistantAvailable(env),
    androidWakePush: androidWakePush(env),
  };
}

function parseRole(value: unknown): UserRole | null {
  if (value === "owner" || value === "member") {
    return value;
  }
  return null;
}

async function handleTelephony(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  path: string,
): Promise<Response> {
  const prefix = prefixFromPath(path);
  if (!prefix) {
    return new Response("Not Found", { status: 404 });
  }

  if (path === `${prefix}/voice/relay`) {
    if (prefix !== "/twilio") {
      return new Response("Not Found", { status: 404 });
    }
    return handleConversationRelaySocket(request, env, ctx);
  }

  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
  }

  const verifier = providerForPrefix(env, prefix);
  if (!verifier.hasWebhookSecrets()) {
    return new Response("Telephony webhooks are not configured", { status: 503 });
  }

  const raw = await request.text();
  const params = parseFormParams(raw);
  if (!verifier.verifyWebhook(request, params)) {
    console.error(JSON.stringify({ message: "invalid webhook signature", path, provider: verifier.id }));
    return new Response("Forbidden", { status: 403 });
  }

  const rest = path.slice(prefix.length);
  switch (rest) {
    case "/voice/incoming":
      return handleIncomingVoice(request, env, ctx, params);
    case "/voice/dial-complete":
      return handleDialComplete(request, env, params);
    case "/voice/status":
      return handleVoiceStatus(request, env, ctx, params);
    case "/voice/relay-action":
      return handleRelayAction(env, ctx, params);
    case "/voice/answer-bridge":
      return handleAnswerBridge(request, env, params);
    case "/voice/voicemail":
      return handleVoicemail(request, env, params);
    case "/voice/voicemail-complete":
      return handleVoicemailComplete(request, env, params);
    case "/voice/recording":
      return handleRecording(request, env, ctx, params);
    case "/voice/outbound":
      return handleOutboundVoice(request, env, ctx, params);
    case "/voice/join-device":
      return handleJoinDevice(request, env);
    case "/sms/incoming":
      return handleIncomingSms(env, ctx, params);
    case "/sms/status":
      return handleSmsStatus(env, params);
    default:
      return new Response("Not Found", { status: 404 });
  }
}

async function handleApi(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  path: string,
  rawEnv: Env,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return corsPreflight(request);
  }

  const userOrResponse = await requireUser(request, env, ctx);
  if (userOrResponse instanceof Response) {
    return withCors(request, userOrResponse);
  }
  const user = userOrResponse;

  const url = new URL(request.url);
  const method = request.method;

  try {
    if (method === "POST" && path === "/api/logout") {
      const token = bearerToken(request);
      if (token) {
        await revokeAppTokenByHash(env.DB, await sha256Hex(token), nowIso());
      }
      return noContent(request);
    }

    if (method === "GET" && path === "/api/me") {
      return json(request, await mePayload(env, user));
    }

    if (method === "PUT" && path === "/api/me") {
      const body = await readJson<{
        name?: string;
        notifySms?: boolean;
        notifyCalls?: boolean;
        doNotRing?: boolean;
        ringTimeoutSec?: number;
        holdMusicUrl?: string;
        agentPrompt?: string | null;
      }>(request);
      const patch: Parameters<typeof updateUser>[2] = {};
      if (body && typeof body === "object") {
        if ("name" in body && typeof body.name === "string") {
          patch.name = body.name;
        }
        if ("notifySms" in body) {
          const value = asBool(body.notifySms);
          if (value !== undefined) {
            patch.notifySms = value;
          }
        }
        if ("notifyCalls" in body) {
          const value = asBool(body.notifyCalls);
          if (value !== undefined) {
            patch.notifyCalls = value;
          }
        }
        if ("doNotRing" in body) {
          const value = asBool(body.doNotRing);
          if (value !== undefined) {
            patch.doNotRing = value;
          }
        }
        if ("ringTimeoutSec" in body && typeof body.ringTimeoutSec === "number" && Number.isFinite(body.ringTimeoutSec)) {
          patch.ringTimeoutSec = Math.max(1, Math.min(120, Math.round(body.ringTimeoutSec)));
        }
        if ("agentPrompt" in body) {
          if (body.agentPrompt !== null && typeof body.agentPrompt !== "string") {
            return json(request, { error: "agentPrompt must be a string" }, 400);
          }
          const value = (body.agentPrompt ?? "").trim();
          if (value.length > AGENT_PROMPT_MAX_LEN) {
            return json(request, { error: "Agent prompt is too long." }, 400);
          }
          patch.agentPrompt = value.length === 0 ? null : value;
        }
        if ("holdMusicUrl" in body) {
          if (typeof body.holdMusicUrl !== "string") {
            return json(request, { error: "holdMusicUrl must be a string" }, 400);
          }
          const parsed = parseHoldMusicUrl(body.holdMusicUrl);
          if (!parsed.ok) {
            return json(request, { error: parsed.error }, 400);
          }
          await setHoldMusicUrl(env.DB, parsed.value);
        }
      }
      const updated = await updateUser(env.DB, user.email, patch);
      return json(request, await mePayload(env, updated));
    }

    if (method === "GET" && path === "/api/users") {
      if (!isOwner(user)) {
        return json(request, { error: "Owner only." }, 403);
      }
      const users = await listUsers(env.DB);
      return json(request, { users: users.map(toHouseholdUser) });
    }

    if (method === "PUT" && path === "/api/users") {
      if (!isOwner(user)) {
        return json(request, { error: "Owner only." }, 403);
      }
      const body = await readJson<{ email?: string; role?: string }>(request);
      const email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
      if (!isEmail(email)) {
        return json(request, { error: "Email is not valid." }, 400);
      }
      const role = parseRole(body.role);
      if (!role) {
        return json(request, { error: "role must be owner or member." }, 400);
      }
      const result = await setUserRole(env.DB, email, role);
      if (!result.ok) {
        return json(request, { error: result.error }, result.status);
      }
      return json(request, { user: toHouseholdUser(result.user) });
    }

    if (method === "GET" && path === "/api/operator") {
      if (!isOwner(user)) {
        return json(request, { error: "Owner only." }, 403);
      }
      return json(request, toOperatorPublic(rawEnv, await loadOperatorState(rawEnv, { fresh: true })));
    }

    if (method === "PUT" && path === "/api/operator") {
      if (!isOwner(user)) {
        return json(request, { error: "Owner only." }, 403);
      }
      const parsed = parseOperatorPatch(await readJson<unknown>(request));
      if (!parsed.ok) {
        return json(request, { error: parsed.error }, 400);
      }
      const planned = planOperatorWrites(parsed.patch);
      if (!planned.ok) {
        return json(request, { error: planned.error }, 400);
      }
      const saved = await saveOperatorWrites(rawEnv, planned.writes, user.email);
      if (!saved.ok) {
        return json(request, { error: saved.error }, saved.status);
      }
      return json(request, toOperatorPublic(rawEnv, await loadOperatorState(rawEnv, { fresh: true })));
    }

    if (method === "GET" && path === "/api/operator/phone-numbers") {
      if (!isOwner(user)) {
        return json(request, { error: "Owner only." }, 403);
      }
      const tel = fromEnv(env);
      const listed = await tel.listIncomingNumbers();
      if (!listed.ok) {
        return json(request, { error: listed.error, code: listed.code }, listed.status);
      }
      return json(request, {
        provider: tel.id,
        numbers: listed.numbers.map((row) => ({
          e164: row.e164,
          label: row.label,
          sid: row.sid,
        })),
      });
    }

    if (method === "GET" && path === "/api/numbers") {
      const numbers = await ensureNumbers(env);
      const fallback = numbers.find((row) => row.is_default) ?? numbers[0];
      return json(request, {
        provider: providerIdOf(env),
        defaultE164: fallback?.e164 ?? null,
        numbers: numbers.map(toNumber),
      });
    }

    if (method === "PUT" && path === "/api/numbers") {
      const body = await readJson<{ numbers?: Array<{ e164?: string; label?: string | null; isDefault?: boolean }> }>(
        request,
      );
      const incoming = Array.isArray(body.numbers) ? body.numbers : [];
      const parsed: Array<{ e164: string; label: string | null; isDefault: boolean }> = [];
      for (const item of incoming) {
        const e164 = (item.e164 ?? "").trim();
        if (!isE164(e164)) {
          return json(request, { error: "Each number must be E.164, for example +15551234567." }, 400);
        }
        parsed.push({
          e164,
          label:
            typeof item.label === "string" && item.label.trim()
              ? item.label.trim().slice(0, NUMBER_LABEL_MAX_LEN)
              : null,
          isDefault: Boolean(item.isDefault),
        });
      }
      const unique = new Map(parsed.map((row) => [row.e164, row]));
      if (unique.size === 0) {
        return json(request, { error: "Add at least one household number." }, 400);
      }
      if (unique.size !== parsed.length) {
        return json(request, { error: "Duplicate numbers are not allowed." }, 400);
      }
      const rows = [...unique.values()];
      const defaultCount = rows.filter((row) => row.isDefault).length;
      if (defaultCount === 0) {
        rows[0].isDefault = true;
      } else if (defaultCount > 1) {
        return json(request, { error: "Exactly one number can be the default." }, 400);
      }
      const saved = await replaceNumbers(env.DB, rows, nowIso());
      const fallback = saved.find((row) => row.is_default) ?? saved[0];
      return json(request, {
        provider: providerIdOf(env),
        defaultE164: fallback?.e164 ?? null,
        numbers: saved.map(toNumber),
      });
    }

    if (method === "POST" && path === "/api/clients") {
      const body = await readJson<{ label?: string }>(request);
      const label = typeof body.label === "string" && body.label.trim() ? body.label.trim() : "Web";
      const created = await createClientWithRetry(env.DB, user, label);
      return json(request, created, 201);
    }

    if (method === "GET" && path === "/api/clients") {
      const clients = await listClients(env.DB);
      return json(request, { clients: clients.map(toClient) });
    }

    const clientMatch = path.match(/^\/api\/clients\/([^/]+)$/);
    if (method === "DELETE" && clientMatch) {
      const id = decodeURIComponent(clientMatch[1]);
      const existing = await getClientById(env.DB, id);
      if (!existing) {
        return json(request, { error: "Not found" }, 404);
      }
      await revokeClient(env.DB, id, nowIso());
      return noContent(request);
    }

    const pushMatch = path.match(/^\/api\/clients\/([^/]+)\/push$/);
    if (method === "PUT" && pushMatch) {
      const id = decodeURIComponent(pushMatch[1]);
      const client = await getClientById(env.DB, id);
      if (!client || client.revoked_at) {
        return json(request, { error: "Not found" }, 404);
      }
      if (client.user_email !== user.email) {
        return json(request, { error: "Forbidden" }, 403);
      }
      const body = await readJson<{ endpoint?: string; p256dh?: string; auth?: string; fcmToken?: string }>(request);
      const fcmToken = typeof body.fcmToken === "string" ? body.fcmToken.trim() : "";
      let saved = false;
      if (fcmToken) {
        saved = await saveClientPush(env.DB, id, fcmEndpoint(fcmToken), "fcm", "fcm", nowIso());
      } else if (body.endpoint && body.p256dh && body.auth) {
        saved = await saveClientPush(env.DB, id, body.endpoint, body.p256dh, body.auth, nowIso());
      } else {
        return json(request, { error: "endpoint, p256dh, and auth are required" }, 400);
      }
      if (!saved) {
        return json(request, { error: "Not found" }, 404);
      }
      return noContent(request);
    }

    const voiceActiveMatch = path.match(/^\/api\/clients\/([^/]+)\/voice-active$/);
    if (method === "PUT" && voiceActiveMatch) {
      const id = decodeURIComponent(voiceActiveMatch[1]);
      const client = await getClientById(env.DB, id);
      if (!client || client.revoked_at) {
        return json(request, { error: "Not found" }, 404);
      }
      if (client.user_email !== user.email) {
        return json(request, { error: "Forbidden" }, 403);
      }
      const body = await readJson<{ active?: boolean }>(request);
      const active = asBool(body.active);
      if (active === undefined) {
        return json(request, { error: "active is required" }, 400);
      }
      const saved = await setClientVoiceActive(env.DB, id, user.email, active ? nowIso() : null);
      if (!saved) {
        return json(request, { error: "Not found" }, 404);
      }
      return noContent(request);
    }

    if (method === "GET" && path === "/api/sync") {
      const since = url.searchParams.get("since") ?? "1970-01-01T00:00:00.000Z";
      if (Number.isNaN(Date.parse(since))) {
        return json(request, { error: "Invalid since timestamp" }, 400);
      }
      const data = await syncSince(env.DB, since);
      return json(request, {
        serverTime: nowIso(),
        conversations: data.conversations.map(toConversation),
        messages: data.messages.map(toMessage),
        calls: data.calls.map(toCall),
        voicemails: data.voicemails.map((row) => ({
          ...toVoicemail(row),
          fromE164: row.from_e164,
        })),
        removedVoicemailIds: data.removedVoicemailIds,
      });
    }

    if (method === "GET" && path === "/api/conversations") {
      const conversations = await listConversations(env.DB);
      return json(request, { conversations: conversations.map(toConversation) });
    }

    const conversationRead = path.match(/^\/api\/conversations\/([^/]+)\/read$/);
    if (method === "POST" && conversationRead) {
      const id = decodeURIComponent(conversationRead[1]);
      const existing = await getConversation(env.DB, id);
      if (!existing) {
        return json(request, { error: "Not found" }, 404);
      }
      const updated = await markConversationRead(env.DB, id, nowIso());
      if (!updated) {
        return json(request, { error: "Not found" }, 404);
      }
      return json(request, toConversation(updated));
    }

    const conversationMessages = path.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (method === "GET" && conversationMessages) {
      const id = decodeURIComponent(conversationMessages[1]);
      const conversation = await getConversation(env.DB, id);
      if (!conversation) {
        return json(request, { error: "Not found" }, 404);
      }
      const messages = await listMessages(env.DB, id);
      return json(request, { messages: messages.map(toMessage) });
    }

    if (method === "POST" && path === "/api/sms") {
      const body = await readJson<{ to?: string; body?: string; from?: string }>(request);
      const to = body.to?.trim() ?? "";
      const text = body.body?.trim() ?? "";
      if (!to || !text) {
        return json(request, { error: "to and body are required" }, 400);
      }
      const from = await requireOutboundFrom(env, body.from);
      if (!from.ok) {
        return json(request, { error: from.error }, from.status);
      }
      const tel = fromEnv(env);
      const sent = await sendSms(
        env,
        to,
        text,
        from.from,
        `${tel.publicOrigin(request)}${tel.webhookPrefix}/sms/status`,
      );
      if (!sent.ok && (sent.status === 503 || sent.status === 502)) {
        return json(request, { error: sent.error, code: sent.code }, sent.status);
      }
      const createdAt = nowIso();
      const conversation = await upsertConversation(env.DB, to, createdAt, text, { markRead: true });
      const message = {
        id: crypto.randomUUID(),
        conversation_id: conversation.id,
        direction: "outbound" as const,
        from_e164: from.from,
        to_e164: to,
        body: text,
        twilio_sid: sent.ok ? sent.sid : null,
        delivery_status: sent.ok ? sent.status : ("failed" as const),
        error_code: sent.ok ? null : sent.code,
        error_message: sent.ok ? null : sent.error,
        created_at: createdAt,
        updated_at: createdAt,
      };
      await insertMessage(env.DB, message);
      const payload = sent.ok
        ? toMessage(message)
        : { ...toMessage(message), error: sent.error, code: sent.code };
      return json(request, payload, 201);
    }

    if (method === "GET" && path === "/api/calls") {
      const calls = await listCalls(env.DB, 100);
      return json(request, { calls: calls.map(toCall) });
    }

    if (method === "POST" && path === "/api/calls/outbound") {
      return json(
        request,
        { error: "Client-supplied CallSids are not stored. SignalWire outbound uses POST /api/calls/place." },
        410,
      );
    }

    if (method === "POST" && path === "/api/calls/place") {
      if (providerIdOf(env) !== "signalwire") {
        return json(
          request,
          { error: "POST /api/calls/place is SignalWire-only. Twilio Device.connect hits /twilio/voice/outbound." },
          409,
        );
      }
      const body = await readJson<{ to?: string; from?: string }>(request);
      const to = body.to?.trim() ?? "";
      if (!isE164(to)) {
        return json(request, { error: "to must be an E.164 number." }, 400);
      }
      const from = await requireOutboundFrom(env, body.from);
      if (!from.ok) {
        return json(request, { error: from.error }, from.status);
      }
      const actor = await requireActingClient(request, env, user.email);
      if (!("ok" in actor)) {
        return json(request, actor.body, actor.status);
      }
      const tel = fromEnv(env);
      const origin = tel.publicOrigin(request);
      const identity = actor.client.identity;
      const fabricTo = actor.client.fabric_address?.trim() ?? "";
      if (!isFabricAddress(fabricTo)) {
        return json(
          request,
          { error: "This device has no Fabric address yet. Open the web client so it can register." },
          409,
        );
      }
      const outboundUrl = `${origin}${tel.webhookPrefix}/voice/outbound?Dest=${encodeURIComponent(to)}&Identity=${encodeURIComponent(identity)}`;
      const created = await tel.createCall({
        To: fabricTo,
        From: from.from,
        Url: outboundUrl,
        Method: "POST",
        StatusCallback: `${origin}${tel.webhookPrefix}/voice/status`,
        StatusCallbackEvent: "initiated ringing answered completed",
        Timeout: "60",
      });
      if (!created.ok) {
        return json(request, { error: created.error, code: created.code }, created.status);
      }
      const now = nowIso();
      await insertCall(env.DB, {
        id: crypto.randomUUID(),
        twilio_call_sid: created.sid,
        direction: "outbound",
        from_e164: from.from,
        to_e164: to,
        status: "ringing",
        answered_by_email: actor.client.user_email,
        answered_by_identity: actor.client.identity,
        started_at: now,
        ended_at: null,
        duration_sec: null,
        updated_at: now,
        provider: "signalwire",
      });
      const call = await getCallByTwilioSid(env.DB, created.sid);
      return json(request, { call: call ? toCall(call) : null, sid: created.sid }, 201);
    }

    const transcriptMatch = path.match(/^\/api\/calls\/([^/]+)\/transcript$/);
    if (method === "GET" && transcriptMatch) {
      const sid = decodeURIComponent(transcriptMatch[1]);
      const call = await getCallByTwilioSid(env.DB, sid);
      if (!call) {
        return json(request, { error: "Not found" }, 404);
      }
      const turns = await listAgentTurns(env.DB, call.id);
      return json(request, { turns: turns.map(toAgentTurn) });
    }

    const callActionMatch = path.match(/^\/api\/calls\/([^/]+)\/(answer|hangup|voicemail|bot)$/);
    if (method === "POST" && callActionMatch) {
      const sid = decodeURIComponent(callActionMatch[1]);
      const action = callActionMatch[2];
      const actor = await requireActingClient(request, env, user.email);
      if (!("ok" in actor)) {
        return json(request, actor.body, actor.status);
      }
      const result =
        action === "answer"
          ? await answerCall(env, request, sid, actor.client)
          : action === "hangup"
            ? await hangupCall(env, sid, actor.client)
            : action === "bot"
              ? await handCallToBot(env, request, sid, actor.client)
              : await sendCallToVoicemail(env, request, sid, actor.client);
      return json(request, result.body, result.status);
    }

    if (method === "GET" && path === "/api/voice/token") {
      const identity = request.headers.get("X-OpenLine-Client") ?? url.searchParams.get("identity") ?? "";
      const result = await issueVoiceToken(env, user.email, identity);
      if (result instanceof Response) {
        return withCors(request, result);
      }
      return json(request, result);
    }

    if (method === "GET" && path === "/api/voicemails") {
      const voicemails = await listVoicemails(env.DB);
      return json(request, {
        voicemails: voicemails.map((row) => ({
          ...toVoicemail(row),
          fromE164: row.from_e164,
        })),
      });
    }

    const audioMatch = path.match(/^\/api\/voicemails\/([^/]+)\/audio$/);
    if (method === "GET" && audioMatch) {
      const id = decodeURIComponent(audioMatch[1]);
      const voicemail = await getVoicemail(env.DB, id);
      if (!voicemail) {
        return json(request, { error: "Not found" }, 404);
      }
      const object = await env.VOICEMAIL.get(voicemail.r2_key);
      if (!object) {
        return json(request, { error: "Audio not found" }, 404);
      }
      const headers = new Headers();
      headers.set("Content-Type", object.httpMetadata?.contentType ?? "audio/mpeg");
      headers.set("Cache-Control", "private, max-age=3600");
      if (object.size !== undefined) {
        headers.set("Content-Length", String(object.size));
      }
      return withCors(request, new Response(object.body, { status: 200, headers }));
    }

    const listenedMatch = path.match(/^\/api\/voicemails\/([^/]+)\/listened$/);
    if (method === "POST" && listenedMatch) {
      const id = decodeURIComponent(listenedMatch[1]);
      const updated = await markVoicemailListened(env.DB, id, nowIso());
      if (!updated) {
        return json(request, { error: "Not found" }, 404);
      }
      return json(request, { ...toVoicemail(updated), fromE164: updated.from_e164 });
    }

    const voicemailMatch = path.match(/^\/api\/voicemails\/([^/]+)$/);
    if (method === "DELETE" && voicemailMatch) {
      const id = decodeURIComponent(voicemailMatch[1]);
      const voicemail = await getVoicemail(env.DB, id);
      if (!voicemail) {
        return json(request, { error: "Not found" }, 404);
      }
      try {
        await env.VOICEMAIL.delete(voicemail.r2_key);
      } catch (error) {
        console.error(
          JSON.stringify({
            message: "voicemail r2 delete failed",
            voicemailId: id,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        return json(request, { error: "Could not delete the recording. Try again." }, 502);
      }
      await deleteVoicemailRecord(env.DB, id, nowIso());
      return noContent(request);
    }

    if (method === "GET" && path === "/api/push/vapid") {
      const publicKey = env.VAPID_PUBLIC_KEY?.trim();
      if (!publicKey) {
        return json(request, { error: "VAPID is not configured" }, 503);
      }
      return json(request, { publicKey });
    }

    return json(request, { error: "Not found" }, 404);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return json(request, { error: "Invalid JSON" }, 400);
    }
    throw error;
  }
}

async function createClientWithRetry(
  db: D1Database,
  user: UserRow,
  label: string,
): Promise<{ id: string; identity: string; label: string }> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const id = crypto.randomUUID();
    const identity = makeClientIdentity(user.email);
    try {
      await insertClient(db, {
        id,
        user_email: user.email,
        identity,
        label,
        last_seen: nowIso(),
      });
      return { id, identity, label };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.toLowerCase().includes("unique") && !message.toLowerCase().includes("constraint")) {
        throw error;
      }
    }
  }
  throw new Error("Unable to allocate a unique client identity");
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    console.log(
      JSON.stringify({
        message: "incoming request",
        method: request.method,
        path,
      }),
    );

    try {
      if (request.method === "OPTIONS" && (path.startsWith("/api") || path.startsWith("/login"))) {
        return corsPreflight(request);
      }
      const resolved = await withOperatorConfig(env);
      if (path.startsWith("/twilio/") || path.startsWith("/signalwire/")) {
        return handleTelephony(request, resolved, ctx, path);
      }
      if (APP_LOGIN_PATHS.has(path)) {
        return handleAppLogin(request, resolved, ctx);
      }
      if (path.startsWith("/api/")) {
        return handleApi(request, resolved, ctx, path, env);
      }
      return json(request, { error: "Not found" }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ message: "unhandled error", error: message, path }));
      return json(request, { error: "Internal server error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
