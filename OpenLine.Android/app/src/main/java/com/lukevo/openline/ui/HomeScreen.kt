package com.lukevo.openline.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.automirrored.outlined.PhoneMissed
import androidx.compose.material.icons.outlined.Call
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Phone
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Voicemail
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.lukevo.openline.data.Inbox
import com.lukevo.openline.data.InboxPreviewKind
import com.lukevo.openline.data.InboxThread
import com.lukevo.openline.data.Me
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.sync.OpenLineRepository
import kotlinx.coroutines.launch

@Composable
fun HomeScreen(repo: OpenLineRepository, nav: Navigator) {
    val me by repo.me.collectAsStateWithLifecycle()
    val numbers by repo.numbers.collectAsStateWithLifecycle()
    val selected by repo.selectedFrom.collectAsStateWithLifecycle()
    val conversations by repo.conversationList.collectAsStateWithLifecycle()
    val calls by repo.callList.collectAsStateWithLifecycle()
    val voicemails by repo.voicemailList.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val c = Ol.colors

    val threads = remember(conversations, calls, selected) { Inbox.threads(conversations, calls, selected) }
    val lineVoicemails = remember(voicemails, calls, selected) { Inbox.voicemailsForLine(voicemails, calls, selected) }
    val unheard = lineVoicemails.count { it.listenedAt == null }

    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 57.dp)
                .bottomBorder(c.border)
                .padding(start = 15.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                BrandMark()
                Text("OpenLine", style = androidx.compose.material3.MaterialTheme.typography.titleLarge, color = c.text)
            }
            AccountMenu(
                me = me,
                onSettings = { nav.push(Route.Settings) },
                onSignOut = { scope.launch { repo.signOut() } },
            )
        }

        if (numbers.isNotEmpty()) {
            val options = numbers.map { line ->
                val count = Inbox.lineNewCount(line.e164, conversations, calls, voicemails)
                SelectOption(line.e164, PhoneFormat.phone(line.e164) + if (count > 0) " · $count new" else "")
            }
            Row(
                Modifier.padding(start = 15.dp, end = 8.dp, top = 12.dp, bottom = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                OlSelect(
                    options = options,
                    selected = selected,
                    onSelect = { repo.setSelectedFrom(it) },
                    modifier = Modifier.weight(1f),
                    contentDescription = "Select phone number",
                    shape = RoundedCornerShape(10.dp),
                    emphasized = true,
                )
                val own = selected?.takeIf { line -> numbers.any { it.e164 == line } } ?: numbers.first().e164
                CopyNumberButton(own, label = "Copy my number")
            }
        }

        Box(Modifier.weight(1f)) {
            LazyColumn(
                Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 9.dp, end = 9.dp, top = if (numbers.isEmpty()) 8.dp else 0.dp, bottom = 96.dp),
            ) {
                item(key = "contacts") {
                    ContactsPermissionCard(Modifier.padding(horizontal = 7.dp, vertical = 4.dp))
                }
                item(key = "voicemail") {
                    InboxRow(
                        onClick = { nav.push(Route.Voicemail) },
                        highlighted = true,
                        avatar = {
                            Avatar(rounded = 12.dp, container = c.selected, content = c.accent) { AvatarIcon(Icons.Outlined.Voicemail) }
                        },
                        title = "Voicemail",
                        time = null,
                        preview = when (lineVoicemails.size) {
                            0 -> "No messages"
                            1 -> "1 message"
                            else -> "${lineVoicemails.size} messages"
                        },
                        previewIcon = null,
                        badge = unheard,
                    )
                    Divider(Modifier.padding(horizontal = 7.dp, vertical = 6.dp))
                }
                if (threads.isEmpty()) {
                    item(key = "empty") {
                        Text(
                            "No conversations yet.",
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 16.dp),
                            color = c.muted,
                        )
                    }
                }
                items(threads, key = { PhoneFormat.phoneKey(it.peerE164) }) { thread ->
                    ThreadRow(thread) { nav.push(Route.Chat(thread.peerE164)) }
                }
            }

            Row(
                Modifier
                    .align(Alignment.BottomEnd)
                    .padding(16.dp)
                    .shadow(6.dp, RoundedCornerShape(16.dp))
                    .clip(RoundedCornerShape(16.dp))
                    .background(c.primary)
                    .clickable(role = Role.Button) { nav.push(Route.NewConversation) }
                    .padding(horizontal = 17.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                Icon(Icons.Outlined.EditNote, contentDescription = null, tint = c.onPrimary, modifier = Modifier.size(20.dp))
                Text("New conversation", color = c.onPrimary, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun ThreadRow(thread: InboxThread, onClick: () -> Unit) {
    val name = contactName(thread.peerE164)
    InboxRow(
        onClick = onClick,
        highlighted = false,
        avatar = { Avatar { AvatarIcon(Icons.Outlined.Person) } },
        title = name ?: PhoneFormat.phone(thread.peerE164),
        number = name?.let { PhoneFormat.phone(thread.peerE164) },
        time = PhoneFormat.shortWhen(thread.lastAt),
        preview = thread.preview.ifBlank { " " },
        previewIcon = when (thread.kind) {
            InboxPreviewKind.Missed -> Icons.AutoMirrored.Outlined.PhoneMissed
            InboxPreviewKind.Call -> Icons.Outlined.Call
            InboxPreviewKind.Sms -> Icons.Outlined.ChatBubbleOutline
        },
        badge = if (thread.unread) 1 else 0,
        missed = thread.kind == InboxPreviewKind.Missed,
    )
}

@Composable
private fun InboxRow(
    onClick: () -> Unit,
    highlighted: Boolean,
    avatar: @Composable () -> Unit,
    title: String,
    time: String?,
    preview: String,
    previewIcon: androidx.compose.ui.graphics.vector.ImageVector?,
    badge: Int,
    missed: Boolean = false,
    number: String? = null,
) {
    val c = Ol.colors
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 69.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (highlighted) c.surface else androidx.compose.ui.graphics.Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 7.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(11.dp),
    ) {
        avatar()
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                Text(
                    title,
                    modifier = Modifier.weight(1f),
                    fontWeight = if (badge > 0) FontWeight.Bold else FontWeight.SemiBold,
                    color = c.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (time != null) Text(time, fontSize = 11.sp, color = c.muted, maxLines = 1)
                if (time == null) CountBadge(badge)
            }
            if (number != null) Text(number, fontSize = 12.sp, color = c.muted, maxLines = 1)
            Row(
                Modifier.padding(top = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                    if (previewIcon != null) {
                        Icon(
                            previewIcon,
                            contentDescription = null,
                            tint = if (missed) c.danger else c.muted,
                            modifier = Modifier.size(13.dp),
                        )
                        Spacer(Modifier.width(4.dp))
                    }
                    Text(
                        preview,
                        fontSize = 12.sp,
                        color = if (badge > 0 && time != null) c.text else c.muted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (time != null) CountBadge(badge)
            }
        }
    }
}

@Composable
private fun AccountMenu(me: Me?, onSettings: () -> Unit, onSignOut: () -> Unit) {
    val c = Ol.colors
    var open by remember { mutableStateOf(false) }
    val initials = PhoneFormat.initials(me?.name, me?.email).ifBlank { "OL" }
    val displayName = me?.name?.ifBlank { null } ?: me?.email?.substringBefore('@') ?: "Account"
    Box {
        Box(
            Modifier
                .size(44.dp)
                .clip(CircleShape)
                .clickable(role = Role.Button) { open = true }
                .semantics { contentDescription = "Account menu" },
            contentAlignment = Alignment.Center,
        ) {
            Avatar(size = 34.dp, container = c.selected, content = c.accent) { AvatarText(initials, fontSize = 11) }
        }
        DropdownMenu(
            expanded = open,
            onDismissRequest = { open = false },
            modifier = Modifier.width(200.dp).background(c.bg),
        ) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                Text(displayName, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = c.text)
                Text(if (me?.owner == true) "Owner" else "Member", fontSize = 11.sp, color = c.muted)
            }
            DropdownMenuItem(
                text = { Text("Settings", color = c.text) },
                leadingIcon = { Icon(Icons.Outlined.Settings, contentDescription = null, tint = c.text) },
                onClick = {
                    open = false
                    onSettings()
                },
            )
            DropdownMenuItem(
                text = { Text("Sign out", color = c.text) },
                leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Logout, contentDescription = null, tint = c.text) },
                onClick = {
                    open = false
                    onSignOut()
                },
            )
        }
    }
}

@Composable
fun BrandMark(size: Dp = 27.dp) {
    val c = Ol.colors
    Box(
        Modifier
            .size(size)
            .clip(RoundedCornerShape(size * 0.3f))
            .background(c.primary),
        contentAlignment = Alignment.Center,
    ) {
        Icon(Icons.Outlined.Phone, contentDescription = null, tint = c.onPrimary, modifier = Modifier.size(size * 0.6f))
    }
}
