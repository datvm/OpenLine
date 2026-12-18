import { afterEach, describe, expect, it } from "vitest";
import { listConversations, listMessages, listNumbers, setClientFabricAddress } from "../src/db";
import worker from "../src/index";
import { handleIncomingSms, handleIncomingVoice } from "../src/twilio";
import { createMemoryD1 } from "./d1";

const ORIGIN = "https://openline.example";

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

function accessCtx(email: string, name = "Ada"): ExecutionContext {
  return {
    waitUntil(promise: Promise<unknown>) {
      void promise;
    },
    passThroughOnException() {},
    access: {
      async getIdentity() {
        return { email, name };
      },
    },
  } as unknown as ExecutionContext;
}

function jsonRequest(
  path: string,
  method: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:5298",
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("household numbers", () => {
  const fetches: Array<{ url: string; body: string }> = [];
  let restoreFetch: (() => void) | undefined;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = undefined;
    fetches.length = 0;
  });

  function mockSms(): void {
    const original = globalThis.fetch;
    restoreFetch = () => {
      globalThis.fetch = original;
    };
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === "string" ? init.body : String(init?.body ?? "");
      fetches.push({ url, body });
      if (url.includes("/Messages.json")) {
        return Response.json({ sid: "SM1", status: "queued" }, { status: 201 });
      }
      if (url.includes("/Calls.json") || url.includes("/Calls/")) {
        return Response.json({ sid: "CA_place" }, { status: 201 });
      }
      return new Response("", { status: 201 });
    };
  }

  it("seeds from TWILIO_PHONE_NUMBER, rejects unknown From, and uses the default when From is omitted", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    const ctx = accessCtx("ada@house.test");
    mockSms();

    const me = await worker.fetch(jsonRequest("/api/me", "GET"), env, ctx);
    expect(me.status).toBe(200);
    const meJson = (await me.json()) as { provider: string; defaultE164: string };
    expect(meJson.provider).toBe("twilio");
    expect(meJson.defaultE164).toBe("+15555550100");

    const listed = await worker.fetch(jsonRequest("/api/numbers", "GET"), env, ctx);
    const listedJson = (await listed.json()) as { numbers: Array<{ e164: string; isDefault: boolean }> };
    expect(listedJson.numbers).toEqual([{ e164: "+15555550100", label: null, isDefault: true }]);

    const put = await worker.fetch(
      jsonRequest("/api/numbers", "PUT", {
        numbers: [
          { e164: "+15555550100", label: "Home", isDefault: true },
          { e164: "+15555550199", label: "Shop", isDefault: false },
        ],
      }),
      env,
      ctx,
    );
    expect(put.status).toBe(200);

    const unknown = await worker.fetch(
      jsonRequest("/api/sms", "POST", { to: "+15555551999", body: "hi", from: "+15555558888" }),
      env,
      ctx,
    );
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ error: "from is not a household number." });

    const sent = await worker.fetch(
      jsonRequest("/api/sms", "POST", { to: "+15555551999", body: "hello" }),
      env,
      ctx,
    );
    expect(sent.status).toBe(201);
    const message = (await sent.json()) as { fromE164: string; toE164: string; twilioSid: string };
    expect(message.fromE164).toBe("+15555550100");
    expect(message.toE164).toBe("+15555551999");
    expect(message.twilioSid).toBe("SM1");
    const form = new URLSearchParams(fetches.find((call) => call.url.includes("/Messages.json"))?.body ?? "");
    expect(form.get("From")).toBe("+15555550100");
  });

  it("keeps one inbox thread per peer across household lines", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    await handleIncomingSms(env, accessCtx("ada@house.test"), {
      From: "+15555551000",
      To: "+15555550100",
      Body: "line a",
      MessageSid: "SM_a",
    });
    await handleIncomingSms(env, accessCtx("ada@house.test"), {
      From: "+15555551000",
      To: "+15555550199",
      Body: "line b",
      MessageSid: "SM_b",
    });
    const conversations = await listConversations(db);
    expect(conversations).toHaveLength(1);
    expect(conversations[0].peer_e164).toBe("+15555551000");
    const messages = await listMessages(db, conversations[0].id);
    expect(messages.map((row) => row.to_e164).sort()).toEqual(["+15555550100", "+15555550199"]);
  });

  it("upserts an unknown inbound To so the picker can see it, without dropping the call", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    const ctx = accessCtx("ada@house.test");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ctx);
    const original = globalThis.fetch;
    globalThis.fetch = async () => Response.json({ queues: [], sid: "QU1" }, { status: 201 });
    let response: Response;
    try {
      response = await handleIncomingVoice(
        new Request(`${ORIGIN}/twilio/voice/incoming`, { method: "POST" }),
        env,
        ctx,
        { CallSid: "CA_b", From: "+15555551000", To: "+15555550999" },
      );
    } finally {
      globalThis.fetch = original;
    }
    expect(await response.text()).toContain('<Dial answerOnBridge="true"');
    const numbers = await listNumbers(db);
    expect(numbers.map((row) => row.e164).sort()).toEqual(["+15555550100", "+15555550999"]);
    const listed = await worker.fetch(jsonRequest("/api/numbers", "GET"), env, ctx);
    const json = (await listed.json()) as { numbers: Array<{ e164: string; isDefault: boolean }> };
    expect(json.numbers.find((row) => row.e164 === "+15555550999")?.isDefault).toBe(false);
  });

  it("caps number labels and rejects client-supplied outbound CallSids", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    const ctx = accessCtx("ada@house.test");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ctx);
    const put = await worker.fetch(
      jsonRequest("/api/numbers", "PUT", {
        numbers: [{ e164: "+15555550100", label: "H".repeat(120), isDefault: true }],
      }),
      env,
      ctx,
    );
    expect(put.status).toBe(200);
    const listed = (await put.json()) as { numbers: Array<{ label: string | null }> };
    expect(listed.numbers[0].label).toHaveLength(80);

    const outbound = await worker.fetch(
      jsonRequest("/api/calls/outbound", "POST", { to: "+15555551999", sid: "CA_fabric", from: "+15555550100" }),
      env,
      ctx,
    );
    expect(outbound.status).toBe(410);
  });

  it("places a SignalWire outbound Compatibility call to the Fabric subscriber", async () => {
    const db = createMemoryD1();
    const env = testEnv(db, {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
      SIGNALWIRE_SIGNING_KEY: "signing-key",
      SIGNALWIRE_PHONE_NUMBER: "+15555550199",
    });
    const ctx = accessCtx("ada@house.test");
    mockSms();
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ctx);
    const created = await worker.fetch(jsonRequest("/api/clients", "POST", { label: "Web" }), env, ctx);
    expect(created.status).toBe(201);
    const client = (await created.json()) as { identity: string };
    const fabricTo = `/private/${client.identity.toLowerCase()}`;
    await setClientFabricAddress(db, client.identity, fabricTo);
    const place = await worker.fetch(
      jsonRequest(
        "/api/calls/place",
        "POST",
        { to: "+15555551999", from: "+15555550199" },
        { "X-OpenLine-Client": client.identity },
      ),
      env,
      ctx,
    );
    expect(place.status).toBe(201);
    const callCreate = fetches.find((call) => call.url.endsWith("/Calls.json"));
    expect(callCreate?.url).toContain("example.signalwire.com");
    const form = new URLSearchParams(callCreate?.body ?? "");
    expect(form.get("To")).toBe(fabricTo);
    expect(form.get("From")).toBe("+15555550199");
    const outboundUrl = new URL(form.get("Url") ?? "");
    expect(outboundUrl.pathname).toBe("/signalwire/voice/outbound");
    expect(outboundUrl.searchParams.get("Dest")).toBe("+15555551999");
    expect(outboundUrl.searchParams.get("Identity")).toBe(client.identity);
  });
});

