# OpenLine SignalWire test call

Small .NET console with two modes:

| Mode | What it does |
| --- | --- |
| **Outbound** (default) | `Calls.create` **from** a SignalWire DID **to** a Twilio OpenLine household DID. Play an MP3 on the caller leg; save SignalWire’s recording. |
| **Inbound** (`inbound`) | Listen on the SignalWire DID. When a call arrives, answer (parked, not realtime OpenLine), record, save `.mp3` / `.wav`. |

Outbound only calls SignalWire Compatibility (LaML) `POST /Calls.json`. It does **not** change a number’s Voice URL. OpenLine inbound still hits the existing Twilio webhooks (`/twilio/voice/incoming`).

Inbound **does** temporarily point the **SignalWire** number’s Voice URL at a local HTTP webhook (cloudflared quick tunnel). It restores that Voice URL on exit when the original handler was LaML (`laml_webhooks` or `laml_application`).

## Do not retarget Twilio household DIDs

**Never** change Voice URL / “A call comes in” on:

- `+14314444467`
- `+14314444627`

Those stay on OpenLine (`/twilio/voice/incoming`). This console refuses to update a number whose E.164 matches either DID. Inbound retarget is SignalWire `From` only.

Do not attach a SignalWire test Resource / Click to Test / SIP endpoint as the inbound handler on any OpenLine Twilio number.

## Setup

From this directory:

```bash
cd OpenLine.SignalWireTestCall
dotnet user-secrets set "SignalWire:SpaceUrl" "https://YOURSPACE.signalwire.com"
dotnet user-secrets set "SignalWire:ProjectId" "your-project-id"
dotnet user-secrets set "SignalWire:ApiToken" "your-api-token"
dotnet user-secrets set "SignalWire:From" "+1XXXXXXXXXX"
dotnet user-secrets set "SignalWire:To" "+14314444467"
```

`SpaceUrl` can be the Space origin (`https://YOURSPACE.signalwire.com`) or host (`YOURSPACE.signalwire.com`). If you prefer just the subdomain, set `SignalWire:Space` instead (`YOURSPACE`) and leave `SpaceUrl` empty. Dashboard: **API** → Project ID + API token (Basic auth).

`From` = your purchased SignalWire DID. `To` = a Twilio household DID for **outbound** only (`+14314444467` or `+14314444627`). They must differ.

Token scopes:

- **Calling** — place outbound calls; download recordings may also need **Management**
- **Numbers** — inbound mode, so the app can GET/POST `IncomingPhoneNumbers` (retarget + restore)

Non-secret defaults live in `appsettings.json`. User secrets override the same keys. Do not put real tokens in git.

## Outbound (SW → Twilio)

Register OpenLine (web or Android, mic allowed) against the **Twilio** household. Then:

```bash
dotnet run --project OpenLine.SignalWireTestCall
```

Or from this folder: `dotnet run`. Press Enter to place the call (or `dotnet run --project OpenLine.SignalWireTestCall -- --yes`). Answer on OpenLine, hang up when done. The recording is written under `recordings/` (cwd), e.g. `recordings/{sid}.mp3`.

This does not change Voice URLs. Default Play is Twilio’s public demo MP3. Local file: `PlayPath` + `cloudflared` on PATH, or `PublicBaseUrl`.

Ctrl+C after the call is placed **hangs up the SignalWire parent** (`POST …/Calls/{Sid}` `Status=completed`, then `canceled`) and any other live From→To legs. It does **not** `Calls.create` again. Outbound TwiML is `<Play>` only (no `<Dial>`, no action/status callback that could re-originate). While the parent is up, extra ringing/in-progress legs with the same From/To are hung up so OpenLine does not get another inbound after you hang up or stop the console.

## Inbound (call the SignalWire DID)

Same secrets. `From` is the SignalWire number that should ring. `To` is unused. `cloudflared` on PATH (or `SignalWire:PublicBaseUrl` if you already have a tunnel to this process).

```bash
dotnet run --project OpenLine.SignalWireTestCall -- inbound
```

Skip the confirm: `-- inbound --yes`.

What happens:

1. Serves a webhook on `127.0.0.1` and opens a cloudflared quick tunnel (`*.trycloudflare.com`).
2. Looks up `IncomingPhoneNumbers` for `SignalWire:From`. Refuses if that number is `+14314444467` or `+14314444627`.
3. If the current `call_handler` is LaML (`laml_webhooks` / `laml_application`), POSTs `VoiceUrl` to `{tunnel}/voice` and clears `VoiceApplicationSid` so the webhook is used.
4. You call the SignalWire DID (see below). The webhook answers with a short Say (or one Play if `PlayPath` is set), then `<Record>` until hangup or `InboundMaxLengthSeconds` (default 360). Recording downloads like outbound.
5. Ctrl+C hangs up live inbound CallSids, restores the saved Voice URL / Voice Application SID, and does not Dial. Webhooks after stop return `<Hangup/>` (voice/record action) or 204 (status). Never a `<Dial>` or another `Calls.create`.

If restore cannot be guaranteed (`call_handler` is something other than LaML), the app refuses unless you pass `--retarget-anyway`. `--no-retarget` skips the API change: print the webhook URL and set Voice URL in the SignalWire dashboard yourself, then restore it yourself.

On start it prints the saved Voice URL so you can restore by hand if the process is killed. Dashboard: **Phone Numbers** → the SignalWire DID → Voice webhook. Or LaML `POST IncomingPhoneNumbers/{Sid}.json`.

