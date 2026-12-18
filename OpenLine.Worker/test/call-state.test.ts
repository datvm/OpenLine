import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answerCall, hangupCall, sendCallToVoicemail } from "../src/call-actions";
import {
  claimRingingCall,
  getCallByTwilioSid,
  getClientByIdentity,
  getVoicemailByR2Key,
  insertCall,
  markCallVoicemail,
  transitionCall,
  type CallRow,
  type ClientRow,
} from "../src/db";
import {
  dialClientTwimlXml,
  handleDialComplete,
  handleIncomingVoice,
  handleOutboundVoice,
  handleRecording,
  handleVoiceStatus,
  handleVoicemail,
  handleVoicemailComplete,
  handleAnswerBridge,
  parkCallerTwiml,
  ringingParkTwiml,
  voicemailTwimlXml,
  PARK_DIAL_POLL_SEC,
  PARK_QUEUE_NAME,
  VOICEMAIL_PROMPT,
  VOICEMAIL_RECORD_TIMEOUT_SEC,
} from "../src/twilio";
import { createMemoryD1 } from "./d1";

const ORIGIN = "https://openline.example";
const PUSH_ENDPOINT = "https://push.example/household";
const HOLD_MUSIC = "https://cdn.example/hold.mp3?x=1&y=2";

type Captured = {
  url: string;
  method: string;
  body: string;
  contentType: string | null;
};

type WaitGate = {
  ctx: ExecutionContext;
  tasks: Promise<unknown>[];
  /** Let the current timeout finish, including a later chunk above 30s. */
  release: () => void;
  /** Block again for the next parked call. */
  arm: () => void;
  restore: () => void;
};

type SchedulerHost = typeof globalThis & { scheduler?: Scheduler };

function asKeyPair(key: CryptoKey | CryptoKeyPair): CryptoKeyPair {
  if (!("privateKey" in key)) {
    throw new Error("expected a CryptoKeyPair");
  }
  return key;
}

function asJwk(value: ArrayBuffer | JsonWebKey): JsonWebKey {
  if (value instanceof ArrayBuffer) {
    throw new Error("expected a JWK");
  }
  return value;
}

function asRawKey(value: ArrayBuffer | JsonWebKey): ArrayBuffer {
  if (!(value instanceof ArrayBuffer)) {
    throw new Error("expected raw key bytes");
  }
  return value;
}

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

async function generateVapid(): Promise<{ publicKey: string; privateKey: string }> {
  const key = asKeyPair(await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]));
  const jwk = asJwk(await crypto.subtle.exportKey("jwk", key.privateKey));
  const raw = new Uint8Array(asRawKey(await crypto.subtle.exportKey("raw", key.publicKey)));
  if (!jwk.d) {
    throw new Error("VAPID private key missing d");
  }
  return { publicKey: b64url(raw), privateKey: jwk.d };
}

async function generatePushKeys(): Promise<{ p256dh: string; auth: string }> {
  const key = asKeyPair(await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]));
  const raw = new Uint8Array(asRawKey(await crypto.subtle.exportKey("raw", key.publicKey)));
  return { p256dh: b64url(raw), auth: b64url(crypto.getRandomValues(new Uint8Array(16))) };
}

function testEnv(db: D1Database, vapid: { publicKey: string; privateKey: string }): Env {
  return {
    DB: db,
    VOICEMAIL: {} as R2Bucket,
    POLICY_AUD: "",
    TEAM_DOMAIN: "",
    TWILIO_ACCOUNT_SID: "ACtest",
    TWILIO_AUTH_TOKEN: "test-token",
    TWILIO_API_KEY: "SKtest",
    TWILIO_API_SECRET: "secret",
    TWILIO_TWIML_APP_SID: "APtest",
    TWILIO_PHONE_NUMBER: "+15555550100",
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: "mailto:openline@example.com",
    GEMINI_API_KEY: "",
  };
}

function idleCtx(): ExecutionContext {
  return {
    waitUntil(promise: Promise<unknown>) {
      void promise;
    },
    passThroughOnException() {},
  } as ExecutionContext;
}

function waitGate(): WaitGate {
  const pending: Array<() => void> = [];
  let passthrough = false;
  const tasks: Promise<unknown>[] = [];
  const host = globalThis as SchedulerHost;
  const previous = host.scheduler;
  host.scheduler = {
    wait: () => {
      if (passthrough) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        pending.push(resolve);
      });
    },
  };
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      tasks.push(promise);
    },
    passThroughOnException() {},
  } as ExecutionContext;
  return {
    ctx,
    tasks,
    release() {
      passthrough = true;
      for (const resolve of pending.splice(0)) {
        resolve();
      }
    },
    arm() {
      passthrough = false;
    },
    restore() {
      host.scheduler = previous;
    },
  };
}

function installFetch(captured: Captured[]): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    let body = "";
    if (typeof init?.body === "string") {
      body = init.body;
    } else if (init?.body instanceof URLSearchParams) {
      body = init.body.toString();
    }
    captured.push({ url, method, body, contentType: headers.get("content-type") });
    return new Response("", { status: 201 });
  };
  return () => {
    globalThis.fetch = original;
  };
}

function twilioUpdates(captured: Captured[]): Captured[] {
  return captured.filter((call) => call.url.includes("/Calls/"));
}

function form(call: Captured): URLSearchParams {
  return new URLSearchParams(call.body);
}

