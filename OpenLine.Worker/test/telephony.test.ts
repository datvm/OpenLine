import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hangupCall, handCallToBot } from "../src/call-actions";
import { getCallByTwilioSid, getClientByIdentity, insertCall, insertClient, upsertUser } from "../src/db";
import worker from "../src/index";
import {
  dialClientTwimlXml,
  fabricSubscriberAddress,
  fromEnv,
  pickFabricAddress,
  recordingUrlAllowed,
  signalwireProvider,
  twilioProvider,
  validateHmacSignature,
} from "../src/telephony";
import { handleIncomingVoice, parkCallerTwiml, voicemailTwimlXml } from "../src/twilio";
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
  it("keeps Twilio park TwiML byte-stable and /twilio callback URLs", async () => {
    const hold = "https://cdn.example/hold.mp3?x=1&y=2";
    const park = parkCallerTwiml(hold);
    expect(park.headers.get("Content-Type")).toBe("text/xml; charset=utf-8");
    expect(await park.text()).toBe(
      `<?xml version="1.0" encoding="UTF-8"?><Response><Play loop="0">https://cdn.example/hold.mp3?x=1&amp;y=2</Play></Response>`,
    );
    expect(voicemailTwimlXml(ORIGIN, "Please leave a message after the tone.")).toContain(`${ORIGIN}/twilio/voice/recording`);
    expect(dialClientTwimlXml(ORIGIN, "alice_web_ab12", "CA_parent", "/twilio")).toContain(`${ORIGIN}/twilio/voice/dial-complete`);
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
    expect(pickFabricAddress([{ canonical_uri: "/public/x" }, { canonical_uri: "/private/alice_web_ab12" }])).toBe(
      "/private/alice_web_ab12",
    );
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

  it("mints a Fabric SAT with the client identity as reference", async () => {
    const env = testEnv(createMemoryD1(), {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
    });
    const original = globalThis.fetch;
    const captured: { url: string; body: string; auth: string | null } = { url: "", body: "", auth: null };
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      if (url.includes("/addresses")) {
        return Response.json({
          data: [{ canonical_uri: "/private/alice-web-ab12", name: "alice-web-ab12" }],
        });
      }
      captured.url = url;
      captured.body = typeof init?.body === "string" ? init.body : "";
      captured.auth = headers.get("Authorization");
      return Response.json({ token: "sat-token", subscriber_id: "sub-1" });
    };
    try {
      const issued = await signalwireProvider(env).issueVoiceToken("alice_web_ab12");
      expect(issued).toEqual({
        token: "sat-token",
        ttlSec: 3600,
        provider: "signalwire",
        fabricAddress: "/private/alice-web-ab12",
      });
      expect(captured.url).toBe("https://example.signalwire.com/api/fabric/subscribers/tokens");
      expect(JSON.parse(captured.body || "{}")).toMatchObject({ reference: "alice_web_ab12@openline.invalid" });
      expect(captured.auth).toMatch(/^Basic /);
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
    const response = await handleIncomingVoice(
      new Request(`${ORIGIN}/twilio/voice/incoming`, { method: "POST" }),
      env,
      idleCtx(),
      { CallSid: "CA_line_b", From: "+15555551000", To: "+15555550999" },
    );
    expect(await response.text()).toContain('<Play loop="0">');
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
      expect(captured.some((call) => call.url.includes("example.signalwire.com") && call.body.includes("Twiml"))).toBe(
        true,
      );
      expect(captured.some((call) => call.body.includes("Record"))).toBe(true);
    } finally {
      globalThis.fetch = original;
    }
  });
});

