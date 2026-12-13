# OpenLine Worker

Cloudflare Worker backend for OpenLine. D1 is the call/message authority. Voicemail audio is stored in R2. There is no app-issued login — `/api/*` is gated by Cloudflare Access.

## Prerequisites

- Node.js 20+
- A Cloudflare account on the **Workers Free** plan (D1 + R2 only; no Durable Objects, KV, or Containers)
- Twilio account with a phone number and a TwiML App
- `npx wrangler login`

```bash
cd OpenLine.Worker
npm install
```

## 1. Create D1 and apply migrations

```bash
npx wrangler d1 create openline
```

Copy the returned `database_id` into `wrangler.jsonc` (`d1_databases[0].database_id`). Then apply the schema:

```bash
# local (wrangler dev)
npx wrangler d1 migrations apply openline --local

# production
npx wrangler d1 migrations apply openline --remote
```

## 2. Create the R2 bucket

```bash
npx wrangler r2 bucket create openline-voicemail
```

The Worker binding is `VOICEMAIL` → bucket `openline-voicemail` (already in `wrangler.jsonc`).

## 3. Secrets

Do **not** commit secrets. Put them in `.dev.vars` for local `wrangler dev` (see `.dev.vars.example`) and as Worker secrets in production:

```bash
npx wrangler secret put TWILIO_ACCOUNT_SID
npx wrangler secret put TWILIO_AUTH_TOKEN
npx wrangler secret put TWILIO_API_KEY
npx wrangler secret put TWILIO_API_SECRET
npx wrangler secret put TWILIO_TWIML_APP_SID
npx wrangler secret put TWILIO_PHONE_NUMBER
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put VAPID_SUBJECT
```

| Secret | Notes |
| --- | --- |
| `TWILIO_ACCOUNT_SID` | `ACxxxxxxxx` |
| `TWILIO_AUTH_TOKEN` | Account auth token (webhook signatures + REST) |
| `TWILIO_API_KEY` / `TWILIO_API_SECRET` | API Key SID + secret used to sign Voice Access Tokens |
| `TWILIO_TWIML_APP_SID` | TwiML App SID (`APxxxxxxxx`) whose Voice URL is `/twilio/voice/outbound` |
| `TWILIO_PHONE_NUMBER` | E.164, e.g. `+15551234567` |
| `VAPID_PUBLIC_KEY` | URL-safe base64 uncompressed P-256 public key (65 bytes) |
| `VAPID_PRIVATE_KEY` | URL-safe base64 32-byte private scalar (`d`) |
| `VAPID_SUBJECT` | `mailto:you@example.com` |

Generate VAPID keys (any Web Push VAPID generator is fine), for example:

```bash
npx web-push generate-vapid-keys
```

Copy `.dev.vars.example` to `.dev.vars` and fill in the same names for local development.

After changing bindings or `.dev.vars` keys:

```bash
npx wrangler types
npm run typecheck
```

## 4. Cloudflare Access

`/api/*` requires Access. `/twilio/*` must stay public so Twilio can POST webhooks (signatures are verified with `X-Twilio-Signature`).

Recommended setup (self-hosted Access app on the same hostname as Pages):

1. Zero Trust → Access → Applications → Add **Self-hosted**.
2. Application domain: your site hostname (for example `openline.example.com`).
3. Identity: **One-time PIN** plus **passkeys** (WebAuthn). Restrict to household emails.
4. Add a **Bypass** policy for path `/twilio*` so Twilio webhooks are not challenged.
5. Protect `/api*` (and the Blazor UI) with the login policy.
6. Copy the Application Audience (AUD) tag and team domain into Worker **vars** (not secrets) in `wrangler.jsonc` or the dashboard:

```jsonc
"vars": {
  "POLICY_AUD": "<aud tag>",
  "TEAM_DOMAIN": "https://<team>.cloudflareaccess.com"
}
```

The Worker prefers `ctx.access.getIdentity()` for the signed-in email and upserts `users` on first seen. If `ctx.access` is unavailable (for example some Pages/assets setups), it falls back to validating `Cf-Access-Jwt-Assertion` with `POLICY_AUD` and `TEAM_DOMAIN`.

`wrangler.jsonc` includes `access.dev` so `wrangler dev` simulates `dev@localhost` without a real Access app. Remove that block to test unauthenticated 401s.

## 5. Twilio number and TwiML App

Point the Twilio number and TwiML App at the Worker (custom domain, or a `workers.dev` URL for bring-up):

| Twilio setting | URL |
| --- | --- |
| Phone number **A call comes in** (webhook) | `https://<host>/twilio/voice/incoming` |
| Phone number **A message comes in** | `https://<host>/twilio/sms/incoming` |
| TwiML App **Voice Request URL** | `https://<host>/twilio/voice/outbound` |
| Optional status callback | `https://<host>/twilio/voice/status` |

HTTP method: **POST**. HTTP(S) is required; Twilio signatures are checked on every `/twilio/*` request.

## Call state machine

The parent `calls` row is a **single-winner** state machine. Every transition is a conditional `UPDATE ... WHERE status IN (...)`; the first writer wins (`meta.changes > 0`). Losers fail closed: empty TwiML or 204, no `<Record>`, no R2, no push.

