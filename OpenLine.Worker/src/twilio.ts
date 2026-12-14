import twilio from "twilio";
import { completeBotCall } from "./bot-call";
import {
  claimRingingCall,
  getCallByTwilioSid,
  getClientByIdentity,
  getHoldMusicUrl,
  getRingTimeoutSec,
  getVoicemailByR2Key,
  insertCall,
  insertMessage,
  insertVoicemail,
  markCallVoicemail,
  normalizeDeliveryStatus,
  nowIso,
  transitionCall,
  updateMessageDelivery,
  upsertConversation,
  type CallRow,
  type MessageDeliveryStatus,
} from "./db";
import { notifyAll } from "./push";

/** Dial timeout after Answer claims the parent for one Client identity. */
export const ANSWER_DIAL_TIMEOUT_SEC = 20;

export function parseFormParams(body: string): Record<string, string> {
  const params: Record<string, string> = {};
  const search = new URLSearchParams(body);
  for (const [key, value] of search.entries()) {
    params[key] = value;
  }
  return params;
}

export function verifyTwilioSignature(
  request: Request,
  env: Env,
  params: Record<string, string>,
): boolean {
  const signature = request.headers.get("X-Twilio-Signature") ?? "";
  const authToken = env.TWILIO_AUTH_TOKEN;
  if (!signature || !authToken) {
    return false;
  }
  try {
    return twilio.validateRequest(authToken, signature, request.url, params);
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "twilio signature validation threw",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  }
}

export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function twiml(body: string): Response {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`, {
    status: 200,
    headers: { "Content-Type": "text/xml; charset=utf-8" },
  });
}

function emptyTwiml(): Response {
  return twiml("");
}

function hangupTwiml(): Response {
  return twiml("<Hangup/>");
}

export function originOf(request: Request, env?: Env): string {
  const extra = env as (Env & { TWILIO_PUBLIC_ORIGIN?: string }) | undefined;
  const configured = extra?.TWILIO_PUBLIC_ORIGIN?.trim().replace(/\/$/, "");
  if (configured) {
    return configured;
  }
  return new URL(request.url).origin;
}

export function clientIdentityFromTwilio(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const identity = trimmed.replace(/^client:/i, "");
  if (!identity || identity.startsWith("+") || identity.startsWith("sip:")) {
    return null;
  }
  if (!/^[A-Za-z0-9_]+$/.test(identity)) {
    return null;
  }
  return identity;
}

function mapCallStatus(raw: string | undefined): CallRow["status"] | null {
  switch ((raw ?? "").toLowerCase()) {
    case "queued":
    case "ringing":
      return "ringing";
    case "in-progress":
    case "answered":
      return "in-progress";
    case "completed":
      return "completed";
    case "canceled":
    case "cancelled":
    case "failed":
      return "canceled";
    case "no-answer":
    case "busy":
      return "no-answer";
    default:
      return null;
  }
}

function parseDuration(raw: string | undefined): number | null {
  if (!raw) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export const VOICEMAIL_PROMPT = "Please leave a message after the tone.";

export function voicemailTwimlInner(origin: string, prompt: string): string {
  const recordingUrl = `${origin}/twilio/voice/recording`;
  return `<Say>${xmlEscape(prompt)}</Say><Record playBeep="true" maxLength="180" timeout="5" recordingStatusCallback="${xmlEscape(recordingUrl)}" recordingStatusCallbackMethod="POST"/>`;
}

export function voicemailTwimlXml(origin: string, prompt: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${voicemailTwimlInner(origin, prompt)}</Response>`;
}

function voicemailRecordTwiml(request: Request, env: Env, prompt: string): Response {
  return twiml(voicemailTwimlInner(originOf(request, env), prompt));
}

function clampRingTimeoutSec(value: number): number {
  if (!Number.isFinite(value)) {
    return 25;
  }
  return Math.max(1, Math.min(120, Math.round(value)));
}

/** scheduler.wait is often capped ~30s per call; chain chunks for longer ring timeouts. */
const SCHEDULER_WAIT_CHUNK_MS = 30_000;

/**
 * Park TwiML: looping household hold music. Timeout is a waitUntil +
 * scheduler.wait task that REST-updates the parent Call with voicemail
 * Record TwiML if D1 is still ringing.
 */
export function parkCallerTwiml(holdMusicUrl: string): Response {
  return twiml(`<Play loop="0">${xmlEscape(holdMusicUrl)}</Play>`);
}

