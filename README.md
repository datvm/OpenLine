# OpenLine

Shared household phone on the web. One Twilio number, a shared SMS inbox and call history, and a Blazor PWA that can answer, place calls, and play voicemail. Cloudflare Access is the login. The Worker coordinates Twilio; call audio stays on the device.

Product spec: [Sketch.MD](Sketch.MD). Worker setup, secrets, Access, and Twilio webhooks: [OpenLine.Worker/README.md](OpenLine.Worker/README.md).

## Layout

| Path | Role |
| --- | --- |
| `OpenLine.Worker` | Cloudflare Worker. Twilio webhooks, D1, R2 voicemail, Web Push, Voice access tokens. |
| `OpenLine.WebClient` | Blazor WebAssembly PWA (Calls, Messages, Voicemail, Settings). |
| `Sketch.MD` | Product sketch. |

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

## Production

- App: [https://openline.lukevo.com](https://openline.lukevo.com) — Cloudflare Pages UI, with Worker routes for `/api/*` and `/twilio/*`.
- Fallback UI and API: [https://openline.lukevo.workers.dev](https://openline.lukevo.workers.dev).

Deploy steps, secrets, and the Twilio webhook host are in the [Worker README](OpenLine.Worker/README.md).

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs `npm run typecheck` in `OpenLine.Worker` and `dotnet publish` of `OpenLine.WebClient` on pull requests and pushes to `main`.
