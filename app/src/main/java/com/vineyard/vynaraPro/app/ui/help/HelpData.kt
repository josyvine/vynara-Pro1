package com.vineyard.vynaraPro.app.ui.help

/**
 * Structured A-to-Z guide sections shown inside the Help Guide accordion.
 */
data class HelpGuideSection(
    val id: String,
    val title: String,
    val summary: String,
    val bullets: List<String>
)

val vynaraHelpSections: List<HelpGuideSection> = listOf(
    HelpGuideSection(
        id = "a",
        title = "A. What is Vynara Pro & Purpose",
        summary = "Tri-mode AI procedural 3D builder powered by Three.js r170.",
        bullets = listOf(
            "Vynara Pro builds real-time procedural 3D geometry directly in Three.js r170 using clean modular steps (THREE, root, state, helpers) and exports standard binary .GLB models.",
            "All three operating modes feed into the exact same 3D viewport, step queue, and .GLB exporter with zero central backend server or developer API cost.",
            "Three.js r170 and its studio addons (OrbitControls, GLTFExporter, RoomEnvironment, RoundedBoxGeometry) are bundled locally for reliable offline rendering."
        )
    ),
    HelpGuideSection(
        id = "b",
        title = "B. Mode 1 — Direct Gemini API Key Mode",
        summary = "Works on Android 10–16+ with your own API keys.",
        bullets = listOf(
            "Open Settings → Gemini API Keys Pool and add one or more Google Gemini API keys (stored locally on your device inside WebView storage).",
            "Supports round-robin, auto-failover, and manual rotation, live model syncing, backup fallback models, thinking levels, and output lengths up to 1,048,576 tokens.",
            "Streams procedural steps live from generativelanguage.googleapis.com with automatic truncation handoff, auto-fix retries, and Pause/Resume."
        )
    ),
    HelpGuideSection(
        id = "c",
        title = "C. Mode 2 — Gemini Tasks + ngrok Bridge",
        summary = "Optional OAuth 2.1 MCP server for Android 10–16+ (no Termux).",
        bullets = listOf(
            "In Settings → Gemini Tasks Integration, enter your own free ngrok authtoken, static ngrok dev domain, and a local approval PIN (4+ characters).",
            "Tap Start Tasks Bridge to run the local Ktor CIO MCP 2025-11-25 server bound strictly to 127.0.0.1:8080 inside a persistent foreground service.",
            "All Mode 2 secrets (ngrok token, PIN hash, OAuth secrets, tokens) are stored in Android EncryptedSharedPreferences and never placed in localStorage.",
            "Copy https://<your-domain>/mcp and connect it once at gemini.google.com/customize/connectors using PKCE S256 OAuth consent.",
            "Disable battery optimization on Android 10 OEM phones so the bridge stays alive while you switch to the Gemini app."
        )
    ),
    HelpGuideSection(
        id = "d",
        title = "D. Mode 3 — Native Android 16+ AppFunctions",
        summary = "Zero ngrok, zero URL pasting on Android 16+ (API 36+).",
        bullets = listOf(
            "Uses the stable Jetpack AppFunctions 1.0.0 API (VynaraAppFunctionService protected by android.permission.BIND_APP_FUNCTION_SERVICE).",
            "Exposes 4 capabilities: getVynaraContract, clearScene, addBuildStep, and finishBuild backed by the persistent BuildStepQueue.",
            "When Vynara Pro is open, steps execute live with a 20s timeout. When closed, steps are saved locally and automatically replayed when you reopen the app.",
            "Requires Google Connected Console approval for Gemini system discovery once published to Google Play."
        )
    ),
    HelpGuideSection(
        id = "e",
        title = "E. Live Code Editor, Timeline & Replay",
        summary = "Inspect, edit, and replay every procedural step.",
        bullets = listOf(
            "Switch to the Code tab to see live step counts, meshes, triangles, and materials.",
            "Tap any step in the Procedural Build Timeline to inspect its exact Three.js code and execution time.",
            "Edit math directly in the Full Live Script box and tap Re-Run Live, or replay the entire model at 0.5x, 1x, or 2x speed."
        )
    ),
    HelpGuideSection(
        id = "f",
        title = "F. Reference Images & .GLB Export",
        summary = "Image-guided 3D builds and native Downloads saving.",
        bullets = listOf(
            "Tap the image icon in the Builder composer (or drag-and-drop) to attach a reference photo; the native Android file picker handles selection without broad storage permissions.",
            "Tap the Download .GLB button in the top bar or Code tab to export binary glTF 2.0 files directly to Downloads/VynaraPro via Android MediaStore."
        )
    ),
    HelpGuideSection(
        id = "g",
        title = "G. GPU Rendering & Low-End Mode",
        summary = "Hardware-accelerated WebGL2 with Android 10 tuning.",
        bullets = listOf(
            "Hardware acceleration is enforced across the app, activity, and WebView (LAYER_TYPE_HARDWARE) so Three.js runs on your phone's GPU.",
            "Screen rotation preserves your WebGL context and active scene without reloading.",
            "On older Android 10 devices, toggle Low-End GPU Mode in Settings to cap pixel ratio at 1.5x and disable real-time shadows for smoother FPS."
        )
    ),
    HelpGuideSection(
        id = "h",
        title = "H. Diagnostic Log Overlay & Support",
        summary = "Monitor live GPU renderer, HTTP latency, and bridge logs.",
        bullets = listOf(
            "Tap the floating draggable LOG bubble (or top status pill) to open the Deep Diagnostic Log with live TTFB, token counts, GPU info, and software-renderer warnings.",
            "Use Ping API to verify reachability, save full logs as .txt directly to Downloads/VynaraPro, or send feedback via Help → Contact Us."
        )
    )
)
