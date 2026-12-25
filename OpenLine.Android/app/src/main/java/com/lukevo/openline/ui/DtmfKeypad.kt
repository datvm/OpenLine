package com.lukevo.openline.ui

import android.media.AudioManager
import android.media.ToneGenerator
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val KeyRows = listOf(
    listOf('1' to "", '2' to "ABC", '3' to "DEF"),
    listOf('4' to "GHI", '5' to "JKL", '6' to "MNO"),
    listOf('7' to "PQRS", '8' to "TUV", '9' to "WXYZ"),
    listOf('*' to "", '0' to "+", '#' to ""),
)

private const val TONE_MS = 150

/** In-call DTMF keys. The Voice SDK sends the tone to the far end only, so the local beep is played here. */
@Composable
fun DtmfKeypad(digits: String, onDigit: (Char) -> Unit, modifier: Modifier = Modifier) {
    val c = Ol.colors
    val tones = remember { runCatching { ToneGenerator(AudioManager.STREAM_DTMF, 70) }.getOrNull() }
    DisposableEffect(tones) { onDispose { tones?.release() } }

    Column(
        modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            digits.takeLast(20),
            color = c.text,
            fontSize = 20.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
        )
        KeyRows.forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                row.forEach { (digit, letters) ->
                    Column(
                        Modifier
                            .width(76.dp)
                            .height(52.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(c.fill)
                            .clickable(role = Role.Button) {
                                tones?.startTone(toneFor(digit), TONE_MS)
                                onDigit(digit)
                            }
                            .semantics(mergeDescendants = true) { contentDescription = "Key $digit" },
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Text(digit.toString(), color = c.text, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                        if (letters.isNotEmpty()) Text(letters, color = c.muted, fontSize = 9.sp, lineHeight = 10.sp)
                    }
                }
            }
        }
    }
}

private fun toneFor(digit: Char): Int = when (digit) {
    '*' -> ToneGenerator.TONE_DTMF_S
    '#' -> ToneGenerator.TONE_DTMF_P
    else -> ToneGenerator.TONE_DTMF_0 + digit.digitToInt()
}
