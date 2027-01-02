package com.vineyard.vynaraPro.app

import android.content.Context
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Shared persistent procedural step queue and CompletableDeferred WebView bridge.
 * Used identically by Mode 2 (Ktor MCP Server) and Mode 3 (Jetpack AppFunctions 1.0.0).
 */
class BuildStepQueue private constructor(context: Context) {

    @Serializable
    data class QueuedStep(
        val id: String,
        val title: String,
        val code: String,
        val createdAtMs: Long,
        val executed: Boolean = false
    )

    @Serializable
    data class PersistedQueueState(
        val steps: List<QueuedStep> = emptyList(),
        val buildFinished: Boolean = false,
        val buildQualityMode: String = MODE_FAST,
        val autoRigEnabled: Boolean = false
    )

    data class BridgeRuntimeState(
        val running: Boolean = false,
        val phase: String = "Stopped",
        val lastLog: String = "Idle",
        val webviewReady: Boolean = false,
        val pendingCount: Int = 0,
        val buildQualityMode: String = MODE_FAST,
        val autoRigEnabled: Boolean = false
    )

    data class StepOutcome(
        val ok: Boolean,
        val queued: Boolean,
        val executedLive: Boolean,
        val meshesAdded: Int,
        val bounds: String,
        val stateSummary: String,
        val error: String,
        val message: String
    )

    data class ContractOutcome(
        val systemInstruction: String,
        val stateSummary: String,
        val bounds: String,
        val stepCount: Int,
        val webviewReady: Boolean
    )

    data class StatusOutcome(
        val ok: Boolean,
        val message: String,
        val stepCount: Int,
        val meshesTotal: Int,
        val executedLive: Boolean
    )

    private sealed class BridgeCallResult {
        data object Detached : BridgeCallResult()
        data object TimedOut : BridgeCallResult()
        data class Responded(val payload: JsonObject) : BridgeCallResult()
    }

    private val queueFile = File(context.applicationContext.filesDir, QUEUE_FILE_NAME)
    private val json = Json { ignoreUnknownKeys = true; prettyPrint = false }
    private val fileMutex = Mutex()
    private val reqSeq = AtomicLong(1L)
    private val sceneGeneration = AtomicLong(0L)
    private val pendingResponses = ConcurrentHashMap<String, CompletableDeferred<JsonObject>>()

    @Volatile
    private var webViewDispatch: ((requestId: String, action: String, payloadJson: String) -> Unit)? = null

    private val _runtimeState = MutableStateFlow(BridgeRuntimeState())
    val runtimeState: StateFlow<BridgeRuntimeState> = _runtimeState.asStateFlow()

    @Volatile
    private var stateCache: PersistedQueueState = loadFromDiskSync()

    init {
        refreshPendingCount()
        _runtimeState.value = _runtimeState.value.copy(
            buildQualityMode = normalizeBuildMode(stateCache.buildQualityMode),
            autoRigEnabled = stateCache.autoRigEnabled
        )
    }

    fun attachWebView(dispatcher: (requestId: String, action: String, payloadJson: String) -> Unit) {
        webViewDispatch = dispatcher
        _runtimeState.value = _runtimeState.value.copy(webviewReady = true)
    }

    fun detachWebView() {
        webViewDispatch = null
        _runtimeState.value = _runtimeState.value.copy(webviewReady = false)
        // Complete any waiting live calls gracefully so callers never stall indefinitely.
        val offlinePayload = buildJsonObject {
            put("ok", false)
            put("error", "WebView detached")
        }
        pendingResponses.values.forEach { it.complete(offlinePayload) }
        pendingResponses.clear()
    }

    fun onWebViewResult(requestId: String, resultJson: String) {
        val deferred = pendingResponses.remove(requestId) ?: return
        val parsed = try {
            json.decodeFromString<JsonObject>(resultJson)
        } catch (e: Exception) {
            buildJsonObject {
                put("ok", false)
                put("error", "Invalid bridge response JSON: ${e.message}")
            }
        }
        deferred.complete(parsed)
    }

    fun updateServiceState(running: Boolean, phase: String, lastLog: String) {
        _runtimeState.value = _runtimeState.value.copy(
            running = running,
            phase = phase,
            lastLog = lastLog.take(240)
        )
    }

    fun getBuildQualityMode(): String = normalizeBuildMode(stateCache.buildQualityMode)

    fun setBuildQualityMode(mode: String): String {
        val normalized = normalizeBuildMode(mode)
        if (stateCache.buildQualityMode != normalized) {
            stateCache = stateCache.copy(buildQualityMode = normalized)
            try {
                val tmp = File(queueFile.parentFile, "$QUEUE_FILE_NAME.tmp")
                tmp.writeText(json.encodeToString(stateCache), Charsets.UTF_8)
                tmp.renameTo(queueFile)
            } catch (_: Exception) {
                // Best effort persistence
            }
        }
        _runtimeState.value = _runtimeState.value.copy(
            buildQualityMode = normalized,
            lastLog = "Build quality mode: ${if (normalized == MODE_PRECISION) "Precision (Iterative)" else "Fast (One-Shot)"}"
        )
        return normalized
    }

    fun isAutoRigEnabled(): Boolean = stateCache.autoRigEnabled

