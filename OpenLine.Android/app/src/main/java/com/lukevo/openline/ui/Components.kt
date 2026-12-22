package com.lukevo.openline.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val FieldShape = RoundedCornerShape(9.dp)

fun Modifier.bottomBorder(color: Color): Modifier = drawBehind {
    val y = size.height - 0.5.dp.toPx()
    drawLine(color, Offset(0f, y), Offset(size.width, y), 1.dp.toPx())
}

fun Modifier.topBorder(color: Color): Modifier = drawBehind {
    drawLine(color, Offset(0f, 0f), Offset(size.width, 0f), 1.dp.toPx())
}

@Composable
fun OlIconButton(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    container: Color = Color.Transparent,
    tint: Color = Ol.colors.text,
) {
    Box(
        modifier
            .size(44.dp)
            .clip(CircleShape)
            .background(container)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = null, tint = if (enabled) tint else tint.copy(alpha = 0.4f), modifier = Modifier.size(21.dp))
    }
}

/** Screen header from the design: back arrow, title with optional subtitle, trailing actions. */
@Composable
fun OlHeader(
    title: String,
    onBack: () -> Unit,
    subtitle: String? = null,
    trailing: @Composable RowScope.() -> Unit = {},
) {
    val c = Ol.colors
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 57.dp)
            .bottomBorder(c.border)
            .padding(horizontal = 13.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        OlIconButton(Icons.AutoMirrored.Outlined.ArrowBack, "Back", onBack)
        Column(Modifier.weight(1f)) {
            Text(title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!subtitle.isNullOrBlank()) {
                Text(subtitle, fontSize = 12.sp, color = c.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        trailing()
    }
}

@Composable
fun Avatar(
    modifier: Modifier = Modifier,
    size: Dp = 41.dp,
    container: Color = Ol.colors.fill,
    content: Color = Ol.colors.muted,
    rounded: Dp? = null,
    body: @Composable () -> Unit,
) {
    Box(
        modifier
            .size(size)
            .clip(if (rounded != null) RoundedCornerShape(rounded) else CircleShape)
            .background(container),
        contentAlignment = Alignment.Center,
    ) {
        CompositionLocalProvider(LocalContentColor provides content) { body() }
    }
}

@Composable
fun AvatarIcon(icon: ImageVector, size: Dp = 20.dp) {
    Icon(icon, contentDescription = null, modifier = Modifier.size(size))
}

@Composable
fun AvatarText(text: String, fontSize: Int = 13) {
    Text(text, fontSize = fontSize.sp, fontWeight = FontWeight.SemiBold, color = LocalContentColor.current)
}

@Composable
fun CountBadge(count: Int) {
    if (count <= 0) return
    Box(
        Modifier
            .defaultMinSize(minWidth = 19.dp, minHeight = 19.dp)
            .clip(RoundedCornerShape(20.dp))
            .background(Ol.colors.primary)
            .padding(horizontal = 5.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(count.toString(), color = Ol.colors.onPrimary, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        modifier = modifier.padding(top = 13.dp),
        color = Ol.colors.accent,
        fontSize = 12.sp,
        fontWeight = FontWeight.SemiBold,
    )
}

@Composable
fun HelpText(text: String, modifier: Modifier = Modifier, color: Color = Ol.colors.muted) {
    Text(text, modifier = modifier, color = color, fontSize = 12.sp, lineHeight = 17.sp)
}

/** Inline result line under a form. Errors use the danger color. */
@Composable
fun StatusText(text: String?, error: Boolean, modifier: Modifier = Modifier) {
    if (text.isNullOrBlank()) return
    HelpText(text, modifier, color = if (error) Ol.colors.danger else Ol.colors.muted)
}

@Composable
fun InfoNote(text: String, success: Boolean = false) {
    val c = Ol.colors
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(c.surface)
            .border(1.dp, c.border, RoundedCornerShape(10.dp))
            .padding(12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(
            if (success) Icons.Outlined.CheckCircle else Icons.Outlined.Info,
            contentDescription = null,
            tint = if (success) c.green else c.muted,
            modifier = Modifier.size(18.dp),
        )
        HelpText(text, Modifier.weight(1f), color = if (success) c.text else c.muted)
    }
}

@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
    icon: ImageVector? = null,
    container: Color = Ol.colors.primary,
) {
    val c = Ol.colors
    val active = enabled && !loading
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 46.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(if (active) container else container.copy(alpha = 0.45f))
            .clickable(enabled = active, role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (loading) {
            CircularProgressIndicator(Modifier.size(16.dp), color = c.onPrimary, strokeWidth = 2.dp)
            Spacer(Modifier.width(10.dp))
        } else if (icon != null) {
            Icon(icon, contentDescription = null, tint = c.onPrimary, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, color = c.onPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
    }
}

@Composable
fun SecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: ImageVector? = null,
    danger: Boolean = false,
) {
    val c = Ol.colors
    val fg = if (danger) c.danger else c.text
    Row(
        modifier
            .heightIn(min = 44.dp)
            .clip(RoundedCornerShape(24.dp))
            .border(1.dp, c.border, RoundedCornerShape(24.dp))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Icon(icon, contentDescription = null, tint = fg.copy(alpha = if (enabled) 1f else 0.4f), modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, color = fg.copy(alpha = if (enabled) 1f else 0.4f), fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
    }
}

@Composable
fun TextAction(text: String, onClick: () -> Unit, danger: Boolean = false, enabled: Boolean = true) {
    val color = if (danger) Ol.colors.danger else Ol.colors.accent
    Text(
        text,
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 6.dp, vertical = 8.dp),
        color = if (enabled) color else color.copy(alpha = 0.4f),
        fontSize = 12.sp,
        fontWeight = FontWeight.SemiBold,
    )
}

@Composable
fun FieldLabel(label: String, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = Ol.colors.text)
        content()
    }
}

@Composable
fun OlTextInput(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    readOnly: Boolean = false,
    enabled: Boolean = true,
    singleLine: Boolean = true,
    minLines: Int = 1,
    keyboardType: KeyboardType = KeyboardType.Text,
    imeAction: ImeAction = ImeAction.Default,
    onImeAction: (() -> Unit)? = null,
    password: Boolean = false,
    monospace: Boolean = false,
    shape: RoundedCornerShape = FieldShape,
    contentPadding: PaddingValues = PaddingValues(horizontal = 12.dp, vertical = 11.dp),
    contentDescription: String? = null,
) {
    val c = Ol.colors
    val dim = readOnly || !enabled
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.then(
            if (contentDescription != null) Modifier.semantics { this.contentDescription = contentDescription } else Modifier,
        ),
        readOnly = readOnly,
        enabled = enabled,
        singleLine = singleLine,
        minLines = minLines,
        textStyle = TextStyle(
            color = if (dim) c.muted else c.text,
            fontSize = 14.sp,
            fontFamily = if (monospace) FontFamily.Monospace else FontFamily.Default,
        ),
        cursorBrush = SolidColor(c.accent),
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType, imeAction = imeAction),
        keyboardActions = KeyboardActions(onAny = { onImeAction?.invoke() }),
        visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
        decorationBox = { inner ->
            Box(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 44.dp)
                    .clip(shape)
                    .background(if (dim) c.fill else c.surface)
                    .border(1.dp, c.border, shape)
                    .padding(contentPadding),
                contentAlignment = if (singleLine) Alignment.CenterStart else Alignment.TopStart,
            ) {
                if (value.isEmpty() && placeholder != null) {
                    Text(placeholder, color = c.muted, fontSize = 14.sp)
                }
                inner()
            }
        },
    )
}