async function insertClient(
  db: D1Database,
  email: string,
  identity: string,
  push?: { p256dh: string; auth: string },
): Promise<ClientRow> {
  await db
    .prepare(`INSERT OR IGNORE INTO users (email, created_at) VALUES (?, ?)`)
    .bind(email, "2026-12-13T00:00:00.000Z")
    .run();
  await db
    .prepare(
      `INSERT INTO clients (
         id, user_email, identity, label, push_endpoint, push_p256dh, push_auth, last_seen
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      email,
      identity,
      identity,
      push ? PUSH_ENDPOINT : null,
      push?.p256dh ?? null,
      push?.auth ?? null,
      "2026-12-13T00:00:00.000Z",
    )
    .run();
  const client = await getClientByIdentity(db, identity);
  if (!client) {
    throw new Error(`missing client ${identity}`);
  }
  return client;
}

function ringingCall(sid: string, direction: CallRow["direction"]): CallRow {
  const now = "2026-12-13T00:00:00.000Z";
  return {
    id: crypto.randomUUID(),
    twilio_call_sid: sid,
    direction,
    from_e164: direction === "inbound" ? "+15555551000" : "+15555550100",
    to_e164: direction === "inbound" ? "+15555550100" : "+15555551999",
    status: "ringing",
    answered_by_email: null,
    answered_by_identity: null,
    started_at: now,
    ended_at: null,
    duration_sec: null,
    updated_at: now,
  };
}

function actionRequest(sid: string): Request {
  return new Request(`${ORIGIN}/api/calls/${sid}/answer`);
}

describe("TwiML builders", () => {
  it("parks SignalWire inbound on looping hold music and escapes the URL", async () => {
    const response = parkCallerTwiml(HOLD_MUSIC);
    const xml = await response.text();
    expect(xml).toContain('<Play loop="0">');
    expect(xml).toContain("x=1&amp;y=2");
    expect(xml).not.toContain("x=1&y=2");
  });

  it("parks Twilio inbound on Dial answerOnBridge with no audio verbs", async () => {
    const response = ringingParkTwiml(ORIGIN, "/twilio", 25);
    expect(response.headers.get("Content-Type")).toBe("text/xml; charset=utf-8");
    const xml = await response.text();
    expect(xml).toBe(
      `<?xml version="1.0" encoding="UTF-8"?><Response><Dial answerOnBridge="true" timeout="25" action="${ORIGIN}/twilio/voice/dial-complete?park=1" method="POST"><Queue>${PARK_QUEUE_NAME}</Queue></Dial></Response>`,
    );
    const polled = ringingParkTwiml(ORIGIN, "/twilio", PARK_DIAL_POLL_SEC);
    expect(await polled.text()).toContain(`timeout="${PARK_DIAL_POLL_SEC}"`);
    expect(xml.startsWith(`<?xml version="1.0" encoding="UTF-8"?><Response><Dial answerOnBridge="true"`)).toBe(true);
    expect(xml).not.toContain("<Play");
    expect(xml).not.toContain("<Say");
    expect(xml).not.toContain("<Pause");
    expect(xml).not.toContain("<Client");
  });

  it("clamps the ringing park Dial timeout to Twilio's 5–120s window", async () => {
    expect(await (await ringingParkTwiml(ORIGIN, "/twilio", 1)).text()).toContain('timeout="5"');
    expect(await (await ringingParkTwiml(ORIGIN, "/twilio", 120)).text()).toContain('timeout="120"');
    expect(await (await ringingParkTwiml(ORIGIN, "/twilio", 999)).text()).toContain('timeout="120"');
  });

  it("builds Say+Record voicemail and a single-client Dial", () => {
    const vm = voicemailTwimlXml(ORIGIN, `Tom & Jerry's "line"`);
    expect(vm).toContain("<Say>Tom &amp; Jerry&apos;s &quot;line&quot;</Say>");
    expect(vm).toContain(`recordingStatusCallback="${ORIGIN}/twilio/voice/recording"`);
    expect(vm).toContain(`action="${ORIGIN}/twilio/voice/voicemail-complete"`);
    expect(vm).toContain('playBeep="true"');
    expect(vm).toContain(`timeout="${VOICEMAIL_RECORD_TIMEOUT_SEC}"`);
    expect(vm).toContain('finishOnKey=""');
    expect(vm).not.toContain('timeout="5"');

    const dial = dialClientTwimlXml(ORIGIN, "alice_phone", "CA_parent");
    expect(dial).toContain("<Identity>alice_phone</Identity>");
    expect(dial).toContain('name="parentCallSid" value="CA_parent"');
    expect(dial).toContain(`${ORIGIN}/twilio/voice/dial-complete`);
    expect(dial).toContain('answerOnBridge="true"');
    expect(dial.startsWith(`<?xml version="1.0" encoding="UTF-8"?><Response><Dial answerOnBridge="true"`)).toBe(true);
    expect(dial).not.toMatch(/<Response>.*<(Play|Say|Pause)/);
  });
});