async function waitRingTimeoutSec(timeoutSec: number, env: Env, callSid: string): Promise<boolean> {
  let remainingMs = clampRingTimeoutSec(timeoutSec) * 1000;
  while (remainingMs > 0) {
    const chunkMs = Math.min(SCHEDULER_WAIT_CHUNK_MS, remainingMs);
    await scheduler.wait(chunkMs);
    remainingMs -= chunkMs;
    if (remainingMs <= 0) {
      return true;
    }
    const current = await getCallByTwilioSid(env.DB, callSid);
    if (!current || current.status !== "ringing") {
      return false;
    }
  }
  return true;
}

/** After park timeout: first-writer ringing → no-answer, then Say+Record on the parent Call. */
async function voicemailIfStillRinging(env: Env, origin: string, callSid: string, timeoutSec: number): Promise<void> {
  const stillWaiting = await waitRingTimeoutSec(timeoutSec, env, callSid);
  if (!stillWaiting) {
    return;
  }
  const now = nowIso();
  const claimed = await transitionCall(env.DB, callSid, ["ringing"], "no-answer", {
    updatedAt: now,
    endedAt: now,
  });
  if (!claimed) {
    return;
  }
  await redirectCallToVoicemail(env, callSid, origin, VOICEMAIL_PROMPT);
}

