import { describe, expect, it } from "vitest";
import { androidWakePush, fcmEndpoint, fcmTokenFromEndpoint, parseServiceAccountJson } from "../src/fcm";
import { userReceivesPush } from "../src/push";

const SAMPLE_ACCOUNT = {
  type: "service_account",
  project_id: "openline-test",
  private_key_id: "abc",
  private_key: "-----BEGIN PRIVATE KEY-----\nMIIEowIBAAKCAQEA0Z3VS5J\n-----END PRIVATE KEY-----\n",
  client_email: "firebase-adminsdk@openline-test.iam.gserviceaccount.com",
  client_id: "1",
};

describe("parseServiceAccountJson", () => {
  it("reads project_id, client_email, and PKCS8 private_key", () => {
    const parsed = parseServiceAccountJson(JSON.stringify(SAMPLE_ACCOUNT));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.account.projectId).toBe("openline-test");
      expect(parsed.account.clientEmail).toBe("firebase-adminsdk@openline-test.iam.gserviceaccount.com");
    }
  });

  it("rejects google-services.json", () => {
    const parsed = parseServiceAccountJson(
      JSON.stringify({
        project_info: { project_id: "openline-test", project_number: "1" },
        client: [],
      }),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error).toMatch(/service-account JSON/i);
    }
  });
});

describe("fcm endpoint helpers", () => {
  it("prefixes a device token once", () => {
    expect(fcmEndpoint("APA91token")).toBe("fcm:APA91token");
    expect(fcmEndpoint("fcm:APA91token")).toBe("fcm:APA91token");
    expect(fcmTokenFromEndpoint("fcm:APA91token")).toBe("APA91token");
    expect(fcmTokenFromEndpoint("https://push.example/sub")).toBeNull();
  });
});

describe("androidWakePush", () => {
  it("is true only when the service-account JSON is present", () => {
    expect(androidWakePush({} as Env)).toBe(false);
    expect(
      androidWakePush({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(SAMPLE_ACCOUNT) } as Env),
    ).toBe(true);
  });
});

describe("userReceivesPush", () => {
  const prefs = { notify_sms: 1, notify_calls: 1, do_not_ring: 0 };

  it("honors do-not-ring for incoming calls only", () => {
    expect(userReceivesPush({ ...prefs, do_not_ring: 1 }, "incoming_call")).toBe(false);
    expect(userReceivesPush({ ...prefs, do_not_ring: 1 }, "call_ended")).toBe(false);
    expect(userReceivesPush({ ...prefs, do_not_ring: 1 }, "sms")).toBe(true);
    expect(userReceivesPush({ ...prefs, notify_calls: 0 }, "voicemail")).toBe(false);
  });
});