describe("transitionCall SQL contract", () => {
  let db: D1Database;

  beforeEach(() => {
    db = createMemoryD1();
  });

  it("lets the first writer win and rejects an empty from-list", async () => {
    const sid = "CA_sql";
    expect(await insertCall(db, ringingCall(sid, "inbound"))).toBe(true);
    expect(await insertCall(db, ringingCall(sid, "inbound"))).toBe(false);

    const now = "2026-12-13T00:00:01.000Z";
    expect(await transitionCall(db, sid, [], "canceled", { updatedAt: now })).toBe(false);
    expect(await transitionCall(db, sid, ["ringing"], "in-progress", {
      updatedAt: now,
      answeredByEmail: "alice@example.com",
      answeredByIdentity: "alice_phone",
    })).toBe(true);
    expect(await transitionCall(db, sid, ["ringing"], "in-progress", {
      updatedAt: now,
      answeredByEmail: "bob@example.com",
      answeredByIdentity: "bob_phone",
    })).toBe(false);

    const row = await getCallByTwilioSid(db, sid);
    expect(row?.status).toBe("in-progress");
    expect(row?.answered_by_identity).toBe("alice_phone");
  });

  it("keeps duration when the update passes null and ignores sibling identities", async () => {
    const sid = "CA_owned";
    const row = ringingCall(sid, "inbound");
    row.status = "in-progress";
    row.answered_by_identity = "alice_phone";
    row.duration_sec = 9;
    await insertCall(db, row);

    const now = "2026-12-13T00:00:02.000Z";
    expect(await transitionCall(db, sid, ["in-progress"], "completed", {
      updatedAt: now,
      endedAt: now,
      durationSec: null,
      requireAnsweredByIdentity: "bob_phone",
    })).toBe(false);
    expect((await getCallByTwilioSid(db, sid))?.status).toBe("in-progress");

    expect(await transitionCall(db, sid, ["in-progress"], "completed", {
      updatedAt: now,
      endedAt: now,
      durationSec: null,
      requireAnsweredByIdentity: "alice_phone",
    })).toBe(true);
    const completed = await getCallByTwilioSid(db, sid);
    expect(completed?.status).toBe("completed");
    expect(completed?.duration_sec).toBe(9);

    const missed = ringingCall("CA_missed", "inbound");
    missed.status = "no-answer";
    await insertCall(db, missed);
    expect(await markCallVoicemail(db, "CA_missed", now)).toBe(true);
    expect((await getCallByTwilioSid(db, "CA_missed"))?.status).toBe("voicemail");
  });
});

