import twilio from "twilio";
import { conversationRelayTwimlXml } from "./bot-twiml";
import { isE164, normalizeDeliveryStatus, type MessageDeliveryStatus } from "./db";
import { xmlEscape } from "./xml";

export type SmsSendResult =
  | { ok: true; sid: string; status: MessageDeliveryStatus }
  | { ok: false; error: string; code: string | null; status: number };

export type ProviderId = "twilio" | "signalwire";
export type WebhookPrefix = "/twilio" | "/signalwire";

export type VoiceTokenResult =
  | { token: string; ttlSec: number; provider: ProviderId; fabricAddress?: string | null }
  | { error: string; status: number };

export type CreateCallResult =
  | { ok: true; sid: string }
  | { ok: false; error: string; code: string | null; status: number };

export type IncomingNumber = { e164: string; label: string | null; sid: string | null };

export type ListNumbersResult =
  | { ok: true; numbers: IncomingNumber[] }
  | { ok: false; error: string; code: string | null; status: number };

export type TelephonyProvider = {
  id: ProviderId;
  webhookPrefix: WebhookPrefix;
  publicOrigin(request: Request): string;
  hasWebhookSecrets(): boolean;
  verifyWebhook(request: Request, params: Record<string, string>): boolean;
  verifyWebSocket(request: Request): boolean;
  restUrl(path: string): string | null;
  basicAuth(): string | null;
  issueVoiceToken(identity: string): Promise<VoiceTokenResult>;
  dialDeviceTwiml(origin: string, identity: string, parentCallSid: string, holdMusicUrl?: string): string;
  botTwiml(origin: string, callSid: string, greeting: string): string | null;
  createCall(fields: Record<string, string>): Promise<CreateCallResult>;
  updateCall(callSid: string, fields: Record<string, string>): Promise<boolean>;
  hangupCall(callSid: string): Promise<boolean>;
  sendSms(to: string, body: string, from: string, statusCallbackUrl: string): Promise<SmsSendResult>;
  listIncomingNumbers(): Promise<ListNumbersResult>;
  fetchRecording(recordingUrl: string): Promise<Response | null>;
};

export const TOKEN_TTL_SEC = 3600;
export const ANSWER_DIAL_TIMEOUT_SEC = 20;

export function providerIdOf(env: Env): ProviderId {
  return env.TELEPHONY_PROVIDER?.trim().toLowerCase() === "signalwire" ? "signalwire" : "twilio";
}

export function fromEnv(env: Env): TelephonyProvider {
  return providerIdOf(env) === "signalwire" ? signalwireProvider(env) : twilioProvider(env);
}

export function providerForId(env: Env, id: string | null | undefined): TelephonyProvider {
  return id === "signalwire" ? signalwireProvider(env) : twilioProvider(env);
}

export function providerForPrefix(env: Env, prefix: WebhookPrefix): TelephonyProvider {
  return prefix === "/signalwire" ? signalwireProvider(env) : twilioProvider(env);
}

export function prefixToProviderId(prefix: WebhookPrefix): ProviderId {
  return prefix === "/signalwire" ? "signalwire" : "twilio";
}

export function isFabricAddress(value: string | null | undefined): value is string {
  return Boolean(value && /^\/(private|public)\/[a-z0-9_-]+$/i.test(value.trim()));
}

/** Last-resort alias. Prefer the address returned by Fabric after SAT mint. */
export function fabricSubscriberAddress(identity: string): string {
  const slug = identity.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return `/private/${slug}`;
}

/** SAT `reference` and Fabric subscriber email. Not a callable address. */
export function fabricSubscriberReference(identity: string): string {
  return `${identity.trim().toLowerCase()}@openline.invalid`;
}

export type FabricSubscriberResource = {
  id?: string | null;
  subscriber?: { id?: string | null; email?: string | null };
};

/** Addresses lookup takes the outer resource `id`, not inner `subscriber.id`. */
export function matchSubscriberResourceId(
  rows: FabricSubscriberResource[],
  email: string,
): string | null {
  const want = email.trim().toLowerCase();
  if (!want) {
    return null;
  }
  for (const row of rows) {
    const rowEmail = (row.subscriber?.email ?? "").trim().toLowerCase();
    const id = typeof row.id === "string" ? row.id.trim() : "";
    if (rowEmail === want && id) {
      return id;
    }
  }
  return null;
}

