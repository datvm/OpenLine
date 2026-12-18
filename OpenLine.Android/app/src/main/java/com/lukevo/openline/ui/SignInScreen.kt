package com.lukevo.openline.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.lukevo.openline.sync.OpenLineRepository
import kotlinx.coroutines.launch

@Composable
fun SignInScreen(repo: OpenLineRepository) {
    val busy by repo.busy.collectAsStateWithLifecycle()
    val banner by repo.banner.collectAsStateWithLifecycle()
    val unreachable by repo.unreachable.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val c = Ol.colors
    var base by rememberSaveable { mutableStateOf(repo.session.apiBaseUrl) }
    var showToken by rememberSaveable { mutableStateOf(false) }
    var accessId by remember { mutableStateOf(repo.session.accessClientId) }
    var secret by remember { mutableStateOf(repo.session.accessClientSecret) }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 32.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Spacer(Modifier.height(24.dp))
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            BrandMark(size = 56.dp)
            Spacer(Modifier.height(16.dp))
            Text("OpenLine", fontSize = 24.sp, fontWeight = FontWeight.SemiBold, color = c.text)
            Spacer(Modifier.height(6.dp))
            HelpText("Sign in with the passkey for your household.")
        }
        Spacer(Modifier.height(8.dp))

        if (unreachable) InfoNote("Could not reach OpenLine. Check the address and your connection.")
        banner?.let { InfoNote(it) }

        FieldLabel("OpenLine address") {
            OlTextInput(
                value = base,
                onValueChange = { base = it },
                modifier = Modifier.fillMaxWidth(),
                placeholder = "https://openline.example",
                keyboardType = KeyboardType.Uri,
                imeAction = ImeAction.Go,
                onImeAction = { if (base.isNotBlank() && !busy) repo.beginPasskeyLogin(context, base) },
                contentDescription = "OpenLine address",
            )
        }
        PrimaryButton(
            "Sign in with passkey",
            icon = Icons.Outlined.Key,
            enabled = base.isNotBlank() && !busy,
            onClick = { repo.beginPasskeyLogin(context, base) },
        )
        HelpText("Your browser opens to confirm the passkey, then returns here. You do not paste any tokens.")

        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            TextAction(if (showToken) "Hide service token sign-in" else "Use a service token instead", onClick = { showToken = !showToken })
        }
        if (showToken) {
            HelpText("Only if someone already set up an Access service token for this phone. Most people should use a passkey.")
            LabeledInput("Access client ID", accessId, { accessId = it })
            FieldLabel("Access client secret") {
                OlTextInput(
                    value = secret,
                    onValueChange = { secret = it },
                    modifier = Modifier.fillMaxWidth(),
                    password = true,
                    contentDescription = "Access client secret",
                )
            }
            SecondaryButton(
                if (busy) "Connecting…" else "Connect with service token",
                enabled = !busy && base.isNotBlank() && accessId.isNotBlank() && secret.isNotBlank(),
                modifier = Modifier.fillMaxWidth(),
                onClick = { scope.launch { repo.connect(base, accessId, secret) } },
            )
        }
    }
}
