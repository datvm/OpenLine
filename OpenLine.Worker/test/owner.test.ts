import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { getSetting, upsertUser } from "../src/db";
import worker from "../src/index";
import { OPERATOR_SETTING_KEY } from "../src/operator";
import { createMemoryD1 } from "./d1";

const ORIGIN = "https://openline.example";

function testEnv(db: D1Database, extra: Partial<Env> = {}): Env {
  return {
    DB: db,
    VOICEMAIL: {} as R2Bucket,
    POLICY_AUD: "",
    TEAM_DOMAIN: "",
    TWILIO_ACCOUNT_SID: "ACenv",
    TWILIO_AUTH_TOKEN: "env-token",
    TWILIO_API_KEY: "SKenv",
    TWILIO_API_SECRET: "env-secret",
    TWILIO_TWIML_APP_SID: "APenv",
    TWILIO_PHONE_NUMBER: "+15555550100",
    VAPID_PUBLIC_KEY: "vapid-public-env",
    VAPID_PRIVATE_KEY: "vapid-private-env",
    VAPID_SUBJECT: "mailto:env@example.com",
    GEMINI_API_KEY: "env-gemini",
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

function jsonRequest(path: string, method: string, body?: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:5298",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function hmacSignature(secret: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url);
  return createHmac("sha1", secret).update(data, "utf8").digest("base64");
}

describe("household owner role", () => {
  it("makes the first authenticated user owner and later users members", async () => {
    const env = testEnv(createMemoryD1());
    const first = await worker.fetch(jsonRequest("/api/me", "GET"), env, accessCtx("ada@house.test"));
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      email: "ada@house.test",
      role: "owner",
      isOwner: true,
    });

    const second = await worker.fetch(jsonRequest("/api/me", "GET"), env, accessCtx("bob@house.test", "Bob"));
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      email: "bob@house.test",
      role: "member",
      isOwner: false,
    });
  });

  it("does not treat Access identity as owner; JWT/identity has no owner claim", async () => {
    const env = testEnv(createMemoryD1());
    await worker.fetch(jsonRequest("/api/me", "GET"), env, accessCtx("ada@house.test"));
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        void promise;
      },
      passThroughOnException() {},
      access: {
        async getIdentity() {
          return { email: "bob@house.test", name: "Bob", owner: true, Owner: true };
        },
      },
    } as unknown as ExecutionContext;
    const me = await worker.fetch(jsonRequest("/api/me", "GET"), env, ctx);
    expect(await me.json()).toMatchObject({ email: "bob@house.test", role: "member", isOwner: false });
  });

  it("lets an owner add and remove owners but refuses to remove the last one", async () => {
    const env = testEnv(createMemoryD1());
    const ada = accessCtx("ada@house.test");
    const bob = accessCtx("bob@house.test", "Bob");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    await worker.fetch(jsonRequest("/api/me", "GET"), env, bob);

    const forbidden = await worker.fetch(jsonRequest("/api/users", "GET"), env, bob);
    expect(forbidden.status).toBe(403);

    const listed = await worker.fetch(jsonRequest("/api/users", "GET"), env, ada);
    expect(listed.status).toBe(200);
    const listedJson = (await listed.json()) as { users: Array<{ email: string; role: string }> };
    expect(listedJson.users.map((row) => `${row.email}:${row.role}`)).toEqual([
      "ada@house.test:owner",
      "bob@house.test:member",
    ]);

    const last = await worker.fetch(
      jsonRequest("/api/users", "PUT", { email: "ada@house.test", role: "member" }),
      env,
      ada,
    );
    expect(last.status).toBe(409);
    expect(await last.json()).toMatchObject({ error: "At least one owner must remain." });

    const promoted = await worker.fetch(
      jsonRequest("/api/users", "PUT", { email: "bob@house.test", role: "owner" }),
      env,
      ada,
    );
    expect(promoted.status).toBe(200);

    const demoted = await worker.fetch(
      jsonRequest("/api/users", "PUT", { email: "ada@house.test", role: "member" }),
      env,
      bob,
    );
    expect(demoted.status).toBe(200);
    expect(await demoted.json()).toMatchObject({ user: { email: "ada@house.test", role: "member" } });

    const added = await worker.fetch(
      jsonRequest("/api/users", "PUT", { email: "cara@house.test", role: "owner" }),
      env,
      bob,
    );
    expect(added.status).toBe(200);
    const cara = await worker.fetch(jsonRequest("/api/me", "GET"), env, accessCtx("cara@house.test", "Cara"));
    expect(await cara.json()).toMatchObject({ email: "cara@house.test", role: "owner", isOwner: true });
  });

  it("pre-creates a member by email without making them owner", async () => {
    const env = testEnv(createMemoryD1());
    const ada = accessCtx("ada@house.test");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    const created = await worker.fetch(
      jsonRequest("/api/users", "PUT", { email: "sam@house.test", role: "member" }),
      env,
      ada,
    );
    expect(created.status).toBe(200);
    const me = await worker.fetch(jsonRequest("/api/me", "GET"), env, accessCtx("sam@house.test", "Sam"));
    expect(await me.json()).toMatchObject({ email: "sam@house.test", role: "member", isOwner: false });
  });
});

