# OpenLine Worker

Cloudflare Worker backend for OpenLine. D1 is the call/message authority. Voicemail audio is stored in R2. The web UI is gated by Cloudflare Access. After an Access passkey login, the Worker can mint a long-lived app token for the Android client so the phone does not rely on a short-lived `CF_Authorization` cookie.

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
# Optional: household Access service token so Android passkey login can call /api
# while Access still protects it. See Android passkey login below.
npx wrangler secret put ACCESS_CLIENT_ID
npx wrangler secret put ACCESS_CLIENT_SECRET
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
| `ACCESS_CLIENT_ID` / `ACCESS_CLIENT_SECRET` | Optional. One household Access **service token** (do not name it with an email). After passkey login the Android app stores these so Access in front of `/api` lets the phone through. The Worker-issued app token is still the household user. Skip both if you Bypass `/api*` (Android passkey section). |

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

Create two Access applications on your team (`https://<your-team>.cloudflareaccess.com`):

| Application | What it covers | Policy |
| --- | --- | --- |
| **OpenLine** (login) | `your-domain.example`, `your-worker.workers.dev`, and the Pages hostnames | Allow household members. Identity providers: One-time PIN and Passkeys (or your choice). |
| **OpenLine Twilio webhooks** (bypass) | `your-worker.workers.dev/twilio*` (add the custom hostname later) | Bypass, Everyone |

Set `vars.POLICY_AUD` in `wrangler.jsonc` to the **OpenLine** (login) application's audience. Do not copy the bypass application's audience into `POLICY_AUD`. Set `TEAM_DOMAIN` to `https://<your-team>.cloudflareaccess.com`.

The Worker prefers a Worker-issued Android app token (`Authorization: Bearer oln_…`) when present, then `ctx.access.getIdentity()` for the signed-in email, then `Cf-Access-Jwt-Assertion` or the `CF_Authorization` cookie, verified with `POLICY_AUD` and `TEAM_DOMAIN`. Users upsert on first seen. `/twilio/*` never calls that check. `wrangler.jsonc` includes `access.dev` so `wrangler dev` simulates `dev@localhost`. Remove that block to test unauthenticated 401s.

### Android passkey login

Household members should not paste Access service tokens into the phone. They type only the Worker/API base URL. The app opens `/login/app` in a Custom Tab (Cloudflare Access passkey), then the Worker mints a long-lived app token and redirects to `openline://auth`. That token is what `/api` and the phone's background poll use.

`/login/app` must stay on the **OpenLine** (login) Access application. `/api/app-login` is the same handler (useful before the `/login*` Worker route exists).

Pick **one** way for later `/api` calls to get past Access. Prefer A if you already use Access service tokens:

**A. Keep Access on `/api` (recommended if `/api` must stay closed at the edge)**

1. Create one Access service token. Name it `OpenLine Android` or similar — **not** an email (so it does not steal a household user). Allow it on the OpenLine Access application.
2. Store it on the Worker: `npx wrangler secret put ACCESS_CLIENT_ID` and `npx wrangler secret put ACCESS_CLIENT_SECRET` (same names in `.dev.vars` locally).
3. After passkey login the Worker includes those values in the `openline://auth` redirect. The app sends `CF-Access-Client-Id` / `CF-Access-Client-Secret` so Access lets `/api` through, and `Authorization: Bearer oln_…` so the Worker maps the passkey email.

**B. Bypass `/api*` (no service token on the phone)**

Add a Bypass application for `your-domain.example/api*` and `your-worker.workers.dev/api*` (Everyone), the same idea as `/twilio*`. Shape: [`access/api-bypass.jsonc`](access/api-bypass.jsonc). Do not put Bypass on `/login*`. The Worker then authenticates `/api` itself: app token, Access JWT header, or `CF_Authorization` cookie (so the browser UI keeps working). `curl -sI https://your-domain.example/api/me` should be `401` from the Worker, not a `302` to Access. `curl -sI https://your-domain.example/login/app` should still `302` to your Access team domain.

Apply migration `0006_app_tokens.sql` before using this (`npx wrangler d1 migrations apply openline --remote`). A leftover pasted service token in the Android app still works if Access remains on `/api` (path A). Path B conflicts with that edge check; use passkey login instead.

### Bypass `/twilio*` on your custom domain

`https://your-worker.workers.dev/twilio/voice/incoming` should reach the Worker (GET `405`, unsigned POST `403`) once the workers.dev destination is on the bypass app. The same path on `https://your-domain.example` will `302` to Access until you add that hostname. Do not add a second Bypass app, and do not put a Bypass policy on **OpenLine** (that application has no path, so Everyone would open the UI and `/api`).

1. Zero Trust → **Access controls** → **Applications** (older nav: Access → Applications).
2. Open **OpenLine Twilio webhooks** → **Edit**.
3. Add a public hostname and leave the existing `your-worker.workers.dev/twilio*` row in place:
   - Subdomain: your app subdomain
   - Domain: your zone (the apex of `your-domain.example`)
   - Path: `twilio*`
   - The saved destination string must be `your-domain.example/twilio*` (same `twilio*` suffix that already works on workers.dev). A path of `twilio` without `*` does not match `/twilio/voice/incoming`.
4. Keep the only policy as **Bypass Twilio webhooks**: action **Bypass**, Include **Everyone**. Do not add an Allow policy on this application.
5. Save the application. [`access/twilio-webhook-bypass.jsonc`](access/twilio-webhook-bypass.jsonc) is a shape example for an API update — replace the hostnames with yours. An API update replaces the whole application, so a PUT must send both destinations and the existing policy id.