@Composable
fun LabeledInput(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String? = null,
    readOnly: Boolean = false,
    keyboardType: KeyboardType = KeyboardType.Text,
    multiline: Boolean = false,
    monospace: Boolean = false,
) {
    FieldLabel(label) {
        OlTextInput(
            value = value,
            onValueChange = onValueChange,
            modifier = Modifier.fillMaxWidth(),
            placeholder = placeholder,
            readOnly = readOnly,
            singleLine = !multiline,
            minLines = if (multiline) 5 else 1,
            keyboardType = keyboardType,
            monospace = monospace,
            contentDescription = label,
        )
    }
}

data class SelectOption<T>(val value: T, val label: String)

@Composable
fun <T> OlSelect(
    options: List<SelectOption<T>>,
    selected: T?,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    contentDescription: String,
    shape: RoundedCornerShape = FieldShape,
    emphasized: Boolean = false,
) {
    val c = Ol.colors
    var open by remember { mutableStateOf(false) }
    val current = options.firstOrNull { it.value == selected } ?: options.firstOrNull()
    Box(modifier) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = if (emphasized) 45.dp else 44.dp)
                .clip(shape)
                .background(if (enabled) c.surface else c.fill)
                .border(1.dp, c.border, shape)
                .clickable(enabled = enabled, role = Role.DropdownList) { open = true }
                .semantics { this.contentDescription = contentDescription }
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                current?.label.orEmpty(),
                modifier = Modifier.weight(1f),
                color = if (enabled) c.text else c.muted,
                fontSize = 14.sp,
                fontWeight = if (emphasized) FontWeight.Medium else FontWeight.Normal,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = c.muted, modifier = Modifier.size(20.dp))
        }
        DropdownMenu(
            expanded = open,
            onDismissRequest = { open = false },
            modifier = Modifier.widthIn(min = 220.dp).background(c.bg),
        ) {
            options.forEach { option ->
                DropdownMenuItem(
                    text = {
                        Text(
                            option.label,
                            fontWeight = if (option.value == current?.value) FontWeight.SemiBold else FontWeight.Normal,
                            color = c.text,
                        )
                    },
                    onClick = {
                        open = false
                        onSelect(option.value)
                    },
                )
            }
        }
    }
}