Inbound transitions:

| From | To | When |
| --- | --- | --- |
| `ringing` | `in-progress` | First claiming **Answer** (`POST /api/calls/:sid/answer` and/or Client `answered`). A second client gets HTTP 409 and must not `accept()`. |
| `ringing` | `canceled` | First claiming **End call** (`POST /api/calls/:sid/hangup`) or the PSTN caller hung up. Twilio parent Call `Status=completed` (fallback `canceled`). No Record. |
| `ringing` | `voicemail` | First claiming **Voicemail** (`POST /api/calls/:sid/voicemail`). Parent Call is updated with the same Say+Record TwiML as Dial timeout. |
| `ringing` | `no-answer` | Dial timeout / busy / failed, or nobody Voice-registered to ring. Only the winner (or an already-missed / already-voicemail row) gets Say+Record. |
| `no-answer` | `voicemail` | After a recording is stored in R2. Hang-up with no message stays `no-answer`. |
| `in-progress` | `completed` | Bridged call ended (winner's Client `completed`, Dial `completed`, parent status, or Alice hangup). |

Presence: Twilio `<Dial><Client>` only includes identities with `voice_active_at` within the last 45 seconds (plus not revoked and user `do_not_ring=0`). If that list is empty, incoming TwiML goes **straight to `<Record>`** — no Dial.

Never: `in-progress` → voicemail / bot / canceled-by-sibling. Outbound Dial-complete does not take the inbound voicemail path. Client `statusCallbackEvent` stays `answered completed`; inbound child `canceled` / `no-answer` / `reject()` are ignored so Bob cannot end Alice's call. Bot handling is not implemented.

Create a **Standard API Key** (not Restricted) for Access Tokens. The TwiML App SID goes in `TWILIO_TWIML_APP_SID`.

## 6. Pages on the same hostname

Host the Blazor WebAssembly UI on Cloudflare Pages (or any static host) on the **same hostname** as the Worker so the browser stays same-origin.

Worker routes (replace zone/host):

```jsonc
"routes": [
  { "pattern": "openline.example.com/api/*", "zone_name": "example.com" },
  { "pattern": "openline.example.com/twilio/*", "zone_name": "example.com" }
]
```

Pages serves `/`, `_framework/*`, and the rest of the SPA. Worker routes take `/api/*` and `/twilio/*`. Access then covers the hostname with a `/twilio*` bypass.

Locally, the Worker allows CORS from Blazor on `localhost` / `127.0.0.1` ports `5xxx` and `7xxx` (WASM `https` profile). Production should be same-origin and does not need CORS.

## 7. Run locally

```bash
cp .dev.vars.example .dev.vars   # fill in secrets
npx wrangler d1 migrations apply openline --local
npx wrangler dev
```

The API is at `http://localhost:8787/api/...` with the simulated Access user `dev@localhost`. Run the Blazor client with `dotnet run --project OpenLine.WebClient --launch-profile http` (http://localhost:5298). In Development it calls this Worker via `wwwroot/appsettings.Development.json` (`ApiBaseUrl`: `http://localhost:8787/`). Twilio cannot reach localhost unless you tunnel; use a deployed Worker for real calls/SMS.

## 8. Deploy

```bash
npx wrangler deploy
npx wrangler d1 migrations apply openline --remote
```

Confirm `observability.enabled` and `observability.traces.enabled` remain `true` in `wrangler.jsonc` (already set).

## API (JSON, Access required)

| Method | Path | Notes |
| --- | --- | --- |
| GET/PUT | `/api/me` | Profile + notify / DND / ring timeout |
| POST/GET | `/api/clients` | Register / list household clients |
| DELETE | `/api/clients/:id` | Revoke (`revoked_at`) |
| PUT | `/api/clients/:id/push` | `{ endpoint, p256dh, auth }` |
| PUT | `/api/clients/:id/voice-active` | `{ active: true\|false }` — owning user only; sets `voice_active_at` |
| POST | `/api/calls/:sid/answer` | Claim ringing → `in-progress`. Header `X-OpenLine-Client` required. 409 if lost. |
| POST | `/api/calls/:sid/hangup` | Ringing → cancel everyone; in-progress only if identity is `answered_by_identity`. 409 otherwise. |
| POST | `/api/calls/:sid/voicemail` | Ringing → voicemail + parent TwiML Record. In-progress is 409. |
| GET | `/api/sync?since=<iso>` | Delta of conversations, messages, calls, voicemails |
| GET | `/api/conversations` | Ordered by `lastMessageAt` desc |
| GET | `/api/conversations/:id/messages` | Thread |
| POST | `/api/sms` | `{ to, body }` via Twilio |
| GET | `/api/calls` | Recent first, limit 100 |
| GET | `/api/voice/token` | Header `X-OpenLine-Client: <identity>` or `?identity=` |
| GET | `/api/voicemails` | Includes `fromE164` |
| GET | `/api/voicemails/:id/audio` | Streams from R2 |
| GET | `/api/push/vapid` | `{ publicKey }` |

## Workers Free limits

- No Durable Objects, KV, Queues, Workflows, or Containers.
- CPU budget is tight (~10 ms on the free bundled model). Recordings are **streamed** from Twilio into R2; the Worker does not transcode audio.
