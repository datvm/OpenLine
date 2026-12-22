import { completeBotCall } from "./bot-call";
import {
  claimRingingCall,
  getCallByTwilioSid,
  getClientByIdentity,
  getHoldMusicUrl,
  getRingTimeoutSec,
  getVoicemailByR2Key,
  getNumber,
  insertCall,
  insertMessage,
  insertVoicemail,
  isE164,
  markCallVoicemail,
  normalizeDeliveryStatus,
  nowIso,
  transitionCall,
  updateMessageDelivery,
  upsertConversation,
  type CallRow,
} from "./db";
import { defaultOrListedFrom, ensureNumbers, noteInboundTo, resolveDefaultFrom } from "./numbers";
import { notifyAll } from "./push";
import {
  ANSWER_DIAL_TIMEOUT_SEC,
  conferenceRoomName,
  dialClientTwimlXml as dialClientTwimlForPrefix,
  dialConferenceTwimlXml,
  fromEnv,
  isConferenceRoomName,
  isFabricAddress,
  prefixToProviderId,
  providerForId,
  providerForPrefix,
  type ProviderId,
  type SmsSendResult,
  type WebhookPrefix,
} from "./telephony";
import { emptyTwiml, hangupTwiml, twiml, xmlEscape } from "./xml";

export { ANSWER_DIAL_TIMEOUT_SEC, type SmsSendResult };
export { xmlEscape };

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
  return providerForPrefix(env, "/twilio").verifyWebhook(request, params);
}

export function originOf(request: Request, env?: Env, prefix?: WebhookPrefix): string {
  if (env) {
    const tel = prefix ? providerForPrefix(env, prefix) : fromEnv(env);
    return tel.publicOrigin(request);
  }
  return new URL(request.url).origin;
}