describe("inbound park, answer, hangup, voicemail, and timeout", () => {
  let db: D1Database;
  let env: Env;
  let captured: Captured[];
  let restoreFetch: () => void;
  let gate: WaitGate;
  let alice: ClientRow;
  let bob: ClientRow;

  beforeEach(async () => {
    db = createMemoryD1();
    await db.prepare(`UPDATE settings SET value = ? WHERE key = 'hold_music_url'`).bind(HOLD_MUSIC).run();
    env = testEnv(db, await generateVapid());
    const push = await generatePushKeys();
    alice = await insertClient(db, "alice@example.com", "alice_phone", push);
    bob = await insertClient(db, "bob@example.com", "bob_phone");
    captured = [];
    restoreFetch = installFetch(captured);
    gate = waitGate();
  });

  afterEach(async () => {
    gate.release();
    await Promise.all(gate.tasks);
    gate.restore();
    restoreFetch();
  });

  async function park(sid = "CA_in"): Promise<{ xml: string; sid: string }> {
    gate.arm();
    const response = await handleIncomingVoice(
      new Request(`${ORIGIN}/twilio/voice/incoming`, { method: "POST" }),
      env,
      gate.ctx,
      { CallSid: sid, From: "+15555551000", To: "+15555550100" },
    );
    const xml = await response.text();
    await viWaitForPush();
    return { xml, sid };
  }

  async function viWaitForPush(): Promise<void> {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (captured.some((call) => call.url === PUSH_ENDPOINT)) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`push was not sent; fetches=${captured.map((call) => call.url).join(",")}`);
  }

  it("inserts a ringing call, returns Dial answerOnBridge park TwiML, and pushes", async () => {
    const { xml, sid } = await park();
    expect(xml).toContain('<Dial answerOnBridge="true"');
    expect(xml).toContain(`<Queue>${PARK_QUEUE_NAME}</Queue>`);
    expect(xml).toContain(`${ORIGIN}/twilio/voice/dial-complete?park=1`);
    expect(xml).toContain(`timeout="${PARK_DIAL_POLL_SEC}"`);
    expect(xml).not.toContain("<Play");
    expect(xml).not.toContain("<Say");
    expect(xml).not.toContain("<Pause");
    expect(xml).not.toContain("<Record");
    expect(xml).not.toContain("<Client");

    const call = await getCallByTwilioSid(db, sid);
    expect(call?.status).toBe("ringing");
    expect(call?.direction).toBe("inbound");

    const push = captured.find((call) => call.url === PUSH_ENDPOINT);
    expect(push?.method).toBe("POST");
    expect(push?.contentType).toBe("application/octet-stream");
    expect(twilioUpdates(captured)).toHaveLength(0);
  });

  it("keeps the park Dial poll independent of household ring timeout", async () => {
    await db.prepare(`UPDATE settings SET value = ? WHERE key = 'ring_timeout_sec'`).bind("40").run();
    const { xml } = await park("CA_timeout_attr");
    expect(xml).toContain(`timeout="${PARK_DIAL_POLL_SEC}"`);
    expect(xml).not.toContain('timeout="40"');
  });

  it("claims ringing for the first answer and returns 409 to the second client", async () => {
    const { sid } = await park();
    const [first, second] = await Promise.all([
      answerCall(env, actionRequest(sid), sid, alice),
      answerCall(env, actionRequest(sid), sid, bob),
    ]);
    const results = [first, second].sort((a, b) => a.status - b.status);
    expect(results[0]?.status).toBe(200);
    expect(results[1]?.status).toBe(409);

    const winner = results[0]?.body as { call: { status: string; answeredByIdentity: string } };
    const loser = results[1]?.body as { error: string; status: string; answeredByIdentity: string };
    expect(winner.call.status).toBe("in-progress");
    expect(loser.error).toBe("Call was already handled.");
    expect(loser.answeredByIdentity).toBe(winner.call.answeredByIdentity);
    expect(["alice_phone", "bob_phone"]).toContain(winner.call.answeredByIdentity);

    const updates = twilioUpdates(captured).map((call) => form(call));
    expect(updates).toHaveLength(1);
    expect(updates[0]!.get("Url")).toBe(`${ORIGIN}/twilio/voice/answer-bridge`);
    expect(updates[0]!.get("Method")).toBe("POST");
    expect(updates[0]!.get("Twiml")).toBeNull();

    gate.release();
    await Promise.all(gate.tasks);
    expect((await getCallByTwilioSid(db, sid))?.status).toBe("in-progress");
    expect(twilioUpdates(captured)).toHaveLength(1);
  });

  it("cancels a ringing hangup and only lets the answering device hang up in-progress", async () => {
    const ringing = await park("CA_ring_hangup");
    const canceled = await hangupCall(env, ringing.sid, alice);
    expect(canceled.status).toBe(200);
    expect((canceled.body as { call: { status: string; answeredByIdentity: string } }).call).toMatchObject({
      status: "canceled",
      answeredByIdentity: "alice_phone",
    });
    expect(form(twilioUpdates(captured)[0]!).get("Status")).toBe("completed");

    gate.release();
    await Promise.all(gate.tasks);
    expect((await getCallByTwilioSid(db, ringing.sid))?.status).toBe("canceled");
    expect(twilioUpdates(captured).some((call) => (form(call).get("Twiml") ?? "").includes("<Record"))).toBe(false);

    const live = await park("CA_live_hangup");
    const answered = await answerCall(env, actionRequest(live.sid), live.sid, alice);
    expect(answered.status).toBe(200);
    const beforeSibling = twilioUpdates(captured).length;
    const sibling = await hangupCall(env, live.sid, bob);
    expect(sibling.status).toBe(409);
    expect((sibling.body as { error: string }).error).toBe("Only the answering device can hang up this call.");
    expect(twilioUpdates(captured)).toHaveLength(beforeSibling);

    const owner = await hangupCall(env, live.sid, alice);
    expect(owner.status).toBe(200);
    expect(form(twilioUpdates(captured).at(-1)!).get("Status")).toBe("completed");
    // Hangup only REST-completes Twilio. D1 stays in-progress until the status callback.
    expect((await getCallByTwilioSid(db, live.sid))?.status).toBe("in-progress");
    expect((await getCallByTwilioSid(db, live.sid))?.answered_by_identity).toBe("alice_phone");
  });

  it("sends a ringing call to voicemail and conflicts once it is in progress", async () => {
    const ringing = await park("CA_vm");
    const sent = await sendCallToVoicemail(env, actionRequest(ringing.sid), ringing.sid, alice);
    expect(sent.status).toBe(200);
    expect((sent.body as { call: { status: string; answeredByIdentity: string } }).call).toMatchObject({
      status: "voicemail",
      answeredByIdentity: "alice_phone",
    });
    const update = form(twilioUpdates(captured)[0]!);
    expect(update.get("Url")).toBe(`${ORIGIN}/twilio/voice/voicemail`);
    expect(update.get("Method")).toBe("POST");
    expect(update.get("Twiml")).toBeNull();

    gate.release();
    await Promise.all(gate.tasks);
    expect((await getCallByTwilioSid(db, ringing.sid))?.status).toBe("voicemail");
    expect(twilioUpdates(captured)).toHaveLength(1);

    const live = await park("CA_vm_busy");
    expect((await answerCall(env, actionRequest(live.sid), live.sid, alice)).status).toBe(200);
    const before = twilioUpdates(captured).length;
    const blocked = await sendCallToVoicemail(env, actionRequest(live.sid), live.sid, bob);
    expect(blocked.status).toBe(409);
    expect((blocked.body as { error: string }).error).toBe("Cannot send an in-progress call to voicemail.");
    expect(twilioUpdates(captured)).toHaveLength(before);
  });

  it("records after park timeout while ringing and does nothing if the call was claimed", async () => {
    const missed = await park("CA_timeout");
    expect((await getCallByTwilioSid(db, missed.sid))?.status).toBe("ringing");
    gate.release();
    await Promise.all(gate.tasks);

    expect((await getCallByTwilioSid(db, missed.sid))?.status).toBe("no-answer");
    expect((await getCallByTwilioSid(db, missed.sid))?.ended_at).toBeTruthy();
    const timeoutUpdate = form(twilioUpdates(captured)[0]!);
    expect(timeoutUpdate.get("Url")).toBe(`${ORIGIN}/twilio/voice/voicemail`);
    expect(timeoutUpdate.get("Twiml")).toBeNull();

    const claimed = await park("CA_timeout_claimed");
    const answered = await answerCall(env, actionRequest(claimed.sid), claimed.sid, alice);
    expect(answered.status).toBe(200);
    const updatesBeforeTimeout = twilioUpdates(captured).length;
    gate.release();
    await Promise.all(gate.tasks);
    expect((await getCallByTwilioSid(db, claimed.sid))?.status).toBe("in-progress");
    expect(twilioUpdates(captured)).toHaveLength(updatesBeforeTimeout);
    const later = twilioUpdates(captured)
      .slice(updatesBeforeTimeout - 1)
      .map((call) => form(call));
    expect(later.some((update) => (update.get("Twiml") ?? "").includes("<Record"))).toBe(false);
    expect(later.some((update) => update.get("Url") === `${ORIGIN}/twilio/voice/answer-bridge`)).toBe(true);
  });
});

