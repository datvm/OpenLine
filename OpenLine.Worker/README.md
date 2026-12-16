# OpenLine Worker

Cloudflare Worker backend for OpenLine. D1 is the call/message authority. Voicemail audio is stored in R2. The web UI is gated by Cloudflare Access. After an Access passkey login, the Worker can mint a long-lived app token for the Android client so the phone does not rely on a short-lived `CF_Authorization` cookie.

## Prerequisites

- Node.js 22 (22.13+ for `npm test`)
- .NET SDK 10.0.x to publish the web client
- A Cloudflare account on the **Workers Free** plan (D1 + R2 only; no Durable Objects, KV, or Containers)
- A Twilio account (number + TwiML App) **or** a SignalWire Space (number + Compatibility Application). The default provider is `twilio`. Do not mix both in one household.
- Wrangler from this package (`npx wrangler` after `npm ci`). Humans: `npx wrangler login`. Production redeploys: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` instead (section 9).

```bash
cd OpenLine.Worker
npm install
```

## 1. Create D1 and apply the schema

```bash
npx wrangler d1 create openline
```

Copy the returned `database_id` into `wrangler.jsonc` (`d1_databases[0].database_id`, committed as `REPLACE_WITH_D1_DATABASE_ID`). Then apply the schema. `migrations/0001_initial.sql` creates every table on an empty database; later schema changes add `0002_…` and up:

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

## 3. Secrets and operator config

Wrangler holds only what must exist before anyone can sign in. Everything else is set by a household owner on the **web** Settings page and stored in D1 (`operator_config`). The Android app does not include that UI.

| Name | Kind | Notes |
| --- | --- | --- |
| `TEAM_DOMAIN` | `vars` | `https://<your-team>.cloudflareaccess.com`. JWT issuer + JWKS host. Belongs to the Zero Trust account, so it survives recreating Access applications. |
| `POLICY_AUD` | `vars` | Audience (AUD) tag of the **OpenLine** login Access application (not a bypass app). Changes whenever that application is recreated. |
| `OPERATOR_SECRET_KEY` | secret, **required** | 32+ characters. Encrypts the secret operator fields in D1 (AES-256-GCM). Without it, Settings can save public fields but refuses secrets. Changing or losing it makes stored secrets unreadable: Settings lists them and you enter them again. Already set in production and survives `wrangler deploy`. Do not put a new value on a routine deploy. |
| `ACCESS_CLIENT_ID` / `ACCESS_CLIENT_SECRET` | secret, optional | Household Access **service token** so Android can call `/api` while Access still protects it (Android path A below). Skip if you Bypass `/api*`. |

```bash
openssl rand -base64 32 | npx wrangler secret put OPERATOR_SECRET_KEY
# Optional, Android path A only:
npx wrangler secret put ACCESS_CLIENT_ID
npx wrangler secret put ACCESS_CLIENT_SECRET
```

### Household owners

Access passkey and email OTP JWTs have **no Owner claim**. Owner is `users.role` in D1. The first person to sign in becomes owner (a non-email Access service token never does). Owners add or remove owners in Settings; the last owner cannot be removed. Sign in yourself right after the first deploy, before you add the rest of the household to the Access policy.

If every owner is lost, promote someone from the command line:

```bash
npx wrangler d1 execute openline --remote --command "UPDATE users SET role = 'owner' WHERE email = 'you@example.com'"
```

### Operator settings (owner web Settings, stored in D1)

Settings → **Operator settings** edits these. Secret fields are write-only: the API returns only whether each one is set and where it comes from, never the value. Blank keeps a stored secret; **Remove** deletes it.

A Worker variable or secret with the same name **overrides** D1 and shows as read-only in Settings. Leave them unset unless you want a value pinned outside the app. Each Worker isolate re-reads `operator_config` at most every 30 seconds, so a save applies at once on the isolate that handled it and within 30 seconds everywhere else.

