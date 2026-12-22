package com.lukevo.openline.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.material.icons.outlined.Dialpad
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.lukevo.openline.OpenLineApp
import com.lukevo.openline.data.MeUpdate
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.sync.OpenLineRepository
import com.lukevo.openline.telecom.TelecomBridge
import kotlinx.coroutines.launch

private val HoldMusicPresets = listOf(
    "Classical" to "https://s3.amazonaws.com/com.twilio.sounds.music/BusyStrings.mp3",
    "Waltz" to "https://s3.amazonaws.com/com.twilio.sounds.music/ClockworkWaltz.mp3",
    "Chopin" to "https://s3.amazonaws.com/com.twilio.sounds.music/ith_chopin-15-2.mp3",
)

private const val PromptPlaceholder =
    "Greeting: Hello, Luke is busy. I'm his assistant.\nTake a message. Ask for a name and a number."

/** Scrollable settings page body with the design's 16dp gutters. */
@Composable
fun SettingsPage(
    title: String,
    nav: Navigator,
    subtitle: String? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        OlHeader(title = title, subtitle = subtitle, onBack = nav::back)
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
            content = content,
        )
    }
}

@Composable
fun SettingsScreen(repo: OpenLineRepository, nav: Navigator) {
    val me by repo.me.collectAsStateWithLifecycle()
    val c = Ol.colors
    val owner = me?.owner == true
    LaunchedEffect(owner) {
        repo.refreshProfile()
        repo.loadDevices()
        if (owner) repo.loadOwnerAdmin()
    }

    SettingsPage("Settings", nav) {
        Row(
            Modifier
                .fillMaxWidth()
                .bottomBorder(c.border)
                .padding(vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(13.dp),
        ) {
            Avatar(size = 51.dp, container = c.selected, content = c.accent) {
                AvatarText(PhoneFormat.initials(me?.name, me?.email), fontSize = 17)
            }
            Column(Modifier.weight(1f)) {
                Text(me?.name?.ifBlank { null } ?: me?.email ?: "Signed in", fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = c.text)
                Text(me?.email.orEmpty(), fontSize = 13.sp, color = c.muted)
            }
            Pill(if (owner) "Owner" else "Member")
        }

        Column {
            SectionLabel("Personal")
            SettingsRow(Icons.Outlined.Person, "Profile", "Name, notifications, and assistant prompt") { nav.push(Route.Profile) }
            SettingsRow(
                Icons.Outlined.PhoneAndroid,
                "This phone",
                if (me?.androidWakePush == true) "Incoming wake configured · ringing and sessions" else "Ringing, permissions, and sessions",
            ) { nav.push(Route.ThisPhone) }
        }

        Column {
            SectionLabel("Administration · Owner only")
            if (owner) {
                SettingsRow(Icons.Outlined.Cloud, "Provider", "Telephony credentials and application") { nav.push(Route.Admin(AdminSection.Provider)) }
                SettingsRow(Icons.Outlined.Dialpad, "Phone numbers", "Household lines and default") { nav.push(Route.Admin(AdminSection.Numbers)) }
                SettingsRow(Icons.Outlined.Group, "Owners", "Who can manage this household") { nav.push(Route.Admin(AdminSection.Owners)) }
                SettingsRow(Icons.Outlined.NotificationsActive, "Push notifications", "Android and web push keys") { nav.push(Route.Admin(AdminSection.Push)) }
                SettingsRow(Icons.Outlined.SmartToy, "Assistant", "Gemini Live key and household prompt") { nav.push(Route.Admin(AdminSection.Assistant)) }
            } else {
                HelpText("Administration is limited to household owners.", Modifier.padding(vertical = 10.dp))
            }
        }
    }
}

@Composable
fun ProfileScreen(repo: OpenLineRepository, nav: Navigator) {
    val me by repo.me.collectAsStateWithLifecycle()
    val numbers by repo.numbers.collectAsStateWithLifecycle()
    val selected by repo.selectedFrom.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val profile = me ?: return

    var name by rememberSaveable { mutableStateOf(profile.name.orEmpty()) }
    var notifySms by rememberSaveable { mutableStateOf(profile.notifySms) }
    var notifyCalls by rememberSaveable { mutableStateOf(profile.notifyCalls) }
    var doNotRing by rememberSaveable { mutableStateOf(profile.doNotRing) }
    var ringTimeout by rememberSaveable { mutableStateOf((if (profile.ringTimeoutSec == 0) 20 else profile.ringTimeoutSec).toString()) }
    var holdMusic by rememberSaveable { mutableStateOf(profile.holdMusicUrl?.ifBlank { null } ?: HoldMusicPresets.first().second) }
    var prompt by rememberSaveable { mutableStateOf(profile.agentPrompt.orEmpty()) }
    var line by rememberSaveable { mutableStateOf(selected) }
    var saving by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }

    SettingsPage("Profile", nav, subtitle = "Manage your personal settings") {
        LabeledInput("Display name", name, { name = it })
        LabeledInput("Email", profile.email.orEmpty(), {}, readOnly = true)
        if (numbers.isNotEmpty()) {
            FieldLabel("Default phone number") {
                OlSelect(
                    options = numbers.map { SelectOption<String?>(it.e164, listOfNotNull(it.label?.ifBlank { null }, PhoneFormat.phone(it.e164)).joinToString(" · ")) },
                    selected = line ?: numbers.firstOrNull { it.isDefault }?.e164,
                    onSelect = { line = it },
                    modifier = Modifier.fillMaxWidth(),
                    contentDescription = "Default phone number",
                )
                HelpText("The line this phone opens to and calls from.")
            }
        }

        SectionLabel("Notifications")
        Column {
            SwitchRow("Notify for SMS", notifySms, { notifySms = it })
            SwitchRow("Notify for calls", notifyCalls, { notifyCalls = it })
            SwitchRow("Do not ring", doNotRing, { doNotRing = it })
        }
        HelpText(
            "SMS push follows “Notify for SMS”. Call and voicemail push follow “Notify for calls”. " +
                "Do not ring, or turning off call notifications, mutes the incoming banner and call push on your devices only. " +
                "Everyone else in the household still rings.",
        )
        LabeledInput("Ring timeout (seconds)", ringTimeout, { value -> ringTimeout = value.filter(Char::isDigit).take(3) }, keyboardType = KeyboardType.Number)

        SectionLabel("Hold music")
        LabeledInput("Hold music URL", holdMusic, { holdMusic = it }, placeholder = "https://", keyboardType = KeyboardType.Uri)
        HelpText("Public https audio the carrier can fetch (mp3 or wav). Household-wide.")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            HoldMusicPresets.forEach { (label, url) ->
                SecondaryButton(label, onClick = { holdMusic = url })
            }
        }

        SectionLabel("Assistant prompt")
        LabeledInput("Your assistant prompt", prompt, { prompt = it }, placeholder = PromptPlaceholder, multiline = true)
        HelpText(
            "Used when you hand a call to the assistant. A line starting with Greeting: is spoken first. " +
                "The rest is instructions: personality, what to collect, and facts it may use.",
        )

        StatusText(status, error = failed)
        PrimaryButton(
            "Save changes",
            modifier = Modifier.padding(bottom = 16.dp),
            loading = saving,
            onClick = {
                saving = true
                status = "Saving…"
                failed = false
                scope.launch {
                    val error = repo.saveMe(
                        MeUpdate(
                            name = name.trim(),
                            notifySms = notifySms,
                            notifyCalls = notifyCalls,
                            doNotRing = doNotRing,
                            ringTimeoutSec = (ringTimeout.toIntOrNull() ?: 20).coerceIn(5, 120),
                            holdMusicUrl = holdMusic.trim(),
                            agentPrompt = prompt,
                        ),
                    )
                    if (error == null) line?.let(repo::setSelectedFrom)
                    saving = false
                    failed = error != null
                    status = error ?: "Saved."
                }
            },
        )
    }
}

