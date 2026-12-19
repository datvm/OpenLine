import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { upsertUser } from "../src/db";
import worker from "../src/index";
import {
  clearOperatorCache,
  decryptOperatorSecret,
  encryptOperatorSecret,
  OPERATOR_CACHE_TTL_MS,
} from "../src/operator";
import { createMemoryD1 } from "./d1";

const ORIGIN = "https://openline.example";
const SECRET_KEY = "test-operator-secret-key-0123456789abcdef";

function bareEnv(db: D1Database, extra: Partial<Env> = {}): Env {
  return {
    DB: db,
    VOICEMAIL: {} as R2Bucket,
    POLICY_AUD: "",
    TEAM_DOMAIN: "",
    OPERATOR_SECRET_KEY: SECRET_KEY,
    ...extra,
  } as Env;
}

function envWithWranglerSecrets(db: D1Database, extra: Partial<Env> = {}): Env {
  return bareEnv(db, {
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
  });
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

function serviceTokenCtx(commonName: string): ExecutionContext {
  return {
    waitUntil(promise: Promise<unknown>) {
      void promise;
    },
    passThroughOnException() {},
    access: {
      async getIdentity() {
        return { type: "app", common_name: commonName };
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

function signedSmsStatus(secret: string): Request {
  const url = `${ORIGIN}/twilio/sms/status`;
  const params = { MessageSid: "SM1", MessageStatus: "delivered" };
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key as keyof typeof params], url);
  return new Request(url, {
    method: "POST",
    headers: {
      "X-Twilio-Signature": createHmac("sha1", secret).update(data, "utf8").digest("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(params),
  });
}

async function operatorRows(db: D1Database) {
  const result = await db
    .prepare(`SELECT key, value, is_secret, updated_by FROM operator_config ORDER BY key`)
    .all<{ key: string; value: string; is_secret: number; updated_by: string | null }>();
  return result.results;
}

const ada = accessCtx("ada@house.test");
const bob = accessCtx("bob@house.test", "Bob");

async function signIn(env: Env, ...contexts: ExecutionContext[]) {
  for (const ctx of contexts) {
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ctx);
  }
}

beforeEach(() => {
  clearOperatorCache();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("household owner role", () => {
  it("makes the first authenticated user owner and later users members", async () => {
    const env = bareEnv(createMemoryD1());
    const first = await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ email: "ada@house.test", role: "owner", isOwner: true });

    const second = await worker.fetch(jsonRequest("/api/me", "GET"), env, bob);
    expect(await second.json()).toMatchObject({ email: "bob@house.test", role: "member", isOwner: false });

    const again = await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    expect(await again.json()).toMatchObject({ role: "owner" });
  });

  it("ignores any owner-looking claim on the Access identity", async () => {
    const env = bareEnv(createMemoryD1());
    await signIn(env, ada);
    const ctx = {
      waitUntil() {},
      passThroughOnException() {},
      access: {
        async getIdentity() {
          return { email: "bob@house.test", name: "Bob", owner: true, Owner: true, role: "owner" };
        },
      },
    } as unknown as ExecutionContext;
    const me = await worker.fetch(jsonRequest("/api/me", "GET"), env, ctx);
    expect(await me.json()).toMatchObject({ email: "bob@house.test", role: "member", isOwner: false });
  });

  it("does not let a non-email Access service token claim the first owner", async () => {
    const env = bareEnv(createMemoryD1());
    const robot = await worker.fetch(jsonRequest("/api/me", "GET"), env, serviceTokenCtx("OpenLine Android"));
    expect(await robot.json()).toMatchObject({ email: "openline-android@access-token.openline", role: "member" });

    const human = await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    expect(await human.json()).toMatchObject({ email: "ada@house.test", role: "owner" });

    const promote = await worker.fetch(
      jsonRequest("/api/users", "PUT", { email: "openline-android@access-token.openline", role: "owner" }),
      env,
      ada,
    );
    expect(promote.status).toBe(400);
  });

  it("lets an owner add and remove owners but refuses to remove the last one", async () => {
    const env = bareEnv(createMemoryD1());
    await signIn(env, ada, bob);

    expect((await worker.fetch(jsonRequest("/api/users", "GET"), env, bob)).status).toBe(403);
    expect(
      (await worker.fetch(jsonRequest("/api/users", "PUT", { email: "bob@house.test", role: "owner" }), env, bob)).status,
    ).toBe(403);

    const listed = await worker.fetch(jsonRequest("/api/users", "GET"), env, ada);
    const listedJson = (await listed.json()) as { users: Array<{ email: string; role: string }> };
    expect(listedJson.users.map((row) => `${row.email}:${row.role}`)).toEqual([
      "ada@house.test:owner",
      "bob@house.test:member",
    ]);

    const last = await worker.fetch(jsonRequest("/api/users", "PUT", { email: "ada@house.test", role: "member" }), env, ada);
    expect(last.status).toBe(409);
    expect(await last.json()).toMatchObject({ error: "At least one owner must remain." });

    const promoted = await worker.fetch(jsonRequest("/api/users", "PUT", { email: "bob@house.test", role: "owner" }), env, ada);
    expect(promoted.status).toBe(200);

    const demoted = await worker.fetch(jsonRequest("/api/users", "PUT", { email: "ada@house.test", role: "member" }), env, bob);
    expect(demoted.status).toBe(200);
    expect(await demoted.json()).toMatchObject({ user: { email: "ada@house.test", role: "member" } });

    expect((await worker.fetch(jsonRequest("/api/operator", "GET"), env, ada)).status).toBe(403);

    const bobAlone = await worker.fetch(jsonRequest("/api/users", "PUT", { email: "bob@house.test", role: "member" }), env, bob);
    expect(bobAlone.status).toBe(409);

    const added = await worker.fetch(jsonRequest("/api/users", "PUT", { email: "Cara@House.test ", role: "owner" }), env, bob);
    expect(added.status).toBe(200);
    const cara = await worker.fetch(jsonRequest("/api/me", "GET"), env, accessCtx("cara@house.test", "Cara"));
    expect(await cara.json()).toMatchObject({ email: "cara@house.test", role: "owner", isOwner: true, name: "Cara" });
  });

  it("pre-creates a member by email without making them owner", async () => {
    const env = bareEnv(createMemoryD1());
    await signIn(env, ada);
    const created = await worker.fetch(jsonRequest("/api/users", "PUT", { email: "sam@house.test", role: "member" }), env, ada);
    expect(created.status).toBe(200);
    const me = await worker.fetch(jsonRequest("/api/me", "GET"), env, accessCtx("sam@house.test", "Sam"));
    expect(await me.json()).toMatchObject({ email: "sam@house.test", role: "member", isOwner: false });
  });

  it("rejects invalid role changes", async () => {
    const env = bareEnv(createMemoryD1());
    await signIn(env, ada);
    expect((await worker.fetch(jsonRequest("/api/users", "PUT", { email: "nope", role: "owner" }), env, ada)).status).toBe(400);
    expect(
      (await worker.fetch(jsonRequest("/api/users", "PUT", { email: "x@house.test", role: "admin" }), env, ada)).status,
    ).toBe(400);
  });

  it("claims owner when the first user is upserted outside the API", async () => {
    const db = createMemoryD1();
    await upsertUser(db, "pre@house.test", "Pre");
    const me = await worker.fetch(jsonRequest("/api/me", "GET"), bareEnv(db), accessCtx("pre@house.test", "Pre"));
    expect(await me.json()).toMatchObject({ email: "pre@house.test", role: "owner" });
  });
});

describe("assistantAvailable on /api/me", () => {
  it("is true only when Gemini is configured and the provider is Twilio", async () => {
    const none = await worker.fetch(jsonRequest("/api/me", "GET"), bareEnv(createMemoryD1()), ada);
    expect(await none.json()).toMatchObject({ assistantAvailable: false });

    const withKey = await worker.fetch(
      jsonRequest("/api/me", "GET"),
      envWithWranglerSecrets(createMemoryD1()),
      ada,
    );
    expect(await withKey.json()).toMatchObject({ assistantAvailable: true });

    const signalwire = await worker.fetch(
      jsonRequest("/api/me", "GET"),
      envWithWranglerSecrets(createMemoryD1(), { TELEPHONY_PROVIDER: "signalwire" }),
      ada,
    );
    expect(await signalwire.json()).toMatchObject({ assistantAvailable: false });

    const db = createMemoryD1();
    const env = bareEnv(db);
    await signIn(env, ada);
    await worker.fetch(jsonRequest("/api/operator", "PUT", { geminiApiKey: "d1-gemini" }), env, ada);
    const afterSave = await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    expect(await afterSave.json()).toMatchObject({ assistantAvailable: true });
  });
});

describe("operator config API", () => {
  it("is owner-only and never returns secret values", async () => {
    const env = envWithWranglerSecrets(createMemoryD1());
    await signIn(env, ada, bob);

    expect((await worker.fetch(jsonRequest("/api/operator", "GET"), env, bob)).status).toBe(403);
    expect((await worker.fetch(jsonRequest("/api/operator", "PUT", { geminiApiKey: "x" }), env, bob)).status).toBe(403);

    const got = await worker.fetch(jsonRequest("/api/operator", "GET"), env, ada);
    expect(got.status).toBe(200);
    const body = (await got.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      telephonyProvider: "twilio",
      twilioAccountSid: "ACenv",
      twilioAuthTokenSet: true,
      geminiApiKeySet: true,
      signalwireSigningKeySet: false,
      firebaseServiceAccountJsonSet: false,
      secretKeyConfigured: true,
      unreadableSecrets: [],
    });
    expect(body.sources).toMatchObject({ twilioAuthToken: "env", twilioAccountSid: "env", signalwireApiToken: "unset" });
    for (const name of ["twilioAuthToken", "twilioApiSecret", "geminiApiKey", "vapidPrivateKey", "signalwireApiToken", "firebaseServiceAccountJson"]) {
      expect(body[name]).toBeUndefined();
    }
    const text = JSON.stringify(body);
    for (const secret of ["env-token", "env-secret", "env-gemini", "vapid-private-env"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("encrypts secrets at rest and uses D1 values for names the Worker env leaves empty", async () => {
    const db = createMemoryD1();
    const env = bareEnv(db);
    await signIn(env, ada);

    const saved = await worker.fetch(
      jsonRequest("/api/operator", "PUT", {
        telephonyProvider: "twilio",
        twilioAccountSid: "ACd1",
        twilioAuthToken: "d1-token",
        twilioApiKey: "SKd1",
        twilioApiSecret: "d1-secret",
        twilioTwimlAppSid: "APd1",
        twilioPhoneNumber: "+15555550999",
        twilioPublicOrigin: "https://hooks.example/ignored/path",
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
    expect(savedJson).toMatchObject({
      twilioAccountSid: "ACd1",
      twilioAuthTokenSet: true,
      twilioPhoneNumber: "+15555550999",
      twilioPublicOrigin: "https://hooks.example",
      geminiApiKeySet: true,
    });
    expect(savedJson.sources).toMatchObject({ twilioAuthToken: "db", twilioAccountSid: "db" });
    expect(JSON.stringify(savedJson)).not.toMatch(/d1-token|d1-gemini|d1-secret|d1-vapid-private/);

    const rows = await operatorRows(db);
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
    expect(byKey.twilioAccountSid).toMatchObject({ value: "ACd1", is_secret: 0, updated_by: "ada@house.test" });
    for (const name of ["twilioAuthToken", "twilioApiSecret", "vapidPrivateKey", "geminiApiKey"]) {
      expect(byKey[name].is_secret).toBe(1);
      expect(byKey[name].value).toMatch(/^v1\./);
    }
    expect(JSON.stringify(rows)).not.toMatch(/d1-token|d1-gemini|d1-secret|d1-vapid-private/);

    const vapid = await worker.fetch(jsonRequest("/api/push/vapid", "GET"), env, ada);
    expect(await vapid.json()).toEqual({ publicKey: "d1-vapid-public" });

    expect((await worker.fetch(signedSmsStatus("env-token"), env, ada)).status).toBe(403);
    expect((await worker.fetch(signedSmsStatus("d1-token"), env, ada)).status).toBe(204);
  });

  it("lets Worker env secrets override D1 so an existing deploy keeps its webhook token", async () => {
    const db = createMemoryD1();
    const env = envWithWranglerSecrets(db);
    await signIn(env, ada);

    const saved = await worker.fetch(
      jsonRequest("/api/operator", "PUT", { twilioAuthToken: "d1-token", twilioAccountSid: "ACd1" }),
      env,
      ada,
    );
    const body = (await saved.json()) as { sources: Record<string, string>; twilioAccountSid: string };
    expect(body.sources.twilioAuthToken).toBe("env");
    expect(body.twilioAccountSid).toBe("ACenv");

    expect((await worker.fetch(signedSmsStatus("env-token"), env, ada)).status).toBe(204);
    expect((await worker.fetch(signedSmsStatus("d1-token"), env, ada)).status).toBe(403);

    // Removing the Worker secret hands the field to the stored D1 value.
    const withoutEnvToken = { ...env, TWILIO_AUTH_TOKEN: "" } as Env;
    expect((await worker.fetch(signedSmsStatus("d1-token"), withoutEnvToken, ada)).status).toBe(204);
  });

  it("returns 503 for webhooks when no auth token is configured anywhere", async () => {
    const env = bareEnv(createMemoryD1());
    expect((await worker.fetch(signedSmsStatus("anything"), env, ada)).status).toBe(503);
  });

  it("refuses to store secrets without OPERATOR_SECRET_KEY but still saves public fields", async () => {
    const db = createMemoryD1();
    const env = bareEnv(db, { OPERATOR_SECRET_KEY: "" });
    await signIn(env, ada);

    const secret = await worker.fetch(jsonRequest("/api/operator", "PUT", { geminiApiKey: "g" }), env, ada);
    expect(secret.status).toBe(503);
    expect(await operatorRows(db)).toEqual([]);

    const tooShort = bareEnv(db, { OPERATOR_SECRET_KEY: "short" });
    expect((await worker.fetch(jsonRequest("/api/operator", "PUT", { geminiApiKey: "g" }), tooShort, ada)).status).toBe(503);

    const publicOnly = await worker.fetch(
      jsonRequest("/api/operator", "PUT", { telephonyProvider: "signalwire", geminiApiKey: "" }),
      env,
      ada,
    );
    expect(publicOnly.status).toBe(200);
    expect(await publicOnly.json()).toMatchObject({ telephonyProvider: "signalwire", secretKeyConfigured: false });
  });

  it("reports secrets it cannot decrypt after the key changes and treats them as unset", async () => {
    const db = createMemoryD1();
    await signIn(bareEnv(db), ada);
    await worker.fetch(jsonRequest("/api/operator", "PUT", { twilioAuthToken: "d1-token" }), bareEnv(db), ada);

    clearOperatorCache();
    const rotated = bareEnv(db, { OPERATOR_SECRET_KEY: "a-completely-different-key-0123456789" });
    const got = await worker.fetch(jsonRequest("/api/operator", "GET"), rotated, ada);
    expect(await got.json()).toMatchObject({ twilioAuthTokenSet: false, unreadableSecrets: ["twilioAuthToken"] });
    expect((await worker.fetch(signedSmsStatus("d1-token"), rotated, ada)).status).toBe(503);

    const resaved = await worker.fetch(jsonRequest("/api/operator", "PUT", { twilioAuthToken: "new-token" }), rotated, ada);
    expect(await resaved.json()).toMatchObject({ twilioAuthTokenSet: true, unreadableSecrets: [] });
  });

  it("keeps a secret on blank, clears it only when named in clear, and clears public fields on blank", async () => {
    const db = createMemoryD1();
    const env = bareEnv(db);
    await signIn(env, ada);
    await worker.fetch(
      jsonRequest("/api/operator", "PUT", { geminiApiKey: "keep-me", vapidSubject: "mailto:a@b.test" }),
      env,
      ada,
    );

    const blank = await worker.fetch(
      jsonRequest("/api/operator", "PUT", { geminiApiKey: "", vapidSubject: "", twilioAuthToken: null }),
      env,
      ada,
    );
    expect(await blank.json()).toMatchObject({ geminiApiKeySet: true, vapidSubject: "" });
    expect((await operatorRows(db)).map((row) => row.key)).toEqual(["geminiApiKey"]);

    const cleared = await worker.fetch(jsonRequest("/api/operator", "PUT", { clear: ["geminiApiKey"] }), env, ada);
    expect(await cleared.json()).toMatchObject({ geminiApiKeySet: false });
    expect(await operatorRows(db)).toEqual([]);
  });

  it("validates provider, numbers, origins, types, and clear names", async () => {
    const env = bareEnv(createMemoryD1());
    await signIn(env, ada);
    const put = (body: unknown) => worker.fetch(jsonRequest("/api/operator", "PUT", body), env, ada);
    expect((await put({ telephonyProvider: "vonage" })).status).toBe(400);
    expect((await put({ twilioPhoneNumber: "555-0100" })).status).toBe(400);
    expect((await put({ signalwirePublicOrigin: "ftp://example.test" })).status).toBe(400);
    expect((await put({ twilioPublicOrigin: "not a url" })).status).toBe(400);
    expect((await put({ geminiApiKey: 42 })).status).toBe(400);
    expect((await put({ clear: ["POLICY_AUD"] })).status).toBe(400);
    expect((await put({ clear: "geminiApiKey" })).status).toBe(400);
    expect((await put({ geminiApiKey: "x".repeat(5000) })).status).toBe(400);
    expect((await put([])).status).toBe(400);
  });
});

describe("operator config cache", () => {
  function countingD1(db: D1Database) {
    const counter = { operatorReads: 0 };
    const wrapped = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (/FROM operator_config/.test(sql) && /^\s*SELECT/i.test(sql)) {
              counter.operatorReads += 1;
            }
            return target.prepare(sql);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    return { db: wrapped as D1Database, counter };
  }

  it("reads D1 at most once per TTL for webhook traffic and refreshes after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const base = createMemoryD1();
    const { db, counter } = countingD1(base);
    const env = bareEnv(db);
    await signIn(env, ada);
    await worker.fetch(jsonRequest("/api/operator", "PUT", { twilioAuthToken: "d1-token" }), env, ada);
    counter.operatorReads = 0;

    for (let i = 0; i < 5; i += 1) {
      expect((await worker.fetch(signedSmsStatus("d1-token"), env, ada)).status).toBe(204);
    }
    expect(counter.operatorReads).toBe(0);

    // A save from another isolate shows up once the TTL lapses.
    await base.prepare(`DELETE FROM operator_config WHERE key = 'twilioAuthToken'`).run();

    expect((await worker.fetch(signedSmsStatus("d1-token"), env, ada)).status).toBe(204);
    vi.setSystemTime(Date.now() + OPERATOR_CACHE_TTL_MS + 1);
    expect((await worker.fetch(signedSmsStatus("d1-token"), env, ada)).status).toBe(503);
    expect(counter.operatorReads).toBe(1);
  });
});

describe("operator secret encryption", () => {
  it("binds ciphertext to its field name", async () => {
    const key = await crypto.subtle.importKey("raw", new Uint8Array(32).fill(7), { name: "AES-GCM" }, false, [
      "encrypt",
      "decrypt",
    ]);
    const sealed = await encryptOperatorSecret(key, "twilioAuthToken", "secret-value");
    expect(sealed).not.toContain("secret-value");
    expect(await decryptOperatorSecret(key, "twilioAuthToken", sealed)).toBe("secret-value");
    await expect(decryptOperatorSecret(key, "geminiApiKey", sealed)).rejects.toThrow();
    const again = await encryptOperatorSecret(key, "twilioAuthToken", "secret-value");
    expect(again).not.toBe(sealed);
  });
});
