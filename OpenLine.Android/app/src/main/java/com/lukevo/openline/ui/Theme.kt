package com.lukevo.openline.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

@Immutable
data class OlColors(
    val bg: Color,
    val surface: Color,
    val text: Color,
    val muted: Color,
    val border: Color,
    val accent: Color,
    val selected: Color,
    val fill: Color,
    val primary: Color,
    val onPrimary: Color,
    val danger: Color,
    val green: Color,
)

private val Light = OlColors(
    bg = Color(0xFFFFFFFF),
    surface = Color(0xFFF7F9FC),
    text = Color(0xFF17212C),
    muted = Color(0xFF627080),
    border = Color(0xFFE3E7EB),
    accent = Color(0xFF176BCE),
    selected = Color(0xFFE7F0FF),
    fill = Color(0xFFEDF1F5),
    primary = Color(0xFF176BCE),
    onPrimary = Color(0xFFFFFFFF),
    danger = Color(0xFFB94141),
    green = Color(0xFF18764F),
)

private val Dark = OlColors(
    bg = Color(0xFF15191E),
    surface = Color(0xFF1B2027),
    text = Color(0xFFEDF1F5),
    muted = Color(0xFF9BA8B8),
    border = Color(0xFF333C47),
    accent = Color(0xFF79B5FF),
    selected = Color(0xFF223A56),
    fill = Color(0xFF29323C),
    primary = Color(0xFF286BB9),
    onPrimary = Color(0xFFFFFFFF),
    danger = Color(0xFFF08989),
    green = Color(0xFF83D9AC),
)

val LocalOl = staticCompositionLocalOf { Light }

object Ol {
    val colors: OlColors
        @Composable get() = LocalOl.current
}

private val Type = Typography(
    bodyLarge = TextStyle(fontSize = 14.sp, lineHeight = 20.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp),
    bodySmall = TextStyle(fontSize = 12.sp, lineHeight = 16.sp),
    labelLarge = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
    titleLarge = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.45).sp),
)

@Composable
fun OpenLineTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val ol = if (dark) Dark else Light
    val scheme = if (dark) {
        darkColorScheme(
            primary = ol.primary,
            onPrimary = ol.onPrimary,
            secondary = ol.accent,
            background = ol.bg,
            onBackground = ol.text,
            surface = ol.bg,
            onSurface = ol.text,
            surfaceVariant = ol.fill,
            onSurfaceVariant = ol.muted,
            surfaceContainerHigh = ol.surface,
            surfaceContainer = ol.surface,
            outline = ol.border,
            outlineVariant = ol.border,
            error = ol.danger,
        )
    } else {
        lightColorScheme(
            primary = ol.primary,
            onPrimary = ol.onPrimary,
            secondary = ol.accent,
            background = ol.bg,
            onBackground = ol.text,
            surface = ol.bg,
            onSurface = ol.text,
            surfaceVariant = ol.fill,
            onSurfaceVariant = ol.muted,
            surfaceContainerHigh = ol.bg,
            surfaceContainer = ol.bg,
            outline = ol.border,
            outlineVariant = ol.border,
            error = ol.danger,
        )
    }
    CompositionLocalProvider(LocalOl provides ol) {
        MaterialTheme(colorScheme = scheme, typography = Type, content = content)
    }
}
