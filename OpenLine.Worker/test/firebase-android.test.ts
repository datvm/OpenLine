import { describe, expect, it } from "vitest";
import { androidFirebaseClient, parseGoogleServicesJson } from "../src/firebase-android";
import worker from "../src/index";
import { createMemoryD1 } from "./d1";

const ORIGIN = "https://openline.example";
const SECRET_KEY = "test-operator-secret-key-0123456789abcdef";

const SAMPLE = {
  project_info: {
    project_number: "123456789012",
    project_id: "openline-test",
    storage_bucket: "openline-test.appspot.com",
  },
  client: [
    {
      client_info: {
        mobilesdk_app_id: "1:123456789012:android:abcdef",
        android_client_info: { package_name: "com.other.app" },
      },
      api_key: [{ current_key: "AIzaOther" }],
    },
    {
      client_info: {
        mobilesdk_app_id: "1:123456789012:android:phone",
        android_client_info: { package_name: "com.lukevo.openline" },
      },
      api_key: [{ current_key: "AIzaSyOpenLine" }],
    },
  ],
};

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

describe("parseGoogleServicesJson", () => {
  it("picks the Android client for com.lukevo.openline", () => {
    const parsed = parseGoogleServicesJson(JSON.stringify(SAMPLE));
    expect(parsed).toEqual({
      ok: true,
      client: {
        applicationId: "1:123456789012:android:phone",
        apiKey: "AIzaSyOpenLine",
        projectId: "openline-test",
        gcmSenderId: "123456789012",
      },
    });
  });

  it("rejects a file without that package", () => {
    const parsed = parseGoogleServicesJson(
      JSON.stringify({
        ...SAMPLE,
        client: [SAMPLE.client[0]],
      }),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error).toMatch(/com\.lukevo\.openline/);
    }
  });

  it("rejects invalid JSON", () => {
    const parsed = parseGoogleServicesJson("{not json");
    expect(parsed.ok).toBe(false);
  });
});

describe("operator google-services.json", () => {
  it("saves the file and returns extracted options on GET /api/me", async () => {
    const env = bareEnv(createMemoryD1());
    const ada = accessCtx("ada@house.test");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);

    const saved = await worker.fetch(
      jsonRequest("/api/operator", "PUT", { firebaseGoogleServicesJson: JSON.stringify(SAMPLE) }),
      env,
      ada,
    );
    expect(saved.status).toBe(200);
    const publicConfig = (await saved.json()) as { firebaseGoogleServicesJson: string };
    expect(JSON.parse(publicConfig.firebaseGoogleServicesJson).project_info.project_id).toBe("openline-test");

    const me = await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    expect(await me.json()).toMatchObject({
      email: "ada@house.test",
      androidWakePush: false,
      firebase: {
        applicationId: "1:123456789012:android:phone",
        apiKey: "AIzaSyOpenLine",
        projectId: "openline-test",
        gcmSenderId: "123456789012",
      },
    });
  });

  it("sets androidWakePush after the Firebase service-account JSON is stored", async () => {
    const env = bareEnv(createMemoryD1());
    const ada = accessCtx("ada@house.test");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    const saved = await worker.fetch(
      jsonRequest("/api/operator", "PUT", {
        firebaseServiceAccountJson: JSON.stringify({
          type: "service_account",
          project_id: "openline-test",
          private_key: "-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----\n",
          client_email: "firebase-adminsdk@openline-test.iam.gserviceaccount.com",
        }),
      }),
      env,
      ada,
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ firebaseServiceAccountJsonSet: true });
    const me = await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    expect(await me.json()).toMatchObject({ androidWakePush: true });
  });

  it("stores an FCM device token on PUT /api/clients/:id/push", async () => {
    const env = bareEnv(createMemoryD1());
    const ada = accessCtx("ada@house.test");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    const created = await worker.fetch(jsonRequest("/api/clients", "POST", { label: "Android" }), env, ada);
    expect(created.status).toBe(201);
    const client = (await created.json()) as { id: string };
    const saved = await worker.fetch(
      jsonRequest(`/api/clients/${client.id}/push`, "PUT", { fcmToken: "APA91device" }),
      env,
      ada,
    );
    expect(saved.status).toBe(204);
  });

  it("rejects a google-services.json without the Android package", async () => {
    const env = bareEnv(createMemoryD1());
    const ada = accessCtx("ada@house.test");
    await worker.fetch(jsonRequest("/api/me", "GET"), env, ada);
    const saved = await worker.fetch(
      jsonRequest("/api/operator", "PUT", {
        firebaseGoogleServicesJson: JSON.stringify({ ...SAMPLE, client: [SAMPLE.client[0]] }),
      }),
      env,
      ada,
    );
    expect(saved.status).toBe(400);
  });

  it("reads FIREBASE_GOOGLE_SERVICES_JSON from the Worker env overlay", () => {
    const env = bareEnv(createMemoryD1(), { FIREBASE_GOOGLE_SERVICES_JSON: JSON.stringify(SAMPLE) });
    expect(androidFirebaseClient(env)?.applicationId).toBe("1:123456789012:android:phone");
  });
});
