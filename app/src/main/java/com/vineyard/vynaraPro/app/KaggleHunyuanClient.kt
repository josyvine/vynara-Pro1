package com.vineyard.vynaraPro.app

import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Base64

/**
 * Native HTTP client for the separate Kaggle Hunyuan3D 2.1 server
 * (kaggle/vynara_hunyuan3d_kaggle.py running on each user's own free Kaggle T4 x2 GPU).
 *
 * Uses an async job queue (POST /generate -> GET /status/{jobId} -> GET /result/{jobId})
 * off the WebView thread to avoid CORS limits, keep Bearer tokens in EncryptedSharedPreferences,
 * and prevent HTTP/MCP timeouts during 1-3 minute PBR .glb generations.
 */
object KaggleHunyuanClient {

    private const val TAG = "VynaraHunyuan"
    private val json = Json { ignoreUnknownKeys = true }

    data class HealthResult(
        val ok: Boolean,
        val statusCode: Int,
        val engine: String,
        val tunnel: String,
        val gpuCount: Int,
        val shapeDevice: String,
        val paintDevice: String,
        val latencyMs: Long,
        val message: String
    )

    data class SubmitResult(
        val ok: Boolean,
        val statusCode: Int,
        val jobId: String,
        val status: String,
        val progress: String,
        val error: String
    )

    data class JobResult(
        val ok: Boolean,
        val jobId: String,
        val status: String,
        val progress: String,
        val textured: Boolean,
        val glbBase64: String,
        val outputBytes: Int,
        val error: String
    )

    fun normalizeServerUrl(raw: String): String = ColabRigClient.normalizeServerUrl(raw)

    fun isAllowedServerUrl(url: String): Boolean = ColabRigClient.isAllowedServerUrl(url)

    suspend fun testHealth(serverUrl: String, bearerToken: String): HealthResult =
        withContext(Dispatchers.IO) {
            val base = normalizeServerUrl(serverUrl)
            if (!isAllowedServerUrl(base)) {
                return@withContext HealthResult(
                    ok = false, statusCode = 0, engine = "", tunnel = "", gpuCount = 0,
                    shapeDevice = "", paintDevice = "", latencyMs = 0,
                    message = "Invalid Kaggle server URL. Use https:// (Cloudflare/ngrok) or http://127.0.0.1."
                )
            }
            val t0 = System.currentTimeMillis()
            var conn: HttpURLConnection? = null
            try {
                conn = openConn("$base/health", "GET", bearerToken, 15_000, 15_000)
                val code = conn.responseCode
                val body = readText(if (code in 200..299) conn.inputStream else conn.errorStream)
                val latency = System.currentTimeMillis() - t0
                if (code !in 200..299) {
                    return@withContext HealthResult(
                        false, code, "", "", 0, "", "", latency,
                        "GET /health HTTP $code (${latency}ms): ${body.take(220)}"
                    )
                }
                val obj = try { json.decodeFromString<JsonObject>(body) } catch (_: Exception) { null }
                val ok = obj?.get("ok")?.jsonPrimitive?.booleanOrNull ?: true
                val engine = obj?.get("engine")?.jsonPrimitive?.content ?: "Hunyuan3D-2.1"
                val tunnel = obj?.get("tunnel")?.jsonPrimitive?.content ?: "unknown"
                val gpus = obj?.get("gpuCount")?.jsonPrimitive?.intOrNull ?: 0
                val shapeDev = obj?.get("shapeDevice")?.jsonPrimitive?.content ?: ""
                val paintDev = obj?.get("paintDevice")?.jsonPrimitive?.content ?: ""
                val msg = "Connected to $engine via $tunnel · ${gpus} GPU(s) (${latency}ms)"
                Log.d(TAG, msg)
                HealthResult(ok, code, engine, tunnel, gpus, shapeDev, paintDev, latency, msg)
            } catch (e: Exception) {
                val latency = System.currentTimeMillis() - t0
                HealthResult(
                    false, 0, "", "", 0, "", "", latency,
                    "Health check failed (${latency}ms): ${e.javaClass.simpleName}: ${e.message ?: "network error"}"
                )
            } finally {
                conn?.disconnect()
            }
        }

