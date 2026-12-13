import twilio from "twilio";
import { getClientByIdentity, touchClient, nowIso } from "./db";

const TOKEN_TTL_SEC = 3600;

export async function issueVoiceToken(
  env: Env,
  userEmail: string,
  identity: string,
): Promise<{ token: string; identity: string; ttlSec: number } | Response> {
  const trimmed = identity.trim();
  if (!trimmed) {
    return Response.json({ error: "identity is required" }, { status: 400 });
  }

  const client = await getClientByIdentity(env.DB, trimmed);
  if (!client || client.revoked_at) {
    return Response.json({ error: "Unknown or revoked client" }, { status: 403 });
  }
  if (client.user_email !== userEmail) {
    return Response.json({ error: "Client is not owned by the current user" }, { status: 403 });
  }

  const accountSid = env.TWILIO_ACCOUNT_SID;
  const apiKey = env.TWILIO_API_KEY;
  const apiSecret = env.TWILIO_API_SECRET;
  const twimlAppSid = env.TWILIO_TWIML_APP_SID;
  if (!accountSid || !apiKey || !apiSecret || !twimlAppSid) {
    return Response.json({ error: "Voice token is not configured" }, { status: 503 });
  }

  const AccessToken = twilio.jwt.AccessToken;
  // Android Voice SDK only receives CallInvites over FCM when the grant names a
  // Twilio Push Credential (CR…). The browser SDK ignores this field.
  const pushCredentialSid = env.TWILIO_PUSH_CREDENTIAL_SID?.trim();
  const voiceGrant = new AccessToken.VoiceGrant({
    outgoingApplicationSid: twimlAppSid,
    incomingAllow: true,
    ...(pushCredentialSid ? { pushCredentialSid } : {}),
  });
  const token = new AccessToken(accountSid, apiKey, apiSecret, {
    identity: client.identity,
    ttl: TOKEN_TTL_SEC,
  });
  token.addGrant(voiceGrant);

  await touchClient(env.DB, client.identity, nowIso());

  return {
    token: token.toJwt(),
    identity: client.identity,
    ttlSec: TOKEN_TTL_SEC,
  };
}
