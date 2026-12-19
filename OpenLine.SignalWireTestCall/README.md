# OpenLine SignalWire test call

Small .NET console: place a **real PSTN inbound** from a **SignalWire** DID into a **Twilio** OpenLine household DID, play an MP3 on the caller leg, and save SignalWire’s recording as a local `.mp3` or `.wav`.

It only calls SignalWire Compatibility (LaML) `POST /Calls.json`. It does **not** change a number’s Voice URL on SignalWire or Twilio. OpenLine inbound still hits the existing Twilio webhooks (`/twilio/voice/incoming`). Do not re-point household Twilio DIDs, and do not attach a SignalWire test Resource / Click to Test / SIP endpoint as the inbound handler on any OpenLine number.

`From` must be a purchased or verified SignalWire caller ID. `To` is a Twilio household DID (`+14314444467` or `+14314444627`). They must differ, and they are on **different carriers** — that is the point.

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

`SpaceUrl` can be the Space origin (`https://YOURSPACE.signalwire.com`) or host (`YOURSPACE.signalwire.com`). If you prefer just the subdomain, set `SignalWire:Space` instead (`YOURSPACE`) and leave `SpaceUrl` empty. Dashboard: **API** → Project ID + API token (Basic auth). The token needs the **Calling** scope; downloading recordings also needs **Management** if the project protects recording media URLs.

`From` = your verified SignalWire number. `To` = the OpenLine Twilio DID that should ring, for example `+14314444467` or `+14314444627`.

Non-secret defaults live in `appsettings.json` (Play URL, recording format). User secrets override the same keys. Do not put real tokens in git.

## Run

Register OpenLine (web or Android, mic allowed) against the **Twilio** household. Then:

```bash
dotnet run --project OpenLine.SignalWireTestCall
```

Or from this folder: `dotnet run`. Press Enter to place the call (or `dotnet run --project OpenLine.SignalWireTestCall -- --yes`). Answer on OpenLine, hang up when done. The recording is written under `recordings/` (cwd), e.g. `recordings/{sid}.mp3`.

This session does not place a live call for you — set secrets locally and run it yourself.

## MP3 to play

Default `SignalWire:PlayUrl` is Twilio’s public demo clip (`http://demo.twilio.com/docs/classic.mp3`). That needs no local hosting. SignalWire fetches it for `<Play>`.

| You have | Config |
| --- | --- |
| Public `http(s)` MP3 | `SignalWire:PlayUrl` in `appsettings.json` or user-secrets. Leave `PlayPath` empty. |
| File on disk | `dotnet user-secrets set "SignalWire:PlayPath" "C:\path\to\file.mp3"` |

For a **local file**, SignalWire still has to fetch it over the public internet. Least pain on LukeAsus (no new Cloudflare Worker/Pages/DNS):

1. **cloudflared on PATH** — the app serves the file on `127.0.0.1` and runs `cloudflared tunnel --url` (quick tunnel, `*.trycloudflare.com`). No account config.
2. **Your own tunnel** — start ngrok / VS Dev Tunnels / cloudflared yourself, then `dotnet user-secrets set "SignalWire:PublicBaseUrl" "https://your-tunnel"`.
3. **Skip local hosting** — put an already-public HTTPS URL in `SignalWire:PlayUrl` (Twilio Assets, GitHub raw, etc.) and leave `PlayPath` empty.

TwiML is inline (`Twiml=` on `Calls.create`), so you do not need a cXML Bin or a webhook for Play. `PlayLoop` default `0` repeats the clip until hangup so the caller leg stays up while OpenLine rings.

## Recording

`Record=true` on the REST call. After the call completes, the app polls `Calls/{sid}/Recordings.json` and downloads `.mp3` or `.wav` from the LaML Recordings URI (follows the 302 to object storage **without** forwarding Basic auth):

- `SignalWire:RecordingFormat` = `mp3` (default) or `wav`
- `SignalWire:OutputDirectory` = `recordings` (relative to the working directory)

No recording webhook, so no extra public URL for that part.

## Config keys

| Key | Where | Notes |
| --- | --- | --- |
| `SignalWire:SpaceUrl` | user-secrets | `https://YOURSPACE.signalwire.com` (or host). Alternative to `Space`. |
| `SignalWire:Space` | user-secrets | Subdomain only, e.g. `YOURSPACE`. Used if `SpaceUrl` is empty. |
| `SignalWire:ProjectId` | user-secrets | Compatibility AccountSid / Project ID |
| `SignalWire:ApiToken` | user-secrets | REST Basic password |
| `SignalWire:From` | user-secrets | Verified SignalWire DID |
| `SignalWire:To` | user-secrets | OpenLine Twilio DID to ring (`+14314444467` or `+14314444627`) |
| `SignalWire:PlayUrl` | appsettings | Public media URL |
| `SignalWire:PlayPath` | secrets / appsettings | Optional local mp3/wav |
| `SignalWire:PublicBaseUrl` | secrets / appsettings | Optional tunnel origin if you host PlayPath yourself |
| `SignalWire:RecordingFormat` | appsettings | `mp3` or `wav` |
| `SignalWire:OutputDirectory` | appsettings | Default `recordings` |
| `SignalWire:RingTimeoutSeconds` | appsettings | LaML `Timeout` (ring) |
| `SignalWire:PlayLoop` | appsettings | `0` = forever |

REST base used by this console:

`https://{space}.signalwire.com/api/laml/2010-04-01/Accounts/{ProjectId}/`