    suspend fun submitGenerate(
        serverUrl: String,
        bearerToken: String,
        prompt: String,
        imageBase64: String,
        generateTexture: Boolean,
        octreeResolution: Int = 256,
        steps: Int = 30
    ): SubmitResult = withContext(Dispatchers.IO) {
        val base = normalizeServerUrl(serverUrl)
        if (!isAllowedServerUrl(base)) {
            return@withContext SubmitResult(
                false, 0, "", "error", "",
                "Kaggle Hunyuan3D server URL is not configured. Open Settings → Hunyuan3D 2.1 Server (Your Kaggle GPU)."
            )
        }
        val bodyBytes = buildJsonObject {
            put("prompt", prompt)
            put("imageBase64", imageBase64)
            put("generateTexture", generateTexture)
            put("octreeResolution", octreeResolution.coerceIn(128, 384))
            put("steps", steps.coerceIn(10, 60))
        }.toString().toByteArray(Charsets.UTF_8)

        var conn: HttpURLConnection? = null
        try {
            conn = openConn("$base/generate", "POST", bearerToken, 20_000, 30_000).apply {
                doOutput = true
                setFixedLengthStreamingMode(bodyBytes.size)
                setRequestProperty("Content-Type", "application/json")
            }
            conn.outputStream.use { it.write(bodyBytes); it.flush() }
            val code = conn.responseCode
            val text = readText(if (code in 200..299) conn.inputStream else conn.errorStream)
            if (code !in 200..299) {
                return@withContext SubmitResult(false, code, "", "error", "", "POST /generate HTTP $code: ${text.take(240)}")
            }
            val obj = try { json.decodeFromString<JsonObject>(text) } catch (_: Exception) { null }
            val jobId = obj?.get("jobId")?.jsonPrimitive?.content.orEmpty()
            val status = obj?.get("status")?.jsonPrimitive?.content ?: "queued"
            val progress = obj?.get("progress")?.jsonPrimitive?.content ?: "Queued on Kaggle…"
            if (jobId.isBlank()) {
                return@withContext SubmitResult(false, code, "", "error", "", "Missing jobId in Kaggle response.")
            }
            SubmitResult(true, code, jobId, status, progress, "")
        } catch (e: Exception) {
            SubmitResult(false, 0, "", "error", "", "Submit failed: ${e.javaClass.simpleName}: ${e.message ?: "network error"}")
        } finally {
            conn?.disconnect()
        }
    }

    suspend fun pollStatus(serverUrl: String, bearerToken: String, jobId: String): JobResult =
        withContext(Dispatchers.IO) {
            val base = normalizeServerUrl(serverUrl)
            if (!isAllowedServerUrl(base) || jobId.isBlank()) {
                return@withContext JobResult(false, jobId, "error", "", false, "", 0, "Invalid server URL or jobId.")
            }
            var conn: HttpURLConnection? = null
            try {
                conn = openConn("$base/status/$jobId", "GET", bearerToken, 15_000, 20_000)
                val code = conn.responseCode
                val text = readText(if (code in 200..299) conn.inputStream else conn.errorStream)
                if (code !in 200..299) {
                    return@withContext JobResult(false, jobId, "error", "", false, "", 0, "GET /status/$jobId HTTP $code: ${text.take(200)}")
                }
                val obj = try { json.decodeFromString<JsonObject>(text) } catch (_: Exception) { null }
                val status = obj?.get("status")?.jsonPrimitive?.content ?: "running"
                val progress = obj?.get("progress")?.jsonPrimitive?.content.orEmpty()
                val textured = obj?.get("textured")?.jsonPrimitive?.booleanOrNull ?: false
                val bytes = obj?.get("outputBytes")?.jsonPrimitive?.intOrNull ?: 0
                val err = obj?.get("error")?.jsonPrimitive?.content.orEmpty()
                if (status == "done") {
                    val dl = downloadResultGlb(base, bearerToken, jobId)
                    return@withContext if (dl.ok) {
                        dl.copy(textured = textured, progress = progress)
                    } else {
                        dl
                    }
                }
                JobResult(status != "error", jobId, status, progress, textured, "", bytes, err)
            } catch (e: Exception) {
                JobResult(false, jobId, "error", "", false, "", 0, "Poll failed: ${e.message ?: "network error"}")
            } finally {
                conn?.disconnect()
            }
        }

