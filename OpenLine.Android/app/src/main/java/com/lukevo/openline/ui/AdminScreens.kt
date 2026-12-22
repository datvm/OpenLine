package com.lukevo.openline.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Phone
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.lukevo.openline.data.HouseholdNumber
import com.lukevo.openline.data.MeUpdate
import com.lukevo.openline.data.OperatorConfig
import com.lukevo.openline.data.OperatorField
import com.lukevo.openline.data.OperatorFields
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.sync.OpenLineRepository
import kotlinx.coroutines.launch

private class NumberChoice(val e164: String, label: String, selected: Boolean, isDefault: Boolean) {
    var label by mutableStateOf(label)
    var selected by mutableStateOf(selected)
    var isDefault by mutableStateOf(isDefault)
}

@Composable
fun AdminScreen(repo: OpenLineRepository, section: AdminSection, nav: Navigator) {
    val me by repo.me.collectAsStateWithLifecycle()
    val operator by repo.operator.collectAsStateWithLifecycle()
    val owner = me?.owner == true

    LaunchedEffect(owner) {
        if (owner) repo.loadOwnerAdmin() else nav.back()
    }
    if (!owner) return

    val drafts = remember { mutableStateMapOf<String, String>() }
    var hydrated by remember { mutableStateOf(false) }
    LaunchedEffect(operator) {
        val config = operator ?: return@LaunchedEffect
        if (hydrated) return@LaunchedEffect
        hydrate(drafts, config)
        hydrated = true
    }

    when (section) {
        AdminSection.Provider -> ProviderPage(repo, operator, drafts, nav) { config -> hydrate(drafts, config) }
        AdminSection.Numbers -> NumbersPage(repo, operator, nav)
        AdminSection.Owners -> OwnersPage(repo, nav)
        AdminSection.Push -> OperatorFormPage(
            title = "Push notifications",
            repo = repo,
            operator = operator,
            drafts = drafts,
            nav = nav,
            fields = listOf(
                OperatorFields.twilioPushSid,
                OperatorFields.androidJson,
                OperatorFields.androidServiceAccount,
            ) + OperatorFields.vapid,
            savedMessage = "Push settings saved.",
            onSaved = { hydrate(drafts, it) },
        ) {
            OperatorFieldInput(OperatorFields.twilioPushSid, operator, drafts, repo)
            SectionLabel("Android google-services.json")
            OperatorFieldInput(OperatorFields.androidJson, operator, drafts, repo, placeholder = "Paste Android client configuration JSON…")
            HelpText("Client google-services.json for package com.lukevo.openline. Not the Firebase service-account private key.")
            SectionLabel("Android incoming wake")
            OperatorFieldInput(OperatorFields.androidServiceAccount, operator, drafts, repo)
            if (operator?.secretStored("firebaseServiceAccountJson") == true) {
                InfoNote("Incoming wake is configured. Android phones pick this up the next time they open Settings → This phone.", success = true)
            } else {
                HelpText("Paste the Firebase service-account JSON (type: service_account), the same private-key file uploaded to Twilio Voice push. High-priority FCM wakes the phone so it can ring without a persistent notification.")
            }
            SectionLabel("Web push keys")
            HelpText("VAPID keys the Worker uses to send call and SMS alerts to browsers.")
            OperatorFields.vapid.forEach { OperatorFieldInput(it, operator, drafts, repo) }
        }
        AdminSection.Assistant -> AssistantPage(repo, operator, drafts, nav)
    }
}

private fun hydrate(drafts: SnapshotStateMap<String, String>, config: OperatorConfig) {
    drafts.clear()
    OperatorFields.all.filter { !it.secret }.forEach { drafts[it.key] = config.value(it.key) }
}

@Composable
private fun OperatorWarnings(operator: OperatorConfig?) {
    if (operator == null) {
        HelpText("Loading…")
        return
    }
    if (!operator.secretKeyConfigured) {
        StatusText("OPERATOR_SECRET_KEY is not set on the Worker, so secrets cannot be saved here yet.", error = true)
    }
    val unreadable = operator.unreadableSecrets
    if (unreadable.isNotEmpty()) {
        StatusText("Stored secrets could not be decrypted (the key changed?): ${unreadable.joinToString(", ")}. Enter them again.", error = true)
    }
}