@Composable
fun SettingsRow(icon: ImageVector, title: String, description: String, onClick: () -> Unit) {
    val c = Ol.colors
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 55.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = 11.dp, horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(13.dp),
    ) {
        Icon(icon, contentDescription = null, tint = c.muted, modifier = Modifier.size(20.dp))
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.Medium, color = c.text)
            Text(description, fontSize = 12.sp, color = c.muted, modifier = Modifier.padding(top = 3.dp))
        }
        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = c.muted, modifier = Modifier.size(18.dp))
    }
}

@Composable
fun SwitchRow(title: String, checked: Boolean, onChange: (Boolean) -> Unit, description: String? = null, enabled: Boolean = true) {
    val c = Ol.colors
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .clickable(enabled = enabled, role = Role.Switch) { onChange(!checked) }
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.Medium, color = c.text)
            if (!description.isNullOrBlank()) {
                Text(description, fontSize = 12.sp, color = c.muted, modifier = Modifier.padding(top = 2.dp))
            }
        }
        Switch(
            checked = checked,
            onCheckedChange = null,
            enabled = enabled,
            colors = SwitchDefaults.colors(
                checkedTrackColor = c.primary,
                checkedThumbColor = c.onPrimary,
                uncheckedTrackColor = c.fill,
                uncheckedBorderColor = c.border,
                uncheckedThumbColor = c.muted,
            ),
        )
    }
}

/** List row for people, numbers, and sessions: leading avatar, two lines, trailing action. */
@Composable
fun ListItemRow(
    leading: @Composable () -> Unit,
    title: String,
    subtitle: String?,
    trailing: @Composable RowScope.() -> Unit = {},
    detail: @Composable ColumnScope.() -> Unit = {},
) {
    val c = Ol.colors
    Row(
        Modifier
            .fillMaxWidth()
            .bottomBorder(c.border)
            .padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        leading()
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.SemiBold, color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!subtitle.isNullOrBlank()) Text(subtitle, fontSize = 11.sp, color = c.muted)
            detail()
        }
        trailing()
    }
}

