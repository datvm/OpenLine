/**
 * Text brain for the phone assistant.
 *
 * Workers Free cannot hold a Gemini Live audio bridge (that needs a Durable
 * Object or another long-lived media process). Twilio ConversationRelay does
 * speech-to-text and text-to-speech. This module only turns caller text into
 * the next spoken line. Swap `createVoiceAgent` to change providers.
 */

export const AGENT_PROMPT_MAX_LEN = 4000;
const GREETING_MAX_LEN = 280;
const GREETING_LINE = /^[ \t]*greeting:[ \t]*(.+)$/im;
const SPOKEN_MAX_LEN = 400;

export type AgentChatTurn = {
  role: "user" | "model";
  text: string;
};

export type VoiceAgentRequest = {
  systemPrompt: string;
  history: AgentChatTurn[];
  userText: string;
};

export interface VoiceAgentProvider {
  readonly providerId: string;
  complete(input: VoiceAgentRequest): Promise<string>;
}

export function defaultGreeting(name: string | null): string {
  const who = name?.trim() || "They";
  return `Hello, ${who} is busy at the moment. I'm their assistant. You can tell me what you need, and I'll pass the message along.`;
}

export function defaultInstructions(name: string | null): string {
  const who = name?.trim() || "this household";
  return [
    `You are the phone assistant for ${who}.`,
    "Find out who is calling, why, and the best way to reach them.",
    "Do not invent facts that are not in these instructions.",
    "If they want a person, say someone in the household can join this call from their phone.",
  ].join(" ");
}

/** Greeting is spoken by Twilio TTS. The rest is the model system prompt. */
export function resolveAgentScript(
  name: string | null,
  agentPrompt: string | null,
): { greeting: string; instructions: string } {
  const fallbackGreeting = defaultGreeting(name);
  const raw = agentPrompt?.trim() ?? "";
  if (!raw) {
    return { greeting: fallbackGreeting, instructions: defaultInstructions(name) };
  }

  const match = GREETING_LINE.exec(raw);
  let greeting = fallbackGreeting;
  let instructions = raw;
  if (match?.[1]) {
    const custom = match[1].trim();
    if (custom.length > 0 && custom.length <= GREETING_MAX_LEN) {
      greeting = custom;
      instructions = raw.replace(match[0], "").trim();
    }
  }
  if (!instructions) {
    instructions = defaultInstructions(name);
  }
  return { greeting, instructions };
}

export function systemPromptForCall(
  script: { greeting: string; instructions: string },
  fromE164: string | null,
): string {
  const lines = [
    "You are on a live phone call. Reply in plain spoken English, in one or two short sentences.",
    "Do not use markdown, bullets, emoji, or stage directions.",
    "The caller already heard this introduction, so do not repeat it unless they ask:",
    script.greeting,
    "",
    "Follow these household instructions:",
    script.instructions,
  ];
  if (fromE164) {
    lines.push("", `The caller ID is ${fromE164}.`);
  }
  return lines.join("\n");
}

export function spokenText(raw: string): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_#>`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) {
    return "";
  }
  if (cleaned.length <= SPOKEN_MAX_LEN) {
    return cleaned;
  }
  const clipped = cleaned.slice(0, SPOKEN_MAX_LEN);
  const sentence = clipped.lastIndexOf(". ");
  if (sentence > 80) {
    return clipped.slice(0, sentence + 1);
  }
  return clipped.trimEnd();
}

const MISSED_LINE = "Sorry, I missed that. Could you say it once more?";

type GeminiResponse = {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
  }>;
  error?: { message?: string };
};

export class GeminiGenerateContentAgent implements VoiceAgentProvider {
  readonly providerId = "gemini-generate-content";

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {}

  async complete(input: VoiceAgentRequest): Promise<string> {
    const key = this.apiKey.trim();
    if (!key) {
      console.error(JSON.stringify({ message: "gemini skipped: missing GEMINI_API_KEY" }));
      return "I can take a message. Please tell me your name and why you're calling.";
    }

    const contents = [
      ...input.history
        .filter((turn) => turn.text.trim())
        .slice(-16)
        .map((turn) => ({
          role: turn.role,
          parts: [{ text: turn.text }],
        })),
      { role: "user" as const, parts: [{ text: input.userText }] },
    ];

    const body = {
      systemInstruction: { parts: [{ text: input.systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.6,
        maxOutputTokens: 200,
        thinkingConfig: { thinkingBudget: 0 },
      },
    };

    let text = await this.generate(key, body);
    if (text === null) {
      text = await this.generate(key, {
        systemInstruction: body.systemInstruction,
        contents: body.contents,
        generationConfig: { temperature: 0.6, maxOutputTokens: 200 },
      });
    }
    return spokenText(text ?? "") || MISSED_LINE;
  }

  private async generate(key: string, body: unknown): Promise<string | null> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12_000),
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "gemini request failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return "";
    }

    let payload: GeminiResponse;
    try {
      payload = (await response.json()) as GeminiResponse;
    } catch {
      return "";
    }

    if (!response.ok) {
      console.error(
        JSON.stringify({
          message: "gemini generateContent failed",
          status: response.status,
          error: payload.error?.message ?? "",
        }),
      );
      return null;
    }

    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    return parts.map((part) => part.text ?? "").join(" ").trim();
  }
}

export function createVoiceAgent(env: Env): VoiceAgentProvider {
  return new GeminiGenerateContentAgent(env.GEMINI_API_KEY ?? "", "gemini-2.5-flash");
}