export function dialClientTwimlXml(
  origin: string,
  identity: string,
  parentCallSid: string,
  timeoutSec = ANSWER_DIAL_TIMEOUT_SEC,
): string {
  const timeout = Math.max(1, Math.min(60, Math.round(timeoutSec)));
  const statusUrl = `${origin}/twilio/voice/status`;
  const actionUrl = `${origin}/twilio/voice/dial-complete`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial answerOnBridge="true" timeout="${timeout}" action="${xmlEscape(actionUrl)}" method="POST"><Client statusCallback="${xmlEscape(statusUrl)}" statusCallbackEvent="answered completed"><Identity>${xmlEscape(identity)}</Identity><Parameter name="parentCallSid" value="${xmlEscape(parentCallSid)}"/></Client></Dial></Response>`;
}

async function updateTwilioCall(env: Env, callSid: string, fields: Record<string, string>): Promise<boolean> {
  const accountSid = env.TWILIO_ACCOUNT_SID;
  const authToken = env.TWILIO_AUTH_TOKEN;
  if (!accountSid || !authToken) {
    console.error(JSON.stringify({ message: "twilio call update missing credentials", callSid }));
    return false;
  }

  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls/${encodeURIComponent(callSid)}.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${accountSid}:${authToken}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields),
    },
  );

  if (!response.ok) {
    const text = await response.text();
    console.error(
      JSON.stringify({
        message: "twilio call update failed",
        status: response.status,
        callSid,
        body: text.slice(0, 500),
      }),
    );
    return false;
  }

  return true;
}

/** Hang up the parent PSTN call. Prefer completed; ringing-only legs may need canceled. */
export async function hangupTwilioCall(env: Env, callSid: string): Promise<boolean> {
  if (await updateTwilioCall(env, callSid, { Status: "completed" })) {
    return true;
  }
  return updateTwilioCall(env, callSid, { Status: "canceled" });
}

export async function redirectCallToVoicemail(
  env: Env,
  callSid: string,
  origin: string,
  prompt: string,
): Promise<boolean> {
  return updateTwilioCall(env, callSid, { Twiml: voicemailTwimlXml(origin, prompt) });
}

export async function replaceCallTwiml(env: Env, callSid: string, twimlXml: string): Promise<boolean> {
  return updateTwilioCall(env, callSid, { Twiml: twimlXml });
}

export async function redirectCallToDialClient(
  env: Env,
  callSid: string,
  origin: string,
  identity: string,
): Promise<boolean> {
  return updateTwilioCall(env, callSid, {
    Twiml: dialClientTwimlXml(origin, identity, callSid),
  });
}

/** True if this caller may return Say+Record: we just claimed missed, or VM was already claimed. */
async function mayRecordVoicemail(env: Env, twilioCallSid: string, now: string): Promise<boolean> {
  const claimed = await transitionCall(env.DB, twilioCallSid, ["ringing"], "no-answer", {
    updatedAt: now,
    endedAt: now,
  });
  if (claimed) {
    return true;
  }
  const current = await getCallByTwilioSid(env.DB, twilioCallSid);
  return current?.status === "no-answer" || current?.status === "voicemail";
}

/**
 * Parent row only. Child CallSids are not stored; ParentCallSid must point at
 * the inbound/outbound parent before a child event may mutate it.
 */
async function lookupParentCall(
  env: Env,
  params: Record<string, string>,
): Promise<{ call: CallRow; source: "self" | "child" } | null> {
  const parentSid = params.ParentCallSid;
  if (parentSid) {
    const parent = await getCallByTwilioSid(env.DB, parentSid);
    if (parent) {
      return { call: parent, source: "child" };
    }
  }
  const callSid = params.CallSid;
  if (callSid) {
    const row = await getCallByTwilioSid(env.DB, callSid);
    if (row) {
      return { call: row, source: "self" };
    }
  }
  return null;
}

export async function handleIncomingVoice(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  params: Record<string, string>,
): Promise<Response> {
  const callSid = params.CallSid;
  const from = params.From ?? "";
  const to = params.To ?? env.TWILIO_PHONE_NUMBER ?? "";
  if (!callSid) {
    return twiml("<Say>Unable to process this call.</Say><Hangup/>");
  }

  const now = nowIso();
  const inserted = await insertCall(env.DB, {
    id: crypto.randomUUID(),
    twilio_call_sid: callSid,
    direction: "inbound",
    from_e164: from,
    to_e164: to,
    status: "ringing",
    answered_by_email: null,
    answered_by_identity: null,
    started_at: now,
    ended_at: null,
    duration_sec: null,
    updated_at: now,
  });

  const origin = originOf(request, env);
  const [timeout, holdMusicUrl] = await Promise.all([getRingTimeoutSec(env.DB), getHoldMusicUrl(env.DB)]);

  if (inserted) {
    ctx.waitUntil(
      notifyAll(env, {
        type: "incoming_call",
        twilioCallSid: callSid,
        fromE164: from,
        toE164: to,
      }),
    );
    ctx.waitUntil(
      voicemailIfStillRinging(env, origin, callSid, timeout).catch((error: unknown) => {
        console.error(
          JSON.stringify({
            message: "park timeout voicemail failed",
            callSid,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }),
    );
  }

  return parkCallerTwiml(holdMusicUrl);
}

/**
 * Dial `action` after Answer (winner Dialed as one Client) and leftover
 * Gather/Dial statuses from older park TwiML. Still ringing → voicemail Record.
 * Already claimed → empty TwiML (do not kill Alice or an in-progress Record).
 */
export async function handleDialComplete(
  request: Request,
  env: Env,
  params: Record<string, string>,
): Promise<Response> {
  const callSid = params.CallSid;
  if (!callSid) {
    return emptyTwiml();
  }
  const call = await getCallByTwilioSid(env.DB, callSid);
  if (!call) {
    return emptyTwiml();
  }

  const dialStatus = (params.DialCallStatus ?? "").toLowerCase();
  const now = nowIso();
  const duration = parseDuration(params.DialCallDuration);

  if (call.direction !== "inbound") {
    if (dialStatus === "completed" || dialStatus === "answered") {
      await transitionCall(env.DB, call.twilio_call_sid, ["in-progress", "ringing"], "completed", {
        updatedAt: now,
        endedAt: now,
        durationSec: duration,
      });
    } else if (dialStatus === "canceled") {
      await transitionCall(env.DB, call.twilio_call_sid, ["ringing", "in-progress"], "canceled", {
        updatedAt: now,
        endedAt: now,
      });
    } else if (dialStatus === "no-answer" || dialStatus === "busy" || dialStatus === "failed") {
      await transitionCall(env.DB, call.twilio_call_sid, ["ringing", "in-progress"], "no-answer", {
        updatedAt: now,
        endedAt: now,
      });
    }
    // Empty TwiML leaves the Voice JS parent waiting; Hangup + REST tears it down now.
    await hangupTwilioCall(env, call.twilio_call_sid);
    return hangupTwiml();
  }

  // Answer Dial connected, then the bridged call ended.
  if (call.status === "in-progress" && (dialStatus === "completed" || dialStatus === "answered")) {
    await transitionCall(env.DB, call.twilio_call_sid, ["in-progress"], "completed", {
      updatedAt: now,
      endedAt: now,
      durationSec: duration,
    });
    return hangupTwiml();
  }

  // Alice tapped Answer but this Device never accept()ed.
  if (
    call.status === "in-progress" &&
    (dialStatus === "no-answer" || dialStatus === "busy" || dialStatus === "failed")
  ) {
    await transitionCall(env.DB, call.twilio_call_sid, ["in-progress"], "completed", {
      updatedAt: now,
      endedAt: now,
      durationSec: duration,
    });
    return twiml("<Hangup/>");
  }

  if (call.status !== "ringing") {
    return emptyTwiml();
  }

  if (dialStatus === "canceled") {
    await transitionCall(env.DB, call.twilio_call_sid, ["ringing"], "canceled", {
      updatedAt: now,
      endedAt: now,
    });
    return emptyTwiml();
  }

  if (!(await mayRecordVoicemail(env, call.twilio_call_sid, now))) {
    return emptyTwiml();
  }
  return voicemailRecordTwiml(request, env, VOICEMAIL_PROMPT);
}

export async function handleVoiceStatus(
  env: Env,
  ctx: ExecutionContext,
  params: Record<string, string>,
): Promise<Response> {
  const target = await lookupParentCall(env, params);
  if (!target) {
    return new Response(null, { status: 204 });
  }

  const { call, source } = target;
  const rawStatus = params.CallStatus || params.DialCallStatus || params.CallStatusEvent;
  const mapped = mapCallStatus(rawStatus);
  const identity = clientIdentityFromTwilio(params.To || params.Called);
  const now = nowIso();
  const duration = parseDuration(params.CallDuration || params.DialCallDuration);

  if (call.direction === "outbound") {
    if (mapped === "in-progress") {
      await claimRingingCall(
        env.DB,
        call.twilio_call_sid,
        call.answered_by_email,
        call.answered_by_identity,
        now,
      );
      return new Response(null, { status: 204 });
    }
    if (mapped === "completed" || mapped === "canceled" || mapped === "no-answer") {
      await transitionCall(env.DB, call.twilio_call_sid, ["ringing", "in-progress"], mapped, {
        updatedAt: now,
        endedAt: now,
        durationSec: duration,
      });
      await hangupTwilioCall(env, call.twilio_call_sid);
    }
    return new Response(null, { status: 204 });
  }

  // Inbound child Client legs: Alice's answered claims the parent. Bob's
  // completed/canceled/no-answer must not end a call Alice already owns.
  if (source === "child" && call.direction === "inbound") {
    if (mapped === "in-progress") {
      if (!identity) {
        return new Response(null, { status: 204 });
      }
      const client = await getClientByIdentity(env.DB, identity);
      await claimRingingCall(
        env.DB,
        call.twilio_call_sid,
        client?.user_email ?? null,
        client?.identity ?? identity,
        now,
      );
      return new Response(null, { status: 204 });
    }

    if (mapped === "completed" && identity) {
      await transitionCall(env.DB, call.twilio_call_sid, ["in-progress"], "completed", {
        updatedAt: now,
        endedAt: now,
        durationSec: duration,
        requireAnsweredByIdentity: identity,
      });
    }

    return new Response(null, { status: 204 });
  }

  if (mapped === "in-progress") {
    if (source === "child") {
      await claimRingingCall(
        env.DB,
        call.twilio_call_sid,
        call.answered_by_email,
        call.answered_by_identity,
        now,
      );
    }
    return new Response(null, { status: 204 });
  }

  if (mapped === "completed" && call.status === "bot") {
    ctx.waitUntil(completeBotCall(env, call.twilio_call_sid));
    return new Response(null, { status: 204 });
  }

  if (mapped === "completed") {
    await transitionCall(env.DB, call.twilio_call_sid, ["in-progress"], "completed", {
      updatedAt: now,
      endedAt: now,
      durationSec: duration,
    });
    return new Response(null, { status: 204 });
  }

  if (mapped === "canceled") {
    await transitionCall(env.DB, call.twilio_call_sid, ["ringing", "bot"], "canceled", {
      updatedAt: now,
      endedAt: now,
    });
    return new Response(null, { status: 204 });
  }

  return new Response(null, { status: 204 });
}

export async function handleRecording(
  env: Env,
  ctx: ExecutionContext,
  params: Record<string, string>,
): Promise<Response> {
  const status = (params.RecordingStatus ?? "completed").toLowerCase();
  if (status && status !== "completed") {
    return new Response(null, { status: 204 });
  }

  const recordingSid = params.RecordingSid;
  const recordingUrl = params.RecordingUrl;
  const callSid = params.CallSid;
  if (!recordingSid || !recordingUrl || !callSid) {
    return new Response(null, { status: 204 });
  }

  const call = await getCallByTwilioSid(env.DB, callSid);
  if (!call) {
    console.error(JSON.stringify({ message: "recording for unknown call", callSid }));
    return new Response(null, { status: 204 });
  }
  if (call.status !== "no-answer" && call.status !== "voicemail") {
    return new Response(null, { status: 204 });
  }

  const accountSid = env.TWILIO_ACCOUNT_SID;
  const authToken = env.TWILIO_AUTH_TOKEN;
  if (!accountSid || !authToken) {
    return new Response("Twilio is not configured", { status: 503 });
  }

  const mediaUrl = recordingUrl.endsWith(".mp3") ? recordingUrl : `${recordingUrl}.mp3`;
  const basic = btoa(`${accountSid}:${authToken}`);
  const media = await fetch(mediaUrl, {
    headers: { Authorization: `Basic ${basic}` },
  });
  if (!media.ok) {
    console.error(
      JSON.stringify({
        message: "twilio recording fetch failed",
        status: media.status,
        callSid,
        recordingSid,
      }),
    );
    return new Response("Failed to fetch recording", { status: 502 });
  }

  const r2Key = `voicemail/${callSid}/${recordingSid}.mp3`;
  const contentType = media.headers.get("content-type") ?? "audio/mpeg";
  // Twilio media is often Transfer-Encoding: chunked with no Content-Length.
  // R2 put() rejects unknown-length streams; buffer first.
  const audio = await media.arrayBuffer();
  await env.VOICEMAIL.put(r2Key, audio, {
    httpMetadata: { contentType },
  });

  const durationRaw = params.RecordingDuration;
  const durationSec = durationRaw ? Number.parseInt(durationRaw, 10) : null;
  const voicemailId = crypto.randomUUID();
  const createdAt = nowIso();

  try {
    if (call.status === "no-answer") {
      const claimed = await markCallVoicemail(env.DB, call.twilio_call_sid, createdAt);
      if (!claimed) {
        const current = await getCallByTwilioSid(env.DB, call.twilio_call_sid);
        if (current?.status !== "voicemail") {
          await env.VOICEMAIL.delete(r2Key);
          return new Response(null, { status: 204 });
        }
      }
    }

    await insertVoicemail(env.DB, {
      id: voicemailId,
      call_id: call.id,
      r2_key: r2Key,
      duration_sec: Number.isFinite(durationSec) ? durationSec : null,
      created_at: createdAt,
      listened_at: null,
      updated_at: createdAt,
    });
  } catch (error) {
    const existing = await getVoicemailByR2Key(env.DB, r2Key);
    if (existing) {
      return new Response(null, { status: 204 });
    }
    try {
      await env.VOICEMAIL.delete(r2Key);
    } catch (deleteError) {
      console.error(
        JSON.stringify({
          message: "voicemail r2 cleanup failed",
          callSid,
          error: deleteError instanceof Error ? deleteError.message : String(deleteError),
        }),
      );
    }
    throw error;
  }

  ctx.waitUntil(
    notifyAll(env, {
      type: "voicemail",
      voicemailId,
      callId: call.id,
      fromE164: call.from_e164,
      durationSec: Number.isFinite(durationSec) ? durationSec : null,
    }),
  );

  return new Response(null, { status: 204 });
}

export async function handleOutboundVoice(
  request: Request,
  env: Env,
  params: Record<string, string>,
): Promise<Response> {
  const to = (params.To ?? "").trim();
  const callSid = params.CallSid;
  if (!to || !callSid) {
    return twiml("<Say>Missing destination.</Say><Hangup/>");
  }

  const callerId = env.TWILIO_PHONE_NUMBER;
  if (!callerId) {
    return twiml("<Say>The phone number is not configured.</Say><Hangup/>");
  }

  const fromIdentity = clientIdentityFromTwilio(params.From);
  let answeredByEmail: string | null = null;
  let answeredByIdentity: string | null = fromIdentity;
  if (fromIdentity) {
    const client = await getClientByIdentity(env.DB, fromIdentity);
    if (client && !client.revoked_at) {
      answeredByEmail = client.user_email;
      answeredByIdentity = client.identity;
    }
  }

  const now = nowIso();
  await insertCall(env.DB, {
    id: crypto.randomUUID(),
    twilio_call_sid: callSid,
    direction: "outbound",
    from_e164: callerId,
    to_e164: to,
    status: "ringing",
    answered_by_email: answeredByEmail,
    answered_by_identity: answeredByIdentity,
    started_at: now,
    ended_at: null,
    duration_sec: null,
    updated_at: now,
  });

  const statusUrl = `${originOf(request, env)}/twilio/voice/status`;
  const actionUrl = `${originOf(request, env)}/twilio/voice/dial-complete`;
  return twiml(
    `<Dial callerId="${xmlEscape(callerId)}" answerOnBridge="true" timeout="60" action="${xmlEscape(actionUrl)}" method="POST"><Number statusCallback="${xmlEscape(statusUrl)}" statusCallbackEvent="answered completed">${xmlEscape(to)}</Number></Dial>`,
  );
}

export async function handleIncomingSms(
  env: Env,
  ctx: ExecutionContext,
  params: Record<string, string>,
): Promise<Response> {
  const from = params.From ?? "";
  const to = params.To ?? env.TWILIO_PHONE_NUMBER ?? "";
  const body = params.Body ?? "";
  const sid = params.MessageSid ?? params.SmsSid ?? null;
  const createdAt = nowIso();

  const conversation = await upsertConversation(env.DB, from, createdAt, body);
  const messageId = crypto.randomUUID();
  await insertMessage(env.DB, {
    id: messageId,
    conversation_id: conversation.id,
    direction: "inbound",
    from_e164: from,
    to_e164: to,
    body,
    twilio_sid: sid,
    delivery_status: "received",
    error_code: null,
    error_message: null,
    created_at: createdAt,
    updated_at: createdAt,
  });

  ctx.waitUntil(
    notifyAll(env, {
      type: "sms",
      conversationId: conversation.id,
      messageId,
      fromE164: from,
      body,
    }),
  );

  return emptyTwiml();
}

export type SmsSendResult =
  | { ok: true; sid: string; status: MessageDeliveryStatus }
  | { ok: false; error: string; code: string | null };

function clipError(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").replace(/\s+/g, " ").trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.slice(0, 300);
}

function asErrorCode(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  if (typeof value === "string" && value.trim()) {
    return value.trim().slice(0, 32);
  }
  return null;
}

export async function sendSms(
  env: Env,
  to: string,
  body: string,
  statusCallbackUrl: string,
): Promise<SmsSendResult> {
  const accountSid = env.TWILIO_ACCOUNT_SID;
  const authToken = env.TWILIO_AUTH_TOKEN;
  const from = env.TWILIO_PHONE_NUMBER;
  if (!accountSid || !authToken || !from) {
    return { ok: false, error: "Twilio SMS is not configured", code: null };
  }

  const form = new URLSearchParams({ To: to, From: from, Body: body });
  if (statusCallbackUrl) {
    form.set("StatusCallback", statusCallbackUrl);
  }

  let response: Response;
  try {
    response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${accountSid}:${authToken}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form,
    });
  } catch {
    return { ok: false, error: "Could not reach Twilio", code: null };
  }

  let payload: { sid?: string; status?: string; message?: string; error_message?: string; error_code?: unknown } = {};
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    payload = {};
  }

  if (!response.ok || !payload.sid) {
    return {
      ok: false,
      error: clipError(payload.error_message || payload.message) ?? `Twilio SMS failed (${response.status})`,
      code: asErrorCode(payload.error_code),
    };
  }

  return {
    ok: true,
    sid: payload.sid,
    status: normalizeDeliveryStatus(payload.status) ?? "queued",
  };
}

/** Twilio Message status callback. Updates the outbound row; does not store a second message. */
export async function handleSmsStatus(env: Env, params: Record<string, string>): Promise<Response> {
  const sid = params.MessageSid || params.SmsSid || "";
  const status = normalizeDeliveryStatus(params.MessageStatus);
  if (!sid || !status || status === "received") {
    return new Response(null, { status: 204 });
  }

  await updateMessageDelivery(
    env.DB,
    sid,
    status,
    asErrorCode(params.ErrorCode),
    clipError(params.ErrorMessage),
    nowIso(),
  );
  return new Response(null, { status: 204 });
}