describe("provider phone numbers and failure payloads", () => {
  const fetches: Array<{ url: string; method: string }> = [];
  let restoreFetch: (() => void) | undefined;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = undefined;
    fetches.length = 0;
  });

  function mockCarrier(handler: (url: string) => Response | Promise<Response>): void {
    const original = globalThis.fetch;
    restoreFetch = () => {
      globalThis.fetch = original;
    };
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetches.push({ url, method: (init?.method ?? "GET").toUpperCase() });
      return handler(url);
    };
  }

  it("lists Twilio IncomingPhoneNumbers for owners and hides them from members", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    const ada = accessCtx("ada@house.test");
    const bob = accessCtx("bob@house.test", "Bob");
    mockCarrier((url) => {
      if (url.includes("IncomingPhoneNumbers.json")) {
        return Response.json({
          incoming_phone_numbers: [
            { phone_number: "+15555550100", friendly_name: "Home", sid: "PN1" },
            { phone_number: "+15555550199", friendly_name: "+15555550199", sid: "PN2" },
          ],
        });
      }
      return new Response("", { status: 404 });
    });
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    await worker.fetch(jsonRequest("/api/me", "GET"), env, bob);

    expect((await worker.fetch(jsonRequest("/api/operator/phone-numbers", "GET"), env, bob)).status).toBe(403);

    const listed = await worker.fetch(jsonRequest("/api/operator/phone-numbers", "GET"), env, ada);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      provider: "twilio",
      numbers: [
        { e164: "+15555550100", label: "Home", sid: "PN1" },
        { e164: "+15555550199", label: null, sid: "PN2" },
      ],
    });
    expect(fetches[0]?.url).toContain("api.twilio.com");
    expect(fetches[0]?.url).toContain("/IncomingPhoneNumbers.json");
  });

  it("returns the carrier error when listing numbers fails", async () => {
    const env = testEnv(createMemoryD1());
    const ada = accessCtx("ada@house.test");
    mockCarrier(() =>
      Response.json(
        { code: 20003, message: "Authenticate", more_info: "https://www.twilio.com/docs/errors/20003" },
        { status: 401 },
      ),
    );
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    const listed = await worker.fetch(jsonRequest("/api/operator/phone-numbers", "GET"), env, ada);
    expect(listed.status).toBe(401);
    const body = (await listed.json()) as { error: string; code: string };
    expect(body.code).toBe("20003");
    expect(body.error).toContain("Authenticate");
  });

  it("lists SignalWire numbers on the Space host", async () => {
    const env = testEnv(createMemoryD1(), {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
      SIGNALWIRE_PHONE_NUMBER: "+15555550199",
    });
    const ada = accessCtx("ada@house.test");
    mockCarrier((url) => {
      if (url.includes("IncomingPhoneNumbers.json")) {
        return Response.json({
          incoming_phone_numbers: [{ phone_number: "+15555550199", friendly_name: "Shop", sid: "PN9" }],
        });
      }
      return new Response("", { status: 404 });
    });
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    const listed = await worker.fetch(jsonRequest("/api/operator/phone-numbers", "GET"), env, ada);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      provider: "signalwire",
      numbers: [{ e164: "+15555550199", label: "Shop", sid: "PN9" }],
    });
    expect(fetches[0]?.url).toContain("example.signalwire.com");
  });

  it("returns 503 with missing Twilio fields instead of a silent SMS failure", async () => {
    const env = testEnv(createMemoryD1(), { TWILIO_ACCOUNT_SID: "", TWILIO_AUTH_TOKEN: "", TWILIO_PHONE_NUMBER: "+15555550100" });
    const ada = accessCtx("ada@house.test");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    const sent = await worker.fetch(jsonRequest("/api/sms", "POST", { to: "+15555551999", body: "hello" }), env, ada);
    expect(sent.status).toBe(503);
    const body = (await sent.json()) as { error: string };
    expect(body.error).toMatch(/Account SID|Auth token|not configured/i);
  });

  it("puts the carrier SMS error on the stored message", async () => {
    const env = testEnv(createMemoryD1());
    const ada = accessCtx("ada@house.test");
    mockCarrier(() =>
      Response.json({ code: 21211, message: "The 'To' number is not a valid phone number." }, { status: 400 }),
    );
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    const sent = await worker.fetch(jsonRequest("/api/sms", "POST", { to: "+15555551999", body: "hello" }), env, ada);
    expect(sent.status).toBe(201);
    expect(await sent.json()).toMatchObject({
      deliveryStatus: "failed",
      errorCode: "21211",
      errorMessage: "The 'To' number is not a valid phone number.",
      error: "The 'To' number is not a valid phone number.",
    });
  });

  it("returns the SignalWire create-call error instead of a generic 502", async () => {
    const db = createMemoryD1();
    const env = testEnv(db, {
      TELEPHONY_PROVIDER: "signalwire",
      SIGNALWIRE_SPACE: "example",
      SIGNALWIRE_PROJECT_ID: "PJabc",
      SIGNALWIRE_API_TOKEN: "api-token",
      SIGNALWIRE_SIGNING_KEY: "signing-key",
      SIGNALWIRE_PHONE_NUMBER: "+15555550199",
    });
    const ada = accessCtx("ada@house.test");
    mockCarrier(() => Response.json({ code: 20404, message: "The requested resource was not found" }, { status: 404 }));
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    const created = await worker.fetch(jsonRequest("/api/clients", "POST", { label: "Web" }), env, ada);
    const client = (await created.json()) as { identity: string };
    await setClientFabricAddress(db, client.identity, `/private/${client.identity.toLowerCase()}`);
    const place = await worker.fetch(
      jsonRequest(
        "/api/calls/place",
        "POST",
        { to: "+15555551999", from: "+15555550199" },
        { "X-OpenLine-Client": client.identity },
      ),
      env,
      ada,
    );
    expect(place.status).toBe(404);
    expect(await place.json()).toMatchObject({
      error: "The requested resource was not found",
      code: "20404",
    });
  });
});