@Composable
fun Pill(text: String) {
    val c = Ol.colors
    Text(
        text,
        modifier = Modifier
            .clip(RoundedCornerShape(20.dp))
            .background(c.selected)
            .padding(horizontal = 9.dp, vertical = 4.dp),
        color = c.accent,
        fontSize = 11.sp,
        fontWeight = FontWeight.SemiBold,
    )
}

/**
 * Stored-secret editor from the design. Secrets are never shown; replacing stages a draft that the
 * page's Save sends, and Remove clears the stored value immediately after confirmation.
 */
@Composable
fun SecretInput(
    label: String,
    stored: Boolean,
    fromEnv: Boolean,
    canSave: Boolean,
    draft: String,
    onDraft: (String) -> Unit,
    onRemove: () -> Unit,
    multiline: Boolean = false,
) {
    val c = Ol.colors
    var mode by remember { mutableStateOf("view") }
    var value by remember { mutableStateOf("") }
    val staged = draft.isNotBlank()
    val effective = stored || staged
    FieldLabel(label) {
        val boxModifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clip(FieldShape)
            .border(1.dp, c.border, FieldShape)
            .padding(horizontal = 10.dp, vertical = 4.dp)
        when {
            fromEnv -> Row(boxModifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Outlined.Lock, contentDescription = null, tint = c.green, modifier = Modifier.size(18.dp))
                Text("Set by Worker", color = c.muted, fontSize = 13.sp, modifier = Modifier.weight(1f))
            }
            mode == "edit" && multiline -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OlTextInput(
                    value = value,
                    onValueChange = { value = it },
                    modifier = Modifier.fillMaxWidth(),
                    placeholder = "Paste JSON…",
                    enabled = canSave,
                    singleLine = false,
                    minLines = 6,
                    monospace = true,
                    contentDescription = "Replacement secret",
                )
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    TextAction("Apply", enabled = canSave && value.isNotBlank(), onClick = {
                        onDraft(value.trim())
                        value = ""
                        mode = "view"
                    })
                    TextAction("Cancel", onClick = {
                        value = ""
                        mode = "view"
                    })
                }
            }
            mode == "edit" -> Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                OlTextInput(
                    value = value,
                    onValueChange = { value = it },
                    modifier = Modifier.weight(1f),
                    placeholder = "New secret",
                    password = true,
                    enabled = canSave,
                    contentDescription = "Replacement secret",
                )
                TextAction("Apply", enabled = canSave && value.isNotBlank(), onClick = {
                    onDraft(value.trim())
                    value = ""
                    mode = "view"
                })
                TextAction("Cancel", onClick = {
                    value = ""
                    mode = "view"
                })
            }
            mode == "confirm" -> Row(boxModifier, verticalAlignment = Alignment.CenterVertically) {
                Text("Remove stored secret?", color = c.muted, fontSize = 13.sp, modifier = Modifier.weight(1f))
                TextAction("Remove", danger = true, onClick = {
                    onDraft("")
                    onRemove()
                    mode = "view"
                })
                TextAction("Cancel", onClick = { mode = "view" })
            }
            else -> Row(boxModifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(
                    if (effective) Icons.Outlined.Lock else Icons.Outlined.Key,
                    contentDescription = null,
                    tint = if (effective) c.green else c.muted,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    when {
                        staged -> "Replacement staged"
                        stored -> "Stored"
                        else -> "Not set"
                    },
                    color = c.muted,
                    fontSize = 13.sp,
                    modifier = Modifier.weight(1f),
                )
                TextAction(if (effective) "Replace" else "Set", onClick = { mode = "edit" })
                if (stored && !staged) TextAction("Remove", danger = true, onClick = { mode = "confirm" })
            }
        }
        if (fromEnv) {
            HelpText("Set by the Worker environment.")
        } else if (mode == "edit" && !canSave) {
            HelpText("Needs OPERATOR_SECRET_KEY on the Worker.")
        }
    }
}

@Composable
fun Divider(modifier: Modifier = Modifier) {
    Box(
        modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(Ol.colors.border),
    )
}