    suspend fun downloadResultGlb(base: String, bearerToken: String, jobId: String): JobResult =
        withContext(Dispatchers.IO) {
            var conn: HttpURLConnection? = null
            try {
                conn = openConn("$base/result/$jobId", "GET", bearerToken, 20_000, 90_000).apply {
                    setRequestProperty("Accept", "model/gltf-binary, application/octet-stream")
                }
                val code = conn.responseCode
                if (code == 202) {
                    return@withContext JobResult(true, jobId, "running", "Still finishing on Kaggle…", false, "", 0, "")
                }
                if (code !in 200..299) {
                    val errText = readText(conn.errorStream)
                    return@withContext JobResult(false, jobId, "error", "", false, "", 0, "GET /result/$jobId HTTP $code: ${errText.take(200)}")
                }
                val rawBytes = readBytes(conn.inputStream, 32 * 1024 * 1024)
                if (rawBytes.size < 16) {
                    return@withContext JobResult(false, jobId, "error", "", false, "", 0, "Downloaded GLB is empty.")
                }
                val b64 = Base64.getEncoder().encodeToString(rawBytes)
                JobResult(true, jobId, "done", "Downloaded ${rawBytes.size / 1024} KB GLB", true, b64, rawBytes.size, "")
            } catch (e: Exception) {
                JobResult(false, jobId, "error", "", false, "", 0, "Download failed: ${e.message ?: "network error"}")
            } finally {
                conn?.disconnect()
            }
        }

    suspend fun generateAndWait(
        serverUrl: String,
        bearerToken: String,
        prompt: String,
        imageBase64: String,
        generateTexture: Boolean,
        octreeResolution: Int = 256,
        steps: Int = 30,
        maxWaitMs: Long = 180_000L
    ): JobResult {
        val submitted = submitGenerate(serverUrl, bearerToken, prompt, imageBase64, generateTexture, octreeResolution, steps)
        if (!submitted.ok) {
            return JobResult(false, "", "error", "", false, "", 0, submitted.error)
        }
        val deadline = System.currentTimeMillis() + maxWaitMs
        var lastProgress = submitted.progress
        while (System.currentTimeMillis() < deadline) {
            delay(3_000L)
            val polled = pollStatus(serverUrl, bearerToken, submitted.jobId)
            if (polled.status == "done" || polled.status == "error") return polled
            if (polled.progress.isNotBlank()) lastProgress = polled.progress
        }
        // Return pending jobId cleanly so caller / Task can resume polling via hunyuan_poll_job without losing GPU work!
        return JobResult(
            ok = true,
            jobId = submitted.jobId,
            status = "running",
            progress = "Still running on Kaggle ($lastProgress). Call hunyuan_poll_job({ jobId: \"${submitted.jobId}\" }) to check & download.",
            textured = false,
            glbBase64 = "",
            outputBytes = 0,
            error = ""
        )
    }

    private fun openConn(urlStr: String, method: String, bearerToken: String, connectMs: Int, readMs: Int): HttpURLConnection {
        return (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = connectMs
            readTimeout = readMs
            setRequestProperty("Accept", "application/json")
            setRequestProperty("ngrok-skip-browser-warning", "1")
            if (bearerToken.isNotBlank()) {
                setRequestProperty("Authorization", "Bearer ${bearerToken.trim()}")
            }
        }
    }

    private fun readText(stream: java.io.InputStream?): String {
        if (stream == null) return ""
        return try { stream.bufferedReader(Charsets.UTF_8).use { it.readText() } } catch (_: Exception) { "" }
    }

    private fun readBytes(stream: java.io.InputStream?, maxBytes: Int): ByteArray {
        if (stream == null) return ByteArray(0)
        val out = ByteArrayOutputStream()
        val buf = ByteArray(16 * 1024)
        var total = 0
        stream.use { input ->
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                total += n
                if (total > maxBytes) throw IllegalStateException("GLB exceeds max ${maxBytes / (1024 * 1024)} MB safety cap.")
                out.write(buf, 0, n)
            }
        }
        return out.toByteArray()
    }
}
