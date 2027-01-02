package com.vineyard.vynaraPro.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable

private val VynaraColorScheme = darkColorScheme(
    primary = VynaraAccent,
    onPrimary = VynaraBg,
    secondary = VynaraAccentIndigo,
    onSecondary = VynaraText,
    background = VynaraBg,
    onBackground = VynaraText,
    surface = VynaraElevated,
    onSurface = VynaraText,
    surfaceVariant = VynaraCard,
    onSurfaceVariant = VynaraTextMuted,
    outline = VynaraCardBorder,
    error = VynaraErr,
    onError = VynaraBg
)

@Composable
fun VynaraProTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = VynaraColorScheme,
        typography = VynaraTypography,
        content = content
    )
}