export function pickFabricAddress(
  addresses: Array<{ canonical_uri?: string | null; name?: string | null }>,
): string | null {
  const uris = addresses
    .map((row) => (row.canonical_uri ?? "").trim())
    .filter((uri) => uri.startsWith("/"));
  const priv = uris.find((uri) => uri.toLowerCase().startsWith("/private/"));
  if (priv && isFabricAddress(priv)) {
    return priv;
  }
  const first = uris.find((uri) => isFabricAddress(uri));
  if (first) {
    return first;
  }
  const name = addresses[0]?.name?.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return name ? `/private/${name}` : null;
}

export function conferenceRoomName(callSid: string): string {
  const sid = callSid.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  return `ol-${sid}`;
}

export function isConferenceRoomName(value: string): boolean {
  return /^ol-[A-Za-z0-9_-]{1,80}$/.test(value);
}

export function prefixFromPath(path: string): WebhookPrefix | null {
  if (path.startsWith("/signalwire/")) {
    return "/signalwire";
  }
  if (path.startsWith("/twilio/")) {
    return "/twilio";
  }
  return null;
}

export function bootstrapPhoneNumber(env: Env): string {
  if (providerIdOf(env) === "signalwire") {
    return (env.SIGNALWIRE_PHONE_NUMBER || env.TWILIO_PHONE_NUMBER || "").trim();
  }
  return (env.TWILIO_PHONE_NUMBER || "").trim();
}

export function configuredOrigin(env: Env, prefix: WebhookPrefix, request: Request): string {
  const key = prefix === "/signalwire" ? env.SIGNALWIRE_PUBLIC_ORIGIN : env.TWILIO_PUBLIC_ORIGIN;
  const configured = key?.trim().replace(/\/$/, "");
  if (configured) {
    return configured;
  }
  return new URL(request.url).origin;
}

/** HMAC-SHA1 over URL + sorted POST params (Twilio / SignalWire Compatibility). */
export function validateHmacSignature(
  secret: string,
  signature: string,
  url: string,
  params: Record<string, string>,
): boolean {
  if (!secret || !signature) {
    return false;
  }
  try {
    return twilio.validateRequest(secret, signature, url, params);
  } catch {
    return false;
  }
}

export function dialClientTwimlXml(
  origin: string,
  identity: string,
  parentCallSid: string,
  prefix: WebhookPrefix = "/twilio",
  timeoutSec = ANSWER_DIAL_TIMEOUT_SEC,
): string {
  const timeout = Math.max(1, Math.min(60, Math.round(timeoutSec)));
  const statusUrl = `${origin}${prefix}/voice/status`;
  const actionUrl = `${origin}${prefix}/voice/dial-complete`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial answerOnBridge="true" timeout="${timeout}" action="${xmlEscape(actionUrl)}" method="POST"><Client statusCallback="${xmlEscape(statusUrl)}" statusCallbackEvent="answered completed"><Identity>${xmlEscape(identity)}</Identity><Parameter name="parentCallSid" value="${xmlEscape(parentCallSid)}"/></Client></Dial></Response>`;
}

export function dialVertoTwimlXml(
  origin: string,
  identity: string,
  space: string,
  prefix: WebhookPrefix = "/signalwire",
  timeoutSec = ANSWER_DIAL_TIMEOUT_SEC,
): string {
  const timeout = Math.max(1, Math.min(60, Math.round(timeoutSec)));
  const statusUrl = `${origin}${prefix}/voice/status`;
  const actionUrl = `${origin}${prefix}/voice/dial-complete`;
  const address = `${identity}@${space}.verto.signalwire.com`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial answerOnBridge="true" timeout="${timeout}" action="${xmlEscape(actionUrl)}" method="POST"><Verto statusCallback="${xmlEscape(statusUrl)}" statusCallbackEvent="answered completed">${xmlEscape(address)}</Verto></Dial></Response>`;
}

