package com.lukevo.openline.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val Colors = darkColorScheme(
    primary = Color(0xFF3DDC97),
    onPrimary = Color(0xFF052117),
    primaryContainer = Color(0xFF1F8A4C),
    onPrimaryContainer = Color(0xFFE7F2EC),
    secondary = Color(0xFFE7C56A),
    onSecondary = Color(0xFF241C08),
    background = Color(0xFF0E1412),
    onBackground = Color(0xFFE7F2EC),
    surface = Color(0xFF17211C),
    onSurface = Color(0xFFE7F2EC),
    surfaceVariant = Color(0xFF24312A),
    onSurfaceVariant = Color(0xFFB7C7BE),
    error = Color(0xFFFFB4AB),
    errorContainer = Color(0xFF8C2F2A),
    onErrorContainer = Color(0xFFFFDAD6),
)

@Composable
fun OpenLineTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = Colors, content = content)
}
