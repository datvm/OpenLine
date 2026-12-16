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

- Node.js 22
- .NET SDK 10.0.x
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
4. Sign in first: the first web login becomes household owner (`users.role`; Access has no Owner claim). Then fill **Settings → Operator settings** (provider, Twilio/SignalWire keys, VAPID, Gemini, public origin). That config lives in D1, secrets encrypted with `OPERATOR_SECRET_KEY`. Android has no operator UI.
5. Put carrier voice and SMS webhooks on `https://your-worker.workers.dev/twilio/...` or `/signalwire/...` until Access bypass for that prefix is proven on your custom domain, then switch them to `https://your-domain.example/...`. Do not mix Twilio and SignalWire numbers in one household.

Deploy steps, secrets, and webhook paths are in the [Worker README](OpenLine.Worker/README.md).

## Production (this household)

Redeploy the live Worker and Pages on `openline.lukevo.com` with **Production deploy** in the [Worker README](OpenLine.Worker/README.md#9-production-deploy). That section is the source for unattended deploys (Cursor/Grok Build cloud agent or human): env auth, resource ids, steps, smoke checks, and logs.

The cloud agent environment provides `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (Luke Vo account; the token can also see another account, so the account id must be set). Never print or commit them.

Do not follow **Fresh deploy** against this account. D1, R2, Access, and `OPERATOR_SECRET_KEY` already exist.

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs `npm run typecheck` and `npm test` in `OpenLine.Worker` and `dotnet publish` of `OpenLine.WebClient` on pull requests and pushes to `main`.