/** cXML Dial has no Client noun. Bridge the PSTN parent into a named conference. */
export function dialConferenceTwimlXml(
  origin: string,
  room: string,
  prefix: WebhookPrefix = "/signalwire",
  holdMusicUrl?: string,
  timeoutSec = ANSWER_DIAL_TIMEOUT_SEC,
  startConferenceOnEnter = true,
): string {
  const timeout = Math.max(1, Math.min(60, Math.round(timeoutSec)));
  const actionUrl = `${origin}${prefix}/voice/dial-complete`;
  const wait = holdMusicUrl?.trim()
    ? ` waitUrl="${xmlEscape(holdMusicUrl.trim())}" waitMethod="GET"`
    : "";
  const start = startConferenceOnEnter ? "true" : "false";
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial answerOnBridge="true" timeout="${timeout}" action="${xmlEscape(actionUrl)}" method="POST"><Conference beep="false" startConferenceOnEnter="${start}" endConferenceOnExit="true"${wait}>${xmlEscape(room)}</Conference></Dial></Response>`;
}

export function recordingUrlAllowed(id: ProviderId, recordingUrl: string, space = ""): boolean {
  let parsed: URL;
  try {
    parsed = new URL(recordingUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (id === "twilio") {
    return host === "api.twilio.com" || host === "recordings.twilio.com";
  }
  const expected = `${space.trim().toLowerCase()}.signalwire.com`;
  return Boolean(space.trim()) && host === expected;
}

function clipError(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").replace(/\s+/g, " ").trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.slice(0, 300);
}

function asErrorCode(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  if (typeof value === "string" && value.trim()) {
    return value.trim().slice(0, 32);
  }
  return null;
}

type ProviderErrorBody = {
  sid?: string;
  status?: string | number;
  message?: string;
  error?: string;
  error_message?: string;
  error_code?: unknown;
  code?: unknown;
  more_info?: string;
};

function httpStatusFromProvider(status: number): number {
  if (status === 401 || status === 403) {
    return status;
  }
  if (status >= 400 && status < 500) {
    return status;
  }
  if (status >= 500) {
    return 502;
  }
  return 502;
}

function providerFailure(
  status: number,
  payload: ProviderErrorBody,
  fallback: string,
): { error: string; code: string | null; status: number } {
  const detail =
    clipError(payload.error_message || payload.message || payload.error) ??
    (status ? `${fallback} (${status})` : fallback);
  const code = asErrorCode(payload.error_code ?? payload.code);
  const more = clipError(payload.more_info);
  return {
    error: more && !detail.includes(more) ? `${detail} ${more}` : detail,
    code,
    status: httpStatusFromProvider(status) || 502,
  };
}

function missingFieldsError(label: string, missing: string[], action: string): string {
  if (missing.length === 0) {
    return `${label} is not configured. ${action}`;
  }
  return `${label} is not configured. Missing: ${missing.join(", ")}. ${action}`;
}

async function fetchJson(
  url: string,
  init: RequestInit,
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const response = await fetch(url, init);
  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  return { ok: response.ok, status: response.status, body };
}

function fabricBasicHeaders(basic: string): HeadersInit {
  return { Authorization: `Basic ${basic}` };
}

async function listSubscriberResourceId(
  space: string,
  basic: string,
  email: string,
): Promise<string | null> {
  let url: string | null =
    `https://${space}.signalwire.com/api/fabric/resources/subscribers?page_size=50`;
  for (let page = 0; url && page < 10; page++) {
    let result: { ok: boolean; status: number; body: Record<string, unknown> };
    try {
      result = await fetchJson(url, { headers: fabricBasicHeaders(basic) });
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "signalwire fabric subscriber list failed",
          error: error instanceof Error ? error.message : "network",
        }),
      );
      return null;
    }
    if (!result.ok) {
      console.error(
        JSON.stringify({
          message: "signalwire fabric subscriber list failed",
          status: result.status,
        }),
      );
      return null;
    }
    const rows = Array.isArray(result.body.data) ? (result.body.data as FabricSubscriberResource[]) : [];
    const match = matchSubscriberResourceId(rows, email);
    if (match) {
      return match;
    }
    const links = result.body.links as { next?: string | null } | undefined;
    const next = typeof links?.next === "string" ? links.next.trim() : "";
    url = next || null;
  }
  return null;
}

