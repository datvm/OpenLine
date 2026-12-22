package com.lukevo.openline.ui

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.lukevo.openline.data.ContactDirectory
import com.lukevo.openline.data.PhoneFormat
import kotlinx.coroutines.launch

/** Reloads contacts each time the screen returns to the front, so edits and grants show up. */
@Composable
fun ContactNamesSync() {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { ContactDirectory.refresh(context) }
    }
}

@Composable
fun contactName(number: String?): String? {
    val names by ContactDirectory.names.collectAsStateWithLifecycle()
    return names.nameFor(number)
}

/** A caller or peer: the contact name with the number always under it, or just the number. */
@Composable
fun PeerLabel(
    number: String?,
    color: Color,
    fontSize: TextUnit,
    modifier: Modifier = Modifier,
    fontWeight: FontWeight = FontWeight.SemiBold,
    textAlign: TextAlign = TextAlign.Start,
) {
    val name = contactName(number)
    Column(modifier, horizontalAlignment = if (textAlign == TextAlign.Center) Alignment.CenterHorizontally else Alignment.Start) {
        Text(name ?: PhoneFormat.phone(number), style = TextStyle(color = color, fontSize = fontSize, fontWeight = fontWeight, textAlign = textAlign))
        if (name != null) Text(PhoneFormat.phone(number), color = Ol.colors.muted, fontSize = 13.sp, textAlign = textAlign)
    }
}

/** Puts the dialable form (E.164 when known) on the clipboard. */
fun copyPhoneNumber(context: Context, number: String) {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
    val text = PhoneFormat.tryE164(number) ?: number.trim()
    clipboard.setPrimaryClip(ClipData.newPlainText("Phone number", text))
    // Android 13 and later show their own clipboard confirmation.
    if (Build.VERSION.SDK_INT < 33) Toast.makeText(context, "Number copied", Toast.LENGTH_SHORT).show()
}

@Composable
fun CopyNumberButton(number: String, label: String, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    OlIconButton(
        Icons.Outlined.ContentCopy,
        label = label,
        onClick = { copyPhoneNumber(context, number) },
        modifier = modifier,
        tint = Ol.colors.muted,
    )
}

private const val Prefs = "openline.contacts"
private const val PromptDismissed = "promptDismissed"
private const val Blocked = "blocked"

/** Inline ask on the inbox. "Not now" hides it; the permission stays available in App settings. */
@Composable
fun ContactsPermissionCard(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val prefs = remember(context) { context.getSharedPreferences(Prefs, Context.MODE_PRIVATE) }
    var dismissed by remember { mutableStateOf(prefs.getBoolean(PromptDismissed, false)) }
    var granted by remember { mutableStateOf(ContactDirectory.hasPermission(context)) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { granted = ContactDirectory.hasPermission(context) }
    }
    val scope = rememberCoroutineScope()
    val request = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        granted = allowed
        if (allowed) {
            scope.launch { ContactDirectory.refresh(context) }
        } else {
            val canAskAgain = (context as? Activity)?.shouldShowRequestPermissionRationale(Manifest.permission.READ_CONTACTS) == true
            prefs.edit().putBoolean(Blocked, !canAskAgain).apply()
        }
    }
    if (granted || dismissed) return

    val c = Ol.colors
    val shape = RoundedCornerShape(10.dp)
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(c.surface)
            .border(1.dp, c.border, shape)
            .padding(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 4.dp),
    ) {
        Text("Show contact names", fontWeight = FontWeight.SemiBold, fontSize = 14.sp, color = c.text)
        HelpText("OpenLine reads your contacts on this phone to label numbers. It never changes or uploads them.")
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
            TextAction("Not now", onClick = {
                prefs.edit().putBoolean(PromptDismissed, true).apply()
                dismissed = true
            })
            TextAction("Allow", onClick = {
                if (prefs.getBoolean(Blocked, false)) {
                    SystemSettings.appDetails(context)
                } else {
                    request.launch(Manifest.permission.READ_CONTACTS)
                }
            })
        }
    }
}