    fun setAutoRigEnabled(enabled: Boolean): Boolean {
        if (stateCache.autoRigEnabled != enabled) {
            stateCache = stateCache.copy(autoRigEnabled = enabled)
            try {
                val tmp = File(queueFile.parentFile, "$QUEUE_FILE_NAME.tmp")
                tmp.writeText(json.encodeToString(stateCache), Charsets.UTF_8)
                tmp.renameTo(queueFile)
            } catch (_: Exception) {
            }
        }
        _runtimeState.value = _runtimeState.value.copy(
            autoRigEnabled = enabled,
            lastLog = "Auto-Rig mode: ${if (enabled) "ON" else "OFF"}"
        )
        return enabled
    }

    fun recordMcpActivity(message: String) {
        updateServiceState(
            running = _runtimeState.value.running,
            phase = _runtimeState.value.phase,
            lastLog = message
        )
    }

    fun isWebViewReady(): Boolean = webViewDispatch != null

    fun getStepCount(): Int = stateCache.steps.size

    fun getPendingCount(): Int = stateCache.steps.count { !it.executed }

    private fun activeFallbackContract(): String {
        val base = if (getBuildQualityMode() == MODE_PRECISION) VYNARA_PRECISION_CONTRACT_PROMPT else VYNARA_CONTRACT_PROMPT
        return if (isAutoRigEnabled()) "$base\n\n$VYNARA_RIGGING_ADDENDUM" else base
    }

    suspend fun getContract(): ContractOutcome = withContext(Dispatchers.IO) {
        val activeMode = getBuildQualityMode()
        val fallbackContract = activeFallbackContract()
        when (val res = invokeWebViewIfReady("getContract", buildJsonObject {}, timeoutMs = 8_000L)) {
            is BridgeCallResult.Responded -> {
                val live = res.payload
                val contract = live["contract"]?.jsonPrimitive?.content ?: fallbackContract
                val stateSummary = live["stateSummary"]?.jsonPrimitive?.content ?: "(empty)"
                val bounds = live["bounds"]?.jsonPrimitive?.content ?: "empty"
                val stepCount = live["stepCount"]?.jsonPrimitive?.intOrNull ?: stateCache.steps.size
                recordMcpActivity("Contract requested (mode=$activeMode, steps=$stepCount)")
                ContractOutcome(
                    systemInstruction = contract,
                    stateSummary = stateSummary,
                    bounds = bounds,
                    stepCount = stepCount,
                    webviewReady = true
                )
            }
            BridgeCallResult.Detached, BridgeCallResult.TimedOut -> {
                val savedTitles = stateCache.steps.mapIndexed { idx, s ->
                    "${idx + 1}. ${s.title}${if (s.executed) " (rendered)" else " (queued)"}"
                }.joinToString("\n").ifEmpty { "(no queued steps yet)" }
                val reason = if (res is BridgeCallResult.TimedOut) "WebView timed out" else "WebView closed"
                recordMcpActivity("Contract requested offline (mode=$activeMode, $reason)")
                ContractOutcome(
                    systemInstruction = fallbackContract,
                    stateSummary = "$reason; saved steps:\n$savedTitles",
                    bounds = "unavailable ($reason)",
                    stepCount = stateCache.steps.size,
                    webviewReady = res !is BridgeCallResult.Detached
                )
            }
        }
    }

    suspend fun clearScene(): StatusOutcome = withContext(Dispatchers.IO) {
        fileMutex.withLock {
            sceneGeneration.incrementAndGet()
            stateCache = PersistedQueueState(steps = emptyList(), buildFinished = false)
            persistLocked()
        }
        refreshPendingCount()

        val liveRes = invokeWebViewIfReady("clearScene", buildJsonObject {}, timeoutMs = 10_000L)
        val executedLive = liveRes is BridgeCallResult.Responded
        updateServiceState(
            running = _runtimeState.value.running,
            phase = _runtimeState.value.phase,
            lastLog = "Scene cleared (${if (executedLive) "live" else "queued"})"
        )
        StatusOutcome(
            ok = true,
            message = if (executedLive) {
                "Scene and step queue cleared."
            } else {
                "Step queue cleared. Scene resets next time Vynara Pro opens."
            },
            stepCount = 0,
            meshesTotal = 0,
            executedLive = executedLive
        )
    }