async function createSubscriberResource(
  space: string,
  basic: string,
  email: string,
  identity: string,
): Promise<string | null> {
  let result: { ok: boolean; status: number; body: Record<string, unknown> };
  try {
    result = await fetchJson(`https://${space}.signalwire.com/api/fabric/resources/subscribers`, {
      method: "POST",
      headers: {
        ...fabricBasicHeaders(basic),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, display_name: identity }),
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "signalwire fabric subscriber create failed",
        error: error instanceof Error ? error.message : "network",
      }),
    );
    return null;
  }
  const id = typeof result.body.id === "string" ? result.body.id.trim() : "";
  if (result.ok && id) {
    return id;
  }
  console.error(
    JSON.stringify({
      message: "signalwire fabric subscriber create failed",
      status: result.status,
    }),
  );
  return null;
}

async function resolveSubscriberResourceId(
  space: string,
  basic: string,
  email: string,
  identity: string,
): Promise<string | null> {
  const existing = await listSubscriberResourceId(space, basic, email);
  if (existing) {
    return existing;
  }
  const created = await createSubscriberResource(space, basic, email, identity);
  if (created) {
    return created;
  }
  return listSubscriberResourceId(space, basic, email);
}

async function fetchSubscriberAddress(
  space: string,
  basic: string | null,
  resourceId: string,
): Promise<string | null> {
  if (!basic || !space || !resourceId) {
    return null;
  }
  try {
    const result = await fetchJson(
      `https://${space}.signalwire.com/api/fabric/resources/subscribers/${encodeURIComponent(resourceId)}/addresses`,
      { headers: fabricBasicHeaders(basic) },
    );
    if (!result.ok) {
      console.error(
        JSON.stringify({
          message: "signalwire fabric addresses lookup failed",
          status: result.status,
          resourceId,
        }),
      );
      return null;
    }
    const data = Array.isArray(result.body.data)
      ? (result.body.data as Array<{ canonical_uri?: string | null; name?: string | null }>)
      : [];
    return pickFabricAddress(data);
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "signalwire fabric addresses lookup failed",
        error: error instanceof Error ? error.message : "network",
        resourceId,
      }),
    );
    return null;
  }
}

async function restCreateCall(
  restUrl: string | null,
  basic: string | null,
  fields: Record<string, string>,
  label: string,
  missingCredentials: string,
): Promise<CreateCallResult> {
  if (!restUrl || !basic) {
    console.error(JSON.stringify({ message: `${label} call create missing credentials` }));
    return { ok: false, error: missingCredentials, code: null, status: 503 };
  }
  let response: Response;
  try {
    response = await fetch(`${restUrl}/Calls.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields),
    });
  } catch {
    return { ok: false, error: `Could not reach ${label}.`, code: null, status: 502 };
  }
  let payload: ProviderErrorBody = {};
  try {
    payload = (await response.json()) as ProviderErrorBody;
  } catch {
    payload = {};
  }
  if (!response.ok || !payload.sid) {
    const failure = providerFailure(response.status, payload, `Could not place the ${label} call.`);
    console.error(
      JSON.stringify({
        message: `${label} call create failed`,
        status: response.status,
        body: failure.error,
      }),
    );
    return { ok: false, ...failure };
  }
  return { ok: true, sid: payload.sid };
}

function nextIncomingNumbersUrl(restUrl: string, nextPageUri: string | null | undefined): string | null {
  const uri = (nextPageUri ?? "").trim();
  if (!uri) {
    return null;
  }
  if (uri.startsWith("http://") || uri.startsWith("https://")) {
    return uri;
  }
  try {
    const origin = new URL(restUrl).origin;
    return uri.startsWith("/") ? `${origin}${uri}` : `${origin}/${uri}`;
  } catch {
    return null;
  }
}

function incomingNumberFromRow(row: {
  phone_number?: string | null;
  friendly_name?: string | null;
  sid?: string | null;
}): IncomingNumber | null {
  const e164 = (row.phone_number ?? "").trim();
  if (!isE164(e164)) {
    return null;
  }
  const friendly = (row.friendly_name ?? "").trim();
  const label = friendly && friendly !== e164 ? friendly.slice(0, 80) : null;
  const sid = (row.sid ?? "").trim() || null;
  return { e164, label, sid };
}

async function restListIncomingNumbers(
  restUrl: string | null,
  basic: string | null,
  label: string,
  missingCredentials: string,
): Promise<ListNumbersResult> {
  if (!restUrl || !basic) {
    return { ok: false, error: missingCredentials, code: null, status: 503 };
  }
  const found = new Map<string, IncomingNumber>();
  let url: string | null = `${restUrl}/IncomingPhoneNumbers.json?PageSize=50`;
  for (let page = 0; page < 5 && url; page += 1) {
    let response: Response;
    try {
      response = await fetch(url, { headers: { Authorization: `Basic ${basic}` } });
    } catch {
      return { ok: false, error: `Could not reach ${label} to list phone numbers.`, code: null, status: 502 };
    }
    let payload: ProviderErrorBody & {
      incoming_phone_numbers?: Array<{ phone_number?: string; friendly_name?: string; sid?: string }>;
      next_page_uri?: string | null;
    } = {};
    try {
      payload = (await response.json()) as typeof payload;
    } catch {
      payload = {};
    }
    if (!response.ok) {
      const failure = providerFailure(response.status, payload, `${label} could not list phone numbers.`);
      return { ok: false, ...failure };
    }
    for (const row of payload.incoming_phone_numbers ?? []) {
      const parsed = incomingNumberFromRow(row);
      if (parsed) {
        found.set(parsed.e164, parsed);
      }
    }
    url = nextIncomingNumbersUrl(restUrl, payload.next_page_uri);
  }
  return { ok: true, numbers: [...found.values()] };
}

async function restUpdateCall(
  restUrl: string | null,
  basic: string | null,
  callSid: string,
  fields: Record<string, string>,
  label: string,
): Promise<boolean> {
  if (!restUrl || !basic) {
    console.error(JSON.stringify({ message: `${label} call update missing credentials`, callSid }));
    return false;
  }
  const response = await fetch(`${restUrl}/Calls/${encodeURIComponent(callSid)}.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(fields),
  });
  if (!response.ok) {
    const text = await response.text();
    console.error(
      JSON.stringify({
        message: `${label} call update failed`,
        status: response.status,
        callSid,
        body: text.slice(0, 500),
      }),
    );
    return false;
  }
  return true;
}

