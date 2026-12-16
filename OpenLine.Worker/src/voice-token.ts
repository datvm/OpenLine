import { getClientByIdentity, setClientFabricAddress, touchClient, nowIso } from "./db";
import { androidFirebaseClient, type AndroidFirebaseClient } from "./firebase-android";
import { fromEnv, isFabricAddress, type ProviderId } from "./telephony";

export async function issueVoiceToken(
  env: Env,
  userEmail: string,
  identity: string,
): Promise<
  | { token: string; identity: string; ttlSec: number; provider: ProviderId; firebase: AndroidFirebaseClient | null }
  | Response
> {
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

  const issued = await fromEnv(env).issueVoiceToken(client.identity);
  if ("error" in issued) {
    return Response.json({ error: issued.error }, { status: issued.status });
  }

  await touchClient(env.DB, client.identity, nowIso());
  if (issued.fabricAddress && isFabricAddress(issued.fabricAddress)) {
    await setClientFabricAddress(env.DB, client.identity, issued.fabricAddress);
  }

  return {
    token: issued.token,
    identity: client.identity,
    ttlSec: issued.ttlSec,
    provider: issued.provider,
    firebase: androidFirebaseClient(env),
  };
}