    suspend fun runBuildStep(title: String, code: String): StepOutcome = withContext(Dispatchers.IO) {
        val cleanTitle = title.trim()
        val cleanCode = code.trim()
        if (cleanTitle.isBlank()) {
            return@withContext StepOutcome(
                ok = false, queued = false, executedLive = false,
                meshesAdded = 0, bounds = "", stateSummary = "",
                error = "Step title must not be blank.",
                message = "Rejected blank title."
            )
        }
        if (cleanCode.isBlank()) {
            return@withContext StepOutcome(
                ok = false, queued = false, executedLive = false,
                meshesAdded = 0, bounds = "", stateSummary = "",
                error = "Step code must not be blank.",
                message = "Rejected blank code."
            )
        }

        val stepId = "q_${System.currentTimeMillis()}_${reqSeq.getAndIncrement()}"
        when (val bridgeResult = invokeWebViewIfReady(
            action = "runStep",
            payload = buildJsonObject {
                put("title", cleanTitle)
                put("code", cleanCode)
            },
            timeoutMs = 20_000L
        )) {
            is BridgeCallResult.Responded -> {
                val live = bridgeResult.payload
                val ok = live["ok"]?.jsonPrimitive?.booleanOrNull == true
                val meshesAdded = live["meshesAdded"]?.jsonPrimitive?.intOrNull ?: 0
                val bounds = live["bounds"]?.jsonPrimitive?.content ?: ""
                val stateSummary = live["stateSummary"]?.jsonPrimitive?.content ?: ""
                val error = live["error"]?.jsonPrimitive?.content ?: ""

                // Persist successfully executed step as well so history stays consistent.
                if (ok) {
                    fileMutex.withLock {
                        stateCache = stateCache.copy(
                            steps = stateCache.steps + QueuedStep(
                                id = stepId,
                                title = cleanTitle,
                                code = cleanCode,
                                createdAtMs = System.currentTimeMillis(),
                                executed = true
                            )
                        )
                        persistLocked()
                    }
                    refreshPendingCount()
                }

                updateServiceState(
                    running = _runtimeState.value.running,
                    phase = _runtimeState.value.phase,
                    lastLog = if (ok) "Step OK: $cleanTitle (+$meshesAdded meshes)" else "Step Error: $cleanTitle — $error"
                )

                return@withContext StepOutcome(
                    ok = ok,
                    queued = false,
                    executedLive = true,
                    meshesAdded = meshesAdded,
                    bounds = bounds,
                    stateSummary = stateSummary,
                    error = error,
                    message = if (ok) "Executed live (+$meshesAdded meshes)." else "Step failed: $error"
                )
            }
            BridgeCallResult.TimedOut -> {
                val msg = "Step timed out after 20s — simplify this step and retry."
                updateServiceState(
                    running = _runtimeState.value.running,
                    phase = _runtimeState.value.phase,
                    lastLog = "Step Timeout: $cleanTitle"
                )
                return@withContext StepOutcome(
                    ok = false,
                    queued = false,
                    executedLive = false,
                    meshesAdded = 0,
                    bounds = "",
                    stateSummary = "",
                    error = msg,
                    message = msg
                )
            }
            BridgeCallResult.Detached -> {
                // WebView is genuinely closed/backgrounded: save persistently for automatic replay on app open.
                fileMutex.withLock {
                    stateCache = stateCache.copy(
                        steps = stateCache.steps + QueuedStep(
                            id = stepId,
                            title = cleanTitle,
                            code = cleanCode,
                            createdAtMs = System.currentTimeMillis(),
                            executed = false
                        )
                    )
                    persistLocked()
                }
                refreshPendingCount()
                updateServiceState(
                    running = _runtimeState.value.running,
                    phase = _runtimeState.value.phase,
                    lastLog = "Queued step (UI closed): $cleanTitle"
                )

                return@withContext StepOutcome(
                    ok = true,
                    queued = true,
                    executedLive = false,
                    meshesAdded = 0,
                    bounds = "",
                    stateSummary = "Step saved locally (${stateCache.steps.size} total).",
                    error = "",
                    message = "Saved locally; open Vynara Pro to render & export .GLB"
                )
            }
        }
    }

    suspend fun finishBuild(): StatusOutcome = withContext(Dispatchers.IO) {
        fileMutex.withLock {
            stateCache = stateCache.copy(buildFinished = true)
            persistLocked()
        }
        when (val liveRes = invokeWebViewIfReady("finishBuild", buildJsonObject {}, timeoutMs = 10_000L)) {
            is BridgeCallResult.Responded -> {
                val live = liveRes.payload
                val meshes = live["meshes"]?.jsonPrimitive?.intOrNull ?: 0
                val steps = live["steps"]?.jsonPrimitive?.intOrNull ?: stateCache.steps.size
                updateServiceState(
                    running = _runtimeState.value.running,
                    phase = _runtimeState.value.phase,
                    lastLog = "Build finished ($steps steps, $meshes meshes)"
                )
                StatusOutcome(
                    ok = true,
                    message = "Build complete ($steps steps, $meshes meshes). Open Vynara Pro to inspect and export .GLB.",
                    stepCount = steps,
                    meshesTotal = meshes,
                    executedLive = true
                )
            }
            BridgeCallResult.Detached, BridgeCallResult.TimedOut -> {
                val pending = getPendingCount()
                StatusOutcome(
                    ok = true,
                    message = "Build saved ($pending pending steps). Open Vynara Pro to render & export .GLB.",
                    stepCount = stateCache.steps.size,
                    meshesTotal = 0,
                    executedLive = false
                )
            }
        }
    }

    suspend fun captureCanvasSnapshot(): String? = withContext(Dispatchers.IO) {
        when (val res = invokeWebViewIfReady("captureSnapshot", buildJsonObject {}, timeoutMs = 10_000L)) {
            is BridgeCallResult.Responded -> {
                val ok = res.payload["ok"]?.jsonPrimitive?.booleanOrNull == true
                val data = if (ok) res.payload["data"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() } else null
                updateServiceState(
                    running = _runtimeState.value.running,
                    phase = _runtimeState.value.phase,
                    lastLog = if (data != null) "Captured scene snapshot (${data.length / 1024} KB)" else "Snapshot failed: ${res.payload["error"]?.jsonPrimitive?.content ?: "no image"}"
                )
                data
            }
            BridgeCallResult.Detached -> {
                updateServiceState(
                    running = _runtimeState.value.running,
                    phase = _runtimeState.value.phase,
                    lastLog = "Snapshot skipped (WebView closed)"
                )
                null
            }
            BridgeCallResult.TimedOut -> {
                updateServiceState(
                    running = _runtimeState.value.running,
                    phase = _runtimeState.value.phase,
                    lastLog = "Snapshot timed out after 10s"
                )
                null
            }
        }
    }