@Composable
fun ThisPhoneScreen(repo: OpenLineRepository, nav: Navigator) {
    val me by repo.me.collectAsStateWithLifecycle()
    val devices by repo.devices.collectAsStateWithLifecycle()
    val voice by repo.voiceUi.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val c = Ol.colors
    var listening by remember { mutableStateOf(repo.session.listeningEnabled) }
    var confirmSignOut by remember { mutableStateOf(false) }
    val wakeConfigured = me?.androidWakePush == true
    LaunchedEffect(Unit) {
        repo.refreshProfile()
        repo.loadDevices()
    }

    SettingsPage("This phone", nav, subtitle = repo.session.apiBaseUrl) {
        InfoNote(
            if (wakeConfigured) {
                "Incoming wake is configured. Household calls can reach this phone without a persistent notification."
            } else {
                "Incoming wake is not set. An owner needs to paste the Firebase service-account JSON in Settings → Push notifications."
            },
            success = wakeConfigured,
        )
        SwitchRow(
            "Keep this phone ready for calls",
            listening,
            {
                listening = it
                repo.setListening(it)
            },
            description = when {
                !listening -> "Turn on to ring incoming household calls on this phone."
                wakeConfigured -> "Incoming calls wake this phone. No persistent notification."
                voice.registered -> "Registered for calls. A persistent notification keeps OpenLine listening until an owner pastes the Firebase service-account JSON."
                else -> "Shows a persistent notification so OpenLine can poll while the screen is off."
            },
        )
        if (me?.provider.equals("signalwire", ignoreCase = true)) {
            InfoNote("This Android build cannot take or place SignalWire audio. Household ring, SMS, End, and Voicemail still work. Answer and Call from the web client.")
        } else if (!OpenLineApp.instance.firebaseReady) {
            InfoNote("Audio after Answer needs google-services.json. An owner can add it in Settings → Push notifications.")
        }

        SectionLabel("Permissions")
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SecondaryButton("Allow full-screen incoming calls", onClick = { SystemSettings.fullScreenIntents(context) }, modifier = Modifier.fillMaxWidth())
            SecondaryButton("Show incoming calls in the phone app", onClick = { TelecomBridge.openAccountSettings(context) }, modifier = Modifier.fillMaxWidth())
            SecondaryButton("Allow background activity", onClick = { SystemSettings.batteryOptimization(context) }, modifier = Modifier.fillMaxWidth())
            SecondaryButton("App settings", onClick = { SystemSettings.appDetails(context) }, modifier = Modifier.fillMaxWidth())
        }

        SectionLabel("Identity")
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(repo.session.clientIdentity ?: "Not registered", fontFamily = FontFamily.Monospace, fontSize = 13.sp, color = c.text)
            HelpText("This phone keeps a client identity until you revoke the session.")
        }

        SectionLabel("Sessions")
        Column {
            if (devices.isEmpty()) HelpText("No sessions loaded.")
            devices.forEach { device ->
                val current = device.id == repo.session.clientId || device.identity == repo.session.clientIdentity
                val label = device.label?.ifBlank { null } ?: device.identity ?: "Session"
                ListItemRow(
                    leading = {
                        Avatar(size = 36.dp) { AvatarText(PhoneFormat.initials(label, device.userEmail), fontSize = 12) }
                    },
                    title = label,
                    subtitle = listOfNotNull(
                        device.userEmail,
                        if (current) "this phone" else null,
                        if (device.revokedAt != null) "revoked" else null,
                        "Last seen ${PhoneFormat.whenLabel(device.lastSeen)}",
                    ).joinToString(" · "),
                    trailing = {
                        if (device.revokedAt == null) {
                            TextAction("Revoke", danger = true, onClick = { scope.launch { repo.revoke(device.id) } })
                        }
                    },
                )
            }
        }

        SectionLabel("Account")
        Column(Modifier.padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SecondaryButton(
                "Sign in again with passkey",
                icon = Icons.Outlined.Key,
                modifier = Modifier.fillMaxWidth(),
                onClick = { repo.beginPasskeyLogin(context, repo.session.apiBaseUrl) },
            )
            if (confirmSignOut) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    HelpText("Sign out of OpenLine on this phone?", Modifier.weight(1f))
                    TextAction("Sign out", danger = true, onClick = { scope.launch { repo.signOut() } })
                    TextAction("Cancel", onClick = { confirmSignOut = false })
                }
            } else {
                SecondaryButton(
                    "Sign out",
                    icon = Icons.AutoMirrored.Outlined.Logout,
                    danger = true,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { confirmSignOut = true },
                )
            }
        }
    }
}
