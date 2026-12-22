package com.lukevo.openline.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.sync.OpenLineRepository

@Composable
fun NewConversationScreen(repo: OpenLineRepository, nav: Navigator) {
    val selected by repo.selectedFrom.collectAsStateWithLifecycle()
    var number by rememberSaveable { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }

    val submit = {
        val e164 = PhoneFormat.tryE164(number)
        if (e164 == null) {
            error = "Enter a number in E.164, for example +15551234567."
        } else {
            error = null
            nav.replace(Route.Chat(e164))
        }
    }

    Column(Modifier.fillMaxSize()) {
        OlHeader(
            title = "New conversation",
            subtitle = selected?.let { "From ${PhoneFormat.phone(it)}" },
            onBack = nav::back,
        )
        Column(Modifier.padding(horizontal = 16.dp, vertical = 14.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            FieldLabel("Phone number") {
                OlTextInput(
                    value = number,
                    onValueChange = {
                        number = it
                        error = null
                    },
                    modifier = Modifier.fillMaxWidth().focusRequester(focus),
                    placeholder = "+1 (204) 555-…",
                    keyboardType = KeyboardType.Phone,
                    imeAction = ImeAction.Go,
                    onImeAction = submit,
                    contentDescription = "Recipient phone number",
                )
            }
            PhoneFormat.tryE164(number)?.let { typed ->
                if (contactName(typed) != null) PeerLabel(typed, color = Ol.colors.text, fontSize = 15.sp)
            }
            StatusText(error, error = true)
            PrimaryButton("Continue", onClick = submit, enabled = number.isNotBlank())
        }
    }
}