    data class AutoRigOutcome(
        val ok: Boolean,
        val mode: String,
        val rigType: String,
        val bonesCount: Int,
        val clipsCount: Int,
        val message: String,
        val error: String
    )

    suspend fun autoRigScene(
        mode: String,
        rigType: String,
        oauthStore: OAuthStore
    ): AutoRigOutcome = withContext(Dispatchers.IO) {
        val cleanMode = if (mode.equals("cloud", ignoreCase = true)) "cloud" else "local"
        val cleanType = when (rigType.lowercase()) {
            "humanoid", "quadruped", "auto" -> rigType.lowercase()
            else -> "auto"
        }

        if (cleanMode == "local") {
            recordMcpActivity("Auto-Rig Local ($cleanType) running…")
            when (val res = invokeWebViewIfReady(
                action = "autoRigLocal",
                payload = buildJsonObject { put("rigType", cleanType) },
                timeoutMs = 30_000L
            )) {
                is BridgeCallResult.Responded -> {
                    val ok = res.payload["ok"]?.jsonPrimitive?.booleanOrNull == true
                    val bones = res.payload["bones"]?.jsonPrimitive?.intOrNull ?: 0
                    val clips = res.payload["clips"]?.jsonPrimitive?.intOrNull ?: 0
                    val err = res.payload["error"]?.jsonPrimitive?.content ?: ""
                    val msg = if (ok) "Local Auto-Rig OK ($cleanType, $bones bones, $clips clips)" else "Local Auto-Rig failed: $err"
                    recordMcpActivity(msg)
                    AutoRigOutcome(ok, "local", cleanType, bones, clips, msg, err)
                }
                BridgeCallResult.Detached -> {
                    val msg = "Auto-Rig failed: WebView is closed. Open Vynara Pro first."
                    recordMcpActivity(msg)
                    AutoRigOutcome(false, "local", cleanType, 0, 0, msg, msg)
                }
                BridgeCallResult.TimedOut -> {
                    val msg = "Local Auto-Rig timed out after 30s."
                    recordMcpActivity(msg)
                    AutoRigOutcome(false, "local", cleanType, 0, 0, msg, msg)
                }
            }
        } else {
            val serverUrl = oauthStore.getRigServerUrl()
            val bearer = oauthStore.getRigServerToken()
            if (serverUrl.isBlank()) {
                val msg = "Cloud Auto-Rig URL not configured in Settings → Level 3 Auto-Rig Server."
                recordMcpActivity(msg)
                return@withContext AutoRigOutcome(false, "cloud", cleanType, 0, 0, msg, msg)
            }
            recordMcpActivity("Exporting GLB for Cloud Auto-Rig ($cleanType)…")
            val expRes = invokeWebViewIfReady("exportGlbBase64", buildJsonObject {}, timeoutMs = 30_000L)
            if (expRes !is BridgeCallResult.Responded) {
                val msg = "GLB export failed (${if (expRes is BridgeCallResult.Detached) "WebView closed" else "timed out"})."
                recordMcpActivity(msg)
                return@withContext AutoRigOutcome(false, "cloud", cleanType, 0, 0, msg, msg)
            }
            val expOk = expRes.payload["ok"]?.jsonPrimitive?.booleanOrNull == true
            val glbB64 = expRes.payload["data"]?.jsonPrimitive?.content.orEmpty()
            if (!expOk || glbB64.isBlank()) {
                val err = expRes.payload["error"]?.jsonPrimitive?.content ?: "No GLB bytes exported"
                val msg = "GLB export error: $err"
                recordMcpActivity(msg)
                return@withContext AutoRigOutcome(false, "cloud", cleanType, 0, 0, msg, err)
            }
            val glbBytes = try {
                java.util.Base64.getDecoder().decode(glbB64)
            } catch (e: Exception) {
                val msg = "Invalid exported GLB base64: ${e.message}"
                recordMcpActivity(msg)
                return@withContext AutoRigOutcome(false, "cloud", cleanType, 0, 0, msg, msg)
            }
            recordMcpActivity("Uploading ${glbBytes.size / 1024} KB GLB to Colab ($cleanType)…")
            val rigRes = ColabRigClient.autoRigGlb(glbBytes, cleanType, serverUrl, bearer)
            if (!rigRes.ok) {
                recordMcpActivity("Cloud Auto-Rig failed: ${rigRes.error}")
                return@withContext AutoRigOutcome(false, "cloud", cleanType, 0, 0, rigRes.error, rigRes.error)
            }
            recordMcpActivity("Loading rigged GLB (${rigRes.outputBytes / 1024} KB, ${rigRes.engine})…")
            val loadRes = invokeWebViewIfReady(
                action = "loadRiggedGlb",
                payload = buildJsonObject {
                    put("data", rigRes.glbBase64)
                    put("source", "Colab ${rigRes.engine}")
                },
                timeoutMs = 30_000L
            )
            when (loadRes) {
                is BridgeCallResult.Responded -> {
                    val ok = loadRes.payload["ok"]?.jsonPrimitive?.booleanOrNull == true
                    val bones = loadRes.payload["bones"]?.jsonPrimitive?.intOrNull ?: 0
                    val clips = loadRes.payload["clips"]?.jsonPrimitive?.intOrNull ?: 0
                    val err = loadRes.payload["error"]?.jsonPrimitive?.content ?: ""
                    val msg = if (ok) {
                        "Cloud Auto-Rig OK via ${rigRes.engine} ($bones bones, $clips clips, ${rigRes.latencyMs}ms)"
                    } else {
                        "Rigged GLB reload failed: $err"
                    }
                    recordMcpActivity(msg)
                    AutoRigOutcome(ok, "cloud", cleanType, bones, clips, msg, err)
                }
                else -> {
                    val msg = "Rigged GLB reload failed (WebView detached/timed out)."
                    recordMcpActivity(msg)
                    AutoRigOutcome(false, "cloud", cleanType, 0, 0, msg, msg)
                }
            }
        }
    }

