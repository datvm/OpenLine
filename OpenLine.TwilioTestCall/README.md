# OpenLine Twilio test call

Small .NET console: place a **real PSTN inbound** into an OpenLine DID, play an MP3 on the caller leg, and save Twilio’s recording as a local `.mp3` or `.wav`.

It only calls `POST /Calls.json`. It does **not** change a number’s Voice URL. Do not use Twilio Console **Try out Voice → Receive a call → Custom** or Dev Phone on household DIDs — those overwrite OpenLine’s `/twilio/voice/incoming` webhook.

OpenLine client → own DID is intercom park, not PSTN. This tool exists so **From ≠ To**.

## Setup

From this directory:

```bash
cd OpenLine.TwilioTestCall
dotnet user-secrets set "Twilio:AccountSid" "ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
dotnet user-secrets set "Twilio:AuthToken" "your-auth-token"
dotnet user-secrets set "Twilio:From" "+14314444627"
dotnet user-secrets set "Twilio:To" "+14314444467"
```

`From` = another purchased DID on the same account **or** a verified outgoing caller ID. `To` = the OpenLine DID that should ring. They must differ.

Non-secret defaults live in `appsettings.json` (Play URL, recording format). User secrets override the same keys.

## Run

Register OpenLine (web or Android, mic allowed). Then:

```bash
dotnet run --project OpenLine.TwilioTestCall
```

Or from this folder: `dotnet run`. Press Enter to place the call (or `dotnet run --project OpenLine.TwilioTestCall -- --yes`). Answer on OpenLine, hang up when done. The recording is written under `recordings/` (cwd), e.g. `recordings/RExxx.mp3`.

## MP3 to play

Default `Twilio:PlayUrl` is Twilio’s public demo clip (`http://demo.twilio.com/docs/classic.mp3`). That needs no local hosting.

| You have | Config |
| --- | --- |
| Public `http(s)` MP3 | `Twilio:PlayUrl` in `appsettings.json` or user-secrets. Leave `PlayPath` empty. |
| File on disk | `dotnet user-secrets set "Twilio:PlayPath" "C:\path\to\file.mp3"` |

For a **local file**, Twilio still has to fetch it over the public internet. Least pain on LukeAsus (no new Cloudflare Worker/Pages/DNS):

1. **cloudflared on PATH** — the app serves the file on `127.0.0.1` and runs `cloudflared tunnel --url` (quick tunnel, `*.trycloudflare.com`). No account config.
2. **Your own tunnel** — start ngrok / VS Dev Tunnels / cloudflared yourself, then `dotnet user-secrets set "Twilio:PublicBaseUrl" "https://your-tunnel"`.
3. **Skip local hosting** — put an already-public HTTPS URL in `Twilio:PlayUrl` (Twilio Assets, GitHub raw, etc.) and leave `PlayPath` empty.

TwiML is inline (`Twiml=` on `Calls.create`), so you do not need a TwiML Bin or a webhook for Play. `PlayLoop` default `0` repeats the clip until hangup so the caller leg stays up while OpenLine rings.

## Recording

`Record=true` on the REST call. After the call completes, the app polls Recordings and downloads:

- `Twilio:RecordingFormat` = `mp3` (default) or `wav`
- `Twilio:OutputDirectory` = `recordings` (relative to the working directory)

No recording webhook, so no extra public URL for that part.

## Config keys

| Key | Where | Notes |
| --- | --- | --- |
| `Twilio:AccountSid` | user-secrets | `AC…` |
| `Twilio:AuthToken` | user-secrets | |
| `Twilio:From` | user-secrets | Other DID or verified CID |
| `Twilio:To` | user-secrets | OpenLine DID to ring |
| `Twilio:PlayUrl` | appsettings | Public media URL |
| `Twilio:PlayPath` | secrets / appsettings | Optional local mp3/wav |
| `Twilio:PublicBaseUrl` | secrets / appsettings | Optional tunnel origin if you host PlayPath yourself |
| `Twilio:RecordingFormat` | appsettings | `mp3` or `wav` |
| `Twilio:OutputDirectory` | appsettings | Default `recordings` |
| `Twilio:RingTimeoutSeconds` | appsettings | Twilio `Timeout` (ring) |
| `Twilio:PlayLoop` | appsettings | `0` = forever |
