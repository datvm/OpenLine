import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { answerCall, hangupCall, handCallToBot } from "../src/call-actions";
import {
  getCallByTwilioSid,
  getClientByIdentity,
  insertCall,
  insertClient,
  setClientFabricAddress,
  upsertUser,
} from "../src/db";
import worker from "../src/index";
import {
  dialClientTwimlXml,
  fabricSubscriberAddress,
  fabricSubscriberReference,
  fromEnv,
  matchSubscriberResourceId,
  pickFabricAddress,
  recordingUrlAllowed,
  signalwireProvider,
  twilioProvider,
  validateHmacSignature,
} from "../src/telephony";
import {
  handleIncomingVoice,
  parkCallerTwiml,
  ringingParkTwiml,
  voicemailTwimlXml,
  PARK_DIAL_POLL_SEC,
  PARK_QUEUE_NAME,
} from "../src/twilio";
import { createMemoryD1 } from "./d1";

const ORIGIN = "https://openline.example";

function hmacSignature(secret: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url);
  return createHmac("sha1", secret).update(data, "utf8").digest("base64");
}

function testEnv(db: D1Database, extra: Partial<Env> = {}): Env {
  return {
    DB: db,
    VOICEMAIL: {} as R2Bucket,
    POLICY_AUD: "",
    TEAM_DOMAIN: "",
    TWILIO_ACCOUNT_SID: "ACtest",
    TWILIO_AUTH_TOKEN: "twilio-token",
    TWILIO_API_KEY: "SKtest",
    TWILIO_API_SECRET: "secret",
    TWILIO_TWIML_APP_SID: "APtest",
    TWILIO_PHONE_NUMBER: "+15555550100",
    VAPID_PUBLIC_KEY: "vapid-public",
    VAPID_PRIVATE_KEY: "vapid-private",
    VAPID_SUBJECT: "mailto:openline@example.com",
    GEMINI_API_KEY: "",
    ...extra,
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

function signedPost(url: string, params: Record<string, string>, secret: string, header: string): Request {
  const signature = hmacSignature(secret, url, params);
  return new Request(url, {
    method: "POST",
    headers: {
      [header]: signature,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(params),
  });
}

describe("HMAC signatures", () => {
  it("accepts a Twilio-style HMAC-SHA1 fixture", () => {
    const url = `${ORIGIN}/twilio/voice/incoming`;
    const params = { CallSid: "CA1", From: "+15555551000", To: "+15555550100" };
    const signature = hmacSignature("twilio-token", url, params);
    expect(validateHmacSignature("twilio-token", signature, url, params)).toBe(true);
    expect(twilioProvider(testEnv(createMemoryD1())).verifyWebhook(signedPost(url, params, "twilio-token", "X-Twilio-Signature"), params)).toBe(
      true,
    );
  });

  it("accepts a SignalWire HMAC fixture on X-SignalWire-Signature", () => {
    const env = testEnv(createMemoryD1(), {
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJtest",
      SIGNALWIRE_API_TOKEN: "api-token",
      SIGNALWIRE_SIGNING_KEY: "signing-key",
    });
    const url = `${ORIGIN}/signalwire/voice/incoming`;
    const params = { CallSid: "CA1", From: "+15555551000", To: "+15555550199" };
    const request = signedPost(url, params, "signing-key", "X-SignalWire-Signature");
    expect(signalwireProvider(env).verifyWebhook(request, params)).toBe(true);
    expect(signalwireProvider(env).verifyWebhook(new Request(url, { method: "POST" }), params)).toBe(false);
  });
});

describe("provider REST and XML", () => {
  it("keeps Twilio ringing-park TwiML byte-stable and /twilio callback URLs", async () => {
    const hold = "https://cdn.example/hold.mp3?x=1&y=2";
    const holdPark = parkCallerTwiml(hold);
    expect(holdPark.headers.get("Content-Type")).toBe("text/xml; charset=utf-8");
    expect(await holdPark.text()).toBe(
      `<?xml version="1.0" encoding="UTF-8"?><Response><Play loop="0">https://cdn.example/hold.mp3?x=1&amp;y=2</Play></Response>`,
    );
    const ring = ringingParkTwiml(ORIGIN, "/twilio", 25);
    expect(ring.headers.get("Content-Type")).toBe("text/xml; charset=utf-8");
    expect(await ring.text()).toBe(
      `<?xml version="1.0" encoding="UTF-8"?><Response><Dial answerOnBridge="true" timeout="25" action="${ORIGIN}/twilio/voice/dial-complete?park=1" method="POST"><Queue>${PARK_QUEUE_NAME}</Queue></Dial></Response>`,
    );
    expect(await (await ringingParkTwiml(ORIGIN, "/twilio", PARK_DIAL_POLL_SEC)).text()).toContain(
      `timeout="${PARK_DIAL_POLL_SEC}"`,
    );
    expect(voicemailTwimlXml(ORIGIN, "Please leave a message after the tone.")).toContain(`${ORIGIN}/twilio/voice/recording`);
    expect(voicemailTwimlXml(ORIGIN, "Please leave a message after the tone.")).toContain(`${ORIGIN}/twilio/voice/voicemail-complete`);
    expect(dialClientTwimlXml(ORIGIN, "alice_web_ab12", "CA_parent", "/twilio")).toContain(`${ORIGIN}/twilio/voice/dial-complete`);
    expect(dialClientTwimlXml(ORIGIN, "alice_web_ab12", "CA_parent", "/twilio")).toContain('answerOnBridge="true"');
  });

  it("points SignalWire REST at the Compatibility laml host", () => {
    const env = testEnv(createMemoryD1(), {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
      SIGNALWIRE_SIGNING_KEY: "signing-key",
    });
    const tel = fromEnv(env);
    expect(tel.id).toBe("signalwire");
    expect(tel.restUrl("/Messages.json")).toBe(
      "https://example.signalwire.com/api/laml/2010-04-01/Accounts/PJabc/Messages.json",
    );
    expect(tel.restUrl("/Calls/CA1.json")).toBe(
      "https://example.signalwire.com/api/laml/2010-04-01/Accounts/PJabc/Calls/CA1.json",
    );
    expect(tel.botTwiml(ORIGIN, "CA1", "Hi")).toBeNull();
    const deviceXml = tel.dialDeviceTwiml(ORIGIN, "alice_web_ab12", "CA_parent");
    expect(deviceXml).toContain("/signalwire/voice/dial-complete");
    expect(deviceXml).toContain("<Conference");
    expect(deviceXml).not.toContain("<Client");
    expect(deviceXml).not.toContain("<Verto");
    expect(fabricSubscriberAddress("Alice_web_ab12")).toBe("/private/alice_web_ab12");
    expect(fabricSubscriberReference("Alice_web_ab12")).toBe("alice_web_ab12@openline.invalid");
    expect(pickFabricAddress([{ canonical_uri: "/public/x" }, { canonical_uri: "/private/alice_web_ab12" }])).toBe(
      "/private/alice_web_ab12",
    );
    expect(
      matchSubscriberResourceId(
        [
          {
            id: "resource-1",
            subscriber: { id: "inner-1", email: "other@openline.invalid" },
          },
          {
            id: "resource-2",
            subscriber: { id: "inner-2", email: "alice_web_ab12@openline.invalid" },
          },
        ],
        "alice_web_ab12@openline.invalid",
      ),
    ).toBe("resource-2");
    expect(recordingUrlAllowed("twilio", "https://api.twilio.com/2010-04-01/Accounts/AC1/Recordings/RE1")).toBe(true);
    expect(recordingUrlAllowed("signalwire", "https://api.twilio.com/2010-04-01/Accounts/AC1/Recordings/RE1", "example")).toBe(
      false,
    );
    expect(
      recordingUrlAllowed(
        "signalwire",
        "https://example.signalwire.com/api/laml/2010-04-01/Accounts/PJ/Recordings/RE1",
        "example",
      ),
    ).toBe(true);
  });

  it("mints a Fabric SAT then lists addresses by resource id, not SAT subscriber_id", async () => {
    const env = testEnv(createMemoryD1(), {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
    });
    const original = globalThis.fetch;
    const captured: { url: string; method: string; body: string }[] = [];
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : "";
      captured.push({ url, method, body });
      if (url.includes("/api/fabric/subscribers/tokens")) {
        return Response.json({ token: "sat-token", subscriber_id: "inner-sub-1" });
      }
      if (url.includes("/api/fabric/resources/subscribers") && url.includes("/addresses")) {
        expect(url).toContain("/subscribers/resource-2/addresses");
        expect(url).not.toContain("inner-sub-1");
        return Response.json({
          data: [{ canonical_uri: "/private/alice-web-ab12", name: "alice-web-ab12" }],
        });
      }
      if (url.includes("/api/fabric/resources/subscribers") && method === "GET") {
        return Response.json({
          data: [
            { id: "resource-1", subscriber: { id: "inner-other", email: "other@openline.invalid" } },
            {
              id: "resource-2",
              subscriber: { id: "inner-sub-1", email: "alice_web_ab12@openline.invalid" },
            },
          ],
        });
      }
      throw new Error(`unexpected fetch ${method} ${url}`);
    };
    try {
      const issued = await signalwireProvider(env).issueVoiceToken("alice_web_ab12");
      expect(issued).toEqual({
        token: "sat-token",
        ttlSec: 3600,
        provider: "signalwire",
        fabricAddress: "/private/alice-web-ab12",
      });
      expect(captured[0]?.url).toBe("https://example.signalwire.com/api/fabric/subscribers/tokens");
      expect(JSON.parse(captured[0]?.body || "{}")).toMatchObject({
        reference: "alice_web_ab12@openline.invalid",
      });
      expect(captured.some((call) => call.url.includes("/subscribers/inner-sub-1/"))).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("creates a Fabric subscriber resource when the list has no matching email", async () => {
    const env = testEnv(createMemoryD1(), {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
    });
    const original = globalThis.fetch;
    const captured: { url: string; method: string; body: string }[] = [];
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : "";
      captured.push({ url, method, body });
      if (url.includes("/api/fabric/subscribers/tokens")) {
        return Response.json({ token: "sat-token", subscriber_id: "inner-sub-1" });
      }
      if (url.includes("/api/fabric/resources/subscribers") && url.includes("/addresses")) {
        expect(url).toContain("/subscribers/created-resource/addresses");
        return Response.json({ data: [{ canonical_uri: "/private/bob-web" }] });
      }
      if (url.includes("/api/fabric/resources/subscribers") && method === "POST") {
        expect(JSON.parse(body)).toMatchObject({
          email: "bob_web_ab12@openline.invalid",
          display_name: "bob_web_ab12",
        });
        return Response.json({ id: "created-resource" }, { status: 201 });
      }
      if (url.includes("/api/fabric/resources/subscribers") && method === "GET") {
        return Response.json({ data: [] });
      }
      throw new Error(`unexpected fetch ${method} ${url}`);
    };
    try {
      const issued = await signalwireProvider(env).issueVoiceToken("bob_web_ab12");
      expect(issued).toEqual({
        token: "sat-token",
        ttlSec: 3600,
        provider: "signalwire",
        fabricAddress: "/private/bob-web",
      });
      expect(captured.some((call) => call.method === "POST" && call.url.endsWith("/resources/subscribers"))).toBe(
        true,
      );
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("webhook prefixes", () => {
  it("rejects unsigned Twilio POSTs with 403 and missing SignalWire secrets with 503", async () => {
    const env = testEnv(createMemoryD1());
    const twilio = await worker.fetch(
      new Request(`${ORIGIN}/twilio/voice/incoming`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "CallSid=CA1",
      }),
      env,
      idleCtx(),
    );
    expect(twilio.status).toBe(403);

    const missing = await worker.fetch(
      new Request(`${ORIGIN}/signalwire/voice/incoming`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "CallSid=CA1",
      }),
      env,
      idleCtx(),
    );
    expect(missing.status).toBe(503);

    const relay = await worker.fetch(new Request(`${ORIGIN}/signalwire/voice/relay`), env, idleCtx());
    expect(relay.status).toBe(404);

    const tokenOnly = testEnv(createMemoryD1(), {
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
    });
    const noSigning = await worker.fetch(
      new Request(`${ORIGIN}/signalwire/voice/incoming`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "CallSid=CA1",
      }),
      tokenOnly,
      idleCtx(),
    );
    expect(noSigning.status).toBe(503);
  });

  it("parks a signed SignalWire inbound on the twin prefix", async () => {
    const db = createMemoryD1();
    const env = testEnv(db, {
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
      SIGNALWIRE_SIGNING_KEY: "signing-key",
      SIGNALWIRE_PHONE_NUMBER: "+15555550199",
    });
    const url = `${ORIGIN}/signalwire/voice/incoming`;
    const params = { CallSid: "CA_sw", From: "+15555551000", To: "+15555550199" };
    const response = await worker.fetch(
      signedPost(url, params, "signing-key", "X-SignalWire-Signature"),
      env,
      idleCtx(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/xml");
    const xml = await response.text();
    expect(xml).toContain('<Play loop="0">');
    expect(xml).not.toContain("<Dial");
    const call = await getCallByTwilioSid(db, "CA_sw");
    expect(call?.status).toBe("ringing");
    expect(call?.to_e164).toBe("+15555550199");
    expect(call?.provider).toBe("signalwire");
  });

  it("serves Record TwiML from the Twilio voicemail Url and complete action", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    await insertCall(db, {
      id: "call-vm-url",
      twilio_call_sid: "CA_vm_url",
      direction: "inbound",
      from_e164: "+15555551000",
      to_e164: "+15555550100",
      status: "voicemail",
      answered_by_email: null,
      answered_by_identity: null,
      started_at: "2026-12-16T00:00:00.000Z",
      ended_at: null,
      duration_sec: null,
      updated_at: "2026-12-16T00:00:00.000Z",
      provider: "twilio",
    });
    const url = `${ORIGIN}/twilio/voice/voicemail`;
    const params = { CallSid: "CA_vm_url" };
    const served = await worker.fetch(
      signedPost(url, params, "twilio-token", "X-Twilio-Signature"),
      env,
      idleCtx(),
    );
    expect(served.status).toBe(200);
    const xml = await served.text();
    expect(xml).toContain("<Record");
    expect(xml).toContain(`${ORIGIN}/twilio/voice/voicemail-complete`);

    const done = await worker.fetch(
      signedPost(`${ORIGIN}/twilio/voice/voicemail-complete`, params, "twilio-token", "X-Twilio-Signature"),
      env,
      idleCtx(),
    );
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("<Hangup/>");
  });
});

describe("SignalWire answer without fabric_address", () => {
  it("returns 409 before claiming so the caller keeps ringing", async () => {
    const db = createMemoryD1();
    const env = testEnv(db, {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
    });
    await upsertUser(db, "ada@house.test", "Ada");
    await insertClient(db, {
      id: "c1",
      user_email: "ada@house.test",
      identity: "ada_web_ab12",
      label: "Web",
      last_seen: "2026-12-15T00:00:00.000Z",
    });
    await insertCall(db, {
      id: "call1",
      twilio_call_sid: "CA_ring",
      direction: "inbound",
      from_e164: "+15555551000",
      to_e164: "+15555550199",
      status: "ringing",
      answered_by_email: null,
      answered_by_identity: null,
      started_at: "2026-12-15T00:00:00.000Z",
      ended_at: null,
      duration_sec: null,
      updated_at: "2026-12-15T00:00:00.000Z",
      provider: "signalwire",
    });
    const captured: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      captured.push(url);
      return new Response("{}", { status: 200 });
    };
    try {
      const client = await getClientByIdentity(db, "ada_web_ab12");
      if (!client) {
        throw new Error("missing client");
      }
      const result = await answerCall(env, new Request(`${ORIGIN}/api/calls/CA_ring/answer`), "CA_ring", client);
      expect(result.status).toBe(409);
      expect((result.body as { error: string }).error).toBe("This device isn't registered for SignalWire yet");
      expect(await getCallByTwilioSid(db, "CA_ring")).toMatchObject({ status: "ringing" });
      expect(captured).toHaveLength(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("answers when the device has a stored Fabric address", async () => {
    const db = createMemoryD1();
    const env = testEnv(db, {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
      SIGNALWIRE_PHONE_NUMBER: "+15555550199",
    });
    await upsertUser(db, "ada@house.test", "Ada");
    await insertClient(db, {
      id: "c1",
      user_email: "ada@house.test",
      identity: "ada_web_ab12",
      label: "Web",
      last_seen: "2026-12-15T00:00:00.000Z",
    });
    await setClientFabricAddress(db, "ada_web_ab12", "/private/ada-web-ab12");
    await insertCall(db, {
      id: "call1",
      twilio_call_sid: "CA_ring",
      direction: "inbound",
      from_e164: "+15555551000",
      to_e164: "+15555550199",
      status: "ringing",
      answered_by_email: null,
      answered_by_identity: null,
      started_at: "2026-12-15T00:00:00.000Z",
      ended_at: null,
      duration_sec: null,
      updated_at: "2026-12-15T00:00:00.000Z",
      provider: "signalwire",
    });
    const captured: { url: string; body: string }[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      captured.push({ url, body: typeof init?.body === "string" ? init.body : String(init?.body ?? "") });
      if (url.includes("/Calls.json")) {
        return Response.json({ sid: "CA_device" }, { status: 201 });
      }
      return new Response("{}", { status: 200 });
    };
    try {
      const client = await getClientByIdentity(db, "ada_web_ab12");
      if (!client) {
        throw new Error("missing client");
      }
      const result = await answerCall(env, new Request(`${ORIGIN}/api/calls/CA_ring/answer`), "CA_ring", client);
      expect(result.status).toBe(200);
      expect((await getCallByTwilioSid(db, "CA_ring"))?.status).toBe("in-progress");
      expect(captured.some((call) => call.body.includes("To=%2Fprivate%2Fada-web-ab12") || call.body.includes("To=/private/ada-web-ab12"))).toBe(
        true,
      );
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("bot on SignalWire", () => {
  it("returns 501 before claiming the call", async () => {
    const db = createMemoryD1();
    const env = testEnv(db, { TELEPHONY_PROVIDER: "signalwire" });
    await upsertUser(db, "ada@house.test", "Ada");
    await insertClient(db, {
      id: "c1",
      user_email: "ada@house.test",
      identity: "ada_web_ab12",
      label: "Web",
      last_seen: "2026-12-15T00:00:00.000Z",
    });
    await insertCall(db, {
      id: "call1",
      twilio_call_sid: "CA_bot",
      direction: "inbound",
      from_e164: "+15555551000",
      to_e164: "+15555550100",
      status: "ringing",
      answered_by_email: null,
      answered_by_identity: null,
      started_at: "2026-12-15T00:00:00.000Z",
      ended_at: null,
      duration_sec: null,
      updated_at: "2026-12-15T00:00:00.000Z",
      provider: "signalwire",
    });
    const client = await getClientByIdentity(db, "ada_web_ab12");
    if (!client) {
      throw new Error("missing client");
    }
    const result = await handCallToBot(env, new Request(`${ORIGIN}/api/calls/CA_bot/bot`), "CA_bot", client);
    expect(result.status).toBe(501);
    expect(await getCallByTwilioSid(db, "CA_bot")).toMatchObject({ status: "ringing" });
  });
});

describe("From-aware SMS REST", () => {
  it("posts Messages.json with the chosen From on the SignalWire host", async () => {
    const env = testEnv(createMemoryD1(), {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
    });
    const original = globalThis.fetch;
    const captured: { url: string; body: string } = { url: "", body: "" };
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      captured.url = url;
      captured.body = typeof init?.body === "string" ? init.body : String(init?.body ?? "");
      return Response.json({ sid: "SM1", status: "queued" }, { status: 201 });
    };
    try {
      const sent = await fromEnv(env).sendSms("+15555551999", "hello", "+15555550199", `${ORIGIN}/signalwire/sms/status`);
      expect(sent).toEqual({ ok: true, sid: "SM1", status: "queued" });
      expect(captured.url).toBe("https://example.signalwire.com/api/laml/2010-04-01/Accounts/PJabc/Messages.json");
      const form = new URLSearchParams(captured.body);
      expect(form.get("From")).toBe("+15555550199");
      expect(form.get("To")).toBe("+15555551999");
      expect(form.get("StatusCallback")).toBe(`${ORIGIN}/signalwire/sms/status`);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("inbound To upsert", () => {
  it("still parks when To is not yet in the numbers table", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    const original = globalThis.fetch;
    globalThis.fetch = async () => Response.json({ queues: [], sid: "QU1" }, { status: 201 });
    let response: Response;
    try {
      response = await handleIncomingVoice(
        new Request(`${ORIGIN}/twilio/voice/incoming`, { method: "POST" }),
        env,
        idleCtx(),
        { CallSid: "CA_line_b", From: "+15555551000", To: "+15555550999" },
      );
    } finally {
      globalThis.fetch = original;
    }
    expect(await response.text()).toContain('<Dial answerOnBridge="true"');
    const call = await getCallByTwilioSid(db, "CA_line_b");
    expect(call?.to_e164).toBe("+15555550999");
    expect(call?.status).toBe("ringing");
  });
});

describe("join-device and stored provider", () => {
  it("returns Conference cXML for a signed join-device webhook", async () => {
    const env = testEnv(createMemoryD1(), {
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
      SIGNALWIRE_SIGNING_KEY: "signing-key",
    });
    const url = `${ORIGIN}/signalwire/voice/join-device?room=ol-CAparent`;
    const response = await worker.fetch(
      signedPost(url, {}, "signing-key", "X-SignalWire-Signature"),
      env,
      idleCtx(),
    );
    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).toContain("<Conference");
    expect(xml).toContain("ol-CAparent");
    expect(xml).toContain('startConferenceOnEnter="true"');
    expect(xml).not.toContain("<Client");
  });

  it("hangs up an in-flight Twilio SID on api.twilio.com after SignalWire cutover", async () => {
    const db = createMemoryD1();
    const env = testEnv(db, {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
      SIGNALWIRE_SIGNING_KEY: "signing-key",
    });
    await upsertUser(db, "ada@house.test", "Ada");
    await insertClient(db, {
      id: "c1",
      user_email: "ada@house.test",
      identity: "ada_web_ab12",
      label: "Web",
      last_seen: "2026-12-15T00:00:00.000Z",
    });
    await insertCall(db, {
      id: "call1",
      twilio_call_sid: "CA_twilio",
      direction: "inbound",
      from_e164: "+15555551000",
      to_e164: "+15555550100",
      status: "in-progress",
      answered_by_email: "ada@house.test",
      answered_by_identity: "ada_web_ab12",
      started_at: "2026-12-15T00:00:00.000Z",
      ended_at: null,
      duration_sec: null,
      updated_at: "2026-12-15T00:00:00.000Z",
      provider: "twilio",
    });
    const captured: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      captured.push(url);
      return new Response("{}", { status: 200 });
    };
    try {
      const client = await getClientByIdentity(db, "ada_web_ab12");
      if (!client) {
        throw new Error("missing client");
      }
      const result = await hangupCall(env, "CA_twilio", client);
      expect(result.status).toBe(200);
      expect(captured.some((url) => url.includes("api.twilio.com"))).toBe(true);
      expect(captured.some((url) => url.includes("signalwire.com"))).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("sends the parent to voicemail when the SignalWire device leg times out", async () => {
    const db = createMemoryD1();
    const env = testEnv(db, {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
      SIGNALWIRE_SIGNING_KEY: "signing-key",
    });
    await insertCall(db, {
      id: "call1",
      twilio_call_sid: "CA_parent",
      direction: "inbound",
      from_e164: "+15555551000",
      to_e164: "+15555550199",
      status: "in-progress",
      answered_by_email: "ada@house.test",
      answered_by_identity: "ada_web_ab12",
      started_at: "2026-12-15T00:00:00.000Z",
      ended_at: null,
      duration_sec: null,
      updated_at: "2026-12-15T00:00:00.000Z",
      provider: "signalwire",
    });
    const captured: { url: string; body: string }[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      captured.push({ url, body: typeof init?.body === "string" ? init.body : String(init?.body ?? "") });
      return new Response("{}", { status: 200 });
    };
    try {
      const url = `${ORIGIN}/signalwire/voice/status?parent=CA_parent`;
      const response = await worker.fetch(
        signedPost(url, { CallSid: "CA_device", CallStatus: "no-answer" }, "signing-key", "X-SignalWire-Signature"),
        env,
        idleCtx(),
      );
      expect(response.status).toBe(204);
      expect((await getCallByTwilioSid(db, "CA_parent"))?.status).toBe("no-answer");
      expect(
        captured.some((call) => call.url.includes("example.signalwire.com") && call.body.includes("Url")),
      ).toBe(true);
      expect(
        captured.some((call) =>
          decodeURIComponent(call.body.replace(/\+/g, " ")).includes("/signalwire/voice/voicemail"),
        ),
      ).toBe(true);
      expect(captured.some((call) => call.body.includes("Record"))).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("does not hang up the parent when a device leg leaves during voicemail", async () => {
    const db = createMemoryD1();
    const env = testEnv(db, {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
      SIGNALWIRE_SIGNING_KEY: "signing-key",
    });
    await insertCall(db, {
      id: "call-vm",
      twilio_call_sid: "CA_vm_parent",
      direction: "inbound",
      from_e164: "+15555551000",
      to_e164: "+15555550199",
      status: "voicemail",
      answered_by_email: "ada@house.test",
      answered_by_identity: "ada_web_ab12",
      started_at: "2026-12-15T00:00:00.000Z",
      ended_at: null,
      duration_sec: null,
      updated_at: "2026-12-15T00:00:00.000Z",
      provider: "signalwire",
    });
    const captured: { url: string; body: string }[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      captured.push({ url, body: typeof init?.body === "string" ? init.body : String(init?.body ?? "") });
      return new Response("{}", { status: 200 });
    };
    try {
      const url = `${ORIGIN}/signalwire/voice/status?parent=CA_vm_parent`;
      const response = await worker.fetch(
        signedPost(url, { CallSid: "CA_device", CallStatus: "no-answer" }, "signing-key", "X-SignalWire-Signature"),
        env,
        idleCtx(),
      );
      expect(response.status).toBe(204);
      expect((await getCallByTwilioSid(db, "CA_vm_parent"))?.status).toBe("voicemail");
      expect(captured.some((call) => call.body.includes("Status=completed") || call.body.includes("Status=canceled"))).toBe(
        false,
      );
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("fetchRecording follows Twilio media redirects", () => {
  const recordingSid = "REc7735a9dd7146450e08ddfe97d02afa9";
  const apiUrl = `https://api.twilio.com/2010-04-01/Accounts/ACtest/Recordings/${recordingSid}`;
  const mp3Url = `${apiUrl}.mp3`;
  const cdnUrl = `https://media.twilio.com/media/${recordingSid}.mp3`;
  const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x01, 0x02]);

  it("follows a 307 to the media host without forwarding Basic auth", async () => {
    const env = testEnv(createMemoryD1());
    const original = globalThis.fetch;
    const hops: { url: string; redirect?: RequestInit["redirect"]; authorization: string | null }[] = [];
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const authorization = new Headers(init?.headers).get("authorization");
      hops.push({ url, redirect: init?.redirect, authorization });
      if (url === mp3Url) {
        expect(init?.redirect).toBe("manual");
        expect(authorization).toBe(`Basic ${btoa("ACtest:twilio-token")}`);
        return new Response(null, { status: 307, headers: { Location: cdnUrl } });
      }
      if (url === cdnUrl) {
        expect(authorization).toBeNull();
        return new Response(mp3, { status: 200, headers: { "content-type": "audio/mpeg" } });
      }
      throw new Error(`unexpected fetch ${url}`);
    };
    try {
      const media = await twilioProvider(env).fetchRecording(apiUrl);
      expect(media).not.toBeNull();
      expect(media!.ok).toBe(true);
      expect(new Uint8Array(await media!.arrayBuffer())).toEqual(mp3);
      expect(hops.map((h) => h.url)).toEqual([mp3Url, cdnUrl]);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("does not throw when Twilio redirects (redirect: error would 502)", async () => {
    const env = testEnv(createMemoryD1());
    const original = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (init?.redirect === "error") {
        throw new TypeError("The response is a redirect, but redirect mode is 'error'");
      }
      if (url === mp3Url) {
        return new Response(null, { status: 307, headers: { Location: cdnUrl } });
      }
      if (url === cdnUrl) {
        return new Response(mp3, { status: 200, headers: { "content-type": "audio/mpeg" } });
      }
      throw new Error(`unexpected fetch ${url}`);
    };
    try {
      const media = await twilioProvider(env).fetchRecording(apiUrl);
      expect(media?.ok).toBe(true);
    } finally {
      globalThis.fetch = original;
    }
  });
});