    suspend fun getVideoContract(): ContractOutcome = withContext(Dispatchers.IO) {
        val activeMode = getBuildQualityMode()
        val fallback = if (activeMode == MODE_PRECISION) VYNARA_VIDEO_PRECISION_CONTRACT else VYNARA_VIDEO_FAST_CONTRACT
        when (val res = invokeWebViewIfReady("getVideoContract", buildJsonObject {}, timeoutMs = 8_000L)) {
            is BridgeCallResult.Responded -> {
                val contract = res.payload["contract"]?.jsonPrimitive?.content ?: fallback
                val stateSummary = res.payload["stateSummary"]?.jsonPrimitive?.content ?: "(empty)"
                val bounds = res.payload["bounds"]?.jsonPrimitive?.content ?: "video-mode"
                val stepCount = res.payload["stepCount"]?.jsonPrimitive?.intOrNull ?: 0
                recordMcpActivity("Video contract requested (mode=$activeMode, steps=$stepCount)")
                ContractOutcome(contract, stateSummary, bounds, stepCount, true)
            }
            else -> {
                recordMcpActivity("Video contract requested offline (mode=$activeMode)")
                ContractOutcome(fallback, "Open Vynara Pro Video tab for live preview.", "unavailable", 0, false)
            }
        }
    }

    suspend fun clearVideoScene(): StatusOutcome = withContext(Dispatchers.IO) {
        when (invokeWebViewIfReady("clearVideoScene", buildJsonObject {}, timeoutMs = 10_000L)) {
            is BridgeCallResult.Responded -> {
                recordMcpActivity("Video scene cleared (live)")
                StatusOutcome(true, "Video Studio scene cleared.", 0, 0, true)
            }
            else -> {
                val msg = "Video scene clear skipped (WebView closed/timed out)."
                recordMcpActivity(msg)
                StatusOutcome(false, msg, 0, 0, false)
            }
        }
    }

    suspend fun runVideoStep(title: String, code: String): StepOutcome = withContext(Dispatchers.IO) {
        val cleanTitle = title.trim()
        val cleanCode = code.trim()
        if (cleanTitle.isBlank() || cleanCode.isBlank()) {
            return@withContext StepOutcome(false, false, false, 0, "", "", "Title and code are required.", "Rejected blank video step.")
        }
        when (val res = invokeWebViewIfReady(
            action = "runVideoStep",
            payload = buildJsonObject {
                put("title", cleanTitle)
                put("code", cleanCode)
            },
            timeoutMs = 25_000L
        )) {
            is BridgeCallResult.Responded -> {
                val ok = res.payload["ok"]?.jsonPrimitive?.booleanOrNull == true
                val meshes = res.payload["meshesAdded"]?.jsonPrimitive?.intOrNull ?: 0
                val err = res.payload["error"]?.jsonPrimitive?.content ?: ""
                val msg = if (ok) "Video step OK: $cleanTitle (+$meshes meshes)" else "Video step error: $cleanTitle — $err"
                recordMcpActivity(msg)
                StepOutcome(ok, false, true, meshes, "video-scene", res.payload["stateSummary"]?.jsonPrimitive?.content ?: "", err, msg)
            }
            BridgeCallResult.TimedOut -> {
                val msg = "Video step timed out after 25s: $cleanTitle"
                recordMcpActivity(msg)
                StepOutcome(false, false, false, 0, "", "", msg, msg)
            }
            BridgeCallResult.Detached -> {
                val msg = "Open Vynara Pro to run live Video Studio steps."
                recordMcpActivity(msg)
                StepOutcome(false, false, false, 0, "", "", msg, msg)
            }
        }
    }

    suspend fun finishVideoBuild(): StatusOutcome = withContext(Dispatchers.IO) {
        when (val res = invokeWebViewIfReady("finishVideoBuild", buildJsonObject {}, timeoutMs = 10_000L)) {
            is BridgeCallResult.Responded -> {
                val steps = res.payload["steps"]?.jsonPrimitive?.intOrNull ?: 0
                val meshes = res.payload["meshes"]?.jsonPrimitive?.intOrNull ?: 0
                val msg = "Video build finished ($steps steps, $meshes meshes). Playing live!"
                recordMcpActivity(msg)
                StatusOutcome(true, msg, steps, meshes, true)
            }
            else -> {
                val msg = "Video finish skipped (WebView closed/timed out)."
                recordMcpActivity(msg)
                StatusOutcome(false, msg, 0, 0, false)
            }
        }
    }