### How to call the SignalWire DID

While inbound mode is running:

1. **Cell** — dial the SignalWire number (`SignalWire:From`).
2. **TwilioTestCall** — place a Twilio PSTN call **to** the SignalWire DID **from** a household Twilio DID (OpenLine Voice URLs on those Twilio numbers stay put; this is only `Calls.create` From/To):

```bash
cd OpenLine.TwilioTestCall
dotnet user-secrets set "Twilio:From" "+14314444467"
dotnet user-secrets set "Twilio:To" "+1XXXXXXXXXX"
dotnet run --project OpenLine.TwilioTestCall
```

`Twilio:To` is the SignalWire DID. `Twilio:From` is `+14314444467` or `+14314444627`. Do **not** point either Twilio DID’s Voice URL at this webhook.

This is a parked listen/record test, not OpenLine answering on SignalWire.

## MP3 to play (outbound, and optional inbound PlayPath)

Default `SignalWire:PlayUrl` is Twilio’s public demo clip (`http://demo.twilio.com/docs/classic.mp3`). Outbound uses that for `<Play>`. Inbound answers with `<Say>` unless `PlayPath` is set (then it plays that file once before `<Record>`).

| You have | Config |
| --- | --- |
| Public `http(s)` MP3 | `SignalWire:PlayUrl` in `appsettings.json` or user-secrets. Leave `PlayPath` empty. |
| File on disk | `dotnet user-secrets set "SignalWire:PlayPath" "C:\path\to\file.mp3"` |

For a **local file**, SignalWire still has to fetch it over the public internet. Least pain on LukeAsus (no new Cloudflare Worker/Pages/DNS):

1. **cloudflared on PATH** — the app serves the file on `127.0.0.1` and runs `cloudflared tunnel --url` (quick tunnel, `*.trycloudflare.com`). No account config.
2. **Your own tunnel** — start ngrok / VS Dev Tunnels / cloudflared yourself, then `dotnet user-secrets set "SignalWire:PublicBaseUrl" "https://your-tunnel"`.
3. **Skip local hosting** (outbound) — put an already-public HTTPS URL in `SignalWire:PlayUrl` and leave `PlayPath` empty.

Outbound TwiML is inline (`Twiml=` on `Calls.create`). `PlayLoop` default `0` repeats the clip until hangup so the caller leg stays up while OpenLine rings.

## Recording

Outbound: `Record=true` on `Calls.create`. Inbound: `<Record>` on the voice webhook (`action` + `recordingStatusCallback` so the Voice URL does not loop). After the recording JSON is `completed`, the app downloads from the **Space** LaML URI (Basic auth `ProjectId:ApiToken` against `https://{space}.signalwire.com/.../Recordings/{Sid}.mp3` or `.wav`, not `api.twilio.com`). SignalWire often returns **HTTP 404 with an empty body** until the file exists; the console retries both extensions for ~90s, follows 302 to object storage **without** forwarding Basic auth to S3, keeps auth on `*.signalwire.com`, and **skips with a message** instead of crashing if media never appears:

- `SignalWire:RecordingFormat` = `mp3` (default) or `wav`
- `SignalWire:OutputDirectory` = `recordings` (relative to the working directory)
- `SignalWire:InboundMaxLengthSeconds` = max inbound recording (default `360`)
- `SignalWire:RecordTimeoutSeconds` = silence that ends inbound `<Record>` (default `360`, i.e. until hangup / max length)

## Config keys

| Key | Where | Notes |
| --- | --- | --- |
| `SignalWire:SpaceUrl` | user-secrets | `https://YOURSPACE.signalwire.com` (or host). Alternative to `Space`. |
| `SignalWire:Space` | user-secrets | Subdomain only, e.g. `YOURSPACE`. Used if `SpaceUrl` is empty. |
| `SignalWire:ProjectId` | user-secrets | Compatibility AccountSid / Project ID |
| `SignalWire:ApiToken` | user-secrets | REST Basic password |
| `SignalWire:From` | user-secrets | SignalWire DID (outbound From; inbound listen number) |
| `SignalWire:To` | user-secrets | Outbound only: OpenLine Twilio DID (`+14314444467` or `+14314444627`) |
| `SignalWire:PlayUrl` | appsettings | Public media URL (outbound) |
| `SignalWire:PlayPath` | secrets / appsettings | Optional local mp3/wav |
| `SignalWire:PublicBaseUrl` | secrets / appsettings | Optional tunnel origin if you host PlayPath / inbound webhook yourself |
| `SignalWire:RecordingFormat` | appsettings | `mp3` or `wav` |
| `SignalWire:OutputDirectory` | appsettings | Default `recordings` |
| `SignalWire:RingTimeoutSeconds` | appsettings | LaML `Timeout` (outbound ring) |
| `SignalWire:PlayLoop` | appsettings | Outbound `0` = forever |
| `SignalWire:InboundMaxLengthSeconds` | appsettings | Inbound `<Record>` maxLength |
| `SignalWire:RecordTimeoutSeconds` | appsettings | Inbound `<Record>` silence timeout |

Flags: `--yes` / `-y`, `inbound` / `--inbound` / `--listen`, `--no-retarget`, `--retarget-anyway`, `--help`.

REST base used by this console:

`https://{space}.signalwire.com/api/laml/2010-04-01/Accounts/{ProjectId}/`