| Field (env override name) | Notes |
| --- | --- |
| Telephony provider (`TELEPHONY_PROVIDER`) | `twilio` (default) or `signalwire`. One household provider. |
| `TWILIO_ACCOUNT_SID` | `ACxxxxxxxx` |
| `TWILIO_AUTH_TOKEN` | Secret. Account auth token (webhook signatures + REST). |
| `TWILIO_API_KEY` / `TWILIO_API_SECRET` | API Key SID + secret (secret) used to sign Voice Access Tokens |
| `TWILIO_TWIML_APP_SID` | TwiML App SID (`APxxxxxxxx`) whose Voice URL is `/twilio/voice/outbound` |
| `TWILIO_PHONE_NUMBER` | E.164 bootstrap default while the provider is Twilio if the `numbers` table is empty |
| `TWILIO_PUSH_CREDENTIAL_SID` | Twilio Push Credential SID (`CRxxxxxxxx`) for Android FCM CallInvites. Optional for the browser. |
| `TWILIO_PUBLIC_ORIGIN` | Origin for Twilio action/status URLs. Use the workers.dev origin until the custom-domain bypass is proven. Empty means the request's own origin. |
| `SIGNALWIRE_SPACE` | Space subdomain, e.g. `example` → `example.signalwire.com` |
| `SIGNALWIRE_PROJECT_ID` | Compatibility AccountSid / Project ID |
| `SIGNALWIRE_API_TOKEN` | Secret. REST Basic password. |
| `SIGNALWIRE_SIGNING_KEY` | Secret. Webhook HMAC (`X-SignalWire-Signature`). Dashboard **signing key**; do not assume it equals the API token |
| `SIGNALWIRE_PHONE_NUMBER` | E.164 bootstrap default while SignalWire is active if `numbers` is empty |
| `SIGNALWIRE_APPLICATION_SID` | Compatibility Application whose Voice URL is `/signalwire/voice/outbound` (if you use that pattern) |
| `SIGNALWIRE_PUBLIC_ORIGIN` | Origin for SignalWire action/status URLs |
| `VAPID_PUBLIC_KEY` | URL-safe base64 uncompressed P-256 public key (65 bytes) |
| `VAPID_PRIVATE_KEY` | Secret. URL-safe base64 32-byte private scalar (`d`). Changing the VAPID pair invalidates existing browser push subscriptions; each device re-subscribes on its next visit. |
| `VAPID_SUBJECT` | `mailto:you@example.com` |
| `GEMINI_API_KEY` | Secret. Google AI Studio key. Text replies only. Twilio speaks and listens. |

Household lines (`GET`/`PUT /api/numbers`) stay a separate list. `*_PHONE_NUMBER` is bootstrap + fallback, not the live list.

Generate VAPID keys (any Web Push VAPID generator is fine), for example:

```bash
npx web-push generate-vapid-keys
```

For local development copy `.dev.vars.example` to `.dev.vars` and set `OPERATOR_SECRET_KEY`. You can then fill carrier fields in Settings on the local web client, or pin them in `.dev.vars`.

After changing bindings or `.dev.vars` keys:

```bash
npx wrangler types
npm run typecheck
npm test
```

`npm test` needs Node 22.13 or newer because the suite uses `node:sqlite`. Node prints an experimental SQLite warning on each run. `npm run typecheck` also checks `test/` via `tsconfig.test.json`.

## 4. Cloudflare Access

`/api/*` and the Pages UI require Access. `/twilio/*` and `/signalwire/*` must stay public so the carrier can POST webhooks (signatures are verified with `X-Twilio-Signature` or `X-SignalWire-Signature`). Worker routes in `wrangler.jsonc` do not bypass Access. Do not put Bypass on the login app. Do not turn on account-level Worker Access.

Create Access applications on your team (`https://<your-team>.cloudflareaccess.com`):

| Application | What it covers | Policy |
| --- | --- | --- |
| **OpenLine** (login) | `your-domain.example`, `your-worker.workers.dev`, and the Pages hostnames | Allow household members. Identity providers: One-time PIN and Passkeys (or your choice). |
| **OpenLine Twilio webhooks** (bypass) | `your-worker.workers.dev/twilio*` (add the custom hostname later) | Bypass, Everyone |
| **OpenLine SignalWire webhooks** (bypass, or extra destinations on the Twilio bypass app) | `your-worker.workers.dev/signalwire*` and later `your-domain.example/signalwire*` | Bypass, Everyone |

Set `vars.POLICY_AUD` in `wrangler.jsonc` to the **OpenLine** (login) application's audience (Access → Applications → OpenLine → Overview → Application Audience (AUD) Tag). Do not copy the bypass application's audience into `POLICY_AUD`. Set `TEAM_DOMAIN` to `https://<your-team>.cloudflareaccess.com`.

The Worker prefers a Worker-issued Android app token (`Authorization: Bearer oln_…`) when present, then `ctx.access.getIdentity()` for the signed-in email, then `Cf-Access-Jwt-Assertion` or the `CF_Authorization` cookie, verified with `POLICY_AUD` and `TEAM_DOMAIN`. Access passkey / one-time PIN tokens include `aud`, `email`, `iss`, `sub`, and related identity fields — **not** an Owner claim. Users upsert on first seen. The first user gets `users.role = owner`; later users are `member` (see Household owners in section 3). Owners manage roles and operator config on the web client (`GET`/`PUT /api/users`, `GET`/`PUT /api/operator`). `/twilio/*` and `/signalwire/*` never call that check. `wrangler.jsonc` includes `access.dev` so `wrangler dev` simulates `dev@localhost` (that local user becomes owner on first request). Remove that block to test unauthenticated 401s.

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

App tokens live in D1 (`app_tokens`, created by the schema in section 1). A leftover pasted service token in the Android app still works if Access remains on `/api` (path A). Path B conflicts with that edge check; use passkey login instead.