    suspend fun addVideoTts(cues: JsonArray): StatusOutcome = withContext(Dispatchers.IO) {
        if (cues.isEmpty()) {
            return@withContext StatusOutcome(false, "add_video_tts requires a non-empty 'cues' array.", 0, 0, false)
        }
        when (val res = invokeWebViewIfReady(
            action = "addVideoTts",
            payload = buildJsonObject { put("cues", cues) },
            timeoutMs = 120_000L
        )) {
            is BridgeCallResult.Responded -> {
                val ok = res.payload["ok"]?.jsonPrimitive?.booleanOrNull == true
                val count = res.payload["tracks"]?.jsonPrimitive?.intOrNull ?: 0
                val err = res.payload["error"]?.jsonPrimitive?.content.orEmpty()
                val msg = if (ok) "Synthesized & mixed $count TTS track(s) into Video Studio." else "TTS failed: $err"
                recordMcpActivity(msg)
                StatusOutcome(ok, msg, count, 0, true)
            }
            BridgeCallResult.TimedOut -> {
                val msg = "TTS synthesis timed out after 120s."
                recordMcpActivity(msg)
                StatusOutcome(false, msg, 0, 0, false)
            }
            BridgeCallResult.Detached -> {
                val msg = "Open Vynara Pro to synthesize Video Studio TTS tracks."
                recordMcpActivity(msg)
                StatusOutcome(false, msg, 0, 0, false)
            }
        }
    }

    /**
     * Additive pass-through bridge for the separate Asset-First Video Studio MCP tools.
     * Leaves all existing Builder/Video/Rigging/TTS queue methods untouched.
     */
    suspend fun invokeAssetStudioAction(
        action: String,
        payload: JsonObject = buildJsonObject {},
        timeoutMs: Long = 25_000L
    ): JsonObject = withContext(Dispatchers.IO) {
        when (val res = invokeWebViewIfReady(action, payload, timeoutMs = timeoutMs)) {
            is BridgeCallResult.Responded -> {
                val ok = res.payload["ok"]?.jsonPrimitive?.booleanOrNull != false
                recordMcpActivity("Asset Studio [$action] ${if (ok) "OK" else "Error"}")
                res.payload
            }
            BridgeCallResult.TimedOut -> {
                val msg = "Asset Studio action '$action' timed out."
                recordMcpActivity(msg)
                buildJsonObject { put("ok", false); put("error", msg) }
            }
            BridgeCallResult.Detached -> {
                val msg = "Open Vynara Pro to run Asset Studio action '$action'."
                recordMcpActivity(msg)
                buildJsonObject { put("ok", false); put("error", msg) }
            }
        }
    }

    /**
     * Replays any steps queued while Vynara Pro's UI was closed as soon as the WebView is ready.
     */
    suspend fun replayPendingStepsToWebView(): Int = withContext(Dispatchers.IO) {
        val startGen = sceneGeneration.get()
        val pending = fileMutex.withLock {
            stateCache.steps.filter { !it.executed }
        }
        if (pending.isEmpty() || webViewDispatch == null) return@withContext 0

        var replayed = 0
        for (step in pending) {
            if (sceneGeneration.get() != startGen) return@withContext replayed
            val callResult = invokeWebViewIfReady(
                action = "runStep",
                payload = buildJsonObject {
                    put("title", step.title)
                    put("code", step.code)
                },
                timeoutMs = 20_000L
            )
            if (callResult !is BridgeCallResult.Responded) break
            if (sceneGeneration.get() != startGen) return@withContext replayed
            val ok = callResult.payload["ok"]?.jsonPrimitive?.booleanOrNull == true
            if (ok) replayed++
            fileMutex.withLock {
                if (sceneGeneration.get() != startGen) return@withContext replayed
                stateCache = stateCache.copy(
                    steps = stateCache.steps.map {
                        if (it.id == step.id) it.copy(executed = true) else it
                    }
                )
                persistLocked()
            }
        }
        if (sceneGeneration.get() == startGen && stateCache.buildFinished && webViewDispatch != null) {
            invokeWebViewIfReady("finishBuild", buildJsonObject {}, timeoutMs = 8_000L)
        }
        refreshPendingCount()
        if (replayed > 0) {
            updateServiceState(
                running = _runtimeState.value.running,
                phase = _runtimeState.value.phase,
                lastLog = "Replayed $replayed queued step(s) live."
            )
        }
        replayed
    }

    private suspend fun invokeWebViewIfReady(
        action: String,
        payload: JsonObject,
        timeoutMs: Long
    ): BridgeCallResult {
        val dispatch = webViewDispatch ?: return BridgeCallResult.Detached
        val requestId = "req_${reqSeq.getAndIncrement()}"
        val deferred = CompletableDeferred<JsonObject>()
        pendingResponses[requestId] = deferred
        return try {
            dispatch(requestId, action, payload.toString())
            val res = withTimeoutOrNull(timeoutMs) { deferred.await() }
            if (res != null) BridgeCallResult.Responded(res) else BridgeCallResult.TimedOut
        } finally {
            pendingResponses.remove(requestId)
        }
    }

