# OpenLine Android

Native household phone for the same Worker API as the web app. Audio uses the Twilio Voice Android SDK. Call control stays on the Worker: the first Answer is `POST /api/calls/:sid/answer`, then this phone accepts the Twilio leg that the Worker dials back to its client identity.

## Sign in

There is no app password. Create a Cloudflare Access service token and allow it on the OpenLine Access application. In the app, set:

- API base URL: `https://openline.lukevo.com` (or your Worker origin)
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

## Firebase

Twilio delivers the media-leg invite through FCM. Copy `google-services.json` from the Firebase project whose server key is the Twilio Voice push credential into `OpenLine.Android/app/`. The file is gitignored. Without it the project still compiles, SMS and history work, and Answer refuses to claim the call because this phone could not register for audio.

Rebuild after adding the file. Allow full-screen intents and unrestricted battery use so a locked phone can ring.

## Build

Android Studio, or:

```bash
export ANDROID_HOME="$HOME/android-sdk"
cd OpenLine.Android
./gradlew :app:assembleDebug :app:testDebugUnitTest
```

Min SDK 26. Debug builds allow cleartext so a local `http://10.0.2.2:8787` Worker is reachable from the emulator.
