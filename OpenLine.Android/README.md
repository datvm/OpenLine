# OpenLine Android

Native household phone for the same Worker API as the web app. Call control stays on the Worker: the first Answer is `POST /api/calls/:sid/answer`, then this phone accepts the media leg the Worker dials back to its client identity.

Audio is split by `GET /api/voice/token` `provider`. Twilio uses `com.twilio:voice-android` and FCM `CallInvite` (`twi_message_type`). SignalWire does **not** use the Twilio Voice SDK; it uses a Subscriber Access Token (SAT) and a Client hook. Household incoming chrome is already OpenLine (`/api/sync` + Telecom), not the carrier's ring. Pass `From` on outbound `Voice.connect`. Compose and the keypad include a line picker when Settings lists more than one household number.

## Sign in

There is no app password. Household members type **only** the OpenLine address (the Worker/API base URL), then sign in with a Cloudflare Access **passkey** in the browser.

1. Open the app. Enter the address you were given, for example `https://openline.lukevo.com`.
2. Tap **Sign in with passkey**. A browser tab opens on `/login/app`.
3. Cloudflare Access asks for your passkey (household email). After that, the Worker mints a long-lived app token and returns to the app (`openline://auth`).
4. The app stores that token and uses `Authorization: Bearer` on `/api` (including background poll/ring). It does **not** keep you signed in with the short-lived Access cookie from the tab.

The Worker maps the Access email to the same household user as the web app. You should not paste Access service tokens. Carrier keys, VAPID, Gemini, and who is an owner are configured on the **web** Settings page by a household owner (the first signed-in user, not an Access JWT claim). This Android client does not include that operator UI.

The operator still has to let `/api` through after that tab closes. Either:

- Put one household Access service token on the Worker as `ACCESS_CLIENT_ID` / `ACCESS_CLIENT_SECRET` (name it something other than an email). The app receives those headers from the login redirect and sends them so Access in front of `/api` allows the phone. Identity still comes from the app token.
- Or Bypass `/api*` like `/twilio*` and let the Worker check the app token itself. See [OpenLine.Worker/README.md](../OpenLine.Worker/README.md) (Android passkey login).

A leftover service token already saved on a phone still works if Access remains on `/api`. That path is under **Use a service token instead** and is not the usual sign-in.

## Contacts

The inbox offers **Show contact names**, which asks for `READ_CONTACTS`. Access is read-only, names stay on the phone, and they are never sent to the Worker. A matched number shows the contact name with the number under it. Conversations are still keyed by number, so two numbers on one contact stay two threads. **Not now** hides the card; the permission can still be granted in Android's app settings.

The copy button beside the line picker copies your own number. The one in a conversation header copies the other person's number. Both copy the E.164 form (`+12045550101`).

## Calls

While "Keep this phone ready for calls" is on, incoming household calls arrive as high-priority FCM when an owner has pasted the Firebase **service-account** JSON in Admin Config (same file uploaded to Twilio). Until that is set, a foreground service polls `/api/sync` and shows a persistent "Ready for calls" notification — Android requires that notification for a live poll. A ringing inbound call is posted to Android Telecom (`ConnectionService`) so it looks like a native phone call (status bar, CallStyle notification, lock screen), then this app answers the Twilio Voice media leg. Enable **Show incoming calls in the phone app** once so the OpenLine phone account is allowed. If Telecom rejects the account, the in-app full-screen incoming UI is the fallback.

Volume down (or mute) silences the in-app ringtone the way the system Phone app does. Ringer mode, Do Not Disturb, vibrate-when-ringing, and the default ringtone are honored. OEM "vibrate then ring" is used when that setting is exposed; Android does not give third-party apps the exact system InCall UI unless this app is the default dialer.

Answer does three things, in order:

1. Register this client (`GET /api/voice/token`). Twilio then `Voice.register`s on FCM. The SignalWire stub does **not** report registered (there is no Java 17 Fabric Voice SDK on this build).
2. `POST /api/calls/:sid/answer` with `X-OpenLine-Client`. A 409 means someone else won. On SignalWire, Answer and Call are disabled so this phone cannot win a claim with no audio.
3. Accept the media invite for this identity. Twilio: FCM `CallInvite` after the Worker Dials the winning client.

End call while ringing is `POST /api/calls/:sid/hangup`. Voicemail is `POST /api/calls/:sid/voicemail`. Outbound calls pass `To` and `From` (the selected household line). Twilio uses the TwiML App path. SignalWire outbound is `POST /api/calls/place` from the web client.

During a connected call, **Keypad** (on the in-app call card and the full-screen call screen) sends DTMF tones for phone menus through the Twilio Voice SDK.

## Notifications

Texts, missed calls, voicemail, and assistant recaps post system notifications, each on its own channel. The Worker's FCM messages are data-only, so Android displays nothing unless this app posts it. Texts, voicemail, and recaps are posted straight from the push; missed calls are worked out from the call rows that `/api/sync` returns, which also covers the foreground-service poll when no service account is configured. A call that rings out reaches the phone by push only if the carrier number has the status callback set (see the Worker README); otherwise the missed call appears at the next sync.

## Firebase and the Twilio push credential

Skip FCM Voice credentials when `TELEPHONY_PROVIDER=signalwire`. SignalWire push is a separate credential if their Client SDK needs it.

Twilio delivers the media-leg `CallInvite` only through FCM, and only if the voice token's `VoiceGrant` includes `pushCredentialSid`. Without that SID, Answer can claim the call and then the Dial times out with no audio.

Do **not** put `google-services.json` in the APK. An owner pastes it in web **Settings → Admin Config** (Twilio). The phone pulls the client fields from `GET /api/me` after sign-in and initializes Firebase at runtime. Two different JSON files:

1. In Firebase, add an Android app with package `com.lukevo.openline` and download **google-services.json**. Paste that client file into Admin Config. SMS and history work without it; Answer will not claim a call this phone cannot register for audio.
2. In Firebase Project settings → Service accounts, generate a new private key (JSON). That is the FCM v1 credential, **not** `google-services.json`.
3. In the Twilio console, open **Voice → Manage → Push credentials**, create an **FCM** credential, and upload that service-account JSON. Copy the Credential SID (`CRxxxxxxxx`).
4. Put the SID in Admin Config as **Push credential SID** (or pin `TWILIO_PUSH_CREDENTIAL_SID` on the Worker). The browser ignores it.
5. Paste that **same** service-account JSON into Admin Config → Push (or pin `FIREBASE_SERVICE_ACCOUNT_JSON`). The Worker uses it to wake the phone for household incoming. Without it, Android keeps a persistent listener notification. Settings → Force stop still blocks all apps, including Quo, until the user opens the app again.

Allow full-screen intents, the microphone, and unrestricted battery use so a locked phone can ring. The notification and lock-screen Answer actions ask for the microphone before they claim the call.

## Build

Open the **OpenLine.Android** folder in Android Studio (not the repository root). The Gradle project lives here; opening the repo root has no `:app:assembleDebug` task.

Android Studio, or:

```bash
export ANDROID_HOME="$HOME/android-sdk"
cd OpenLine.Android
./gradlew :app:assembleDebug :app:testDebugUnitTest
```

Min SDK 26, compile SDK 37.2, target SDK 37. Debug builds allow cleartext so a local `http://10.0.2.2:8787` Worker is reachable from the emulator.
