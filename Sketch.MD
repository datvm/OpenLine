# Personal Twilio Phone System

## 1. Project Goal

Build a shared personal phone system for multiple users, initially including me and my wife, replacing our existing phone app.

The system should work across multiple Android devices and Windows browser sessions. All registered clients should receive notifications for incoming calls and SMS messages.

Users should be able to receive calls, make calls, receive SMS, and optionally use an AI voice agent to handle calls on their behalf.

The application should have a shared inbox and call history.

## 2. High-Level Architecture

- **Twilio:** Provides the phone number, telephone calls, SMS, and voicemail.
- **Cloudflare Worker:** Central backend. Handles Twilio communication, call routing, application API, authentication, notifications, and coordination between users and the AI agent.
- **Cloudflare D1:** Stores messages, call history, voicemail information, users, registered clients, and call states.
- **Cloudflare Pages:** Hosts the web application.
- **Android App:** Provides the same functionality as the web application, including native call and push notification support.
- **Google Gemini Live:** Provides the AI voice agent, including real-time speech understanding and spoken responses.

## 3. Users and Registered Clients

- Support multiple user accounts.
- Each user can register multiple devices and browser sessions.
- All registered clients must receive notifications when an incoming call or SMS arrives.
- Call and message states should synchronize across all clients.
- Each user can configure their own notification preferences.
- Users share the same phone number, messages, and call history.

## 4. Incoming Calls

When someone calls our Twilio number:

1. The backend receives the incoming call notification.
2. Every registered client receives an incoming call notification, including Android devices and active web browser sessions.
3. The caller hears a waiting tone while the clients ring.
4. Any user can answer the call from any registered client.
5. The first person to answer gets the call. All other clients immediately show that the call has been answered and by whom.
6. If nobody answers within the configured timeout, the caller is sent to voicemail.
7. Voicemail recordings are saved and all users are notified.

The caller should experience a normal telephone call. There should be no conference room or requirement to join a separate waiting room.

## 5. AI Voice Agent

Any authorized user can choose to have the AI agent handle an incoming call.

The agent should act as a personal assistant for the user. For example, it could introduce itself by saying:

"Hello, Luke is busy at the moment. I'm his assistant. You can tell me what you need, and I'll pass the message along to him."

The agent should:
- Introduce itself naturally and explain that the person is unavailable.
- Have a conversation with the caller and understand what they need.
- Collect messages or relevant information and relay them to the user.
- Follow a configurable prompt that provides context, instructions, the user's name, and preferred behavior.

The application should allow users to configure their own AI agent prompt, including its introduction, personality, instructions, and any information it should know when handling calls.

Users should be able to take over an AI-handled call at any time without restarting the call. All clients should see the current AI handling status.

Gemini Live is the initial AI voice provider, but the architecture should allow replacing it with another provider later.

## 6. Outgoing Calls

Users can initiate calls from any Android device or web application session.

- Calls should display the same Twilio phone number as the caller ID.
- Human calls should use the device's microphone and speaker directly.
- The backend should coordinate call setup and track call status, but should not relay the actual human audio.
- Users can optionally ask the AI agent to make and handle a call instead.

## 7. SMS and Shared Inbox

All users share one SMS inbox.

- Every registered client receives a notification when an incoming SMS arrives.
- Incoming SMS messages appear in the shared application inbox.
- Users can read, send, and reply to messages.
- Messages and their status are synchronized across all clients.
- Messages should show sender, recipient, timestamp, and content.

## 8. Application Experience

Provide a simple interface with:
- **Calls:** Incoming calls, active calls, outgoing calls, and call history.
- **Messages:** Shared SMS inbox and conversations.
- **Voicemail:** Recordings and playback.
- **AI Agent:** Call handling status, configurable agent prompt, and the ability to take over an AI-handled call.
- **Settings:** User accounts, registered devices and browser sessions, notification preferences, and call behavior.

## 9. Important Design Principles

- The backend is the central authority for call state and routing.
- Human audio should travel directly between Twilio and the user's device through the appropriate voice SDK.
- AI audio should travel between Twilio and Gemini Live, not through the application backend.
- The application backend should coordinate calls, not carry audio.
- Incoming calls and SMS must continue working independently of individual client availability.
- Twilio credentials and AI API keys must remain server-side.
- The web and Android applications should use the same backend API.
- All registered clients should receive event notifications, with call-answering conflicts handled centrally.
- Avoid unnecessary infrastructure and keep the initial implementation simple.