### Bypass `/twilio*` and `/signalwire*` on your custom domain

`https://your-worker.workers.dev/twilio/voice/incoming` should reach the Worker (GET `405`, unsigned POST `403`) once the workers.dev destination is on the bypass app. The same path on `https://your-domain.example` will `302` to Access until you add that hostname. Prefer extra `/signalwire*` destinations on the same bypass app (or a sibling with the same Bypass / Everyone policy). Do not put a Bypass policy on **OpenLine** (that application has no path, so Everyone would open the UI and `/api`).

1. Zero Trust → **Access controls** → **Applications** (older nav: Access → Applications).
2. Open **OpenLine Twilio webhooks** → **Edit**.
3. Add a public hostname and leave the existing `your-worker.workers.dev/twilio*` row in place:
   - Subdomain: your app subdomain
   - Domain: your zone (the apex of `your-domain.example`)
   - Path: `twilio*`
   - The saved destination string must be `your-domain.example/twilio*` (same `twilio*` suffix that already works on workers.dev). A path of `twilio` without `*` does not match `/twilio/voice/incoming`.
4. Keep the only policy as **Bypass Twilio webhooks**: action **Bypass**, Include **Everyone**. Do not add an Allow policy on this application.
5. Save the application. [`access/twilio-webhook-bypass.jsonc`](access/twilio-webhook-bypass.jsonc) is a shape example — replace the hostnames with yours. An API update replaces the whole application, so a PUT must send every destination and the existing policy `id` (read them from the API first; the example carries none).
6. Add the same Bypass destinations for `signalwire*` (`your-worker.workers.dev/signalwire*` and later `your-domain.example/signalwire*`) on that app or a sibling. Shape: [`access/signalwire-webhook-bypass.jsonc`](access/signalwire-webhook-bypass.jsonc).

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

Pass: the POST status is `403` and the response has no `Location` header (the Worker rejected the missing signature). GET is `405` with `Allow: POST`. `/api/me` is still `302` (or `401` from the Worker if you Bypass `/api*` for Android path B). Then switch the four console URLs in section 8. Child callbacks (`/twilio/voice/dial-complete`, `/twilio/voice/status`, `/twilio/voice/recording`, or the `/signalwire` twins) are built from the Twilio / SignalWire public origin in Operator settings when set.

Prove SignalWire the same way before pointing numbers at it:

```bash
curl -sI -X POST https://your-worker.workers.dev/signalwire/voice/incoming
curl -sI -X POST https://your-domain.example/signalwire/voice/incoming
```

Expect Worker **403**, no Access `Location`. Unsigned POSTs must not be accepted. If the SignalWire signing key is missing, that prefix returns **503**.

### Household login

On application **OpenLine**, add an Allow policy (email selector) for household members. Choose identity providers (One-time PIN and Passkeys work well). Add addresses on that policy in the dashboard. Do not commit email addresses to git.

## 5. Carrier number, TwiML / Compatibility App, household lines

HTTP method: **POST**. The carrier signs the full URL, so the console host must be the host that answered the curl check above. **Every** household number on the active provider uses the **same** four URLs. The webhook `To` is the line that rang; outbound `From` is the line the user picked.

| Role | Twilio (keep) | SignalWire (add) |
| --- | --- | --- |
| Inbound voice | `/twilio/voice/incoming` | `/signalwire/voice/incoming` |
| Dial action | `/twilio/voice/dial-complete` | `/signalwire/voice/dial-complete` |
| Status | `/twilio/voice/status` | `/signalwire/voice/status` |
| Recording | `/twilio/voice/recording` | `/signalwire/voice/recording` |
| Outbound app | `/twilio/voice/outbound` | `/signalwire/voice/outbound` |
| Device join | Twilio Dial Client | `/signalwire/voice/join-device` |
| SMS in / status | `/twilio/sms/incoming`, `/sms/status` | `/signalwire/sms/incoming`, `/sms/status` |
| Relay WS | `/twilio/voice/relay` | omit (assistant is Twilio-only) |

Section 8 has the production hosts. Until the custom-domain curl check passes, keep webhooks on `https://your-worker.workers.dev`. After it passes, use `https://your-domain.example`.

D1 `numbers` (`e164`, `label`, `is_default`) is the live list. Seed on first request from `TWILIO_PHONE_NUMBER` or `SIGNALWIRE_PHONE_NUMBER`. Inbound `To` that is not listed still parks and is upserted unlabeled. Outbound `from` that is missing uses the default; unknown From is HTTP 400. Inbox threads stay `conversations.peer_e164 UNIQUE` — two household lines talking to the same person share one thread. D1 columns `twilio_call_sid` / `twilio_sid` stay as opaque provider SIDs.

## Incoming calls (park then answer)

