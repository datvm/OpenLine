import { getCallByTwilioSid, listAgentTurns, nowIso, transitionCall, type AgentTurnRow } from "./db";
import { notifyAll } from "./push";

function summarize(fromE164: string | null, turns: AgentTurnRow[]): string {
  const said = turns
    .filter((turn) => turn.role === "caller")
    .map((turn) => turn.body.trim())
    .filter(Boolean)
    .slice(-3)
    .join(" ");
  const who = fromE164?.trim() || "a caller";
  if (!said) {
    return `Assistant finished a call from ${who}.`;
  }
  const clipped = said.length > 180 ? `${said.slice(0, 177)}...` : said;
  return `Assistant finished a call from ${who}: ${clipped}`;
}

/** First writer moves bot → completed and tells the household what was said. */
export async function completeBotCall(env: Env, twilioCallSid: string): Promise<void> {
  const call = await getCallByTwilioSid(env.DB, twilioCallSid);
  if (!call || call.status !== "bot") {
    return;
  }
  const now = nowIso();
  const won = await transitionCall(env.DB, twilioCallSid, ["bot"], "completed", {
    updatedAt: now,
    endedAt: now,
  });
  if (!won) {
    return;
  }

  const turns = await listAgentTurns(env.DB, call.id);
  await notifyAll(env, {
    type: "agent_message",
    title: "OpenLine assistant",
    body: summarize(call.from_e164, turns),
    url: "/calls",
    twilioCallSid,
    fromE164: call.from_e164,
  });
}
