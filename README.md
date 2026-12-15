# OpenLine

OpenLine is a self-hosted household phone: Twilio **or** SignalWire (one provider at a time), several numbers on that provider, shared SMS and call history, a web PWA, and optional Android. Household members pick which line to call or SMS from. Multiple people and devices share one inbox per other party — receive and place calls, send SMS, and (Twilio only) optionally let an AI assistant handle a call. It is generally runnable on Cloudflare Workers Free (D1 + R2; no Durable Objects). Cloudflare Access is login (passkeys on the web; Android types only the Worker URL, then Access passkey, then a Worker-issued app token). The Worker coordinates the carrier; human call audio stays on the device.

Worker setup, secrets, Access, and Twilio webhooks: [OpenLine.Worker/README.md](OpenLine.Worker/README.md). Android: [OpenLine.Android/README.md](OpenLine.Android/README.md).

## Layout

| Path | Role |
| --- | --- |
| `OpenLine.Worker` | Cloudflare Worker. Twilio or SignalWire webhooks, D1, R2 voicemail, Web Push, Voice access tokens. |
| `OpenLine.WebClient` | Blazor WebAssembly PWA (Calls, Messages, Voicemail, Settings). |
| `OpenLine.Android` | Optional native phone for the same Worker API. |

## Prerequisites

- Node.js 20+
- .NET SDK 10
- A Cloudflare account (Workers Free: D1 and R2) and a Twilio **or** SignalWire number, for anything beyond typecheck and publish

## Run locally

Worker (API at `http://localhost:8787`, simulated Access user `dev@localhost`):

```bash
cd OpenLine.Worker
npm install
cp .dev.vars.example .dev.vars   # fill in secrets; see the Worker README
npx wrangler d1 migrations apply openline --local
npx wrangler dev
```

Blazor client (http://localhost:5298). In Development it calls the local Worker (`wwwroot/appsettings.Development.json`):

```bash
dotnet run --project OpenLine.WebClient --launch-profile http
```

Carriers cannot reach localhost unless you tunnel. Use a deployed Worker for real calls and SMS.

## Deploy your own

This repo is a self-host template, not a hosted product. After you create D1, R2, Access, and carrier credentials (Worker README):

1. Set `TEAM_DOMAIN` and `POLICY_AUD` in `wrangler.jsonc` to your Access team domain and the **login** application audience (not the webhook bypass app). Those stay wrangler secrets/vars — they verify Access. Access passkey/OTP has no Owner claim; the first web login becomes household owner (`users.role`).
2. Add Worker routes for `/api/*`, `/twilio/*`, and `/signalwire/*` on the hostname you want (custom domain and/or `*.workers.dev`). Keep the provider as Twilio until you cut over.
3. Deploy the Worker, then publish the Blazor `wwwroot` to a Cloudflare Pages project. Point that project at the same hostname so the UI is same-origin with `/api`.
4. Sign in on the web as owner and fill **Settings → Operator settings** (Twilio/SignalWire keys, VAPID, Gemini). That config lives in D1. Wrangler secrets for those names are optional fallbacks. Do not expect this UI on Android.
5. Put carrier voice and SMS webhooks on `https://your-worker.workers.dev/twilio/...` or `/signalwire/...` until Access bypass for that prefix is proven on your custom domain, then switch them to `https://your-domain.example/...`. Do not mix Twilio and SignalWire numbers in one household.

Deploy steps, secrets, and webhook paths are in the [Worker README](OpenLine.Worker/README.md).

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs `npm run typecheck` in `OpenLine.Worker` and `dotnet publish` of `OpenLine.WebClient` on pull requests and pushes to `main`.