PSTN inbound is **not** simulring. `POST /twilio/voice/incoming` inserts a `ringing` row, sends Web Push, and immediately returns TwiML that **parks** the caller on looping hold music. No Client is Dialed, and nobody being Voice-registered does **not** skip to voicemail — late-open browsers can still Answer from sync. Park does **not** use Conference, Enqueue, or a waiting room.

```xml
<Play loop="0">{holdMusicUrl}</Play>
```

Ring timeout is a `ctx.waitUntil` task (`scheduler.wait`, chunked at 30s so the isolate does not busy-spin). After `ring_timeout_sec`, if D1 is still `ringing`, the Worker claims `ringing` → `no-answer` and Twilio `calls(sid).update`s the parent with the same Say+Record TwiML as `mayRecordVoicemail` / `voicemailRecordTwiml`. If the row is already `in-progress`, `canceled`, or `voicemail`, the task does nothing.

`/twilio/voice/dial-complete` is the Dial `action` after **Answer** (the winner is Dialed as one Client) and leftover Gather/Dial statuses from older park TwiML. If the row is still `ringing` → Say+Record voicemail. If already claimed → empty TwiML (do not kill Alice or an in-progress Record). Caller hangup uses the existing status callback.

**Answer** is the only Dial. `POST /api/calls/:sid/answer` with `X-OpenLine-Client` claims `ringing` → `in-progress` for that identity (0 rows → 409, **no** REST update). On success:

- **Twilio:** the Worker updates the parent Call with `<Dial>` of **that one** Client (`answerOnBridge`, `timeout=20`, `action=dial-complete`, Client `statusCallback`, `<Parameter name="parentCallSid"/>`). The browser arms auto-accept for the next Twilio incoming (or `accept()`s if it is already present).
- **SignalWire:** cXML `<Dial>` has no Client noun, and Fabric SAT is not Verto. On SAT mint the Worker lists Fabric subscriber resources, matches `subscriber.email` to the SAT `reference` (not SAT `subscriber_id`, which may be the inner id), and stores that resource's `canonical_uri` on `clients.fabric_address`. If no resource matches, it `POST`s `/api/fabric/resources/subscribers`. Answer **checks** `fabric_address` before claiming (`409` if missing, caller stays parked). On success it REST-creates a call to that address whose Voice URL is `/signalwire/voice/join-device`, then redirects the PSTN parent into the same named `<Conference>`. The device-leg status callback is tagged `?parent=` so a 20s no-answer sends the parent to voicemail. **Merge gate:** live Space smoke that list-by-email stores a callable address, Answer rings that client, and a missed device hits Record.

If that Dial never connects, the action hangs up the parent. Hangup, park timeout, and recording fetch use the **provider stored on the call row** (and the webhook path prefix), not the live household provider, so an in-flight Twilio SID still talks to Twilio after cutover. Recording URLs are allowlisted (`api.twilio.com` / `recordings.twilio.com`, or `{space}.signalwire.com`).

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

Workers Free cannot run Gemini Live audio (no Durable Objects). Speech stays on Twilio. There is no cXML ConversationRelay on SignalWire; `POST /api/calls/:sid/bot` returns **501** without claiming the call when the provider is SignalWire. On Twilio, that route claims `ringing` → `bot` and REST-updates the parent Call:

```xml
<Connect action="{origin}/twilio/voice/relay-action">
  <ConversationRelay url="wss://{host}/twilio/voice/relay" ...>
    <Parameter name="callSid" value="{sid}"/>
  </ConversationRelay>
</Connect>
```

Twilio transcribes the caller and speaks text tokens (`ttsProvider` Google, `transcriptionProvider` Google). The Worker WebSocket (`/twilio/voice/relay`, signature-checked, not Access) sends those prompts to Gemini (`GEMINI_API_KEY`, model `gemini-2.5-flash`) and returns a short spoken line. `users.agent_prompt` is the signed-in user's instructions (`GET`/`PUT /api/me` field `agentPrompt`). A line `Greeting: ...` is the Twilio `welcomeGreeting`; otherwise the greeting uses the user's name. Turns are stored in `agent_turns` and shown in the app (`GET /api/calls/:sid/transcript`).

Takeover does not start a new PSTN call. Answer while `bot` claims `bot` → `in-progress` and replaces ConversationRelay with `<Dial><Client>` for that device. `applicationReconnect="true"` reloads turns from D1 if the Worker socket drops.

Create a **Standard API Key** (not Restricted) for Access Tokens. The TwiML App SID goes in `TWILIO_TWIML_APP_SID`.

## 6. Pages UI

