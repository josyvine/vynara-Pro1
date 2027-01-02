package com.vineyard.vynaraPro.app

import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonPrimitive
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Base64

/**
 * Native HTTP client for Level 3 Cloud Auto-Rigging (Google Colab T4 GPU or local PC running
 * colab/vynara_autorig_colab.py via Cloudflare Quick Tunnel or ngrok).
 *
 * Runs off the WebView thread to avoid CORS restrictions, attach ngrok-skip-browser-warning,
 * keep Bearer tokens out of JS localStorage, and surface exact HTTP/network errors into logs.
 */
object ColabRigClient {

    private const val TAG = "VynaraRig"
    private val json = Json { ignoreUnknownKeys = true }

    data class HealthResult(
        val ok: Boolean,
        val statusCode: Int,
        val engine: String,
        val tunnel: String,
        val latencyMs: Long,
        val message: String
    )

    data class RigResult(
        val ok: Boolean,
        val statusCode: Int,
        val glbBase64: String,
        val engine: String,
        val inputBytes: Int,
        val outputBytes: Int,
        val latencyMs: Long,
        val error: String
    )

    fun normalizeServerUrl(raw: String): String {
        val trimmed = raw.trim().trimEnd('/')
        if (trimmed.isEmpty()) return ""
        val withScheme = if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
            trimmed
        } else {
            "https://$trimmed"
        }
        return withScheme.trimEnd('/')
    }

    fun isAllowedServerUrl(url: String): Boolean {
        if (url.isBlank()) return false
        return url.startsWith("https://") ||
            url.startsWith("http://127.0.0.1") ||
            url.startsWith("http://localhost") ||
            url.startsWith("http://10.0.2.2")
    }

    suspend fun testHealth(serverUrl: String, bearerToken: String): HealthResult =
        withContext(Dispatchers.IO) {
            val base = normalizeServerUrl(serverUrl)
            if (!isAllowedServerUrl(base)) {
                return@withContext HealthResult(
                    ok = false, statusCode = 0, engine = "", tunnel = "", latencyMs = 0,
                    message = "Invalid rig server URL. Use https:// (Cloudflare/ngrok) or http://127.0.0.1."
                )
            }
            val endpoint = "$base/health"
            val t0 = System.currentTimeMillis()
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 15_000
                    readTimeout = 15_000
                    setRequestProperty("Accept", "application/json")
                    setRequestProperty("ngrok-skip-browser-warning", "1")
                    if (bearerToken.isNotBlank()) {
                        setRequestProperty("Authorization", "Bearer ${bearerToken.trim()}")
                    }
                }
                val code = conn.responseCode
                val body = readStreamSafe(if (code in 200..299) conn.inputStream else conn.errorStream)
                val latency = System.currentTimeMillis() - t0
                if (code !in 200..299) {
                    val msg = "GET /health HTTP $code (${latency}ms): ${body.take(240)}"
                    Log.w(TAG, msg)
                    return@withContext HealthResult(false, code, "", "", latency, msg)
                }
                val obj = try { json.decodeFromString<JsonObject>(body) } catch (_: Exception) { null }
                val ok = obj?.get("ok")?.jsonPrimitive?.booleanOrNull ?: true
                val engine = obj?.get("engine")?.jsonPrimitive?.content ?: "unknown"
                val tunnel = obj?.get("tunnel")?.jsonPrimitive?.content ?: "unknown"
                val msg = "Connected to $engine via $tunnel (${latency}ms)"
                Log.d(TAG, msg)
                HealthResult(ok, code, engine, tunnel, latency, msg)
            } catch (e: Exception) {
                val latency = System.currentTimeMillis() - t0
                val msg = "Health check failed (${latency}ms): ${e.javaClass.simpleName}: ${e.message ?: "network error"}"
                Log.e(TAG, msg, e)
                HealthResult(false, 0, "", "", latency, msg)
            } finally {
                conn?.disconnect()
            }
        }

    suspend fun autoRigGlb(
        glbBytes: ByteArray,
        rigType: String,
        serverUrl: String,
        bearerToken: String
    ): RigResult = withContext(Dispatchers.IO) {
        val base = normalizeServerUrl(serverUrl)
        if (!isAllowedServerUrl(base)) {
            return@withContext RigResult(
                ok = false, statusCode = 0, glbBase64 = "", engine = "",
                inputBytes = glbBytes.size, outputBytes = 0, latencyMs = 0,
                error = "Rig server URL is empty or invalid. Configure HTTPS URL in Settings → Level 3 Auto-Rig Server."
            )
        }
        if (glbBytes.size < 16) {
            return@withContext RigResult(
                ok = false, statusCode = 0, glbBase64 = "", engine = "",
                inputBytes = glbBytes.size, outputBytes = 0, latencyMs = 0,
                error = "GLB payload is empty or too small."
            )
        }
        val cleanType = when (rigType.lowercase()) {
            "humanoid", "quadruped", "auto" -> rigType.lowercase()
            else -> "auto"
        }
        val endpoint = "$base/auto-rig?rig_type=$cleanType"
        val t0 = System.currentTimeMillis()
        var conn: HttpURLConnection? = null
        try {
            conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 25_000
                readTimeout = 210_000
                setFixedLengthStreamingMode(glbBytes.size)
                setRequestProperty("Content-Type", "model/gltf-binary")
                setRequestProperty("Accept", "model/gltf-binary, application/json")
                setRequestProperty("ngrok-skip-browser-warning", "1")
                if (bearerToken.isNotBlank()) {
                    setRequestProperty("Authorization", "Bearer ${bearerToken.trim()}")
                }
            }
            conn.outputStream.use { os ->
                os.write(glbBytes)
                os.flush()
            }
            val code = conn.responseCode
            val latency = System.currentTimeMillis() - t0
            if (code !in 200..299) {
                val errBody = readStreamSafe(conn.errorStream).take(600)
                val msg = "POST /auto-rig HTTP $code (${latency}ms): ${errBody.ifBlank { "server error" }}"
                Log.e(TAG, msg)
                return@withContext RigResult(false, code, "", "", glbBytes.size, 0, latency, msg)
            }
            val outBytes = readBytesSafe(conn.inputStream)
            if (outBytes.size < 16) {
                val msg = "POST /auto-rig returned empty GLB (${outBytes.size}B)"
                Log.e(TAG, msg)
                return@withContext RigResult(false, code, "", "", glbBytes.size, outBytes.size, latency, msg)
            }
            val engine = conn.getHeaderField("X-Vynara-Rig-Engine") ?: "blender"
            val b64 = Base64.getEncoder().encodeToString(outBytes)
            Log.d(TAG, "Auto-rig OK via $engine: ${glbBytes.size}B -> ${outBytes.size}B (${latency}ms)")
            RigResult(true, code, b64, engine, glbBytes.size, outBytes.size, latency, "")
        } catch (e: Exception) {
            val latency = System.currentTimeMillis() - t0
            val msg = "Auto-rig request failed (${latency}ms): ${e.javaClass.simpleName}: ${e.message ?: "network error"}"
            Log.e(TAG, msg, e)
            RigResult(false, 0, "", "", glbBytes.size, 0, latency, msg)
        } finally {
            conn?.disconnect()
        }
    }

    private fun readStreamSafe(stream: java.io.InputStream?): String {
        if (stream == null) return ""
        return try {
            stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } catch (_: Exception) {
            ""
        }
    }

    private fun readBytesSafe(stream: java.io.InputStream?): ByteArray {
        if (stream == null) return ByteArray(0)
        return stream.use { input ->
            val buf = ByteArrayOutputStream()
            val chunk = ByteArray(16 * 1024)
            while (true) {
                val n = input.read(chunk)
                if (n <= 0) break
                buf.write(chunk, 0, n)
            }
            buf.toByteArray()
        }
    }
}