describe("dial-complete and sibling client legs", () => {
  let db: D1Database;
  let env: Env;

  beforeEach(async () => {
    db = createMemoryD1();
    env = testEnv(db, { publicKey: "unused", privateKey: "unused" });
    await insertClient(db, "alice@example.com", "alice_phone");
    await insertClient(db, "bob@example.com", "bob_phone");
  });

  it("does not take the inbound voicemail path for outbound Dial-complete", async () => {
    const outbound = await handleOutboundVoice(
      new Request(`${ORIGIN}/twilio/voice/outbound`, { method: "POST" }),
      env,
      idleCtx(),
      { CallSid: "CA_out", To: "+15555551999", From: "client:alice_phone" },
    );
    const dial = await outbound.text();
    expect(dial).toContain('callerId="+15555550100"');
    expect(dial).toContain("<Number");
    expect(dial).toContain(`${ORIGIN}/twilio/voice/dial-complete`);
    expect(dial).not.toContain("<Record");
    expect((await getCallByTwilioSid(db, "CA_out"))?.direction).toBe("outbound");

    const done = await handleDialComplete(
      new Request(`${ORIGIN}/twilio/voice/dial-complete`, { method: "POST" }),
      env,
      { CallSid: "CA_out", DialCallStatus: "no-answer" },
    );
    const noAnswerXml = await done.text();
    expect(noAnswerXml).toContain("<Hangup/>");
    expect(noAnswerXml).not.toContain("<Record");
    const call = await getCallByTwilioSid(db, "CA_out");
    expect(call?.status).toBe("no-answer");
    expect(call?.ended_at).toBeTruthy();

    await insertCall(db, ringingCall("CA_out_done", "outbound"));
    const completed = await handleDialComplete(
      new Request(`${ORIGIN}/twilio/voice/dial-complete`, { method: "POST" }),
      env,
      { CallSid: "CA_out_done", DialCallStatus: "completed", DialCallDuration: "12" },
    );
    expect(await completed.text()).not.toContain("<Record");
    expect((await getCallByTwilioSid(db, "CA_out_done"))?.status).toBe("completed");
  });

  it("records an inbound Dial-complete only while the parent is still ringing", async () => {
    await insertCall(db, ringingCall("CA_in_dial", "inbound"));
    const recorded = await handleDialComplete(
      new Request(`${ORIGIN}/twilio/voice/dial-complete`, { method: "POST" }),
      env,
      { CallSid: "CA_in_dial", DialCallStatus: "no-answer" },
    );
    const xml = await recorded.text();
    expect(xml).toContain("<Record");
    expect((await getCallByTwilioSid(db, "CA_in_dial"))?.status).toBe("no-answer");

    const owned = ringingCall("CA_in_owned", "inbound");
    owned.status = "in-progress";
    owned.answered_by_identity = "alice_phone";
    await insertCall(db, owned);
    const empty = await handleDialComplete(
      new Request(`${ORIGIN}/twilio/voice/dial-complete`, { method: "POST" }),
      env,
      { CallSid: "CA_in_owned", DialCallStatus: "busy" },
    );
    const hangupXml = await empty.text();
    expect(hangupXml).toContain("<Hangup/>");
    expect(hangupXml).not.toContain("<Record");
    expect((await getCallByTwilioSid(db, "CA_in_owned"))?.status).toBe("completed");

    const bridged = ringingCall("CA_in_caller_hangup", "inbound");
    bridged.status = "in-progress";
    bridged.answered_by_identity = "alice_phone";
    await insertCall(db, bridged);
    const callerGone = await handleDialComplete(
      new Request(`${ORIGIN}/twilio/voice/dial-complete`, { method: "POST" }),
      env,
      { CallSid: "CA_in_caller_hangup", DialCallStatus: "completed", DialCallDuration: "18" },
    );
    expect(await callerGone.text()).toContain("<Hangup/>");
    const after = await getCallByTwilioSid(db, "CA_in_caller_hangup");
    expect(after?.status).toBe("completed");
    expect(after?.duration_sec).toBe(18);
  });

  it("sends park Dial timeout to voicemail while ringing and Dials the Client after Answer", async () => {
    await insertCall(db, ringingCall("CA_park_timeout", "inbound"));
    const recorded = await handleDialComplete(
      new Request(`${ORIGIN}/twilio/voice/dial-complete?park=1`, { method: "POST" }),
      env,
      { CallSid: "CA_park_timeout", DialCallStatus: "no-answer" },
    );
    const xml = await recorded.text();
    expect(xml).toContain("<Record");
    expect(xml).toContain("<Say>");
    expect(xml).toContain(`${ORIGIN}/twilio/voice/voicemail-complete`);
    expect((await getCallByTwilioSid(db, "CA_park_timeout"))?.status).toBe("no-answer");

    const owned = ringingCall("CA_park_owned", "inbound");
    owned.status = "in-progress";
    owned.answered_by_identity = "alice_phone";
    await insertCall(db, owned);
    const bridged = await handleDialComplete(
      new Request(`${ORIGIN}/twilio/voice/dial-complete?park=1`, { method: "POST" }),
      env,
      { CallSid: "CA_park_owned", DialCallStatus: "no-answer" },
    );
    const bridgedXml = await bridged.text();
    expect(bridgedXml).toContain("<Identity>alice_phone</Identity>");
    expect(bridgedXml).toContain('answerOnBridge="true"');
    expect(bridgedXml).toContain(`${ORIGIN}/twilio/voice/dial-complete`);
    expect(bridgedXml).not.toContain("<Hangup/>");
    expect(bridgedXml).not.toContain("<Record");
    expect(bridgedXml).not.toMatch(/<Response>\s*<\/Response>/);
    expect((await getCallByTwilioSid(db, "CA_park_owned"))?.status).toBe("in-progress");
    expect((await getCallByTwilioSid(db, "CA_park_owned"))?.answered_by_identity).toBe("alice_phone");
  });

  it("re-parks a still-ringing poll Dial until household ring timeout", async () => {
    const fresh = ringingCall("CA_park_poll", "inbound");
    fresh.started_at = new Date().toISOString();
    fresh.updated_at = fresh.started_at;
    await insertCall(db, fresh);
    const polled = await handleDialComplete(
      new Request(`${ORIGIN}/twilio/voice/dial-complete?park=1`, { method: "POST" }),
      env,
      { CallSid: "CA_park_poll", DialCallStatus: "no-answer" },
    );
    const xml = await polled.text();
    expect(xml).toContain(`<Queue>${PARK_QUEUE_NAME}</Queue>`);
    expect(xml).toContain(`timeout="${PARK_DIAL_POLL_SEC}"`);
    expect(xml).toContain(`${ORIGIN}/twilio/voice/dial-complete?park=1`);
    expect(xml).not.toContain("<Record");
    expect(xml).not.toContain("<Client");
    expect((await getCallByTwilioSid(db, "CA_park_poll"))?.status).toBe("ringing");
  });

  it("serves Dial Client TwiML from the Answer REST redirect document", async () => {
    const owned = ringingCall("CA_bridge", "inbound");
    owned.status = "in-progress";
    owned.answered_by_identity = "alice_phone";
    await insertCall(db, owned);
    const served = await handleAnswerBridge(
      new Request(`${ORIGIN}/twilio/voice/answer-bridge`, { method: "POST" }),
      env,
      { CallSid: "CA_bridge" },
    );
    const xml = await served.text();
    expect(xml).toContain("<Identity>alice_phone</Identity>");
    expect(xml).toContain(`${ORIGIN}/twilio/voice/dial-complete`);
    expect(xml).not.toContain("park=1");

    await insertCall(db, ringingCall("CA_still_ringing", "inbound"));
    const ringing = await handleAnswerBridge(
      new Request(`${ORIGIN}/twilio/voice/answer-bridge`, { method: "POST" }),
      env,
      { CallSid: "CA_still_ringing" },
    );
    expect(await ringing.text()).toMatch(/<Response>\s*<\/Response>/);
  });

  it("re-serves Record when park Dial-complete races with Send to voicemail", async () => {
    const parked = ringingCall("CA_vm_race", "inbound");
    parked.status = "voicemail";
    await insertCall(db, parked);
    const response = await handleDialComplete(
      new Request(`${ORIGIN}/twilio/voice/dial-complete?park=1`, { method: "POST" }),
      env,
      { CallSid: "CA_vm_race", DialCallStatus: "completed" },
    );
    const xml = await response.text();
    expect(xml).toContain("<Record");
    expect(xml).toContain(`${ORIGIN}/twilio/voice/voicemail-complete`);
    expect(xml).not.toMatch(/<Response>\s*<\/Response>/);
    expect((await getCallByTwilioSid(db, "CA_vm_race"))?.status).toBe("voicemail");
  });

  it("serves Record TwiML for a voicemail redirect and hangs up after Record action", async () => {
    const parked = ringingCall("CA_vm_doc", "inbound");
    parked.status = "voicemail";
    await insertCall(db, parked);
    const served = await handleVoicemail(
      new Request(`${ORIGIN}/twilio/voice/voicemail`, { method: "POST" }),
      env,
      { CallSid: "CA_vm_doc" },
    );
    const xml = await served.text();
    expect(xml).toContain("<Record");
    expect(xml).toContain(VOICEMAIL_PROMPT);
    expect(xml).toContain(`${ORIGIN}/twilio/voice/voicemail-complete`);

    const done = await handleVoicemailComplete(
      new Request(`${ORIGIN}/twilio/voice/voicemail-complete`, { method: "POST" }),
      env,
      { CallSid: "CA_vm_doc" },
    );
    const doneXml = await done.text();
    expect(doneXml).toContain("<Hangup/>");
    expect(doneXml).toContain("Thank you");
    expect((await getCallByTwilioSid(db, "CA_vm_doc"))?.status).toBe("voicemail");
  });

  it("does not let a sibling client cancel or complete Alice's call", async () => {
    const sid = "CA_alice";
    await insertCall(db, ringingCall(sid, "inbound"));
    expect(await claimRingingCall(db, sid, "alice@example.com", "alice_phone", "2026-12-13T00:00:03.000Z")).toBe(true);

    for (const status of ["canceled", "no-answer", "completed"]) {
      const response = await handleVoiceStatus(new Request(`${ORIGIN}/twilio/voice/status`, { method: "POST" }), env, idleCtx(), {
        ParentCallSid: sid,
        CallSid: `CA_child_${status}`,
        CallStatus: status,
        To: "client:bob_phone",
        CallDuration: "3",
      });
      expect(response.status).toBe(204);
      const call = await getCallByTwilioSid(db, sid);
      expect(call?.status).toBe("in-progress");
      expect(call?.answered_by_identity).toBe("alice_phone");
      expect(call?.ended_at).toBeNull();
    }

    const bobAnswers = await handleVoiceStatus(new Request(`${ORIGIN}/twilio/voice/status`, { method: "POST" }), env, idleCtx(), {
      ParentCallSid: sid,
      CallSid: "CA_child_bob_answer",
      CallStatus: "in-progress",
      To: "client:bob_phone",
    });
    expect(bobAnswers.status).toBe(204);
    expect((await getCallByTwilioSid(db, sid))?.answered_by_identity).toBe("alice_phone");

    const aliceEnds = await handleVoiceStatus(new Request(`${ORIGIN}/twilio/voice/status`, { method: "POST" }), env, idleCtx(), {
      ParentCallSid: sid,
      CallSid: "CA_child_alice",
      CallStatus: "completed",
      To: "client:alice_phone",
      CallDuration: "15",
    });
    expect(aliceEnds.status).toBe(204);
    const finished = await getCallByTwilioSid(db, sid);
    expect(finished?.status).toBe("completed");
    expect(finished?.duration_sec).toBe(15);
    expect(finished?.answered_by_identity).toBe("alice_phone");
  });

  it("ends a ringing inbound when the parent CallStatus is completed", async () => {
    await insertCall(db, ringingCall("CA_parent_done", "inbound"));
    const response = await handleVoiceStatus(new Request(`${ORIGIN}/twilio/voice/status`, { method: "POST" }), env, idleCtx(), {
      CallSid: "CA_parent_done",
      CallStatus: "completed",
      CallDuration: "8",
    });
    expect(response.status).toBe(204);
    const call = await getCallByTwilioSid(db, "CA_parent_done");
    expect(call?.status).toBe("completed");
    expect(call?.ended_at).toBeTruthy();
    expect(call?.duration_sec).toBe(8);
  });

  it("ends a live inbound when the caller hangs up (parent CallStatus completed)", async () => {
    const live = ringingCall("CA_parent_live_hangup", "inbound");
    live.status = "in-progress";
    live.answered_by_identity = "alice_phone";
    live.answered_by_email = "alice@example.com";
    await insertCall(db, live);
    const response = await handleVoiceStatus(new Request(`${ORIGIN}/twilio/voice/status`, { method: "POST" }), env, idleCtx(), {
      CallSid: "CA_parent_live_hangup",
      CallStatus: "completed",
      CallDuration: "22",
    });
    expect(response.status).toBe(204);
    const call = await getCallByTwilioSid(db, "CA_parent_live_hangup");
    expect(call?.status).toBe("completed");
    expect(call?.ended_at).toBeTruthy();
    expect(call?.duration_sec).toBe(22);
    expect(call?.answered_by_identity).toBe("alice_phone");
  });

  it("cancels a claimed inbound when the parent CallStatus is canceled", async () => {
    const owned = ringingCall("CA_parent_cancel", "inbound");
    owned.status = "in-progress";
    owned.answered_by_identity = "alice_phone";
    owned.answered_by_email = "alice@example.com";
    await insertCall(db, owned);
    const response = await handleVoiceStatus(new Request(`${ORIGIN}/twilio/voice/status`, { method: "POST" }), env, idleCtx(), {
      CallSid: "CA_parent_cancel",
      CallStatus: "canceled",
    });
    expect(response.status).toBe(204);
    const call = await getCallByTwilioSid(db, "CA_parent_cancel");
    expect(call?.status).toBe("canceled");
    expect(call?.ended_at).toBeTruthy();
    expect(call?.answered_by_identity).toBe("alice_phone");
  });

  it("marks a claimed inbound no-answer when the parent never connected", async () => {
    const owned = ringingCall("CA_parent_busy", "inbound");
    owned.status = "in-progress";
    owned.answered_by_identity = "alice_phone";
    await insertCall(db, owned);
    const response = await handleVoiceStatus(new Request(`${ORIGIN}/twilio/voice/status`, { method: "POST" }), env, idleCtx(), {
      CallSid: "CA_parent_busy",
      CallStatus: "busy",
    });
    expect(response.status).toBe(204);
    expect((await getCallByTwilioSid(db, "CA_parent_busy"))?.status).toBe("no-answer");
  });
});