Host the Blazor UI on Cloudflare Pages. Worker routes on the same hostname handle `/api/*`, `/twilio/*`, and `/signalwire/*` (`routes` in `wrangler.jsonc`). `_redirects` is for Pages SPA fallback only. Wrangler 4.17x still uploads a root `_redirects` as Worker assets even when it is listed in `.assetsignore`; Cloudflare then rejects the Worker deploy (`Invalid _redirects configuration: Line 10: Infinite loop`). Copy `wwwroot`, delete `_redirects`, and `npx wrangler deploy --assets <copy>`. Pages deploy uses the original `wwwroot` (keep `_redirects`). The web client loads **one** voice SDK from `GET /api/voice/token` `provider` (Twilio Voice JS or `@signalwire/js`). Audio never enters Blazor WASM.

Before each UI deploy:

```bash
dotnet publish -c Release --project ../OpenLine.WebClient/OpenLine.WebClient.csproj -p:EnableSourceControlManagerQueries=false
npx wrangler pages deploy ../OpenLine.WebClient/bin/Release/net10.0/publish/wwwroot --project-name YOUR_PAGES_PROJECT
```

Worker deploy of the same publish directory (section 8 step 6, section 9): copy `wwwroot`, `rm` `_redirects`, then `npx wrangler deploy --assets <copy>`.

The Worker can also serve the same WASM on `https://your-worker.workers.dev` as a fallback.

Locally, the Worker allows CORS from Blazor on `localhost` / `127.0.0.1` ports `5xxx` and `7xxx`. Production on your custom domain is same-origin.

## 7. Run locally

```bash
cp .dev.vars.example .dev.vars   # set OPERATOR_SECRET_KEY; carrier values are optional
npx wrangler d1 migrations apply openline --local
npx wrangler dev
```