@Composable
private fun OperatorFieldInput(
    field: OperatorField,
    operator: OperatorConfig?,
    drafts: SnapshotStateMap<String, String>,
    repo: OpenLineRepository,
    placeholder: String? = field.placeholder,
) {
    val scope = rememberCoroutineScope()
    val fromEnv = operator?.fromEnv(field.key) == true
    if (field.secret) {
        SecretInput(
            label = field.label,
            stored = operator?.secretStored(field.key) == true,
            fromEnv = fromEnv,
            canSave = operator?.secretKeyConfigured == true,
            draft = drafts[field.key].orEmpty(),
            onDraft = { drafts[field.key] = it },
            onRemove = { scope.launch { repo.clearOperatorSecret(field.key) } },
            multiline = field.multiline,
        )
    } else {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            LabeledInput(
                label = field.label,
                value = drafts[field.key].orEmpty(),
                onValueChange = { drafts[field.key] = it },
                placeholder = placeholder,
                readOnly = fromEnv,
                multiline = field.multiline,
                monospace = field.multiline,
            )
            if (fromEnv) HelpText("Set by the Worker environment.")
        }
    }
}

@Composable
private fun OperatorFormPage(
    title: String,
    repo: OpenLineRepository,
    operator: OperatorConfig?,
    drafts: SnapshotStateMap<String, String>,
    nav: Navigator,
    fields: List<OperatorField>,
    savedMessage: String,
    onSaved: (OperatorConfig) -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    val scope = rememberCoroutineScope()
    var saving by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }
    SettingsPage(title, nav) {
        OperatorWarnings(operator)
        content()
        StatusText(status, error = failed)
        PrimaryButton("Save changes", loading = saving, enabled = operator != null, onClick = {
            saving = true
            status = null
            scope.launch {
                val error = repo.saveOperator(OperatorFields.patch(fields, drafts, operator))
                saving = false
                failed = error != null
                status = error ?: savedMessage
                if (error == null) repo.operator.value?.let(onSaved)
            }
        })
    }
}

@Composable
private fun ProviderPage(
    repo: OpenLineRepository,
    operator: OperatorConfig?,
    drafts: SnapshotStateMap<String, String>,
    nav: Navigator,
    onSaved: (OperatorConfig) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var provider by remember(operator?.telephonyProvider) { mutableStateOf(operator?.telephonyProvider ?: "twilio") }
    var saving by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }
    val providerFromEnv = operator?.fromEnv("telephonyProvider") == true
    val label = OperatorFields.providerLabel(provider)

    SettingsPage("Provider", nav, subtitle = "Telephony credentials and webhooks") {
        OperatorWarnings(operator)
        FieldLabel("Active provider") {
            OlSelect(
                options = listOf(SelectOption("twilio", "Twilio"), SelectOption("signalwire", "SignalWire")),
                selected = provider,
                onSelect = { provider = it },
                enabled = !providerFromEnv,
                modifier = Modifier.fillMaxWidth(),
                contentDescription = "Active provider",
            )
            HelpText(if (providerFromEnv) "Set by the Worker TELEPHONY_PROVIDER variable." else "One active provider at a time.")
        }
        SectionLabel("Credentials")
        OperatorFields.credentials(provider).forEach { OperatorFieldInput(it, operator, drafts, repo) }
        SectionLabel("Application")
        OperatorFields.application(provider).forEach { OperatorFieldInput(it, operator, drafts, repo) }
        InfoNote("Stored secrets are never displayed. Worker-defined values override stored values and are read-only.")
        StatusText(status, error = failed)
        PrimaryButton("Save changes", loading = saving, enabled = operator != null, onClick = {
            saving = true
            status = null
            scope.launch {
                val fields = OperatorFields.credentials(provider) + OperatorFields.application(provider)
                val error = repo.saveOperator(OperatorFields.patch(fields, drafts, operator, provider))
                if (error != null) {
                    saving = false
                    failed = true
                    status = error
                    return@launch
                }
                repo.operator.value?.let(onSaved)
                failed = false
                status = "$label credentials saved."
                val (listed, listError) = repo.loadProviderNumbers()
                val rows = listed.orEmpty().filter { it.e164.isNotBlank() }
                when {
                    listError != null -> status = "$label credentials saved. $listError"
                    rows.size == 1 -> {
                        val current = repo.numbers.value.singleOrNull()?.e164 == rows[0].e164
                        if (!current) {
                            val saveError = repo.saveNumbers(listOf(HouseholdNumber(rows[0].e164, rows[0].label, true)))
                            status = saveError?.let { "$label credentials saved. $it" } ?: "$label credentials saved. ${PhoneFormat.phone(rows[0].e164)} is the household line."
                        }
                    }
                    rows.size > 1 -> {
                        status = "$label credentials saved. Choose which numbers to use."
                        nav.push(Route.Admin(AdminSection.Numbers))
                    }
                }
                saving = false
            }
        })
    }
}