function isReadableStream(value: unknown): value is ReadableStream {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as ReadableStream).getReader === "function" &&
    !ArrayBuffer.isView(value)
  );
}

function memoryR2(): {
  bucket: R2Bucket;
  objects: Map<string, { body: ArrayBuffer; contentType: string | undefined }>;
} {
  const objects = new Map<string, { body: ArrayBuffer; contentType: string | undefined }>();
  const bucket = {
    async put(key: string, value: unknown, options?: { httpMetadata?: { contentType?: string } }) {
      if (isReadableStream(value)) {
        throw new TypeError(
          "Provided readable stream must have a known length (request/response body or readable half of FixedLengthStream)",
        );
      }
      let body: ArrayBuffer;
      if (value instanceof ArrayBuffer) {
        body = value.slice(0);
      } else if (ArrayBuffer.isView(value)) {
        const copy = new Uint8Array(value.byteLength);
        copy.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
        body = copy.buffer;
      } else {
        throw new TypeError("unexpected R2 put value");
      }
      objects.set(key, { body, contentType: options?.httpMetadata?.contentType });
      return {} as R2Object;
    },
    async delete(key: string) {
      objects.delete(key);
    },
  } as R2Bucket;
  return { bucket, objects };
}

function chunkedMp3Response(bytes: Uint8Array): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const mid = Math.max(1, Math.floor(bytes.byteLength / 2));
      controller.enqueue(bytes.subarray(0, mid));
      controller.enqueue(bytes.subarray(mid));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "audio/mpeg" },
  });
}