The API is at `http://localhost:8787/api/...` with the simulated Access user `dev@localhost`, who becomes owner on the first request. Run the Blazor client with `dotnet run --project OpenLine.WebClient --launch-profile http` (http://localhost:5298). In Development it calls this Worker via `wwwroot/appsettings.Development.json` (`ApiBaseUrl`: `http://localhost:8787/`). Carriers cannot reach localhost unless you tunnel; use a deployed Worker for real calls/SMS.

## 8. Fresh deploy

From an empty Cloudflare account (no D1, R2, Worker, Pages project, or Access applications for OpenLine). The zone (`lukevo.com` in the committed `routes`) and the Zero Trust team must already exist. Run from `OpenLine.Worker` unless noted.

1. **Tools.** Node 22, .NET SDK 10.0.x, `npm ci`, `npx wrangler login`.
2. **Hostnames.** If you are not deploying to `openline.lukevo.com`, change the four `routes` patterns and `zone_name` in `wrangler.jsonc`, the hostnames in `access/*.jsonc`, and `DEFAULT_BASE` in the Android `SessionStore.kt`.
3. **D1.** `npx wrangler d1 create openline`, paste the printed id over `REPLACE_WITH_D1_DATABASE_ID` in `wrangler.jsonc`, then:
   ```bash
   npx wrangler d1 migrations apply openline --remote
   ```
   This applies `0001_initial.sql` and records it in `d1_migrations`. Re-running prints "No migrations to apply".
4. **R2.** `npx wrangler r2 bucket create openline-voicemail` (or let the first deploy create it; enable R2 in the dashboard if that fails with `10042`).
5. **Access** (section 4). Create the **OpenLine** login application for the custom hostname, the `*.workers.dev` hostname, and the Pages hostnames, with an Allow policy that lists **only your own email** for now. Copy its AUD tag over `REPLACE_WITH_OPENLINE_ACCESS_APP_AUD` in `wrangler.jsonc`; check `TEAM_DOMAIN`. Create the webhook Bypass application for `/twilio*` and `/signalwire*` on workers.dev (add the custom hostname after the curl check). Optionally the `/api*` Bypass for Android path B.
6. **Worker.** Publish the client, then deploy assets **without** `_redirects` (section 6):
   ```bash
   dotnet publish -c Release ../OpenLine.WebClient/OpenLine.WebClient.csproj -p:EnableSourceControlManagerQueries=false
   PUBLISH=../OpenLine.WebClient/bin/Release/net10.0/publish/wwwroot
   WORKER_ASSETS=$(mktemp -d)
   cp -a "$PUBLISH"/. "$WORKER_ASSETS"/
   rm -f "$WORKER_ASSETS/_redirects"
   npx wrangler deploy --assets "$WORKER_ASSETS"
   openssl rand -base64 32 | npx wrangler secret put OPERATOR_SECRET_KEY
   ```
   Keep a copy of that key in your password manager; D1 secrets cannot be recovered without it. Android path A also needs `ACCESS_CLIENT_ID` / `ACCESS_CLIENT_SECRET` (section 3). Set `OPERATOR_SECRET_KEY` only on this first deploy.
7. **Pages UI.**
   ```bash
   npx wrangler pages project create YOUR_PAGES_PROJECT --production-branch main
   npx wrangler pages deploy ../OpenLine.WebClient/bin/Release/net10.0/publish/wwwroot --project-name YOUR_PAGES_PROJECT
   ```
   Then Pages → the project → **Custom domains** → add your custom hostname. Worker `routes` on that hostname still take `/api`, `/twilio`, `/signalwire`, and `/login`.
8. **Claim owner.** Open `https://your-domain.example`, sign in, and confirm Settings shows **Role: Owner**. Only then add household members to the Access Allow policy.
9. **Operator settings.** As owner, fill Settings → Operator settings: provider, carrier SIDs and secrets, public origin (`https://your-worker.workers.dev` until the custom-domain bypass passes), VAPID keys (`npx web-push generate-vapid-keys`), Gemini key. Add household lines under Household numbers.
10. **Carrier webhooks** (below) and the curl checks in section 4.

That is the whole Worker configuration: two committed `vars` (`TEAM_DOMAIN`, `POLICY_AUD`) and one secret (`OPERATOR_SECRET_KEY`), plus the optional Android service token. Missing **active-provider** fields return 503 on tokens/SMS/REST/webhooks, not a crash on `/api/me`.

Later deploys of **this** household: section 9. Do not run `wrangler secret put OPERATOR_SECRET_KEY`.

Later deploys of your own account (Worker assets without `_redirects`, section 6):

```bash
npx wrangler d1 migrations apply openline --remote   # new migrations, if any
dotnet publish -c Release ../OpenLine.WebClient/OpenLine.WebClient.csproj -p:EnableSourceControlManagerQueries=false
PUBLISH=../OpenLine.WebClient/bin/Release/net10.0/publish/wwwroot
WORKER_ASSETS=$(mktemp -d)
cp -a "$PUBLISH"/. "$WORKER_ASSETS"/
rm -f "$WORKER_ASSETS/_redirects"
npx wrangler deploy --assets "$WORKER_ASSETS"
npx wrangler pages deploy "$PUBLISH" --project-name YOUR_PAGES_PROJECT
```

**App:** `https://your-domain.example` (Pages + Worker `/api`, `/twilio`, and `/signalwire` routes). Fallback: `https://your-worker.workers.dev`. `preview_urls: true` also publishes `https://<version>-<worker>.workers.dev` **without Access** (the UI loads; `/api` still needs auth).

**Carrier webhooks** (HTTP POST). Leave these on workers.dev until section 4’s curl check against your custom domain passes.

| Setting | URL until the custom-domain check passes |
| --- | --- |
| Number → A call comes in | `https://your-worker.workers.dev/twilio/voice/incoming` |
| Number → A message comes in | `https://your-worker.workers.dev/twilio/sms/incoming` |
| TwiML App → Voice Request URL | `https://your-worker.workers.dev/twilio/voice/outbound` |
| Optional status callback | `https://your-worker.workers.dev/twilio/voice/status` |

After POST `https://your-domain.example/twilio/voice/incoming` returns `403` from the Worker (not `302` to Access), set the same four fields to `https://your-domain.example/twilio/...` with those paths. In the Twilio console that is Phone Numbers → your number (Voice “A call comes in”, Messaging “A message comes in”) and Voice → TwiML Apps → the TwiML App SID from Operator settings (Voice Request URL). Method stays **HTTP POST**.

Observability is enabled in `wrangler.jsonc` (100% sampling). How to read logs: section 9.

## 9. Production deploy

Redeploy the existing **Luke Vo** Cloudflare account. Do not create D1, R2, Access applications, or a new `OPERATOR_SECRET_KEY`. That Worker secret is already set and survives redeploys; putting a new value makes stored operator secrets unreadable. Carrier, VAPID, and Gemini config live in D1 (Settings → Operator settings).

This section is the source for unattended production deploys (Cursor/Grok Build cloud agent or human).

### Auth and toolchain

The cloud agent environment provides `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (Luke Vo account). A human exports the same names. The token can also see another account, so `CLOUDFLARE_ACCOUNT_ID` **must** be set. Never print or commit either value. Wrangler reads them from the environment; `npx wrangler login` is not required.

Minimum token permissions for routine deploys:

- Account **Workers Scripts** Edit
- Zone **Workers Routes** Edit (`lukevo.com`)
- Account **D1** Edit
- Account **Cloudflare Pages** Edit

**R2** Edit only if creating the bucket (not a routine deploy). **Access** is not needed for routine deploys.

Toolchain: Node 22, .NET SDK 10.0.x, and the `wrangler` version in `OpenLine.Worker/package.json` (`npx wrangler` after `npm ci`). This repo uses SHA-256 git objects; `dotnet publish` needs `-p:EnableSourceControlManagerQueries=false` (same as CI).

### Resources (not secret)

| Resource | Value |
| --- | --- |
| Worker | `openline` — `openline.lukevo.workers.dev` and routes on `openline.lukevo.com` |
| Pages | `openline` — `openline-4pt.pages.dev`, custom domain `openline.lukevo.com` |
| D1 | `openline`, id `3b32e981-1145-4183-85f3-043fa1c72431` |
| R2 | `openline-voicemail` |
| Access login app AUD | `99891f7d3f0d964ab85353bb45f3d47e292a1c3c811c0a63504f74e56d17f84f` |

Neither the D1 id nor the AUD is secret. `wrangler.jsonc` still has placeholders `REPLACE_WITH_D1_DATABASE_ID` and `REPLACE_WITH_OPENLINE_ACCESS_APP_AUD`. Substitute the values above in the working tree before `wrangler d1` / `wrangler deploy`. Do not commit the dirty file; committing the real ids is the planned fix.

`preview_urls: true` publishes `https://<version>-openline.lukevo.workers.dev` **without Access**. The UI loads there; `/api` still needs auth. Do not share versioned preview URLs.

### Steps

Run from `OpenLine.Worker`. Do **not** run `wrangler secret put OPERATOR_SECRET_KEY`.

```bash
# CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set. Do not echo them.
npm ci

# Working tree only — do not git add wrangler.jsonc.
sed -i \
  -e 's/REPLACE_WITH_D1_DATABASE_ID/3b32e981-1145-4183-85f3-043fa1c72431/' \
  -e 's/REPLACE_WITH_OPENLINE_ACCESS_APP_AUD/99891f7d3f0d964ab85353bb45f3d47e292a1c3c811c0a63504f74e56d17f84f/' \
  wrangler.jsonc

# Only when OpenLine.Worker/migrations/ has a file not yet applied remotely.
npx wrangler d1 migrations apply openline --remote

dotnet publish -c Release ../OpenLine.WebClient/OpenLine.WebClient.csproj \
  -p:EnableSourceControlManagerQueries=false

PUBLISH=../OpenLine.WebClient/bin/Release/net10.0/publish/wwwroot

# Wrangler 4.17x uploads root `_redirects` in Worker assets despite .assetsignore.
# Pages still needs that file. Deploy the Worker from a copy without it.
WORKER_ASSETS=$(mktemp -d)
cp -a "$PUBLISH"/. "$WORKER_ASSETS"/
rm -f "$WORKER_ASSETS/_redirects"

npx wrangler deploy --assets "$WORKER_ASSETS"
npx wrangler pages deploy "$PUBLISH" --project-name openline
```

### Smoke

Inbound webhook path is `/<provider>/voice/incoming` (not `/inbound`).

```bash
curl -sI https://openline.lukevo.com
# 302 to Access (lukevo.cloudflareaccess.com)

curl -sI https://openline.lukevo.com/api/me
# 401

# Active provider. Twilio:
curl -sI -X POST https://openline.lukevo.com/twilio/voice/incoming
# 403, or 503 if Twilio is not configured.
# If SignalWire is active: POST .../signalwire/voice/incoming instead (same 403 / 503).
```

### Logs

Observability is enabled in `wrangler.jsonc` (100% sampling). Dashboard: Workers & Pages → **openline** → Observability (or Logs). Live:

```bash
npx wrangler tail openline --format pretty
npx wrangler tail openline --format pretty --status error
```

## API (JSON, Access or app token)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/login/app` | Access passkey login for Android. Mints a long-lived app token and redirects to `openline://auth`. Same handler as `/api/app-login`. |
| POST | `/api/logout` | Revokes the `Authorization: Bearer` app token (no-op for cookie/service-token sessions) |
| GET/PUT | `/api/me` | Profile + `agentPrompt` + notify / DND / ring timeout / household `holdMusicUrl` + `provider` + `defaultE164` + `role` / `isOwner` |
| GET | `/api/users` | Owner only. Household members `{ users: [{ email, name, role, createdAt }] }` |
| PUT | `/api/users` | Owner only. `{ email, role: "owner" \| "member" }`. Creates the user if needed. 409 if it would leave zero owners |
| GET/PUT | `/api/operator` | Owner only, web Settings. Public fields as strings, secrets only as `{field}Set`; `sources` says `env`, `db`, or `unset` per field; plus `secretKeyConfigured` and `unreadableSecrets`. PUT: a blank secret keeps the stored value, a blank public field deletes it, `clear: [field…]` deletes named fields. Secrets need `OPERATOR_SECRET_KEY` (503 otherwise) |
| GET/PUT | `/api/numbers` | Household lines `{ provider, defaultE164, numbers: [{ e164, label, isDefault }] }`. PUT replaces the list; exactly one default |
| POST/GET | `/api/clients` | Register / list household clients |
| DELETE | `/api/clients/:id` | Revoke (`revoked_at`) |
| PUT | `/api/clients/:id/push` | `{ endpoint, p256dh, auth }` |
| PUT | `/api/clients/:id/voice-active` | `{ active: true\|false }` — owning user only; sets `voice_active_at` |
| POST | `/api/calls/:sid/answer` | Claim ringing → `in-progress`, or bot → `in-progress` (take over). Header `X-OpenLine-Client` required. 409 if lost. SignalWire: 409 before claim if the device has no stored `fabric_address`. |
| POST | `/api/calls/:sid/bot` | Claim ringing → `bot` and start ConversationRelay (Twilio). **501** on SignalWire before claim. Header `X-OpenLine-Client` required. 409 if lost. |
| POST | `/api/calls/:sid/hangup` | Ringing or bot → cancel everyone; in-progress only if identity is `answered_by_identity`. 409 otherwise. |
| POST | `/api/calls/:sid/voicemail` | Ringing → voicemail + parent TwiML Record. In-progress and bot are 409. |
| GET | `/api/calls/:sid/transcript` | Assistant and caller lines for that call. |
| GET | `/api/sync?since=<iso>` | Delta of conversations (new messages or household read), messages (including delivery updates), calls, voicemails (including listened), and `removedVoicemailIds` |
| GET | `/api/conversations` | Ordered by `lastMessageAt` desc. `unread` is household-seen: an inbound message newer than `lastReadAt` |
| POST | `/api/conversations/:id/read` | Sets household `last_read_at`. Any member opening the thread marks it seen for everyone |
| GET | `/api/conversations/:id/messages` | Thread. Outbound messages include `deliveryStatus` (`queued`, `sending`, `sent`, `delivered`, `undelivered`, `failed`) |
| POST | `/api/sms` | `{ to, body, from? }` via the active provider. Omit `from` → default household line. Unknown `from` is 400. Always stores a row. Immediate failure is `deliveryStatus: failed` (HTTP 201) with `errorMessage`. Success stores the provider status and requests `{prefix}/sms/status` |
| GET | `/api/calls` | Recent first, limit 100 |
| POST | `/api/calls/outbound` | Removed (410). Do not insert client-supplied CallSids. |
| POST | `/api/calls/place` | SignalWire only: `{ to, from? }`. REST-creates a Compatibility call to the stored `clients.fabric_address` whose Url is `/signalwire/voice/outbound?Dest=&Identity=` (query only). 409 on Twilio or if the device has not registered a Fabric address. |
| GET | `/api/voice/token` | Header `X-OpenLine-Client: <identity>` or `?identity=`. Returns `{ token, identity, ttlSec, provider }`. Twilio JWT VoiceGrant or SignalWire Fabric SAT keyed to `clients.identity` |
| GET | `/api/voicemails` | Includes `fromE164` and `listenedAt` (null until played) |
| GET | `/api/voicemails/:id/audio` | Streams from R2 |
| POST | `/api/voicemails/:id/listened` | Household listened flag. First play wins |
| DELETE | `/api/voicemails/:id` | Deletes the R2 object, then the D1 row. Other devices learn via `removedVoicemailIds` |
| GET | `/api/push/vapid` | `{ publicKey }` |

## Workers Free limits

- No Durable Objects, KV, Queues, Workflows, or Containers. The assistant uses ConversationRelay (text over a Worker WebSocket), not a media bridge. Do not add a media mixer for SignalWire.

## Twilio → SignalWire cutover

Never delete Twilio config. Rolling back is switching the provider back to Twilio in Operator settings, with Twilio webhooks still configured.

1. Ship the adapter with default `twilio`. Existing production does not move. Seed `numbers` from `TWILIO_PHONE_NUMBER`.
2. Create a SignalWire Space, project token, signing key, number(s), Compatibility Application (`VoiceUrl` = `/signalwire/voice/outbound`).
3. Put SignalWire secrets in Operator settings (D1). Leave Twilio config in place.
4. Bypass + curl-prove `/signalwire/voice/incoming` on workers.dev, then the custom domain.
5. Point **every** SignalWire number at the same `/signalwire/…` URLs. Place a test inbound/outbound/SMS/voicemail.
6. Set the provider to SignalWire in Operator settings. Add lines in Settings (or let inbound upsert). Clients pick up `provider` on the next token (reload web; Android re-register).
7. Extra lines: buy/port on SignalWire, same webhooks, add in Settings, pick From on compose/keypad.
8. Keep the Twilio number parked or cancel later. No SID backfill. In-flight Twilio CallSids stay on `calls.provider=twilio` so hangup/recording/park timeout keep using Twilio REST even after the provider is SignalWire. SignalWire webhooks require `SIGNALWIRE_SIGNING_KEY` (the API token is not a fallback).

Porting a DID between vendors is **ops**, outside the Worker. After adding a number in the carrier console, add it in OpenLine Settings (or let the first inbound upsert it, then set default/label).
- CPU budget is tight (~10 ms on the free bundled model). Voicemail recordings (max 180s) are read into an ArrayBuffer then stored in R2 — Twilio media is often chunked with no Content-Length, which R2 `put()` rejects. The Worker does not transcode audio. Gemini calls are `fetch` (I/O), and replies are short text.