export function webhookPrefixOf(request: Request): WebhookPrefix {
  return new URL(request.url).pathname.startsWith("/signalwire/") ? "/signalwire" : "/twilio";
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

/** Silence before Record ends. Twilio's default 5s drops a caller who pauses after the beep. */
export const VOICEMAIL_RECORD_TIMEOUT_SEC = 15;

export function voicemailTwimlInner(origin: string, prompt: string, prefix: WebhookPrefix = "/twilio"): string {
  const recordingUrl = `${origin}${prefix}/voice/recording`;
  const actionUrl = `${origin}${prefix}/voice/voicemail-complete`;
  // action is required: without it Twilio hangs up at end of document (and did so
  // immediately when this TwiML was sent inline via REST). finishOnKey="" so DTMF
  // from the caller (Quo keypad, AMD) does not stop recording.
  return `<Say>${xmlEscape(prompt)}</Say><Record playBeep="true" maxLength="180" timeout="${VOICEMAIL_RECORD_TIMEOUT_SEC}" finishOnKey="" action="${xmlEscape(actionUrl)}" method="POST" recordingStatusCallback="${xmlEscape(recordingUrl)}" recordingStatusCallbackMethod="POST"/>`;
}

export function voicemailTwimlXml(origin: string, prompt: string, prefix: WebhookPrefix = "/twilio"): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${voicemailTwimlInner(origin, prompt, prefix)}</Response>`;
}

function voicemailRecordTwiml(request: Request, env: Env, prompt: string): Response {
  const prefix = webhookPrefixOf(request);
  return twiml(voicemailTwimlInner(originOf(request, env, prefix), prompt, prefix));
}

function dialClientTwimlResponse(request: Request, env: Env, identity: string, parentCallSid: string): Response {
  const prefix = webhookPrefixOf(request);
  const origin = originOf(request, env, prefix);
  return new Response(dialClientTwimlForPrefix(origin, identity, parentCallSid, prefix), {
    status: 200,
    headers: { "Content-Type": "text/xml; charset=utf-8" },
  });
}

/** TwiML document Twilio fetches after a REST redirect to Dial this Client. */
export async function handleAnswerBridge(
  request: Request,
  env: Env,
  params: Record<string, string>,
): Promise<Response> {
  const callSid = params.CallSid;
  if (!callSid) {
    return hangupTwiml();
  }
  const call = await getCallByTwilioSid(env.DB, callSid);
  if (!call) {
    return hangupTwiml();
  }
  if (call.status !== "in-progress" || !call.answered_by_identity) {
    return emptyTwiml();
  }
  return dialClientTwimlResponse(request, env, call.answered_by_identity, call.twilio_call_sid);
}

/** TwiML document Twilio fetches after a REST redirect to voicemail. */
export async function handleVoicemail(
  request: Request,
  env: Env,
  params: Record<string, string>,
): Promise<Response> {
  const callSid = params.CallSid;
  if (!callSid) {
    return hangupTwiml();
  }
  const call = await getCallByTwilioSid(env.DB, callSid);
  if (!call) {
    return hangupTwiml();
  }
  if (call.status !== "voicemail" && call.status !== "no-answer") {
    return emptyTwiml();
  }
  return voicemailRecordTwiml(request, env, VOICEMAIL_PROMPT);
}

/** Record `action`: recording finished (timeout, maxLength, or caller done). Then hang up. */
export async function handleVoicemailComplete(
  _request: Request,
  env: Env,
  params: Record<string, string>,
): Promise<Response> {
  const callSid = params.CallSid;
  if (callSid) {
    const call = await getCallByTwilioSid(env.DB, callSid);
    if (call && call.status !== "voicemail" && call.status !== "no-answer") {
      return emptyTwiml();
    }
  }
  return twiml("<Say>Thank you. Goodbye.</Say><Hangup/>");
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
 * Empty Twilio queue used as a ringing park. Dialing a Queue that has no
 * members waits until Dial timeout (or a REST TwiML update) without answering
 * the inbound PSTN leg when `answerOnBridge` is set.
 *
 * REST Url/Twiml updates do not interrupt an unanswered answerOnBridge Dial, so
 * this Dial is a short poll: while ringing, `dial-complete?park=1` re-parks;
 * after Answer it Dials the Client; after voicemail it Records. Household
 * `ring_timeout_sec` still gates scheduler voicemail, not this poll.
 */
export const PARK_QUEUE_NAME = "openline-park";
export const PARK_DIAL_POLL_SEC = 5;

let parkQueueReady = false;

function dialParkTimeoutSec(timeoutSec: number): number {
  return Math.max(5, clampRingTimeoutSec(timeoutSec));
}

/**
 * Twilio inbound park: `<Dial answerOnBridge>` as the first (only) verb so the
 * caller stays in the ringing state until park `action` re-parks, Dials the
 * answering Client, or Records voicemail. `<Play>`/`<Say>`/`<Pause>` would
 * answer immediately and cannot be used here.
 */
export function ringingParkTwiml(
  origin: string,
  prefix: WebhookPrefix,
  timeoutSec: number,
): Response {
  const timeout = dialParkTimeoutSec(timeoutSec);
  const actionUrl = `${origin}${prefix}/voice/dial-complete?park=1`;
  return twiml(
    `<Dial answerOnBridge="true" timeout="${timeout}" action="${xmlEscape(actionUrl)}" method="POST"><Queue>${PARK_QUEUE_NAME}</Queue></Dial>`,
  );
}

/**
 * SignalWire inbound park: looping household hold music. cXML inbound is
 * already answered when the webhook returns; hold music is also used as
 * Conference waitUrl after Answer.
 */
export function parkCallerTwiml(holdMusicUrl: string): Response {
  return twiml(`<Play loop="0">${xmlEscape(holdMusicUrl)}</Play>`);
}

async function ensureParkQueue(env: Env, prefix: WebhookPrefix): Promise<void> {
  if (parkQueueReady) {
    return;
  }
  const tel = providerForPrefix(env, prefix);
  const rest = tel.restUrl("/Queues.json");
  const basic = tel.basicAuth();
  if (!rest || !basic) {
    return;
  }
  const headers = { Authorization: `Basic ${basic}` };
  try {
    const listed = await fetch(rest, { headers, signal: AbortSignal.timeout(2000) });
    if (listed.ok) {
      try {
        const body = (await listed.json()) as { queues?: Array<{ friendly_name?: string | null }> };
        if ((body.queues ?? []).some((row) => row.friendly_name === PARK_QUEUE_NAME)) {
          parkQueueReady = true;
          return;
        }
      } catch {
        /* list body was not JSON; try create */
      }
    }
    const created = await fetch(rest, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ FriendlyName: PARK_QUEUE_NAME, MaxSize: "1" }),
      signal: AbortSignal.timeout(2000),
    });
    if (created.ok) {
      parkQueueReady = true;
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "park queue ensure failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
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
async function voicemailIfStillRinging(
  env: Env,
  origin: string,
  callSid: string,
  timeoutSec: number,
  prefix: WebhookPrefix,
): Promise<void> {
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
  await redirectCallToVoicemail(env, callSid, origin, VOICEMAIL_PROMPT, prefix);
}

export function dialClientTwimlXml(
  origin: string,
  identity: string,
  parentCallSid: string,
  timeoutSec = ANSWER_DIAL_TIMEOUT_SEC,
  prefix: WebhookPrefix = "/twilio",
): string {
  return dialClientTwimlForPrefix(origin, identity, parentCallSid, prefix, timeoutSec);
}

async function telForCallSid(env: Env, callSid: string): Promise<ReturnType<typeof providerForId>> {
  const call = await getCallByTwilioSid(env.DB, callSid);
  return providerForId(env, call?.provider);
}

function providerIdForInsert(request: Request): ProviderId {
  return prefixToProviderId(webhookPrefixOf(request));
}

/** Hang up the parent PSTN call. Prefer completed; ringing-only legs may need canceled. */
export async function hangupTwilioCall(env: Env, callSid: string): Promise<boolean> {
  return (await telForCallSid(env, callSid)).hangupCall(callSid);
}

export async function redirectCallToVoicemail(
  env: Env,
  callSid: string,
  origin: string,
  _prompt: string,
  prefix?: WebhookPrefix,
): Promise<boolean> {
  const tel = prefix ? providerForPrefix(env, prefix) : await telForCallSid(env, callSid);
  const webhook = prefix ?? tel.webhookPrefix;
  // Url (not inline Twiml) so Record has a TwiML document and an action URL.
  // Inline Twiml + Record without action hangs the PSTN caller immediately.
  return tel.updateCall(callSid, {
    Url: `${origin}${webhook}/voice/voicemail`,
    Method: "POST",
  });
}

export async function replaceCallTwiml(env: Env, callSid: string, twimlXml: string): Promise<boolean> {
  return (await telForCallSid(env, callSid)).updateCall(callSid, { Twiml: twimlXml });
}

export type RedirectDialResult = { ok: true } | { ok: false; error: string };

export async function redirectCallToDialClient(
  env: Env,
  callSid: string,
  origin: string,
  identity: string,
): Promise<RedirectDialResult> {
  const call = await getCallByTwilioSid(env.DB, callSid);
  const tel = providerForId(env, call?.provider);
  if (tel.id === "signalwire") {
    const from =
      call?.to_e164 && isE164(call.to_e164) ? call.to_e164 : await resolveDefaultFrom(env);
    if (!from || !isE164(from)) {
      return { ok: false, error: "No From number is configured for this call." };
    }
    const room = conferenceRoomName(callSid);
    const holdMusicUrl = await getHoldMusicUrl(env.DB);
    const client = await getClientByIdentity(env.DB, identity);
    const fabricTo = client?.fabric_address?.trim() ?? "";
    if (!isFabricAddress(fabricTo)) {
      return { ok: false, error: "This device has no Fabric address yet. Open the web client so it can register." };
    }
    const joinUrl = `${origin}${tel.webhookPrefix}/voice/join-device?room=${encodeURIComponent(room)}`;
    const created = await tel.createCall({
      To: fabricTo,
      From: from,
      Url: joinUrl,
      Method: "POST",
      StatusCallback: `${origin}${tel.webhookPrefix}/voice/status?parent=${encodeURIComponent(callSid)}`,
      StatusCallbackEvent: "initiated ringing answered completed",
      Timeout: String(ANSWER_DIAL_TIMEOUT_SEC),
    });
    if (!created.ok) {
      return { ok: false, error: created.error };
    }
    const updated = await tel.updateCall(callSid, {
      Twiml: dialConferenceTwimlXml(origin, room, tel.webhookPrefix, holdMusicUrl, ANSWER_DIAL_TIMEOUT_SEC, false),
    });
    return updated
      ? { ok: true }
      : { ok: false, error: "SignalWire accepted the device call but could not join the parent call." };
  }
  // Url (not inline Twiml), matching voicemail: unanswered answerOnBridge park
  // Dial ignores REST Twiml until that Dial's action runs. The document is
  // also re-served from dial-complete?park=1 after Answer.
  const updated = await tel.updateCall(callSid, {
    Url: `${origin}${tel.webhookPrefix}/voice/answer-bridge`,
    Method: "POST",
  });
  return updated
    ? { ok: true }
    : { ok: false, error: "The carrier could not connect this device to the call." };
}

export async function handleJoinDevice(request: Request, env: Env): Promise<Response> {
  const room = new URL(request.url).searchParams.get("room") ?? "";
  if (!isConferenceRoomName(room)) {
    return hangupTwiml();
  }
  const prefix = webhookPrefixOf(request);
  const origin = originOf(request, env, prefix);
  const holdMusicUrl = await getHoldMusicUrl(env.DB);
  return new Response(
    dialConferenceTwimlXml(origin, room, prefix, holdMusicUrl, ANSWER_DIAL_TIMEOUT_SEC, true),
    { status: 200, headers: { "Content-Type": "text/xml; charset=utf-8" } },
  );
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
  taggedParentSid?: string | null,
): Promise<{ call: CallRow; source: "self" | "child" } | null> {
  const parentSid = params.ParentCallSid || taggedParentSid || "";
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
  const to = await noteInboundTo(env, params.To);
  if (!callSid) {
    return twiml("<Say>Unable to process this call.</Say><Hangup/>");
  }

  const prefix = webhookPrefixOf(request);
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
    provider: providerIdForInsert(request),
  });

  const origin = originOf(request, env, prefix);
  const timeout = await getRingTimeoutSec(env.DB);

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
      voicemailIfStillRinging(env, origin, callSid, timeout, prefix).catch((error: unknown) => {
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

  if (prefix === "/twilio") {
    await ensureParkQueue(env, prefix);
    return ringingParkTwiml(origin, prefix, PARK_DIAL_POLL_SEC);
  }

  const holdMusicUrl = await getHoldMusicUrl(env.DB);
  return parkCallerTwiml(holdMusicUrl);
}

/**
 * Dial `action` after Answer (winner Dialed as one Client), the inbound ringing
 * park Dial (`?park=1`), and leftover Gather/Dial statuses from older park TwiML.
 * Park Dial completing after Answer must re-serve Dial Client (empty TwiML hangs
 * up an unanswered inbound). Park Dial racing with Send to voicemail must
 * re-serve Record. Still ringing and within ring timeout → re-park. Aged ringing
 * → voicemail Record.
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
  const isParkDial = new URL(request.url).searchParams.get("park") === "1";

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

  // Ringing-park Dial (`?park=1`) ended. REST Url/Twiml does not interrupt an
  // unanswered answerOnBridge Dial, so this action is what actually starts
  // Answer (Dial Client) and voicemail (Record). Empty TwiML hangs up.
  if (isParkDial) {
    const prefix = webhookPrefixOf(request);
    const origin = originOf(request, env, prefix);
    if (call.status === "voicemail" || call.status === "no-answer") {
      return voicemailRecordTwiml(request, env, VOICEMAIL_PROMPT);
    }
    if (call.status === "in-progress" && call.answered_by_identity) {
      return dialClientTwimlResponse(request, env, call.answered_by_identity, call.twilio_call_sid);
    }
    if (call.status !== "ringing") {
      return emptyTwiml();
    }
    if (dialStatus === "canceled") {
      await transitionCall(env.DB, call.twilio_call_sid, ["ringing"], "canceled", {
        updatedAt: now,
        endedAt: now,
      });
      await notifyAll(env, {
        type: "call_ended",
        twilioCallSid: call.twilio_call_sid,
        fromE164: call.from_e164,
        status: "canceled",
      });
      return emptyTwiml();
    }
    const ringTimeoutSec = await getRingTimeoutSec(env.DB);
    const startedMs = Date.parse(call.started_at ?? "");
    const elapsedSec = Number.isFinite(startedMs) ? (Date.now() - startedMs) / 1000 : ringTimeoutSec;
    if (elapsedSec < ringTimeoutSec) {
      return ringingParkTwiml(origin, prefix, PARK_DIAL_POLL_SEC);
    }
    if (!(await mayRecordVoicemail(env, call.twilio_call_sid, now))) {
      return emptyTwiml();
    }
    return voicemailRecordTwiml(request, env, VOICEMAIL_PROMPT);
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
    // Empty TwiML hangs up. If Dial action races with a REST voicemail redirect
    // (Play interrupted, or conference leave), re-serve Record so the caller stays.
    if (call.status === "voicemail" || call.status === "no-answer") {
      return voicemailRecordTwiml(request, env, VOICEMAIL_PROMPT);
    }
    return emptyTwiml();
  }

  if (dialStatus === "canceled") {
    await transitionCall(env.DB, call.twilio_call_sid, ["ringing"], "canceled", {
      updatedAt: now,
      endedAt: now,
    });
    await notifyAll(env, {
      type: "call_ended",
      twilioCallSid: call.twilio_call_sid,
      fromE164: call.from_e164,
      status: "canceled",
    });
    return emptyTwiml();
  }

  if (!(await mayRecordVoicemail(env, call.twilio_call_sid, now))) {
    return emptyTwiml();
  }
  return voicemailRecordTwiml(request, env, VOICEMAIL_PROMPT);
}

async function releaseUnansweredConference(
  request: Request,
  env: Env,
  call: CallRow,
): Promise<void> {
  // Device/conference leave must not tear down an in-progress Record.
  if (call.status === "voicemail") {
    return;
  }
  if (call.status === "no-answer") {
    const prefix = webhookPrefixOf(request);
    await redirectCallToVoicemail(env, call.twilio_call_sid, originOf(request, env, prefix), VOICEMAIL_PROMPT, prefix);
    return;
  }
  if (call.status !== "in-progress" && call.status !== "ringing") {
    return;
  }
  const now = nowIso();
  const claimed = await transitionCall(env.DB, call.twilio_call_sid, ["in-progress", "ringing"], "no-answer", {
    updatedAt: now,
    endedAt: now,
  });
  if (!claimed) {
    const current = await getCallByTwilioSid(env.DB, call.twilio_call_sid);
    if (current?.status === "no-answer") {
      const prefix = webhookPrefixOf(request);
      await redirectCallToVoicemail(env, call.twilio_call_sid, originOf(request, env, prefix), VOICEMAIL_PROMPT, prefix);
    }
    return;
  }
  const prefix = webhookPrefixOf(request);
  await redirectCallToVoicemail(env, call.twilio_call_sid, originOf(request, env, prefix), VOICEMAIL_PROMPT, prefix);
}

export async function handleVoiceStatus(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  params: Record<string, string>,
): Promise<Response> {
  const prefix = webhookPrefixOf(request);
  const taggedParent =
    prefix === "/signalwire" ? new URL(request.url).searchParams.get("parent") : null;
  const target = await lookupParentCall(env, params, taggedParent);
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

    if (
      taggedParent &&
      taggedParent === call.twilio_call_sid &&
      (mapped === "no-answer" || mapped === "canceled")
    ) {
      await releaseUnansweredConference(request, env, call);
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
    await transitionCall(env.DB, call.twilio_call_sid, ["in-progress", "ringing"], "completed", {
      updatedAt: now,
      endedAt: now,
      durationSec: duration,
    });
    ctx.waitUntil(
      notifyAll(env, {
        type: "call_ended",
        twilioCallSid: call.twilio_call_sid,
        fromE164: call.from_e164,
        status: "completed",
      }),
    );
    return new Response(null, { status: 204 });
  }

  if (mapped === "canceled") {
    await transitionCall(env.DB, call.twilio_call_sid, ["ringing", "bot", "in-progress"], "canceled", {
      updatedAt: now,
      endedAt: now,
      durationSec: duration,
    });
    ctx.waitUntil(
      notifyAll(env, {
        type: "call_ended",
        twilioCallSid: call.twilio_call_sid,
        fromE164: call.from_e164,
        status: "canceled",
      }),
    );
    return new Response(null, { status: 204 });
  }

  if (mapped === "no-answer") {
    await transitionCall(env.DB, call.twilio_call_sid, ["ringing", "in-progress"], "no-answer", {
      updatedAt: now,
      endedAt: now,
      durationSec: duration,
    });
    ctx.waitUntil(
      notifyAll(env, {
        type: "call_ended",
        twilioCallSid: call.twilio_call_sid,
        fromE164: call.from_e164,
        status: "no-answer",
      }),
    );
    return new Response(null, { status: 204 });
  }

  return new Response(null, { status: 204 });
}

export async function handleRecording(
  request: Request,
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

  const prefix = webhookPrefixOf(request);
  const tel = providerForId(env, call.provider || prefixToProviderId(prefix));
  const media = await tel.fetchRecording(recordingUrl);
  if (!media) {
    if (!tel.basicAuth()) {
      return new Response("Telephony is not configured", { status: 503 });
    }
    console.error(
      JSON.stringify({
        message: "recording fetch failed",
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

/** Client → household number. Hairpin Dial Number with the same callerId is Twilio 31000. */
export async function isHouseholdLoopback(env: Env, to: string, callerId: string): Promise<boolean> {
  if (!to) {
    return false;
  }
  if (callerId && to === callerId) {
    return true;
  }
  if (!isE164(to)) {
    return false;
  }
  await ensureNumbers(env);
  return Boolean(await getNumber(env.DB, to));
}

export async function handleOutboundVoice(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  params: Record<string, string>,
): Promise<Response> {
  const prefix = webhookPrefixOf(request);
  const query = prefix === "/signalwire" ? new URL(request.url).searchParams : null;
  const dest = (query?.get("Dest") ?? "").trim();
  const to = isE164(dest) ? dest : (params.To ?? "").trim();
  const callSid = params.CallSid;
  if (!to || !callSid) {
    return twiml("<Say>Missing destination.</Say><Hangup/>");
  }

  const requestedFrom = (params.From ?? "").trim().startsWith("+") ? params.From : params.CallerId;
  const callerId = await defaultOrListedFrom(env, requestedFrom);
  if (!callerId) {
    return twiml("<Say>The phone number is not configured.</Say><Hangup/>");
  }

  const taggedIdentity = query?.get("Identity") ?? "";
  const fromIdentity = clientIdentityFromTwilio(taggedIdentity) ?? clientIdentityFromTwilio(params.From);

  if (await isHouseholdLoopback(env, to, callerId)) {
    return handleIntercomOutbound(request, env, ctx, {
      callSid,
      to,
      fromIdentity,
      prefix,
    });
  }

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
    provider: providerIdForInsert(request),
  });

  const origin = originOf(request, env, prefix);
  const statusUrl = `${origin}${prefix}/voice/status`;
  const actionUrl = `${origin}${prefix}/voice/dial-complete`;
  return twiml(
    `<Dial callerId="${xmlEscape(callerId)}" answerOnBridge="true" timeout="60" action="${xmlEscape(actionUrl)}" method="POST"><Number statusCallback="${xmlEscape(statusUrl)}" statusCallbackEvent="answered completed">${xmlEscape(to)}</Number></Dial>`,
  );
}

async function handleIntercomOutbound(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  args: {
    callSid: string;
    to: string;
    fromIdentity: string | null;
    prefix: WebhookPrefix;
  },
): Promise<Response> {
  const { callSid, to, fromIdentity, prefix } = args;
  const origin = originOf(request, env, prefix);
  const now = nowIso();
  const fromE164 = fromIdentity ? `client:${fromIdentity}` : to;
  const inserted = await insertCall(env.DB, {
    id: crypto.randomUUID(),
    twilio_call_sid: callSid,
    direction: "inbound",
    from_e164: fromE164,
    to_e164: to,
    status: "ringing",
    answered_by_email: null,
    answered_by_identity: null,
    started_at: now,
    ended_at: null,
    duration_sec: null,
    updated_at: now,
    provider: providerIdForInsert(request),
  });
  const timeout = await getRingTimeoutSec(env.DB);
  if (inserted) {
    ctx.waitUntil(
      notifyAll(
        env,
        {
          type: "incoming_call",
          twilioCallSid: callSid,
          fromE164,
          toE164: to,
        },
        fromIdentity,
      ),
    );
    ctx.waitUntil(
      voicemailIfStillRinging(env, origin, callSid, timeout, prefix).catch((error: unknown) => {
        console.error(
          JSON.stringify({
            message: "intercom park timeout voicemail failed",
            callSid,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }),
    );
  }

  if (prefix === "/twilio") {
    await ensureParkQueue(env, prefix);
    return ringingParkTwiml(origin, prefix, PARK_DIAL_POLL_SEC);
  }

  const holdMusicUrl = await getHoldMusicUrl(env.DB);
  return parkCallerTwiml(holdMusicUrl);
}

export async function handleIncomingSms(
  env: Env,
  ctx: ExecutionContext,
  params: Record<string, string>,
): Promise<Response> {
  const from = params.From ?? "";
  const to = await noteInboundTo(env, params.To);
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
  from: string,
  statusCallbackUrl: string,
): Promise<SmsSendResult> {
  return fromEnv(env).sendSms(to, body, from, statusCallbackUrl);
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