async function hangupViaRest(
  update: (sid: string, fields: Record<string, string>) => Promise<boolean>,
  callSid: string,
): Promise<boolean> {
  if (await update(callSid, { Status: "completed" })) {
    return true;
  }
  return update(callSid, { Status: "canceled" });
}

async function sendCompatibilitySms(
  restUrl: string | null,
  basic: string | null,
  from: string,
  to: string,
  body: string,
  statusCallbackUrl: string,
  label: string,
  missingCredentials: string,
): Promise<SmsSendResult> {
  if (!restUrl || !basic) {
    return { ok: false, error: missingCredentials, code: null, status: 503 };
  }
  if (!from) {
    return { ok: false, error: "No From number is configured.", code: null, status: 400 };
  }
  const form = new URLSearchParams({ To: to, From: from, Body: body });
  if (statusCallbackUrl) {
    form.set("StatusCallback", statusCallbackUrl);
  }
  let response: Response;
  try {
    response = await fetch(`${restUrl}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form,
    });
  } catch {
    return { ok: false, error: `Could not reach ${label}.`, code: null, status: 502 };
  }
  let payload: ProviderErrorBody = {};
  try {
    payload = (await response.json()) as ProviderErrorBody;
  } catch {
    payload = {};
  }
  if (!response.ok || !payload.sid) {
    const failure = providerFailure(response.status, payload, `${label} SMS failed.`);
    return { ok: false, ...failure };
  }
  return {
    ok: true,
    sid: payload.sid,
    status: normalizeDeliveryStatus(typeof payload.status === "string" ? payload.status : undefined) ?? "queued",
  };
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function recordingFetchFailed(
  label: string,
  extra: { url: string; status?: number; error?: string },
): null {
  console.error(
    JSON.stringify({
      message: `${label} recording fetch failed`,
      url: extra.url.slice(0, 200),
      ...(extra.status != null ? { status: extra.status } : {}),
      ...(extra.error ? { error: extra.error.slice(0, 300) } : {}),
    }),
  );
  return null;
}

/**
 * Twilio/SignalWire recording media URLs 307/302 to a CDN or S3. `redirect: "error"`
 * throws on that hop (production 502). Do not forward Basic auth to the Location —
 * S3 rejects it. The webhook RecordingUrl is already host-allowlisted.
 */
async function fetchRecordingMedia(
  recordingUrl: string,
  basic: string | null,
  label: string,
  allowed: boolean,
): Promise<Response | null> {
  if (!basic || !allowed) {
    if (!allowed) {
      console.error(
        JSON.stringify({
          message: `${label} recording host not allowlisted`,
          url: recordingUrl.slice(0, 200),
        }),
      );
    }
    return null;
  }
  const mediaUrl = recordingUrl.endsWith(".mp3") ? recordingUrl : `${recordingUrl}.mp3`;
  let media: Response;
  try {
    const first = await fetch(mediaUrl, {
      headers: { Authorization: `Basic ${basic}` },
      redirect: "manual",
    });
    if (isRedirectStatus(first.status)) {
      const location = first.headers.get("Location");
      if (!location) {
        return recordingFetchFailed(label, { url: mediaUrl, status: first.status });
      }
      let next: URL;
      try {
        next = new URL(location, mediaUrl);
      } catch {
        return recordingFetchFailed(label, { url: mediaUrl, status: first.status, error: "invalid Location" });
      }
      if (next.protocol !== "https:") {
        return recordingFetchFailed(label, { url: next.toString(), status: first.status, error: "insecure redirect" });
      }
      media = await fetch(next.toString(), { redirect: "follow" });
    } else {
      media = first;
    }
  } catch (error) {
    return recordingFetchFailed(label, {
      url: mediaUrl,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (!media.ok) {
    return recordingFetchFailed(label, { url: mediaUrl, status: media.status });
  }
  return media;
}

function websocketSignatureUrls(requestUrl: string): string[] {
  const wss = requestUrl.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
  const https = requestUrl.replace(/^ws:/, "http:").replace(/^wss:/, "https:");
  return [...new Set([wss, https, requestUrl])];
}

export function twilioProvider(env: Env): TelephonyProvider {
  const accountSid = env.TWILIO_ACCOUNT_SID?.trim() ?? "";
  const authToken = env.TWILIO_AUTH_TOKEN?.trim() ?? "";
  const restUrl = accountSid ? `https://api.twilio.com/2010-04-01/Accounts/${accountSid}` : null;
  const basic = accountSid && authToken ? btoa(`${accountSid}:${authToken}`) : null;

  const updateCall = (callSid: string, fields: Record<string, string>) =>
    restUpdateCall(restUrl, basic, callSid, fields, "twilio");

  return {
    id: "twilio",
    webhookPrefix: "/twilio",
    publicOrigin(request) {
      return configuredOrigin(env, "/twilio", request);
    },
    hasWebhookSecrets() {
      return Boolean(authToken);
    },
    verifyWebhook(request, params) {
      const signature = request.headers.get("X-Twilio-Signature") ?? "";
      if (!signature || !authToken) {
        return false;
      }
      try {
        return twilio.validateRequest(authToken, signature, request.url, params);
      } catch (error) {
        console.error(
          JSON.stringify({
            message: "twilio signature validation threw",
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        return false;
      }
    },
    verifyWebSocket(request) {
      const signature = request.headers.get("X-Twilio-Signature") ?? "";
      if (!signature || !authToken) {
        return false;
      }
      for (const url of websocketSignatureUrls(request.url)) {
        try {
          if (twilio.validateRequest(authToken, signature, url, {})) {
            return true;
          }
        } catch (error) {
          console.error(
            JSON.stringify({
              message: "conversation relay signature check threw",
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        }
      }
      return false;
    },
    restUrl(path) {
      return restUrl ? `${restUrl}${path.startsWith("/") ? path : `/${path}`}` : null;
    },
    basicAuth() {
      return basic;
    },
    async issueVoiceToken(identity) {
      const apiKey = env.TWILIO_API_KEY?.trim() ?? "";
      const apiSecret = env.TWILIO_API_SECRET?.trim() ?? "";
      const twimlAppSid = env.TWILIO_TWIML_APP_SID?.trim() ?? "";
      const missing: string[] = [];
      if (!accountSid) missing.push("Account SID");
      if (!apiKey) missing.push("API key SID");
      if (!apiSecret) missing.push("API secret");
      if (!twimlAppSid) missing.push("TwiML App SID");
      if (missing.length > 0) {
        return {
          error: missingFieldsError("Twilio voice", missing, "Save them in Admin Config, Provider."),
          status: 503,
        };
      }
      const AccessToken = twilio.jwt.AccessToken;
      const pushCredentialSid = env.TWILIO_PUSH_CREDENTIAL_SID?.trim();
      const voiceGrant = new AccessToken.VoiceGrant({
        outgoingApplicationSid: twimlAppSid,
        incomingAllow: true,
        ...(pushCredentialSid ? { pushCredentialSid } : {}),
      });
      const token = new AccessToken(accountSid, apiKey, apiSecret, {
        identity,
        ttl: TOKEN_TTL_SEC,
      });
      token.addGrant(voiceGrant);
      return { token: token.toJwt(), ttlSec: TOKEN_TTL_SEC, provider: "twilio" };
    },
    dialDeviceTwiml(origin, identity, parentCallSid) {
      return dialClientTwimlXml(origin, identity, parentCallSid, "/twilio");
    },
    botTwiml(origin, callSid, greeting) {
      return conversationRelayTwimlXml(origin, callSid, greeting);
    },
    createCall(fields) {
      const missing: string[] = [];
      if (!accountSid) missing.push("Account SID");
      if (!authToken) missing.push("Auth token");
      return restCreateCall(
        restUrl,
        basic,
        fields,
        "Twilio",
        missingFieldsError("Twilio", missing, "Save them in Admin Config, Provider."),
      );
    },
    updateCall,
    hangupCall(callSid) {
      return hangupViaRest(updateCall, callSid);
    },
    sendSms(to, body, from, statusCallbackUrl) {
      const missing: string[] = [];
      if (!accountSid) missing.push("Account SID");
      if (!authToken) missing.push("Auth token");
      return sendCompatibilitySms(
        restUrl,
        basic,
        from,
        to,
        body,
        statusCallbackUrl,
        "Twilio",
        missingFieldsError("Twilio SMS", missing, "Save them in Admin Config, Provider."),
      );
    },
    listIncomingNumbers() {
      const missing: string[] = [];
      if (!accountSid) missing.push("Account SID");
      if (!authToken) missing.push("Auth token");
      return restListIncomingNumbers(
        restUrl,
        basic,
        "Twilio",
        missingFieldsError("Twilio", missing, "Save credentials first, then load numbers."),
      );
    },
    fetchRecording(recordingUrl) {
      return fetchRecordingMedia(
        recordingUrl,
        basic,
        "twilio",
        recordingUrlAllowed("twilio", recordingUrl),
      );
    },
  };
}

export function signalwireProvider(env: Env): TelephonyProvider {
  const space = env.SIGNALWIRE_SPACE?.trim() ?? "";
  const projectId = env.SIGNALWIRE_PROJECT_ID?.trim() ?? "";
  const apiToken = env.SIGNALWIRE_API_TOKEN?.trim() ?? "";
  const signingKey = env.SIGNALWIRE_SIGNING_KEY?.trim() ?? "";
  const restUrl =
    space && projectId ? `https://${space}.signalwire.com/api/laml/2010-04-01/Accounts/${projectId}` : null;
  const basic = projectId && apiToken ? btoa(`${projectId}:${apiToken}`) : null;
  const prefix: WebhookPrefix = "/signalwire";

  const updateCall = (callSid: string, fields: Record<string, string>) =>
    restUpdateCall(restUrl, basic, callSid, fields, "signalwire");

  function checkSignature(signature: string, url: string, params: Record<string, string>): boolean {
    return validateHmacSignature(signingKey, signature, url, params);
  }

  return {
    id: "signalwire",
    webhookPrefix: prefix,
    publicOrigin(request) {
      return configuredOrigin(env, prefix, request);
    },
    hasWebhookSecrets() {
      return Boolean(signingKey);
    },
    verifyWebhook(request, params) {
      const signature =
        request.headers.get("X-SignalWire-Signature") ?? request.headers.get("X-Twilio-Signature") ?? "";
      return checkSignature(signature, request.url, params);
    },
    verifyWebSocket(request) {
      const signature =
        request.headers.get("X-SignalWire-Signature") ?? request.headers.get("X-Twilio-Signature") ?? "";
      if (!signature || !signingKey) {
        return false;
      }
      for (const url of websocketSignatureUrls(request.url)) {
        if (checkSignature(signature, url, {})) {
          return true;
        }
      }
      return false;
    },
    restUrl(path) {
      return restUrl ? `${restUrl}${path.startsWith("/") ? path : `/${path}`}` : null;
    },
    basicAuth() {
      return basic;
    },
    async issueVoiceToken(identity) {
      const missing: string[] = [];
      if (!space) missing.push("Space");
      if (!projectId) missing.push("Project ID");
      if (!apiToken) missing.push("API token");
      if (missing.length > 0) {
        return {
          error: missingFieldsError("SignalWire voice", missing, "Save them in Admin Config, Provider."),
          status: 503,
        };
      }
      let response: Response;
      try {
        response = await fetch(`https://${space}.signalwire.com/api/fabric/subscribers/tokens`, {
          method: "POST",
          headers: {
            Authorization: `Basic ${basic}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            reference: fabricSubscriberReference(identity),
            expire_at: Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC,
          }),
        });
      } catch {
        return { error: "Could not reach SignalWire", status: 502 };
      }
      let payload: { token?: string; subscriber_id?: string; error?: string; message?: string } = {};
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        payload = {};
      }
      if (!response.ok || !payload.token) {
        const failure = providerFailure(
          response.status,
          payload,
          "SignalWire could not issue a voice token.",
        );
        return {
          error: failure.error,
          status: response.ok ? 503 : failure.status,
        };
      }
      const reference = fabricSubscriberReference(identity);
      const resourceId = basic ? await resolveSubscriberResourceId(space, basic, reference, identity) : null;
      const fabricAddress = resourceId ? await fetchSubscriberAddress(space, basic, resourceId) : null;
      if (!fabricAddress) {
        console.error(
          JSON.stringify({
            message: "signalwire fabric address missing after SAT mint",
            identity,
            resourceId,
          }),
        );
      }
      return {
        token: payload.token,
        ttlSec: TOKEN_TTL_SEC,
        provider: "signalwire",
        fabricAddress,
      };
    },
    dialDeviceTwiml(origin, identity, parentCallSid, holdMusicUrl) {
      void identity;
      return dialConferenceTwimlXml(
        origin,
        conferenceRoomName(parentCallSid),
        prefix,
        holdMusicUrl,
        ANSWER_DIAL_TIMEOUT_SEC,
        false,
      );
    },
    botTwiml() {
      return null;
    },
    createCall(fields) {
      const missing: string[] = [];
      if (!space) missing.push("Space");
      if (!projectId) missing.push("Project ID");
      if (!apiToken) missing.push("API token");
      return restCreateCall(
        restUrl,
        basic,
        fields,
        "SignalWire",
        missingFieldsError("SignalWire", missing, "Save them in Admin Config, Provider."),
      );
    },
    updateCall,
    hangupCall(callSid) {
      return hangupViaRest(updateCall, callSid);
    },
    sendSms(to, body, from, statusCallbackUrl) {
      const missing: string[] = [];
      if (!space) missing.push("Space");
      if (!projectId) missing.push("Project ID");
      if (!apiToken) missing.push("API token");
      return sendCompatibilitySms(
        restUrl,
        basic,
        from,
        to,
        body,
        statusCallbackUrl,
        "SignalWire",
        missingFieldsError("SignalWire SMS", missing, "Save them in Admin Config, Provider."),
      );
    },
    listIncomingNumbers() {
      const missing: string[] = [];
      if (!space) missing.push("Space");
      if (!projectId) missing.push("Project ID");
      if (!apiToken) missing.push("API token");
      return restListIncomingNumbers(
        restUrl,
        basic,
        "SignalWire",
        missingFieldsError("SignalWire", missing, "Save credentials first, then load numbers."),
      );
    },
    fetchRecording(recordingUrl) {
      return fetchRecordingMedia(
        recordingUrl,
        basic,
        "signalwire",
        recordingUrlAllowed("signalwire", recordingUrl, space),
      );
    },
  };
}
