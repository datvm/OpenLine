export const ANDROID_PACKAGE_NAME = "com.lukevo.openline";

export type AndroidFirebaseClient = {
  applicationId: string;
  apiKey: string;
  projectId: string;
  gcmSenderId: string;
};

type GoogleServicesClient = {
  client_info?: {
    mobilesdk_app_id?: unknown;
    android_client_info?: { package_name?: unknown };
  };
  api_key?: Array<{ current_key?: unknown }>;
};

type GoogleServicesFile = {
  project_info?: {
    project_id?: unknown;
    project_number?: unknown;
  };
  client?: unknown;
};

export function parseGoogleServicesJson(
  raw: string,
): { ok: true; client: AndroidFirebaseClient } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "google-services.json must be valid JSON." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "google-services.json must be a JSON object." };
  }
  const file = parsed as GoogleServicesFile;
  const projectId = stringField(file.project_info?.project_id);
  const gcmSenderId = stringField(file.project_info?.project_number);
  if (!projectId || !gcmSenderId) {
    return { ok: false, error: "google-services.json is missing project_id or project_number." };
  }
  const clients = Array.isArray(file.client) ? file.client : [];
  const android = clients.filter((entry): entry is GoogleServicesClient => !!entry && typeof entry === "object");
  const matching = android.filter(
    (entry) => stringField(entry.client_info?.android_client_info?.package_name) === ANDROID_PACKAGE_NAME,
  );
  if (matching.length === 0) {
    return {
      ok: false,
      error: `google-services.json has no Android client for package ${ANDROID_PACKAGE_NAME}.`,
    };
  }
  const chosen = matching[0];
  const applicationId = stringField(chosen.client_info?.mobilesdk_app_id);
  const apiKey = stringField(chosen.api_key?.[0]?.current_key);
  if (!applicationId || !apiKey) {
    return { ok: false, error: "google-services.json is missing mobilesdk_app_id or api_key." };
  }
  return {
    ok: true,
    client: { applicationId, apiKey, projectId, gcmSenderId },
  };
}

export function androidFirebaseClient(env: Env): AndroidFirebaseClient | null {
  const raw = env.FIREBASE_GOOGLE_SERVICES_JSON?.trim() ?? "";
  if (!raw) {
    return null;
  }
  const parsed = parseGoogleServicesJson(raw);
  return parsed.ok ? parsed.client : null;
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
