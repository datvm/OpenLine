# OpenLine Android

Native household phone for the same Worker API as the web app. Audio uses the Twilio Voice Android SDK. Call control stays on the Worker: the first Answer is `POST /api/calls/:sid/answer`, then this phone accepts the Twilio leg that the Worker dials back to its client identity.

## Sign in

There is no app password. Create a Cloudflare Access service token and allow it on the OpenLine Access application. In the app, set:

- API base URL: `https://your-worker.workers.dev` or `https://your-domain.example`
- Access client ID and secret

The app sends `CF-Access-Client-Id` and `CF-Access-Client-Secret` on every `/api` request, plus `X-OpenLine-Client` after it registers with `POST /api/clients`.

Name the service token with the household member's email (`luke@example.com`). Access service-token JWTs usually have no email claim, so the Worker maps `common_name` to that user. Any other token name becomes a stable synthetic user that still shares the household line.

## Calls

While "Keep this phone ready for calls" is on, a foreground service polls `/api/sync`. A ringing inbound call opens a full-screen incoming UI (and a self-managed phone-account connection when the system allows it).

Answer does three things, in order:

1. Register this client with Twilio (`GET /api/voice/token`, then `Voice.register` on FCM) if it is not already registered.
2. `POST /api/calls/:sid/answer` with `X-OpenLine-Client`. A 409 means someone else won.
3. Accept the Twilio `CallInvite` for this identity. That invite exists only after the Worker dials the winning client.

End call while ringing is `POST /api/calls/:sid/hangup`. Voicemail is `POST /api/calls/:sid/voicemail`. Outbound calls use `Voice.connect` with `To` set to an E.164 number, the same TwiML App path as the browser.

## Firebase and the Twilio push credential

Twilio delivers the media-leg `CallInvite` only through FCM, and only if the voice token's `VoiceGrant` includes `pushCredentialSid`. Without that SID, Answer can claim the call and then the Dial times out with no audio.

1. In Firebase, add an Android app with package `com.openline.phone` and download `google-services.json` into `OpenLine.Android/app/`. The file is gitignored. The project still compiles without it; SMS and history work, and Answer will not claim a call this phone cannot register for audio.
2. In Firebase Project settings → Service accounts, generate a new private key (JSON). That is the FCM v1 credential.
3. In the Twilio console, open **Voice → Manage → Push credentials**, create an **FCM** credential, and upload that service-account JSON. Copy the Credential SID (`CRxxxxxxxx`).
4. Give it to the Worker (the browser ignores it):

```bash
cd OpenLine.Worker
npx wrangler secret put TWILIO_PUSH_CREDENTIAL_SID
```

For local `wrangler dev`, put the same name in `.dev.vars`. Rebuild the app after adding `google-services.json`. Allow full-screen intents, the microphone, and unrestricted battery use so a locked phone can ring. The notification and lock-screen Answer actions ask for the microphone before they claim the call.

## Build

Android Studio, or:

```bash
export ANDROID_HOME="$HOME/android-sdk"
cd OpenLine.Android
./gradlew :app:assembleDebug :app:testDebugUnitTest
```

Min SDK 26. Debug builds allow cleartext so a local `http://10.0.2.2:8787` Worker is reachable from the emulator.