describe("owner operator config", () => {
  it("is owner-only and never returns secret values", async () => {
    const env = testEnv(createMemoryD1());
    const ada = accessCtx("ada@house.test");
    const bob = accessCtx("bob@house.test", "Bob");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    await worker.fetch(jsonRequest("/api/me", "GET"), env, bob);

    expect((await worker.fetch(jsonRequest("/api/operator", "GET"), env, bob)).status).toBe(403);
    expect((await worker.fetch(jsonRequest("/api/operator", "PUT", { geminiApiKey: "x" }), env, bob)).status).toBe(403);

    const got = await worker.fetch(jsonRequest("/api/operator", "GET"), env, ada);
    expect(got.status).toBe(200);
    const body = (await got.json()) as Record<string, unknown>;
    expect(body.twilioAccountSid).toBe("ACenv");
    expect(body.twilioAuthTokenSet).toBe(true);
    expect(body.geminiApiKeySet).toBe(true);
    expect(body.twilioAuthToken).toBeUndefined();
    expect(body.twilioApiSecret).toBeUndefined();
    expect(body.geminiApiKey).toBeUndefined();
    expect(body.vapidPrivateKey).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("env-token");
    expect(JSON.stringify(body)).not.toContain("env-secret");
    expect(JSON.stringify(body)).not.toContain("env-gemini");
  });

  it("stores operator secrets in D1 and uses them instead of wrangler env", async () => {
    const env = testEnv(createMemoryD1());
    const ada = accessCtx("ada@house.test");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);

    const saved = await worker.fetch(
      jsonRequest("/api/operator", "PUT", {
        telephonyProvider: "twilio",
        twilioAccountSid: "ACd1",
        twilioAuthToken: "d1-token",
        twilioApiKey: "SKd1",
        twilioApiSecret: "d1-secret",
        twilioTwimlAppSid: "APd1",
        twilioPhoneNumber: "+15555550999",
        vapidPublicKey: "d1-vapid-public",
        vapidPrivateKey: "d1-vapid-private",
        vapidSubject: "mailto:d1@example.com",
        geminiApiKey: "d1-gemini",
      }),
      env,
      ada,
    );
    expect(saved.status).toBe(200);
    const savedJson = (await saved.json()) as Record<string, unknown>;
    expect(savedJson.twilioAccountSid).toBe("ACd1");
    expect(savedJson.twilioAuthTokenSet).toBe(true);
    expect(savedJson.twilioPhoneNumber).toBe("+15555550999");
    expect(savedJson.geminiApiKeySet).toBe(true);
    expect(JSON.stringify(savedJson)).not.toContain("d1-token");
    expect(JSON.stringify(savedJson)).not.toContain("d1-gemini");

    const raw = await getSetting(env.DB, OPERATOR_SETTING_KEY);
    expect(raw).toContain("d1-token");
    expect(raw).toContain("d1-gemini");

    const me = await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    expect(await me.json()).toMatchObject({ provider: "twilio" });

    const vapid = await worker.fetch(jsonRequest("/api/push/vapid", "GET"), env, ada);
    expect(await vapid.json()).toEqual({ publicKey: "d1-vapid-public" });

    const url = `${ORIGIN}/twilio/sms/status`;
    const params = { MessageSid: "SM1", MessageStatus: "delivered" };
    const envSigned = new Request(url, {
      method: "POST",
      headers: {
        "X-Twilio-Signature": hmacSignature("env-token", url, params),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params),
    });
    expect((await worker.fetch(envSigned, env, ada)).status).toBe(403);

    const d1Signed = new Request(url, {
      method: "POST",
      headers: {
        "X-Twilio-Signature": hmacSignature("d1-token", url, params),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params),
    });
    expect((await worker.fetch(d1Signed, env, ada)).status).toBe(204);
  });

  it("keeps existing secrets when a PUT omits or blanks them", async () => {
    const env = testEnv(createMemoryD1());
    const ada = accessCtx("ada@house.test");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    await worker.fetch(
      jsonRequest("/api/operator", "PUT", { geminiApiKey: "keep-me", telephonyProvider: "signalwire" }),
      env,
      ada,
    );
    const again = await worker.fetch(
      jsonRequest("/api/operator", "PUT", { geminiApiKey: "", telephonyProvider: "twilio" }),
      env,
      ada,
    );
    expect(again.status).toBe(200);
    const body = (await again.json()) as { telephonyProvider: string; geminiApiKeySet: boolean };
    expect(body.telephonyProvider).toBe("twilio");
    expect(body.geminiApiKeySet).toBe(true);
    const raw = await getSetting(env.DB, OPERATOR_SETTING_KEY);
    expect(raw).toContain("keep-me");
  });
});

describe("owner bootstrap from empty users", () => {
  it("still works when upserting outside the API first", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    await upsertUser(db, "pre@house.test", "Pre");
    const me = await worker.fetch(jsonRequest("/api/me", "GET"), env, accessCtx("pre@house.test", "Pre"));
    expect(await me.json()).toMatchObject({ email: "pre@house.test", role: "owner" });
  });
});
