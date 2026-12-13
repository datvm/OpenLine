import twilio from "twilio";
import { completeBotCall } from "./bot-call";
import {
  getCallByTwilioSid,
  getUser,
  insertAgentTurn,
  listAgentTurns,
  updateAgentTurnBody,
  type AgentTurnRow,
} from "./db";
import { xmlEscape } from "./twilio";
import {
  createVoiceAgent,
  resolveAgentScript,
  systemPromptForCall,
  type AgentChatTurn,
  type VoiceAgentProvider,
} from "./voice-agent";

const RELAY_VOICE = "en-US-Chirp3-HD-Aoede";

export function websocketUrlFor(origin: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base.replace(/^http:/, "ws:").replace(/^https:/, "wss:")}/twilio/voice/relay`;
}

/** Parent Call TwiML. Twilio speaks and listens; the Worker only sees text. */
export function conversationRelayTwimlXml(origin: string, callSid: string, greeting: string): string {
  const url = websocketUrlFor(origin);
  const action = `${origin.replace(/\/+$/, "")}/twilio/voice/relay-action`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Response><Connect action="${xmlEscape(action)}">` +
    `<ConversationRelay url="${xmlEscape(url)}" language="en-US" ttsProvider="Google" voice="${RELAY_VOICE}" ` +
    `transcriptionProvider="Google" interruptible="any" dtmfDetection="true" welcomeGreeting="${xmlEscape(greeting)}" ` +
    `applicationReconnect="true">` +
    `<Parameter name="callSid" value="${xmlEscape(callSid)}"/>` +
    `</ConversationRelay></Connect></Response>`
  );
}

function signatureCandidates(requestUrl: string): string[] {
  const wss = requestUrl.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
  const https = requestUrl.replace(/^ws:/, "http:").replace(/^wss:/, "https:");
  return [...new Set([wss, https, requestUrl])];
}

