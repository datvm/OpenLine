import { xmlEscape } from "./xml";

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