@Composable
private fun NumbersPage(repo: OpenLineRepository, operator: OperatorConfig?, nav: Navigator) {
    val numbers by repo.numbers.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val c = Ol.colors
    val provider = operator?.telephonyProvider ?: "twilio"
    val label = OperatorFields.providerLabel(provider)
    val choices = remember { mutableStateListOf<NumberChoice>() }
    var loading by remember { mutableStateOf(false) }
    var loaded by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }

    val credentialsReady = operator != null && if (provider == "signalwire") {
        operator.value("signalwireSpace").isNotBlank() &&
            operator.value("signalwireProjectId").isNotBlank() &&
            operator.secretStored("signalwireApiToken")
    } else {
        operator.value("twilioAccountSid").isNotBlank() && operator.secretStored("twilioAuthToken")
    }

    fun load() {
        loading = true
        status = null
        failed = false
        choices.clear()
        scope.launch {
            val (listed, error) = repo.loadProviderNumbers()
            loaded = true
            if (listed == null) {
                loading = false
                failed = true
                status = error ?: "Could not list phone numbers from the carrier."
                return@launch
            }
            val rows = listed.filter { it.e164.isNotBlank() }
            if (rows.size == 1) {
                val only = rows[0]
                val current = repo.numbers.value.singleOrNull()?.e164 == only.e164
                if (!current) {
                    val saveError = repo.saveNumbers(listOf(HouseholdNumber(only.e164, only.label, true)))
                    failed = saveError != null
                    status = saveError ?: "Numbers saved."
                }
            } else if (rows.size > 1) {
                val existing = repo.numbers.value.associateBy { it.e164 }
                val anySelected = rows.any { existing.containsKey(it.e164) }
                rows.forEach { row ->
                    val have = existing[row.e164]
                    choices += NumberChoice(
                        e164 = row.e164,
                        label = have?.label ?: row.label.orEmpty(),
                        selected = !anySelected || have != null,
                        isDefault = have?.isDefault == true,
                    )
                }
                if (choices.none { it.isDefault }) {
                    val first = choices.firstOrNull { it.selected } ?: choices.first()
                    first.isDefault = true
                    first.selected = true
                }
            }
            loading = false
        }
    }

    SettingsPage("Phone numbers", nav, subtitle = "$label numbers") {
        SecondaryButton(
            if (loading) "Loading…" else "Load numbers",
            icon = Icons.Outlined.Refresh,
            enabled = !loading && credentialsReady,
            onClick = ::load,
        )
        when {
            !credentialsReady -> HelpText("Save $label credentials, then load numbers.")
            choices.isNotEmpty() -> Column {
                choices.forEach { choice ->
                    Row(
                        Modifier.fillMaxWidth().bottomBorder(c.border),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Checkbox(
                            checked = choice.selected,
                            onCheckedChange = { choice.selected = it },
                            colors = CheckboxDefaults.colors(checkedColor = c.primary, uncheckedColor = c.muted),
                        )
                        Column(Modifier.weight(1f).padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(PhoneFormat.phone(choice.e164), color = c.text)
                            OlTextInput(
                                value = choice.label,
                                onValueChange = { choice.label = it },
                                modifier = Modifier.fillMaxWidth(),
                                placeholder = "Home",
                                contentDescription = "Label for ${PhoneFormat.phone(choice.e164)}",
                            )
                        }
                        if (choice.isDefault) {
                            Pill("Default")
                        } else {
                            TextAction("Make default", onClick = {
                                choices.forEach { it.isDefault = it === choice }
                                choice.selected = true
                            })
                        }
                    }
                }
                StatusText(status, error = failed)
                PrimaryButton("Save selected numbers", modifier = Modifier.padding(vertical = 6.dp), onClick = {
                    val rows = choices.filter { it.selected }.map {
                        HouseholdNumber(it.e164, it.label.trim().ifBlank { null }, it.isDefault)
                    }.toMutableList()
                    if (rows.isEmpty()) {
                        failed = true
                        status = "Select at least one number."
                        return@PrimaryButton
                    }
                    if (rows.none { it.isDefault }) rows[0] = rows[0].copy(isDefault = true)
                    scope.launch {
                        val error = repo.saveNumbers(rows)
                        failed = error != null
                        status = error ?: "Numbers saved."
                        if (error == null) choices.clear()
                    }
                })
            }
            loaded && numbers.isEmpty() && !loading && !failed -> HelpText("This $label account has no phone numbers.")
            numbers.isNotEmpty() -> Column {
                numbers.forEach { line ->
                    ListItemRow(
                        leading = { Avatar(size = 36.dp, rounded = 10.dp) { AvatarIcon(Icons.Outlined.Phone, 18.dp) } },
                        title = PhoneFormat.phone(line.e164),
                        subtitle = line.label?.ifBlank { null } ?: "Household line",
                        trailing = {
                            if (line.isDefault) {
                                Pill("Default")
                            } else {
                                TextAction("Make default", onClick = {
                                    scope.launch {
                                        val error = repo.saveNumbers(numbers.map { it.copy(isDefault = it.e164 == line.e164) })
                                        failed = error != null
                                        status = error ?: "Numbers saved."
                                    }
                                })
                            }
                        },
                    )
                }
            }
            else -> HelpText("No numbers loaded yet.")
        }
        if (choices.isEmpty()) StatusText(status, error = failed)
        InfoNote("Save provider credentials before loading numbers. All listed lines use the same webhook URLs.")
    }
}

