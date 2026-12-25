# OpenLine

OpenLine is a self-hosted household phone: Twilio **or** SignalWire (one provider at a time), several numbers on that provider, shared SMS and call history, a web PWA, and optional Android. Household members pick which line to call or SMS from. Multiple people and devices share one inbox per other party — receive and place calls, send SMS, and (Twilio only) optionally let an AI assistant handle a call. It is generally runnable on Cloudflare Workers Free (D1 + R2; no Durable Objects). Cloudflare Access is login (passkeys on the web; Android types only the Worker URL, then Access passkey, then a Worker-issued app token). The Worker coordinates the carrier; human call audio stays on the device.

Worker setup, secrets, Access, and Twilio webhooks: [OpenLine.Worker/README.md](OpenLine.Worker/README.md). Android: [OpenLine.Android/README.md](OpenLine.Android/README.md). PSTN inbound test call (Twilio DID→DID): [OpenLine.TwilioTestCall/README.md](OpenLine.TwilioTestCall/README.md). SignalWire DID→Twilio household DID, or inbound listen on the SignalWire DID: [OpenLine.SignalWireTestCall/README.md](OpenLine.SignalWireTestCall/README.md).

## Layout

| Path | Role |
| --- | --- |
| `OpenLine.Worker` | Cloudflare Worker. Twilio or SignalWire webhooks, D1, R2 voicemail, Web Push, Voice access tokens. |
| `OpenLine.WebClient` | Blazor WebAssembly PWA (Calls, Messages, Voicemail, Settings). |
| `OpenLine.Android` | Optional native phone for the same Worker API. |
| `OpenLine.TwilioTestCall` | Optional .NET console: PSTN test call into a household DID (play MP3, save recording). |
| `OpenLine.SignalWireTestCall` | Optional .NET console: PSTN test call from a SignalWire DID into a Twilio household DID, or inbound listen/record on the SignalWire DID (play MP3, save recording). |

During a connected call, the web and Android clients have a **Keypad** button that sends DTMF tones for phone menus. It goes straight through the Voice SDK, so the Worker is not involved. On the web you can also type the digits, `*`, and `#`.

## Prerequisites

- Node.js 20+
- .NET SDK 10
- A Cloudflare account (Workers Free: D1 and R2) and a Twilio **or** SignalWire number, for anything beyond typecheck and publish

## Run locally

Worker (API at `http://localhost:8787`, simulated Access user `dev@localhost`):

```bash
cd OpenLine.Worker
npm install
cp .dev.vars.example .dev.vars   # set OPERATOR_SECRET_KEY; see the Worker README
npx wrangler d1 migrations apply openline --local
npx wrangler dev
```

Blazor client (http://localhost:5298). In Development it calls the local Worker (`wwwroot/appsettings.Development.json`):

```bash
dotnet run --project OpenLine.WebClient --launch-profile http
```

Carriers cannot reach localhost unless you tunnel. Use a deployed Worker for real calls and SMS.

## Deploy your own

This repo is a self-host template, not a hosted product. The full procedure for a new Cloudflare account is **Fresh deploy** in the [Worker README](OpenLine.Worker/README.md#8-fresh-deploy). In short:

1. Create D1 (`npx wrangler d1 create openline`), paste its id into `wrangler.jsonc`, and apply the schema (`npx wrangler d1 migrations apply openline --remote`; one migration, `0001_initial.sql`, on an empty database).
2. Create the Access login application and the webhook Bypass application. Put the login app's AUD in `wrangler.jsonc` `POLICY_AUD` and your team in `TEAM_DOMAIN`. Those are the only committed vars.
3. Deploy the Worker, set its one required secret (`openssl rand -base64 32 | npx wrangler secret put OPERATOR_SECRET_KEY`), and publish the Blazor `wwwroot` to a Cloudflare Pages project on the same hostname.
4. Sign in first: the first web login becomes household owner (`users.role`; Access has no Owner claim). Then fill **Settings → Admin Config** (provider credentials, then load numbers from the carrier; VAPID; Gemini; public origin). That config lives in D1, secrets encrypted with `OPERATOR_SECRET_KEY`. Android has no operator UI.
5. Put carrier voice and SMS webhooks on `https://your-worker.workers.dev/twilio/...` or `/signalwire/...` until Access bypass for that prefix is proven on your custom domain, then switch them to `https://your-domain.example/...`. Do not mix Twilio and SignalWire numbers in one household.

Deploy steps, secrets, and webhook paths are in the [Worker README](OpenLine.Worker/README.md).

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs `npm run typecheck` and `npm test` in `OpenLine.Worker`, `dotnet publish` of `OpenLine.WebClient`, and `dotnet build` of the Twilio and SignalWire test-call consoles on pull requests and pushes to `main`.