describe("handleRecording buffers chunked Twilio media for R2", () => {
  let db: D1Database;
  let env: Env;
  let restoreFetch: () => void;
  const r2 = memoryR2();
  const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x01, 0x02, 0x03, 0x04]);

  beforeEach(async () => {
    db = createMemoryD1();
    env = testEnv(db, { publicKey: "unused", privateKey: "unused" });
    env.VOICEMAIL = r2.bucket;
    r2.objects.clear();
    const original = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/Recordings/")) {
        const response = chunkedMp3Response(mp3);
        expect(response.headers.get("content-length")).toBeNull();
        const auth = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get(
          "authorization",
        );
        expect(auth).toBe(`Basic ${btoa("ACtest:test-token")}`);
        return response;
      }
      return new Response("", { status: 201 });
    };
    restoreFetch = () => {
      globalThis.fetch = original;
    };
  });

  afterEach(() => {
    restoreFetch();
  });

  it("stores voicemail audio when Twilio returns a stream with no Content-Length", async () => {
    const callSid = "CA0e8b094d541c4b896f3af9faf169cf16";
    const recordingSid = "REtestchunked";
    const call = ringingCall(callSid, "inbound");
    call.status = "voicemail";
    expect(await insertCall(db, call)).toBe(true);

    const response = await handleRecording(
      new Request(`${ORIGIN}/twilio/voice/recording`, { method: "POST" }),
      env,
      idleCtx(),
      {
        RecordingStatus: "completed",
        RecordingSid: recordingSid,
        RecordingUrl: `https://api.twilio.com/2010-04-01/Accounts/ACtest/Recordings/${recordingSid}`,
        CallSid: callSid,
        RecordingDuration: "12",
      },
    );
    expect(response.status).toBe(204);

    const r2Key = `voicemail/${callSid}/${recordingSid}.mp3`;
    const stored = r2.objects.get(r2Key);
    expect(stored).toBeDefined();
    expect(stored?.contentType).toBe("audio/mpeg");
    expect(new Uint8Array(stored!.body)).toEqual(mp3);

    const row = await getVoicemailByR2Key(db, r2Key);
    expect(row?.call_id).toBe(call.id);
    expect(row?.duration_sec).toBe(12);
  });
});