@Composable
private fun OwnersPage(repo: OpenLineRepository, nav: Navigator) {
    val users by repo.users.collectAsStateWithLifecycle()
    val me by repo.me.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val c = Ol.colors
    var email by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var working by remember { mutableStateOf(false) }
    val ownerCount = users.count { it.owner }

    fun setRole(target: String, role: String, clearInput: Boolean = false) {
        working = true
        error = null
        scope.launch {
            error = repo.setUserRole(target, role)
            if (error == null && clearInput) email = ""
            working = false
        }
    }

    SettingsPage("Owners", nav, subtitle = "Who can manage this household") {
        Column {
            if (users.isEmpty()) HelpText("No household members loaded.")
            users.forEach { person ->
                val you = person.email.equals(me?.email, ignoreCase = true)
                ListItemRow(
                    leading = {
                        Avatar(size = 36.dp, container = c.selected, content = c.accent) {
                            AvatarText(PhoneFormat.initials(person.name, person.email), fontSize = 12)
                        }
                    },
                    title = person.name?.ifBlank { null } ?: person.email,
                    subtitle = listOfNotNull(person.email, if (person.owner) "Owner" else "Member", if (you) "You" else null).joinToString(" · "),
                    trailing = {
                        when {
                            you && person.owner -> Pill("You")
                            person.owner -> TextAction("Remove", danger = true, enabled = !working && ownerCount > 1, onClick = { setRole(person.email, "member") })
                            else -> TextAction("Make owner", enabled = !working, onClick = { setRole(person.email, "owner") })
                        }
                    },
                )
            }
        }
        SectionLabel("Add owner")
        val add = {
            val target = email.trim()
            if (target.isEmpty()) error = "Enter an email address." else setRole(target, "owner", clearInput = true)
        }
        FieldLabel("Email address") {
            OlTextInput(
                value = email,
                onValueChange = { email = it },
                modifier = Modifier.fillMaxWidth(),
                placeholder = "name@example.com",
                keyboardType = KeyboardType.Email,
                imeAction = ImeAction.Done,
                onImeAction = add,
                contentDescription = "New owner email address",
            )
        }
        StatusText(error, error = true)
        PrimaryButton("Add owner", loading = working, onClick = add)
        HelpText("Owners can manage operational configuration and credentials. At least one owner must remain.")
    }
}

@Composable
private fun AssistantPage(
    repo: OpenLineRepository,
    operator: OperatorConfig?,
    drafts: SnapshotStateMap<String, String>,
    nav: Navigator,
) {
    val me by repo.me.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var prompt by remember(me?.agentPrompt) { mutableStateOf(me?.agentPrompt.orEmpty()) }
    var saving by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }

    SettingsPage("Assistant", nav, subtitle = "Shared voice assistant") {
        OperatorWarnings(operator)
        SectionLabel("Gemini Live")
        OperatorFields.assistant.forEach { OperatorFieldInput(it, operator, drafts, repo) }
        HelpText("Gemini key for the call assistant (Twilio only).")
        LabeledInput("Your assistant prompt", prompt, { prompt = it }, multiline = true)
        HelpText("Spoken when you hand a call to the assistant. Each person keeps their own prompt; it is also on Profile.")
        StatusText(status, error = failed)
        PrimaryButton("Save changes", loading = saving, enabled = operator != null, onClick = {
            saving = true
            status = null
            scope.launch {
                var error = repo.saveOperator(OperatorFields.patch(OperatorFields.assistant, drafts, operator))
                val profile = repo.me.value
                if (error == null && profile != null && prompt.trim() != profile.agentPrompt.orEmpty().trim()) {
                    error = repo.saveMe(
                        MeUpdate(
                            name = profile.name,
                            notifySms = profile.notifySms,
                            notifyCalls = profile.notifyCalls,
                            doNotRing = profile.doNotRing,
                            ringTimeoutSec = profile.ringTimeoutSec,
                            holdMusicUrl = profile.holdMusicUrl,
                            agentPrompt = prompt,
                        ),
                    )
                }
                if (error == null) drafts.remove("geminiApiKey")
                saving = false
                failed = error != null
                status = error ?: "Assistant settings saved."
            }
        })
    }
}
