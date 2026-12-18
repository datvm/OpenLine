import {
  claimBotCall,
  claimRingingCall,
  getCallByTwilioSid,
  getClientByIdentity,
  getUser,
  nowIso,
  toCall,
  transitionCall,
  type CallRow,
  type ClientRow,
} from "./db";
import { isFabricAddress, providerForId, providerIdOf } from "./telephony";
import {
  clientIdentityFromTwilio,
  hangupTwilioCall,
  originOf,
  redirectCallToDialClient,
  redirectCallToVoicemail,
  replaceCallTwiml,
  VOICEMAIL_PROMPT,
} from "./twilio";
import { resolveAgentScript } from "./voice-agent";

export type CallActionBody = {
  status: number;
  body: unknown;
};

export type ActingClient = {
  ok: true;
  client: ClientRow;
};

export async function requireActingClient(
  request: Request,
  env: Env,
  userEmail: string,
): Promise<ActingClient | CallActionBody> {
  const identity = request.headers.get("X-OpenLine-Client")?.trim() ?? "";
  if (!identity) {
    return { status: 400, body: { error: "X-OpenLine-Client is required" } };
  }
  const client = await getClientByIdentity(env.DB, identity);
  if (!client || client.revoked_at) {
    return { status: 403, body: { error: "Unknown or revoked client" } };
  }
  if (client.user_email !== userEmail) {
    return { status: 403, body: { error: "Forbidden" } };
  }
  return { ok: true, client };
}

function okCall(call: CallRow): CallActionBody {
  return { status: 200, body: { call: toCall(call) } };
}

function notFound(): CallActionBody {
  return { status: 404, body: { error: "Not found" } };
}

function conflict(call: CallRow, error: string): CallActionBody {
  return {
    status: 409,
    body: {
      error,
      status: call.status,
      answeredByEmail: call.answered_by_email,
      answeredByIdentity: call.answered_by_identity,
    },
  };
}

function claimedRow(
  call: CallRow,
  patch: Partial<Pick<CallRow, "status" | "answered_by_email" | "answered_by_identity" | "ended_at" | "updated_at">>,
): CallRow {
  return { ...call, ...patch };
}

/** SignalWire Answer must not claim (and then hang up) a device with no Fabric address. */
function signalWireDeviceUnregistered(env: Env, call: CallRow, actor: ClientRow): CallActionBody | null {
  const provider = call.provider ?? providerIdOf(env);
  if (provider !== "signalwire") {
    return null;
  }
  if (isFabricAddress(actor.fabric_address)) {
    return null;
  }
  return { status: 409, body: { error: "This device isn't registered for SignalWire yet" } };
}

/** First writer wins: ringing → in-progress, then Twilio Dials only this Client. */
export async function answerCall(
  env: Env,
  request: Request,
  sid: string,
  actor: ClientRow,
): Promise<CallActionBody> {
  const call = await getCallByTwilioSid(env.DB, sid);
  if (!call) {
    return notFound();
  }

  if (call.status === "in-progress" && call.answered_by_identity === actor.identity) {
    return okCall(call);
  }

  if (call.direction !== "inbound") {
    return conflict(call, "Only inbound calls can be answered this way.");
  }

  const originator = clientIdentityFromTwilio(call.from_e164 ?? undefined);
  if (originator && originator === actor.identity) {
    return conflict(call, "This call is from this device. Answer on another signed-in client.");
  }

  if (call.status === "bot") {
    return takeOverBotCall(env, request, call, actor);
  }

  if (call.status !== "ringing") {
    return conflict(call, "Call is no longer ringing.");
  }

  const unregistered = signalWireDeviceUnregistered(env, call, actor);
  if (unregistered) {
    return unregistered;
  }

  const now = nowIso();
  const claimed = await claimRingingCall(env.DB, call.twilio_call_sid, actor.user_email, actor.identity, now);
  if (!claimed) {
    const current = (await getCallByTwilioSid(env.DB, sid)) ?? call;
    return conflict(current, "Call was already handled.");
  }

  return connectClient(env, request, call, actor, now);
}

export async function hangupCall(env: Env, sid: string, actor: ClientRow): Promise<CallActionBody> {
  const call = await getCallByTwilioSid(env.DB, sid);
  if (!call) {
    return notFound();
  }

  const now = nowIso();

  if (call.status === "bot" || call.status === "ringing") {
    const claimed = await transitionCall(env.DB, call.twilio_call_sid, [call.status], "canceled", {
      updatedAt: now,
      endedAt: now,
      answeredByEmail: actor.user_email,
      answeredByIdentity: actor.identity,
    });
    if (!claimed) {
      const current = (await getCallByTwilioSid(env.DB, sid)) ?? call;
      return conflict(current, "Call was already handled.");
    }
    await hangupTwilioCall(env, call.twilio_call_sid);
    const updated = await getCallByTwilioSid(env.DB, sid);
    return okCall(
      updated ??
        claimedRow(call, {
          status: "canceled",
          answered_by_email: actor.user_email,
          answered_by_identity: actor.identity,
          ended_at: now,
          updated_at: now,
        }),
    );
  }

  if (call.status === "in-progress") {
    if (call.answered_by_identity !== actor.identity) {
      return conflict(call, "Only the answering device can hang up this call.");
    }
    await hangupTwilioCall(env, call.twilio_call_sid);
    return okCall(call);
  }

  return conflict(call, "Call cannot be hung up.");
}

