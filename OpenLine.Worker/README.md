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
npx wrangler secret put TWILIO_PUSH_CREDENTIAL_SID
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put VAPID_SUBJECT
npx wrangler secret put GEMINI_API_KEY
```

| Secret | Notes |
| --- | --- |
| `TWILIO_ACCOUNT_SID` | `ACxxxxxxxx` |
| `TWILIO_AUTH_TOKEN` | Account auth token (webhook signatures + REST) |
| `TWILIO_API_KEY` / `TWILIO_API_SECRET` | API Key SID + secret used to sign Voice Access Tokens |
| `TWILIO_TWIML_APP_SID` | TwiML App SID (`APxxxxxxxx`) whose Voice URL is `/twilio/voice/outbound` |
| `TWILIO_PHONE_NUMBER` | E.164, e.g. `+15551234567` |
| `TWILIO_PUSH_CREDENTIAL_SID` | Twilio Push Credential SID (`CRxxxxxxxx`) for Android FCM CallInvites. Optional for the browser. See `OpenLine.Android/README.md`. |
| `VAPID_PUBLIC_KEY` | URL-safe base64 uncompressed P-256 public key (65 bytes) |
| `VAPID_PRIVATE_KEY` | URL-safe base64 32-byte private scalar (`d`) |
| `VAPID_SUBJECT` | `mailto:you@example.com` |
| `GEMINI_API_KEY` | Google AI Studio key. Text replies only. Twilio speaks and listens. |

Generate VAPID keys (any Web Push VAPID generator is fine), for example:

```bash
npx web-push generate-vapid-keys
```

Copy `.dev.vars.example` to `.dev.vars` and fill in the same names for local development.

After changing bindings or `.dev.vars` keys:

```bash
npx wrangler types
npm run typecheck
npm test
```

`npm test` needs Node 22.13 or newer because the suite uses `node:sqlite`. Node prints an experimental SQLite warning on each run. `npm run typecheck` also checks `test/` via `tsconfig.test.json`.

## 4. Cloudflare Access

`/api/*` and the Pages UI require Access. `/twilio/*` must stay public so Twilio can POST webhooks (signatures are verified with `X-Twilio-Signature`). Worker routes in `wrangler.jsonc` do not bypass Access.

Production already has two self-hosted applications on team `lukevo.cloudflareaccess.com`:

| Application | What it covers | Policy |
| --- | --- | --- |
| **OpenLine** (`0699adc0-3377-4f67-b1dd-e0612dda0a1d`) | `openline.lukevo.com`, `openline.lukevo.workers.dev`, and the Pages hostnames | **OpenLine household** (Allow). Identity providers: One-time PIN and Passkeys. |
| **OpenLine Twilio webhooks** (`369b6897-7afe-4ec5-b8b1-10d4e0d5e848`) | `openline.lukevo.workers.dev/twilio*` only | **Bypass Twilio webhooks** (Bypass, Everyone) |

`vars.POLICY_AUD` in `wrangler.jsonc` is the **OpenLine** audience (`02ffe05e1ad0911c688f78b2171cd6ab57696871837703a7a80bf9144b6291fd`). Leave it. The bypass application's audience (`3f8da2abe610eb2e535505108ec9627c0ac5f9069f0a0afab4b9b9bbb1464a41`) must not be copied into `POLICY_AUD`. `TEAM_DOMAIN` stays `https://lukevo.cloudflareaccess.com`.

The Worker prefers `ctx.access.getIdentity()` for the signed-in email and upserts `users` on first seen. If `ctx.access` is unavailable, it validates `Cf-Access-Jwt-Assertion` with `POLICY_AUD` and `TEAM_DOMAIN`. `/twilio/*` never calls that check. `wrangler.jsonc` includes `access.dev` so `wrangler dev` simulates `dev@localhost`. Remove that block to test unauthenticated 401s.

### Bypass `openline.lukevo.com/twilio*`

`openline.lukevo.workers.dev/twilio/voice/incoming` already reaches the Worker (GET `405`, unsigned POST `403`). The same path on `openline.lukevo.com` still returns `302` to `https://lukevo.cloudflareaccess.com/cdn-cgi/access/login/openline.lukevo.com`. Add the custom hostname to the existing bypass application. Do not add a second Bypass app, and do not put a Bypass policy on **OpenLine** (that application has no path, so Everyone would open the UI and `/api`).

1. Zero Trust → **Access controls** → **Applications** (older nav: Access → Applications).
2. Open **OpenLine Twilio webhooks** → **Edit**.
3. Add a public hostname and leave the existing `openline.lukevo.workers.dev/twilio*` row in place:
   - Subdomain: `openline`
   - Domain: `lukevo.com`
   - Path: `twilio*`
   - The saved destination string must be `openline.lukevo.com/twilio*` (same `twilio*` suffix that already works on workers.dev). A path of `twilio` without `*` does not match `/twilio/voice/incoming`.
4. Keep the only policy as **Bypass Twilio webhooks**: action **Bypass**, Include **Everyone**. Do not add an Allow policy on this application.
5. Save the application. The checked-in target is [`access/twilio-webhook-bypass.jsonc`](access/twilio-webhook-bypass.jsonc). An API update replaces the whole application, so a PUT must send both destinations and the existing policy id.

Do not turn on Workers & Pages → **openline** → **Access** “make this Worker private” / account-level Worker Access. That challenges every route, including the workers.dev bypass.

### Prove the bypass before moving Twilio

```bash
# Worker reached, signature rejected. Not a 302 to cloudflareaccess.com.
curl -sI -X POST https://openline.lukevo.com/twilio/voice/incoming

# Method check. Expect 405 and Allow: POST.
curl -sI https://openline.lukevo.com/twilio/voice/incoming

# Login app still covers the API. Expect 302 to lukevo.cloudflareaccess.com.
curl -sI https://openline.lukevo.com/api/me
```

Pass: the POST status is `403` and the response has no `Location` header (the Worker rejected the missing Twilio signature). GET is `405` with `Allow: POST`. `/api/me` is still `302`. Then switch the four Twilio console URLs in section 8. Child callbacks (`/twilio/voice/dial-complete`, `/twilio/voice/status`, `/twilio/voice/recording`) are built from the request host, so they follow whichever host received the webhook.

### Household login

On application **OpenLine**, policy **OpenLine household** is the Allow list (email selector). One-time PIN and Passkeys are already selected. Add any other household address on that policy in the dashboard. Do not commit email addresses to git.

## 5. Twilio number and TwiML App

HTTP method: **POST**. Twilio signs the full URL, so the console host must be the host that answered the curl check above.

| Twilio setting | Path |
| --- | --- |
| Phone number **A call comes in** (webhook) | `/twilio/voice/incoming` |
| Phone number **A message comes in** | `/twilio/sms/incoming` |
| Phone number **SMS status callback** | `/twilio/sms/status` (also set per outbound message) |
| TwiML App **Voice Request URL** | `/twilio/voice/outbound` |
| Optional status callback | `/twilio/voice/status` |

Section 8 has the production hosts. Until the custom-domain curl check passes, keep Twilio on `https://openline.lukevo.workers.dev`. After it passes, use `https://openline.lukevo.com`.

## Incoming calls (park then answer)

PSTN inbound is **not** simulring. `POST /twilio/voice/incoming` inserts a `ringing` row, sends Web Push, and immediately returns TwiML that **parks** the caller on looping hold music. No Client is Dialed, and nobody being Voice-registered does **not** skip to voicemail — late-open browsers can still Answer from sync. Park does **not** use Conference, Enqueue, or a waiting room.

```xml
<Play loop="0">{holdMusicUrl}</Play>
```

Ring timeout is a `ctx.waitUntil` task (`scheduler.wait`, chunked at 30s so the isolate does not busy-spin). After `ring_timeout_sec`, if D1 is still `ringing`, the Worker claims `ringing` → `no-answer` and Twilio `calls(sid).update`s the parent with the same Say+Record TwiML as `mayRecordVoicemail` / `voicemailRecordTwiml`. If the row is already `in-progress`, `canceled`, or `voicemail`, the task does nothing.

`/twilio/voice/dial-complete` is the Dial `action` after **Answer** (the winner is Dialed as one Client) and leftover Gather/Dial statuses from older park TwiML. If the row is still `ringing` → Say+Record voicemail. If already claimed → empty TwiML (do not kill Alice or an in-progress Record). Caller hangup uses the existing status callback.

**Answer** is the only Dial. `POST /api/calls/:sid/answer` with `X-OpenLine-Client` claims `ringing` → `in-progress` for that identity (0 rows → 409, **no** Twilio update). On success the Worker updates the parent Call with `<Dial>` of **that one** Client (`answerOnBridge`, `timeout=20`, `action=dial-complete`, Client `statusCallback`, `<Parameter name="parentCallSid"/>`). The browser arms auto-accept for the next Twilio incoming (or `accept()`s if it is already present). If that Dial never connects, the action hangs up the parent.

Hold music is household setting `settings.hold_music_url` (GET/PUT `/api/me` field `holdMusicUrl`). Default if empty: `https://s3.amazonaws.com/com.twilio.sounds.music/BusyStrings.mp3` (direct `audio/mpeg`). Must be a public http(s) URL Twilio can fetch.

Presence/heartbeat (`voice_active_at`) can remain for other features; incoming **must not** require it.

## Call state machine

The parent `calls` row is a **single-winner** state machine. Every transition is a conditional `UPDATE ... WHERE status IN (...)`; the first writer wins (`meta.changes > 0`). Losers fail closed: empty TwiML or 204, no `<Record>`, no R2, no push.

Inbound transitions:

| From | To | When |
| --- | --- | --- |
| `ringing` | `in-progress` | First claiming **Answer** (`POST /api/calls/:sid/answer`). Worker then Dials only that Client. A second client gets HTTP 409 and must not `accept()`. |
| `ringing` | `canceled` | First claiming **End call** (`POST /api/calls/:sid/hangup`) or the PSTN caller hung up. Twilio parent Call `Status=completed` (fallback `canceled`). No Record. |
| `ringing` | `voicemail` | First claiming **Voicemail** (`POST /api/calls/:sid/voicemail`). Parent Call is updated with Say+Record TwiML. |
| `ringing` | `no-answer` | Park `waitUntil` timeout, leftover Dial/Gather complete while still ringing, or Dial no-answer/busy/failed. Only the winner (or an already-missed / already-voicemail row) gets Say+Record. |
| `no-answer` | `voicemail` | After a recording is stored in R2. Hang-up with no message stays `no-answer`. |
| `ringing` | `bot` | First claiming **Assistant** (`POST /api/calls/:sid/bot`). Parent Call is updated to ConversationRelay. A second client gets HTTP 409. |
| `bot` | `in-progress` | **Take over** is `POST /api/calls/:sid/answer` while status is `bot`. Same PSTN CallSid; TwiML becomes a Dial of that one Client. |
| `bot` | `completed` | Caller hung up, the ConversationRelay session ended, or the parent status callback completed. Household push includes a short recap. |
| `bot` | `canceled` | **End call** while the assistant has the call, or the parent was canceled. |
| `in-progress` | `completed` | Bridged call ended (winner's Client `completed`, Dial `completed`, parent status, or Alice hangup). Also if Answer Dial times out (device never `accept()`s) — Hangup parent, no voicemail. |

Never: `in-progress` → voicemail / bot / canceled-by-sibling. Outbound Dial-complete does not take the inbound voicemail path. Client `statusCallbackEvent` stays `answered completed`; inbound child `canceled` / `no-answer` / `reject()` are ignored so Bob cannot end Alice's call. Park stays `<Play>` — the assistant does not use Conference.

## AI assistant (ConversationRelay)

Workers Free cannot run Gemini Live audio (no Durable Objects). Speech stays on Twilio. `POST /api/calls/:sid/bot` claims `ringing` → `bot` and REST-updates the parent Call:

```xml
<Connect action="{origin}/twilio/voice/relay-action">
  <ConversationRelay url="wss://{host}/twilio/voice/relay" ...>
    <Parameter name="callSid" value="{sid}"/>
  </ConversationRelay>
</Connect>
```

Twilio transcribes the caller and speaks text tokens (`ttsProvider` Google, `transcriptionProvider` Google). The Worker WebSocket (`/twilio/voice/relay`, signature-checked, not Access) sends those prompts to Gemini (`GEMINI_API_KEY`, model `gemini-2.5-flash`) and returns a short spoken line. `users.agent_prompt` is the signed-in user's instructions (`GET`/`PUT /api/me` field `agentPrompt`). A line `Greeting: ...` is the Twilio `welcomeGreeting`; otherwise the greeting uses the user's name. Turns are stored in `agent_turns` and shown in the app (`GET /api/calls/:sid/transcript`).

Takeover does not start a new PSTN call. Answer while `bot` claims `bot` → `in-progress` and replaces ConversationRelay with `<Dial><Client>` for that device. `applicationReconnect="true"` reloads turns from D1 if the Worker socket drops. Apply migration `0004_call_bot.sql` before using this.

Create a **Standard API Key** (not Restricted) for Access Tokens. The TwiML App SID goes in `TWILIO_TWIML_APP_SID`.

## 6. Pages UI on `openline.lukevo.com`

Production UI is Cloudflare Pages (`openline` → `https://openline.lukevo.com`). Worker routes on the same hostname handle `/api/*` and `/twilio/*` (`routes` in `wrangler.jsonc`). `_redirects` is for Pages SPA fallback only; Worker asset deploys ignore it (`.assetsignore`).

Before each UI deploy:

```bash
dotnet publish -c Release --project ../OpenLine.WebClient/OpenLine.WebClient.csproj
npx wrangler pages deploy ../OpenLine.WebClient/bin/Release/net10.0/publish/wwwroot --project-name openline
```

The Worker still serves the same WASM on `https://openline.lukevo.workers.dev` as a fallback.

Locally, the Worker allows CORS from Blazor on `localhost` / `127.0.0.1` ports `5xxx` and `7xxx`. Production on `openline.lukevo.com` is same-origin.

## 7. Run locally

```bash
cp .dev.vars.example .dev.vars   # fill in secrets
npx wrangler d1 migrations apply openline --local
npx wrangler dev
```

The API is at `http://localhost:8787/api/...` with the simulated Access user `dev@localhost`. Run the Blazor client with `dotnet run --project OpenLine.WebClient --launch-profile http` (http://localhost:5298). In Development it calls this Worker via `wwwroot/appsettings.Development.json` (`ApiBaseUrl`: `http://localhost:8787/`). Twilio cannot reach localhost unless you tunnel; use a deployed Worker for real calls/SMS.

## 8. Deploy

One-time (if not already provisioned):

```bash
npx wrangler d1 migrations apply openline --remote
```

R2 bucket `openline-voicemail` is created automatically on first deploy if missing (`r2_buckets` in `wrangler.jsonc`). Enable R2 in the dashboard if bucket creation fails with error `10042`.

Secrets (production Worker `openline`). Confirm names before cutover. Run `secret put` only for a name that is missing (section 3). `secret put` overwrites a secret that is already set:

```bash
npx wrangler secret list
```

Required names: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_API_KEY`, `TWILIO_API_SECRET`, `TWILIO_TWIML_APP_SID`, `TWILIO_PHONE_NUMBER`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `GEMINI_API_KEY`. Optional: `TWILIO_PUSH_CREDENTIAL_SID` (Android FCM).

Ship Worker + UI:

```bash
dotnet publish -c Release --project ../OpenLine.WebClient/OpenLine.WebClient.csproj
npx wrangler deploy
npx wrangler pages deploy ../OpenLine.WebClient/bin/Release/net10.0/publish/wwwroot --project-name openline
```

**App:** `https://openline.lukevo.com` (Pages + Worker `/api` and `/twilio` routes). Fallback: `https://openline.lukevo.workers.dev`.

**Twilio webhooks** (HTTP POST). Leave these on workers.dev until section 4’s curl check against `openline.lukevo.com` passes. workers.dev is already bypassed:

| Setting | URL until the custom-domain check passes |
| --- | --- |
| Number → A call comes in | `https://openline.lukevo.workers.dev/twilio/voice/incoming` |
| Number → A message comes in | `https://openline.lukevo.workers.dev/twilio/sms/incoming` |
| TwiML App → Voice Request URL | `https://openline.lukevo.workers.dev/twilio/voice/outbound` |
| Optional status callback | `https://openline.lukevo.workers.dev/twilio/voice/status` |

After POST `https://openline.lukevo.com/twilio/voice/incoming` returns `403` from the Worker (not `302` to Access), set the same four fields to `https://openline.lukevo.com/twilio/...` with those paths. In the Twilio console that is Phone Numbers → the OpenLine number (Voice “A call comes in”, Messaging “A message comes in”) and Voice → TwiML Apps → the app in `TWILIO_TWIML_APP_SID` (Voice Request URL). Method stays **HTTP POST**.

Confirm `observability.enabled` and `observability.traces.enabled` remain `true` in `wrangler.jsonc` (already set).

## API (JSON, Access required)

| Method | Path | Notes |
| --- | --- | --- |
| GET/PUT | `/api/me` | Profile + `agentPrompt` + notify / DND / ring timeout / household `holdMusicUrl` |
| POST/GET | `/api/clients` | Register / list household clients |
| DELETE | `/api/clients/:id` | Revoke (`revoked_at`) |
| PUT | `/api/clients/:id/push` | `{ endpoint, p256dh, auth }` |
| PUT | `/api/clients/:id/voice-active` | `{ active: true\|false }` — owning user only; sets `voice_active_at` |
| POST | `/api/calls/:sid/answer` | Claim ringing → `in-progress`, or bot → `in-progress` (take over). Header `X-OpenLine-Client` required. 409 if lost. |
| POST | `/api/calls/:sid/bot` | Claim ringing → `bot` and start ConversationRelay. Header `X-OpenLine-Client` required. 409 if lost. |
| POST | `/api/calls/:sid/hangup` | Ringing or bot → cancel everyone; in-progress only if identity is `answered_by_identity`. 409 otherwise. |
| POST | `/api/calls/:sid/voicemail` | Ringing → voicemail + parent TwiML Record. In-progress and bot are 409. |
| GET | `/api/calls/:sid/transcript` | Assistant and caller lines for that call. |
| GET | `/api/sync?since=<iso>` | Delta of conversations (new messages or household read), messages (including delivery updates), calls, voicemails (including listened), and `removedVoicemailIds` |
| GET | `/api/conversations` | Ordered by `lastMessageAt` desc. `unread` is household-seen: an inbound message newer than `lastReadAt` |
| POST | `/api/conversations/:id/read` | Sets household `last_read_at`. Any member opening the thread marks it seen for everyone |
| GET | `/api/conversations/:id/messages` | Thread. Outbound messages include `deliveryStatus` (`queued`, `sending`, `sent`, `delivered`, `undelivered`, `failed`) |
| POST | `/api/sms` | `{ to, body }` via Twilio. Always stores a row. Immediate Twilio failure is `deliveryStatus: failed` (HTTP 201) with `errorMessage`. Success stores the Twilio status and requests `/twilio/sms/status` |
| GET | `/api/calls` | Recent first, limit 100 |
| GET | `/api/voice/token` | Header `X-OpenLine-Client: <identity>` or `?identity=` |
| GET | `/api/voicemails` | Includes `fromE164` and `listenedAt` (null until played) |
| GET | `/api/voicemails/:id/audio` | Streams from R2 |
| POST | `/api/voicemails/:id/listened` | Household listened flag. First play wins |
| DELETE | `/api/voicemails/:id` | Deletes the R2 object, then the D1 row. Other devices learn via `removedVoicemailIds` |
| GET | `/api/push/vapid` | `{ publicKey }` |

## Workers Free limits

- No Durable Objects, KV, Queues, Workflows, or Containers. The assistant uses ConversationRelay (text over a Worker WebSocket), not a media bridge.
- CPU budget is tight (~10 ms on the free bundled model). Recordings are **streamed** from Twilio into R2; the Worker does not transcode audio. Gemini calls are `fetch` (I/O), and replies are short text.
