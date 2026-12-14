import { describe, expect, it } from "vitest";
import { accessJwtFromRequest, authenticate, bearerToken, cookieValue } from "../src/auth";
import {
  APP_REDIRECT_URI,
  APP_TOKEN_TTL_MS,
  buildAppLoginRedirect,
  handleAppLogin,
  mintAppTokenValue,
} from "../src/app-login";
import { findValidAppTokenByHash, insertAppToken, nowIso, sha256Hex, upsertUser } from "../src/db";
import worker from "../src/index";
import { createMemoryD1 } from "./d1";

function testEnv(db: D1Database, extra: Partial<Env> = {}): Env {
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

describe("app login helpers", () => {
  it("reads bearer and CF_Authorization cookie", () => {
    const request = new Request("https://openline.example/api/me", {
      headers: {
        Authorization: "Bearer oln_abc",
        Cookie: 'other=1; CF_Authorization="eyJ.a.b"; flag=true',
      },
    });
    expect(bearerToken(request)).toBe("oln_abc");
    expect(cookieValue(request.headers.get("Cookie") ?? "", "CF_Authorization")).toBe("eyJ.a.b");
    expect(accessJwtFromRequest(request)).toBe("eyJ.a.b");
  });

  it("builds an openline:// redirect with optional Access service credentials", () => {
    const url = buildAppLoginRedirect("oln_token", "st_1", "client-id", "client-secret");
    expect(url.startsWith(`${APP_REDIRECT_URI}?`)).toBe(true);
    const params = new URL(url).searchParams;
    expect(params.get("token")).toBe("oln_token");
    expect(params.get("state")).toBe("st_1");
    expect(params.get("access_id")).toBe("client-id");
    expect(params.get("access_secret")).toBe("client-secret");
  });
});

describe("app tokens", () => {
  it("maps a bearer token to the Access email user", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    await upsertUser(db, "ada@house.test", "Ada");
    const token = mintAppTokenValue();
    await insertAppToken(db, {
      id: "tok1",
      user_email: "ada@house.test",
      token_hash: await sha256Hex(token),
      label: "Android",
      created_at: nowIso(),
      expires_at: new Date(Date.now() + APP_TOKEN_TTL_MS).toISOString(),
    });
    const identity = await authenticate(
      new Request("https://openline.example/api/me", { headers: { Authorization: `Bearer ${token}` } }),
      env,
      idleCtx(),
    );
    expect(identity).toEqual({ email: "ada@house.test", name: null });
  });

  it("rejects expired and unknown tokens", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    const token = mintAppTokenValue();
    await insertAppToken(db, {
      id: "tok-expired",
      user_email: "ada@house.test",
      token_hash: await sha256Hex(token),
      label: "Android",
      created_at: nowIso(),
      expires_at: new Date(Date.now() - 1000).toISOString(),
    });
    const expired = await authenticate(
      new Request("https://openline.example/api/me", { headers: { Authorization: `Bearer ${token}` } }),
      env,
      idleCtx(),
    );
    expect(expired).toBeNull();
    const missing = await findValidAppTokenByHash(db, await sha256Hex("oln_nope"));
    expect(missing).toBeNull();
  });
});

describe("GET /login/app", () => {
  it("returns 401 HTML when Access did not pass an identity", async () => {
    const response = await handleAppLogin(
      new Request("https://openline.example/login/app?state=abc"),
      testEnv(createMemoryD1()),
      idleCtx(),
    );
    expect(response.status).toBe(401);
    expect(await response.text()).toContain("Cloudflare Access did not pass");
  });

  it("mints a token for the Access email and redirects to the app", async () => {
    const db = createMemoryD1();
    const env = testEnv(db, {
      ACCESS_CLIENT_ID: "cf-access-id",
      ACCESS_CLIENT_SECRET: "cf-access-secret",
    });
    const response = await handleAppLogin(
      new Request("https://openline.example/login/app?state=st_ok"),
      env,
      accessCtx("Ada@House.test", "Ada Lovelace"),
    );
    expect(response.status).toBe(302);
    const location = response.headers.get("Location") ?? "";
    expect(location.startsWith("openline://auth?")).toBe(true);
    const params = new URL(location).searchParams;
    const token = params.get("token") ?? "";
    expect(token.startsWith("oln_")).toBe(true);
    expect(params.get("state")).toBe("st_ok");
    expect(params.get("access_id")).toBe("cf-access-id");
    expect(params.get("access_secret")).toBe("cf-access-secret");
    expect(await response.text()).toContain("Open the OpenLine app");

    const identity = await authenticate(
      new Request("https://openline.example/api/me", { headers: { Authorization: `Bearer ${token}` } }),
      env,
      idleCtx(),
    );
    expect(identity?.email).toBe("ada@house.test");
  });

  it("ignores a malformed state query", async () => {
    const response = await handleAppLogin(
      new Request("https://openline.example/api/app-login?state=not a state"),
      testEnv(createMemoryD1()),
      accessCtx("ada@house.test"),
    );
    const location = response.headers.get("Location") ?? "";
    expect(new URL(location).searchParams.get("state")).toBeNull();
  });
});

describe("login routes", () => {
  it("serves /login/app and /api/app-login from the Worker", async () => {
    const env = testEnv(createMemoryD1());
    const ctx = accessCtx("ada@house.test");
    for (const path of ["/login/app", "/api/app-login"]) {
      const response = await worker.fetch(new Request(`https://openline.example${path}?state=st_r`), env, ctx);
      expect(response.status).toBe(302);
      expect(new URL(response.headers.get("Location") ?? "").searchParams.get("state")).toBe("st_r");
    }
  });
});

describe("API with app token", () => {
  it("GET /api/me and POST /api/logout use the minted token", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    const login = await handleAppLogin(
      new Request("https://openline.example/login/app"),
      env,
      accessCtx("ada@house.test", "Ada"),
    );
    const token = new URL(login.headers.get("Location") ?? "").searchParams.get("token") ?? "";

    const me = await worker.fetch(
      new Request("https://openline.example/api/me", { headers: { Authorization: `Bearer ${token}` } }),
      env,
      idleCtx(),
    );
    expect(me.status).toBe(200);
    const body = (await me.json()) as { email: string; name: string };
    expect(body.email).toBe("ada@house.test");
    expect(body.name).toBe("Ada");

    const logout = await worker.fetch(
      new Request("https://openline.example/api/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
      idleCtx(),
    );
    expect(logout.status).toBe(204);

    const after = await worker.fetch(
      new Request("https://openline.example/api/me", { headers: { Authorization: `Bearer ${token}` } }),
      env,
      idleCtx(),
    );
    expect(after.status).toBe(401);
  });

  it("prefers the app token email over a service-token Access identity", async () => {
    const db = createMemoryD1();
    const env = testEnv(db);
    const login = await handleAppLogin(
      new Request("https://openline.example/login/app"),
      env,
      accessCtx("ada@house.test"),
    );
    const token = new URL(login.headers.get("Location") ?? "").searchParams.get("token") ?? "";
    const identity = await authenticate(
      new Request("https://openline.example/api/me", { headers: { Authorization: `Bearer ${token}` } }),
      env,
      accessCtx("android@access-token.openline", "OpenLine Android"),
    );
    expect(identity?.email).toBe("ada@house.test");
  });
});
