# OpenLine

OpenLine is a self-hosted household phone: one Twilio number, shared SMS and call history, a web PWA, and optional Android. Multiple people and devices share a single line and inbox — receive and place calls, send SMS, and optionally let an AI assistant handle a call. It is generally runnable on Cloudflare Workers Free (D1 + R2; no Durable Objects). Cloudflare Access is login (passkeys on the web; Android types only the Worker URL, then Access passkey, then a Worker-issued app token). The Worker coordinates Twilio; human call audio stays on the device.

Worker setup, secrets, Access, and Twilio webhooks: [OpenLine.Worker/README.md](OpenLine.Worker/README.md). Android: [OpenLine.Android/README.md](OpenLine.Android/README.md).

## Layout

| Path | Role |
| --- | --- |
| `OpenLine.Worker` | Cloudflare Worker. Twilio webhooks, D1, R2 voicemail, Web Push, Voice access tokens. |
| `OpenLine.WebClient` | Blazor WebAssembly PWA (Calls, Messages, Voicemail, Settings). |
| `OpenLine.Android` | Optional native phone for the same Worker API. |

## Prerequisites

- Node.js 20+
- .NET SDK 10
- A Cloudflare account (Workers Free: D1 and R2) and a Twilio number, for anything beyond typecheck and publish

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

Twilio cannot reach localhost unless you tunnel. Use a deployed Worker for real calls and SMS.

## Deploy your own

This repo is a self-host template, not a hosted product. After you create D1, R2, Access, and Twilio credentials (Worker README):

1. Set `TEAM_DOMAIN` and `POLICY_AUD` in `wrangler.jsonc` to your Access team domain and the **login** application audience (not the Twilio bypass app).
2. Add Worker routes for `/api/*` and `/twilio/*` on the hostname you want (custom domain and/or `*.workers.dev`).
3. Deploy the Worker, then publish the Blazor `wwwroot` to a Cloudflare Pages project. Point that project at the same hostname so the UI is same-origin with `/api`.
4. Put Twilio voice and SMS webhooks on `https://your-worker.workers.dev/twilio/...` until Access bypass for `/twilio*` is proven on your custom domain, then switch them to `https://your-domain.example/twilio/...`.

Deploy steps, secrets, and webhook paths are in the [Worker README](OpenLine.Worker/README.md).

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs `npm run typecheck` in `OpenLine.Worker` and `dotnet publish` of `OpenLine.WebClient` on pull requests and pushes to `main`.