Do not turn on Workers & Pages → your Worker → **Access** “make this Worker private” / account-level Worker Access. That challenges every route, including the workers.dev bypass.

### Prove the bypass before moving Twilio

```bash
# Worker reached, signature rejected. Not a 302 to cloudflareaccess.com.
curl -sI -X POST https://your-domain.example/twilio/voice/incoming

# Method check. Expect 405 and Allow: POST.
curl -sI https://your-domain.example/twilio/voice/incoming

# Login app still covers the API unless you chose Android path B. Expect 302 to your Access team domain.
curl -sI https://your-domain.example/api/me
```

Pass: the POST status is `403` and the response has no `Location` header (the Worker rejected the missing Twilio signature). GET is `405` with `Allow: POST`. `/api/me` is still `302` (or `401` from the Worker if you Bypass `/api*` for Android path B). Then switch the four Twilio console URLs in section 8. Child callbacks (`/twilio/voice/dial-complete`, `/twilio/voice/status`, `/twilio/voice/recording`) are built from the request host, so they follow whichever host received the webhook.

### Household login

On application **OpenLine**, add an Allow policy (email selector) for household members. Choose identity providers (One-time PIN and Passkeys work well). Add addresses on that policy in the dashboard. Do not commit email addresses to git.

## 5. Twilio number and TwiML App

HTTP method: **POST**. Twilio signs the full URL, so the console host must be the host that answered the curl check above.

| Twilio setting | Path |
| --- | --- |
| Phone number **A call comes in** (webhook) | `/twilio/voice/incoming` |
| Phone number **A message comes in** | `/twilio/sms/incoming` |
| Phone number **SMS status callback** | `/twilio/sms/status` (also set per outbound message) |
| TwiML App **Voice Request URL** | `/twilio/voice/outbound` |
| Optional status callback | `/twilio/voice/status` |

Section 8 has the production hosts. Until the custom-domain curl check passes, keep Twilio on `https://your-worker.workers.dev`. After it passes, use `https://your-domain.example`.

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

## 6. Pages UI

Host the Blazor UI on Cloudflare Pages. Worker routes on the same hostname handle `/api/*` and `/twilio/*` (`routes` in `wrangler.jsonc`). `_redirects` is for Pages SPA fallback only; Worker asset deploys ignore it (`.assetsignore`).

Before each UI deploy:

```bash
dotnet publish -c Release --project ../OpenLine.WebClient/OpenLine.WebClient.csproj
npx wrangler pages deploy ../OpenLine.WebClient/bin/Release/net10.0/publish/wwwroot --project-name YOUR_PAGES_PROJECT
```

The Worker can also serve the same WASM on `https://your-worker.workers.dev` as a fallback.

Locally, the Worker allows CORS from Blazor on `localhost` / `127.0.0.1` ports `5xxx` and `7xxx`. Production on your custom domain is same-origin.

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

Secrets (production Worker). Confirm names before cutover. Run `secret put` only for a name that is missing (section 3). `secret put` overwrites a secret that is already set:

```bash
npx wrangler secret list
```

Required names: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_API_KEY`, `TWILIO_API_SECRET`, `TWILIO_TWIML_APP_SID`, `TWILIO_PHONE_NUMBER`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `GEMINI_API_KEY`. Optional: `TWILIO_PUSH_CREDENTIAL_SID` (Android FCM), `ACCESS_CLIENT_ID` / `ACCESS_CLIENT_SECRET` (Android passkey while Access still protects `/api`).

Ship Worker + UI:

```bash
dotnet publish -c Release --project ../OpenLine.WebClient/OpenLine.WebClient.csproj
npx wrangler deploy
npx wrangler pages deploy ../OpenLine.WebClient/bin/Release/net10.0/publish/wwwroot --project-name YOUR_PAGES_PROJECT
```

**App:** `https://your-domain.example` (Pages + Worker `/api` and `/twilio` routes). Fallback: `https://your-worker.workers.dev`.

**Twilio webhooks** (HTTP POST). Leave these on workers.dev until section 4’s curl check against your custom domain passes:

| Setting | URL until the custom-domain check passes |
| --- | --- |
| Number → A call comes in | `https://your-worker.workers.dev/twilio/voice/incoming` |
| Number → A message comes in | `https://your-worker.workers.dev/twilio/sms/incoming` |
| TwiML App → Voice Request URL | `https://your-worker.workers.dev/twilio/voice/outbound` |
| Optional status callback | `https://your-worker.workers.dev/twilio/voice/status` |

After POST `https://your-domain.example/twilio/voice/incoming` returns `403` from the Worker (not `302` to Access), set the same four fields to `https://your-domain.example/twilio/...` with those paths. In the Twilio console that is Phone Numbers → your number (Voice “A call comes in”, Messaging “A message comes in”) and Voice → TwiML Apps → the app in `TWILIO_TWIML_APP_SID` (Voice Request URL). Method stays **HTTP POST**.

Confirm `observability.enabled` and `observability.traces.enabled` remain `true` in `wrangler.jsonc` (already set).

## API (JSON, Access or app token)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/login/app` | Access passkey login for Android. Mints a long-lived app token and redirects to `openline://auth`. Same handler as `/api/app-login`. |
| POST | `/api/logout` | Revokes the `Authorization: Bearer` app token (no-op for cookie/service-token sessions) |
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
- CPU budget is tight (~10 ms on the free bundled model). Voicemail recordings (max 180s) are read into an ArrayBuffer then stored in R2 — Twilio media is often chunked with no Content-Length, which R2 `put()` rejects. The Worker does not transcode audio. Gemini calls are `fetch` (I/O), and replies are short text.