export async function sendCallToVoicemail(
  env: Env,
  request: Request,
  sid: string,
  actor: ClientRow,
): Promise<CallActionBody> {
  const call = await getCallByTwilioSid(env.DB, sid);
  if (!call) {
    return notFound();
  }

  if (call.status !== "ringing") {
    const error =
      call.status === "in-progress"
        ? "Cannot send an in-progress call to voicemail."
        : "Call is no longer ringing.";
    return conflict(call, error);
  }

  const now = nowIso();
  const claimed = await transitionCall(env.DB, call.twilio_call_sid, ["ringing"], "voicemail", {
    updatedAt: now,
    answeredByEmail: actor.user_email,
    answeredByIdentity: actor.identity,
  });
  if (!claimed) {
    const current = (await getCallByTwilioSid(env.DB, sid)) ?? call;
    return conflict(current, "Call was already handled.");
  }

  await redirectCallToVoicemail(env, call.twilio_call_sid, originOf(request, env), VOICEMAIL_PROMPT);

  const updated = await getCallByTwilioSid(env.DB, sid);
  return okCall(
    updated ??
      claimedRow(call, {
        status: "voicemail",
        answered_by_email: actor.user_email,
        answered_by_identity: actor.identity,
        updated_at: now,
      }),
  );
}

async function connectClient(
  env: Env,
  request: Request,
  call: CallRow,
  actor: ClientRow,
  now: string,
): Promise<CallActionBody> {
  const dialed = await redirectCallToDialClient(env, call.twilio_call_sid, originOf(request, env), actor.identity);
  if (!dialed.ok) {
    const endedAt = nowIso();
    await transitionCall(env.DB, call.twilio_call_sid, ["in-progress"], "completed", {
      updatedAt: endedAt,
      endedAt,
    });
    await hangupTwilioCall(env, call.twilio_call_sid);
    return { status: 502, body: { error: dialed.error } };
  }

  const updated = await getCallByTwilioSid(env.DB, call.twilio_call_sid);
  return okCall(
    updated ??
      claimedRow(call, {
        status: "in-progress",
        answered_by_email: actor.user_email,
        answered_by_identity: actor.identity,
        updated_at: now,
      }),
  );
}

/** Swap ConversationRelay for a Dial of this Client. The PSTN CallSid stays. */
async function takeOverBotCall(
  env: Env,
  request: Request,
  call: CallRow,
  actor: ClientRow,
): Promise<CallActionBody> {
  const unregistered = signalWireDeviceUnregistered(env, call, actor);
  if (unregistered) {
    return unregistered;
  }

  const now = nowIso();
  const claimed = await transitionCall(env.DB, call.twilio_call_sid, ["bot"], "in-progress", {
    updatedAt: now,
    answeredByEmail: actor.user_email,
    answeredByIdentity: actor.identity,
  });
  if (!claimed) {
    const current = (await getCallByTwilioSid(env.DB, call.twilio_call_sid)) ?? call;
    return conflict(current, "Call was already handled.");
  }
  return connectClient(env, request, call, actor, now);
}

/**
 * First writer wins: ringing → bot, then Twilio ConversationRelay on the parent
 * Call. Speech stays on Twilio. The Worker answers text prompts with Gemini.
 */
export async function handCallToBot(
  env: Env,
  request: Request,
  sid: string,
  actor: ClientRow,
): Promise<CallActionBody> {
  const call = await getCallByTwilioSid(env.DB, sid);
  if (!call) {
    return notFound();
  }

  if (call.status === "bot" && call.answered_by_identity === actor.identity) {
    return okCall(call);
  }

  if (call.direction !== "inbound") {
    return conflict(call, "Only inbound calls can be handed to the assistant.");
  }

  if (call.status !== "ringing") {
    return conflict(call, "Call is no longer ringing.");
  }

  const user = await getUser(env.DB, actor.user_email);
  const script = resolveAgentScript(user?.name ?? null, user?.agent_prompt ?? null);
  const tel = providerForId(env, call.provider ?? providerIdOf(env));
  const botTwiml = tel.botTwiml(originOf(request, env, tel.webhookPrefix), call.twilio_call_sid, script.greeting);
  if (!botTwiml) {
    return { status: 501, body: { error: "The assistant is not available on this telephony provider." } };
  }
  if (!String(env.GEMINI_API_KEY ?? "").trim()) {
    return { status: 501, body: { error: "The assistant is not configured." } };
  }

  const now = nowIso();
  const claimed = await claimBotCall(env.DB, call.twilio_call_sid, actor.user_email, actor.identity, now);
  if (!claimed) {
    const current = (await getCallByTwilioSid(env.DB, sid)) ?? call;
    return conflict(current, "Call was already handled.");
  }

  const redirected = await replaceCallTwiml(env, call.twilio_call_sid, botTwiml);
  if (!redirected) {
    const endedAt = nowIso();
    await transitionCall(env.DB, call.twilio_call_sid, ["bot"], "completed", {
      updatedAt: endedAt,
      endedAt,
    });
    await hangupTwilioCall(env, call.twilio_call_sid);
    return { status: 502, body: { error: "The carrier could not start the assistant on this call." } };
  }

  const updated = await getCallByTwilioSid(env.DB, sid);
  return okCall(
    updated ??
      claimedRow(call, {
        status: "bot",
        answered_by_email: actor.user_email,
        answered_by_identity: actor.identity,
        updated_at: now,
      }),
  );
}