describe("same-account client-to-client loopback", () => {
  let db: D1Database;
  let env: Env;
  let captured: Captured[];
  let restoreFetch: () => void;
  let gate: WaitGate;
  let alice: ClientRow;
  let bob: ClientRow;

  beforeEach(async () => {
    db = createMemoryD1();
    env = testEnv(db, await generateVapid());
    alice = await insertClient(db, "alice@example.com", "alice_phone");
    bob = await insertClient(db, "bob@example.com", "bob_phone");
    captured = [];
    restoreFetch = installFetch(captured);
    gate = waitGate();
  });

  afterEach(async () => {
    gate.release();
    await Promise.all(gate.tasks);
    gate.restore();
    restoreFetch();
  });

  it("parks a Client call to the household number instead of Dial Number", async () => {
    const response = await handleOutboundVoice(
      new Request(`${ORIGIN}/twilio/voice/outbound`, { method: "POST" }),
      env,
      gate.ctx,
      { CallSid: "CA_intercom", To: "+15555550100", From: "client:alice_phone" },
    );
    const xml = await response.text();
    expect(xml).toContain("<Queue>");
    expect(xml).toContain(`action="${ORIGIN}/twilio/voice/dial-complete?park=1"`);
    expect(xml).not.toContain("<Number");
    expect(xml).not.toContain('callerId=');
    const call = await getCallByTwilioSid(db, "CA_intercom");
    expect(call?.direction).toBe("inbound");
    expect(call?.status).toBe("ringing");
    expect(call?.from_e164).toBe("client:alice_phone");
    expect(call?.to_e164).toBe("+15555550100");
    expect(call?.answered_by_identity).toBeNull();
  });

  it("rejects answering from the device that placed the call and Dials the other identity", async () => {
    await handleOutboundVoice(
      new Request(`${ORIGIN}/twilio/voice/outbound`, { method: "POST" }),
      env,
      gate.ctx,
      { CallSid: "CA_intercom_answer", To: "+15555550100", From: "client:alice_phone" },
    );
    const self = await answerCall(
      env,
      actionRequest("CA_intercom_answer"),
      "CA_intercom_answer",
      alice,
    );
    expect(self.status).toBe(409);
    expect((self.body as { error: string }).error).toContain("this device");
    expect((await getCallByTwilioSid(db, "CA_intercom_answer"))?.status).toBe("ringing");

    const other = await answerCall(
      env,
      actionRequest("CA_intercom_answer"),
      "CA_intercom_answer",
      bob,
    );
    expect(other.status).toBe(200);
    expect((await getCallByTwilioSid(db, "CA_intercom_answer"))?.answered_by_identity).toBe("bob_phone");
    const update = twilioUpdates(captured)
      .map((call) => form(call))
      .find((body) => body.get("Url") === `${ORIGIN}/twilio/voice/answer-bridge`);
    expect(update?.get("Method")).toBe("POST");
    expect(update?.get("Twiml")).toBeNull();
  });
});