export function verifyTwilioWebSocket(request: Request, env: Env): boolean {
  const signature = request.headers.get("X-Twilio-Signature") ?? "";
  const authToken = env.TWILIO_AUTH_TOKEN;
  if (!signature || !authToken) {
    return false;
  }
  for (const url of signatureCandidates(request.url)) {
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
}

type InboundMessage = {
  type?: string;
  callSid?: string;
  voicePrompt?: string;
  last?: boolean;
  digit?: string;
  utteranceUntilInterrupt?: string;
  customParameters?: { callSid?: string };
  description?: string;
  connectionType?: string;
};

function rowsToHistory(rows: AgentTurnRow[]): AgentChatTurn[] {
  return rows.map((row) => ({
    role: row.role === "agent" ? "model" : "user",
    text: row.body,
  }));
}

class RelaySession {
  private chain: Promise<void> = Promise.resolve();
  private callSid = "";
  private callId = "";
  private systemPrompt = "";
  private history: AgentChatTurn[] = [];
  private lastAgentTurnId: string | null = null;
  private provider: VoiceAgentProvider;
  private closed = false;

  constructor(
    private readonly env: Env,
    private readonly server: WebSocket,
  ) {
    this.provider = createVoiceAgent(env);
  }

  enqueue(task: () => Promise<void>): void {
    this.chain = this.chain.then(task, task);
  }

  done(): Promise<void> {
    return this.chain;
  }

  async onMessage(raw: string): Promise<void> {
    let message: InboundMessage;
    try {
      message = JSON.parse(raw) as InboundMessage;
    } catch {
      return;
    }

    if (message.type === "setup") {
      await this.onSetup(message);
      return;
    }
    if (!this.callSid || this.closed) {
      return;
    }
    if (message.type === "prompt") {
      if (message.last === false) {
        return;
      }
      const said = (message.voicePrompt ?? "").trim();
      if (!said) {
        return;
      }
      await this.replyToCaller(said);
      return;
    }
    if (message.type === "dtmf") {
      const digit = (message.digit ?? "").trim();
      if (!/^[0-9*#]$/.test(digit)) {
        return;
      }
      await this.replyToCaller(`The caller pressed ${digit}.`);
      return;
    }
    if (message.type === "interrupt") {
      await this.onInterrupt(message.utteranceUntilInterrupt ?? "");
      return;
    }
    if (message.type === "error") {
      console.error(
        JSON.stringify({
          message: "conversation relay error",
          callSid: this.callSid,
          description: message.description ?? "",
        }),
      );
    }
  }

  private sendText(token: string): void {
    if (this.closed || this.server.readyState !== WebSocket.OPEN) {
      return;
    }
    this.server.send(JSON.stringify({ type: "text", token, last: true, interruptible: true }));
  }

  private async onSetup(message: InboundMessage): Promise<void> {
    const callSid = message.customParameters?.callSid || message.callSid || "";
    if (!callSid) {
      this.closeQuietly();
      return;
    }
    const call = await getCallByTwilioSid(this.env.DB, callSid);
    if (!call || call.status !== "bot") {
      this.closeQuietly();
      return;
    }

    this.callSid = call.twilio_call_sid;
    this.callId = call.id;
    const user = call.answered_by_email ? await getUser(this.env.DB, call.answered_by_email) : null;
    const script = resolveAgentScript(user?.name ?? null, user?.agent_prompt ?? null);
    this.systemPrompt = systemPromptForCall(script, call.from_e164);
    const prior = await listAgentTurns(this.env.DB, call.id);
    this.history = rowsToHistory(prior);
    const lastAgent = [...prior].reverse().find((turn) => turn.role === "agent");
    this.lastAgentTurnId = lastAgent?.id ?? null;

    if (message.connectionType === "reconnect") {
      return;
    }
    if (!prior.some((turn) => turn.role === "agent")) {
      const id = await insertAgentTurn(this.env.DB, {
        id: crypto.randomUUID(),
        call_id: call.id,
        role: "agent",
        body: script.greeting,
        created_at: new Date().toISOString(),
      });
      this.lastAgentTurnId = id;
      this.history.push({ role: "model", text: script.greeting });
    }
  }

  private async replyToCaller(said: string): Promise<void> {
    await insertAgentTurn(this.env.DB, {
      id: crypto.randomUUID(),
      call_id: this.callId,
      role: "caller",
      body: said,
      created_at: new Date().toISOString(),
    });
    const reply = await this.provider.complete({
      systemPrompt: this.systemPrompt,
      history: this.history,
      userText: said,
    });
    this.history.push({ role: "user", text: said }, { role: "model", text: reply });
    const stillBot = await getCallByTwilioSid(this.env.DB, this.callSid);
    if (stillBot?.status !== "bot") {
      this.closed = true;
      return;
    }
    const id = await insertAgentTurn(this.env.DB, {
      id: crypto.randomUUID(),
      call_id: this.callId,
      role: "agent",
      body: reply,
      created_at: new Date().toISOString(),
    });
    this.lastAgentTurnId = id;
    this.sendText(reply);
  }

  private async onInterrupt(utterance: string): Promise<void> {
    const partial = utterance.trim();
    if (!partial || !this.lastAgentTurnId) {
      return;
    }
    const last = this.history[this.history.length - 1];
    if (last?.role === "model") {
      last.text = partial;
    }
    await updateAgentTurnBody(this.env.DB, this.lastAgentTurnId, partial);
  }

  private closeQuietly(): void {
    this.closed = true;
    try {
      this.server.close(1000, "call is not on the assistant");
    } catch {
      // already closed
    }
  }
}

export async function handleConversationRelaySocket(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected WebSocket", { status: 426 });
  }
  if (!verifyTwilioWebSocket(request, env)) {
    console.error(JSON.stringify({ message: "invalid twilio signature", path: "/twilio/voice/relay" }));
    return new Response("Forbidden", { status: 403 });
  }

  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();
  const session = new RelaySession(env, server);

  server.addEventListener("message", (event) => {
    const raw = typeof event.data === "string" ? event.data : "";
    session.enqueue(() => session.onMessage(raw));
    ctx.waitUntil(session.done());
  });
  server.addEventListener("close", () => {
    // Twilio status / relay-action owns the D1 transition. Do not complete here.
  });

  return new Response(null, { status: 101, webSocket: client });
}

export async function handleRelayAction(
  env: Env,
  ctx: ExecutionContext,
  params: Record<string, string>,
): Promise<Response> {
  const callSid = params.CallSid;
  if (callSid) {
    const call = await getCallByTwilioSid(env.DB, callSid);
    if (call?.status === "bot") {
      ctx.waitUntil(completeBotCall(env, callSid));
    }
  }
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response></Response>`, {
    status: 200,
    headers: { "Content-Type": "text/xml; charset=utf-8" },
  });
}
