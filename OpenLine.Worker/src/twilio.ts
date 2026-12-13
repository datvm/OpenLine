import twilio from "twilio";
import {
  claimRingingCall,
  endActiveCall,
  getCallByTwilioSid,
  getClientByIdentity,
  insertCall,
  insertMessage,
  insertVoicemail,
  listRingableIdentities,
  markCallVoicemail,
  nowIso,
  upsertConversation,
  getRingTimeoutSec,
  type CallRow,
} from "./db";
import { notifyAll } from "./push";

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

function xmlEscape(value: string): string {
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

function originOf(request: Request): string {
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

async function lookupCall(
  env: Env,
  params: Record<string, string>,
): Promise<CallRow | null> {
  const candidates = [params.ParentCallSid, params.CallSid, params.DialCallSid, params.DialedCallSid].filter(
    (sid): sid is string => Boolean(sid),
  );
  for (const sid of candidates) {
    const row = await getCallByTwilioSid(env.DB, sid);
    if (row) {
      return row;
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

  if (inserted) {
    ctx.waitUntil(
      notifyAll(env, {
        type: "incoming_call",
        twilioCallSid: callSid,
        fromE164: from,
        toE164: to,
      }),
    );
  }

  const timeout = await getRingTimeoutSec(env.DB);
  const identities = await listRingableIdentities(env.DB);
  const statusUrl = `${originOf(request)}/twilio/voice/status`;
  const actionUrl = `${originOf(request)}/twilio/voice/dial-complete`;

  if (identities.length === 0) {
    const recordingUrl = `${originOf(request)}/twilio/voice/recording`;
    return twiml(
      `<Say>No one is available. Please leave a message after the tone.</Say><Record playBeep="true" maxLength="180" timeout="5" recordingStatusCallback="${xmlEscape(recordingUrl)}" recordingStatusCallbackMethod="POST"/>`,
    );
  }

  const clients = identities
    .map(
      (identity) =>
        `<Client statusCallback="${xmlEscape(statusUrl)}" statusCallbackEvent="answered completed">${xmlEscape(identity)}</Client>`,
    )
    .join("");

  return twiml(
    `<Dial answerOnBridge="true" timeout="${timeout}" action="${xmlEscape(actionUrl)}" method="POST">${clients}</Dial>`,
  );
}

export async function handleDialComplete(
  request: Request,
  env: Env,
  params: Record<string, string>,
): Promise<Response> {
  const call = await lookupCall(env, params);
  if (!call || call.direction !== "inbound" || call.status !== "ringing") {
    return emptyTwiml();
  }

  const recordingUrl = `${originOf(request)}/twilio/voice/recording`;
  return twiml(
    `<Say>Please leave a message after the tone.</Say><Record playBeep="true" maxLength="180" timeout="5" recordingStatusCallback="${xmlEscape(recordingUrl)}" recordingStatusCallbackMethod="POST"/>`,
  );
}

export async function handleVoiceStatus(env: Env, params: Record<string, string>): Promise<Response> {
  const now = nowIso();
  const call = await lookupCall(env, params);
  if (!call) {
    return new Response(null, { status: 204 });
  }

  const rawStatus = params.CallStatus || params.DialCallStatus || params.CallStatusEvent;
  const mapped = mapCallStatus(rawStatus);
  const identity = clientIdentityFromTwilio(params.To || params.Called);

  if (mapped === "in-progress") {
    let email: string | null = call.answered_by_email;
    let answeredIdentity = identity ?? call.answered_by_identity;
    if (answeredIdentity) {
      const client = await getClientByIdentity(env.DB, answeredIdentity);
      if (client) {
        email = client.user_email;
        answeredIdentity = client.identity;
      }
    }
    await claimRingingCall(env.DB, call.twilio_call_sid, email, answeredIdentity, now);
    return new Response(null, { status: 204 });
  }

  if (mapped === "completed" || mapped === "canceled" || mapped === "no-answer") {
    const durationRaw = params.CallDuration || params.DialCallDuration;
    const duration = durationRaw ? Number.parseInt(durationRaw, 10) : null;
    await endActiveCall(
      env.DB,
      call.twilio_call_sid,
      mapped,
      now,
      now,
      Number.isFinite(duration) ? duration : null,
    );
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
  if (!media.ok || !media.body) {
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
  await env.VOICEMAIL.put(r2Key, media.body, {
    httpMetadata: { contentType },
  });

  const durationRaw = params.RecordingDuration;
  const durationSec = durationRaw ? Number.parseInt(durationRaw, 10) : null;
  const voicemailId = crypto.randomUUID();
  const createdAt = nowIso();

  await insertVoicemail(env.DB, {
    id: voicemailId,
    call_id: call.id,
    r2_key: r2Key,
    duration_sec: Number.isFinite(durationSec) ? durationSec : null,
    created_at: createdAt,
  });
  await markCallVoicemail(env.DB, call.twilio_call_sid, createdAt);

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

  const statusUrl = `${originOf(request)}/twilio/voice/status`;
  const actionUrl = `${originOf(request)}/twilio/voice/dial-complete`;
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
    created_at: createdAt,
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

export async function sendSms(
  env: Env,
  to: string,
  body: string,
): Promise<{ sid: string }> {
  const accountSid = env.TWILIO_ACCOUNT_SID;
  const authToken = env.TWILIO_AUTH_TOKEN;
  const from = env.TWILIO_PHONE_NUMBER;
  if (!accountSid || !authToken || !from) {
    throw new Error("Twilio SMS is not configured");
  }

  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${accountSid}:${authToken}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ To: to, From: from, Body: body }),
  });

  const payload = (await response.json()) as { sid?: string; message?: string; error_message?: string };
  if (!response.ok || !payload.sid) {
    throw new Error(payload.error_message || payload.message || `Twilio SMS failed (${response.status})`);
  }
  return { sid: payload.sid };
}