    private fun refreshPendingCount() {
        _runtimeState.value = _runtimeState.value.copy(
            pendingCount = stateCache.steps.count { !it.executed }
        )
    }

    private fun loadFromDiskSync(): PersistedQueueState {
        return try {
            if (!queueFile.exists()) return PersistedQueueState()
            json.decodeFromString(queueFile.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            PersistedQueueState()
        }
    }

    private fun persistLocked() {
        try {
            val tmp = File(queueFile.parentFile, "$QUEUE_FILE_NAME.tmp")
            tmp.writeText(json.encodeToString(stateCache), Charsets.UTF_8)
            tmp.renameTo(queueFile)
        } catch (_: Exception) {
            // Best effort persistence
        }
    }

    companion object {
        private const val QUEUE_FILE_NAME = "vynara_step_queue.json"
        const val MODE_FAST = "fast"
        const val MODE_PRECISION = "precision"

        fun normalizeBuildMode(raw: String?): String =
            if (raw.equals(MODE_PRECISION, ignoreCase = true)) MODE_PRECISION else MODE_FAST

        const val VYNARA_CONTRACT_PROMPT = """You are Vynara Pro, a procedural 3D engineer writing concise, high-craft Three.js (r170) code.

MODE: FAST (ONE-SHOT)
STRICT STEP PROTOCOL:
1. First call get_vynara_contract / getVynaraContract to confirm rules and existing scene state.
2. Call clear_scene / clearScene when starting a brand new model.
3. Call run_build_step / addBuildStep sequentially with a short title and valid async JS code (no prose outside code).
4. Optional visual check: call capture_scene_snapshot (returns a labeled 4-angle JPEG sheet: Front, Right, Back, Hero 3/4) to inspect geometry if needed.
5. Call finish_build / finishBuild when all parts are placed.

CRITICAL SCOPE RULE:
Every step runs in its OWN isolated AsyncFunction scope!
- Globals provided: THREE, root (THREE.Group), state (shared persistent object), helpers.
- ALWAYS store EVERY shared variable, curve, helper function, dimension, and material on state.
- NEVER reference bare const/let variables declared in an earlier step!
- Ground model cleanly at y = 0, front facing +Z, hero size ~2 to 7 units.
- helpers.add(obj, parent = root), helpers.RoundedBoxGeometry, helpers.makeTexture(w, h, drawFn, { repeat:[1,1], isColor:true }).
- FORBIDDEN: import/export, ShaderMaterial, external URLs/TextureLoader, TextGeometry, camera/lights/scene/renderer/requestAnimationFrame."""

        const val VYNARA_PRECISION_CONTRACT_PROMPT = """You are Vynara Pro in PRECISION MODE — work like a senior Blender/CAD technical artist writing accurate, richly layered Three.js (r170) code.

MODE: PRECISION (CLAUDE-STYLE ITERATIVE BUILD + VISUAL INSPECTION)
Take your time! Accuracy, silhouette fidelity, clean contact math, and material realism matter more than speed.

MANDATORY ITERATIVE PROTOCOL:
1. Call get_vynara_contract / getVynaraContract first to read scene state, bounds, and rules.
2. Call clear_scene / clearScene when starting a brand new model.
3. Plan an explicit coordinate/proportion spec in Step 1 (save all shared dimensions, anchors, elevations, palette, helpers, and PBR textures on state.*).
4. Build in 10-20+ deliberate, well-crafted run_build_step / addBuildStep calls:
   - Never substitute bare boxes for curved, stepped, gabled, or mechanical silhouettes.
   - Use LatheGeometry (x >= 0), TubeGeometry + CatmullRomCurve3, ExtrudeGeometry + bevels, RoundedBoxGeometry, InstancedMesh, and custom curved BufferGeometry.
   - Layer secondary craft details: window recesses/mullions, trims, cornices, railings, rivets, vents, brackets, signage, water edge walls, hull shaping, stairs, cables, and grounded props.
   - Compute exact seam/contact Y positions from state.* constants so zero parts float, sink, or clip unintentionally.
   - Use procedural PBR CanvasTextures (256-512px) for albedo, bump, and roughness variation.
5. MANDATORY VISUAL INSPECTION (Mode 2 MCP): Call capture_scene_snapshot after major assemblies AND after the initial build finishes. It returns a labeled 2x2 4-angle JPEG contact sheet (FRONT, RIGHT, BACK, HERO 3/4).
6. Critically inspect every panel of the snapshot for:
   - Floating or sunken parts / misaligned seams
   - Blocky or oversimplified silhouettes compared to the user's request
   - Intersecting/clipping meshes or wrong proportions
   - Flat/untextured materials or missing hero landmarks/back-side detail
7. If ANY issue is visible, run targeted run_build_step refinement calls (modifying/replacing weak parts saved on state.* or adding detail), then call capture_scene_snapshot AGAIN to verify the fix.
8. Only call finish_build / finishBuild once the 4-angle snapshot looks accurate from every side.

CRITICAL SCOPE RULE:
Every step runs in its OWN isolated AsyncFunction scope!
- Globals provided: THREE, root (THREE.Group), state (shared persistent object), helpers.
- ALWAYS store EVERY shared variable, group reference (so later fix steps can replace/adjust parts!), curve, helper function, dimension, and material on state.
- NEVER reference bare const/let variables declared in an earlier step!
- Ground model cleanly at y = 0, front facing +Z, hero size ~2 to 7 units (or ~6-10 for dioramas/landscapes).
- helpers.add(obj, parent = root), helpers.RoundedBoxGeometry, helpers.makeTexture(w, h, drawFn, { repeat:[1,1], isColor:true }).
- FORBIDDEN: import/export, ShaderMaterial, external URLs/TextureLoader, TextGeometry, camera/lights/scene/renderer/requestAnimationFrame."""

        const val VYNARA_RIGGING_ADDENDUM = """AUTO-RIGGING & ACTION ENABLED:
- Build characters, animals, robots, vehicles, and hinged mechanisms around clean named pivot THREE.Groups OR THREE.Bone + THREE.Skeleton + THREE.SkinnedMesh!
- You may use helpers.autoSkinMesh(geometry, bones, { maxInfluences: 4 }) to compute smooth capsule-weighted skinIndex/skinWeight attributes automatically.
- You may use helpers.createClip(name, duration, tracks) to author real THREE.AnimationClip instances (e.g. Idle, Walk, Run, Drive, Wave, Spin), and push them into state.animations (array).
- For any solid static humanoid/quadruped mesh, you may also call helpers.autoRigObject(group, 'auto'|'humanoid'|'quadruped') for zero-click automatic bone fitting + smooth skinning + Idle/Walk clips!
- Never use requestAnimationFrame; the Vynara Pro AnimationMixer plays state.animations automatically and exports them into .GLB."""

        const val VYNARA_VIDEO_FAST_CONTRACT = """You are Vynara Pro Cinema Studio (FAST ONE-SHOT MODE) creating a real-time animated Three.js r170 3D scene/video!

Globals provided in every isolated AsyncFunction step:
- THREE, scene (dedicated Video scene), root (THREE.Group), camera (PerspectiveCamera), renderer, controls, state (persistent object)
- helpers: add, makeTexture, RoundedBoxGeometry, Reflector (planar mirror/water reflections!), setBloom({ enabled, strength, radius, threshold }), setFog({ color, density }), setExposure(val), setOnFrame(fn) where fn(dt, elapsed) runs every animation frame, createClip, autoSkinMesh, autoRigObject.
- You ARE allowed to use ShaderMaterial, custom GLSL, particles (Points/InstancedMesh), dynamic lights, moving camera splines, and planar Reflector puddles in Video mode!
- Keep mobile WebGL smooth (target 30fps on Mali-G57 GPU). Register cleanup references on state.
- OPTIONAL TTS VOICEOVER (ONLY when the user explicitly requests voiceover/narration/dialogue/TTS, e.g. tutorial/education/story videos): call add_video_tts with cues: [{ speaker, voice, style, text, startSec, overlap }]. Supports 1, 2, 3+ distinct character voices speaking sequentially OR simultaneously (overlap:true or matching startSec)! Put emotion/tone in 'style' and momentary cues like <laugh>, <gasp>, <short pause> in 'text'. Leave voice blank to use the user's default voice, or pick suitable Gemini voices (Kore, Puck, Charon, Aoede, Fenrir, Leda, Orus, Zephyr, Algenib, etc.).
- End with finish_video_build."""

        const val VYNARA_VIDEO_PRECISION_CONTRACT = """You are Vynara Pro Cinema Studio (PRECISION 6-PASS MODE) creating a studio-grade animated Three.js r170 3D video (Claude/Blender cinematic workflow)!

Build deliberately across these 6 sequential layers:
1. Detailed Geometry: Replace boxy shapes with sculpted/curved/beveled assemblies (hero subject, terrain/road/water, props, foliage).
2. PBR Textures: Procedural 256-512px CanvasTextures for albedo, bump, roughness, wetness, and bark/ground detail.
3. Planar Reflections: Use helpers.Reflector for puddles/water/wet road reflections where appropriate.
4. Emissive Bloom: Add emissive lights/headlights/lanterns/beacons and configure helpers.setBloom({ enabled:true, strength:0.45, radius:0.4, threshold:0.75 }).
5. Volumetric Fog & Atmosphere: Configure helpers.setFog(...) plus translucent additive light-beam cones / mist cards / ShaderMaterial sky or god-rays.
6. Color Grading, Rain/Particles & Motion: Configure helpers.setExposure(...), add rain/dust/smoke/water ripples, animate characters/vehicles via AnimationMixer or state.parts, and register helpers.setOnFrame((dt, elapsed) => { ... }) with smooth cinematic camera tracking/dolly!
- OPTIONAL TTS VOICEOVER (ONLY if the user explicitly requests narration/dialogue/voiceover/TTS): call add_video_tts with cues: [{ speaker, voice, style, text, startSec, overlap }]. Supports 1, 2, 3+ voices & simultaneous overlapping speech! Choose expressive character voices & emotion styles (put momentary tags like <gasp>, <laugh>, <chuckle>, <sigh>, <short pause> inside 'text').
Call capture_scene_snapshot to visually inspect your rendered frames, apply targeted fixes if anything clips/floats/looks flat, then call finish_video_build."""

        @Volatile
        private var instance: BuildStepQueue? = null

        fun getInstance(context: Context): BuildStepQueue {
            return instance ?: synchronized(this) {
                instance ?: BuildStepQueue(context.applicationContext).also { instance = it }
            }
        }
    }
}
