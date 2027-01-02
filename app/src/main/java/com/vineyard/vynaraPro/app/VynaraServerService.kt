package com.vineyard.vynaraPro.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.vineyard.vynaraPro.app.security.SecurityGuard
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.URLBuilder
import io.ktor.server.cio.CIO
import io.ktor.server.cio.CIOApplicationEngine
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.header
import io.ktor.server.request.receiveParameters
import io.ktor.server.request.receiveText
import io.ktor.server.response.respondRedirect
import io.ktor.server.response.respondText
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.routing
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.lang.reflect.InvocationTargetException
import java.net.HttpURLConnection
import java.net.URL
import java.util.Base64
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Mode 2 Foreground Service:
 *  - Piece 1: Embedded Ktor CIO HTTP MCP 2025-11-25 + OAuth 2.1/PKCE server bound strictly to 127.0.0.1:8080.
 *  - Piece 2: Optional embedded ngrok forwarder (Option B tunnel.aar via reflection OR Option A libngrok.so).
 */
class VynaraServerService : Service() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var stepQueue: BuildStepQueue
    private lateinit var oauthStore: OAuthStore
    private lateinit var mcpHandler: McpHandler
    private val json = Json { ignoreUnknownKeys = true }

    private var ktorServer: EmbeddedServer<CIOApplicationEngine, CIOApplicationEngine.Configuration>? = null
    private var ngrokProcess: Process? = null
    private var tunnelAarActive = false
    private val isStarting = AtomicBoolean(false)

    override fun onCreate() {
        super.onCreate()
        stepQueue = BuildStepQueue.getInstance(this)
        oauthStore = OAuthStore.getInstance(this)
        mcpHandler = McpHandler(stepQueue, oauthStore)
        ensureNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopBridge()
            stopSelf()
            return START_NOT_STICKY
        }

        val notif = buildNotification("Starting local MCP bridge…")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceCompat.startForeground(
                this,
                NOTIF_ID,
                notif,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
        } else {
            startForeground(NOTIF_ID, notif)
        }

        startBridge()
        return START_STICKY
    }

    override fun onDestroy() {
        stopBridge()
        serviceScope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun startBridge() {
        if (ktorServer != null || !isStarting.compareAndSet(false, true)) return
        val domain = oauthStore.getNgrokDomain()
        if (domain.isBlank() || !OAuthStore.isValidDomain(domain)) {
            isStarting.set(false)
            stepQueue.updateServiceState(
                running = false,
                phase = "Error",
                lastLog = "Configure a valid ngrok static domain first."
            )
            stopSelf()
            return
        }
        if (!oauthStore.hasPin()) {
            isStarting.set(false)
            stepQueue.updateServiceState(
                running = false,
                phase = "Error",
                lastLog = "Create a local approval PIN (4+ chars) before starting."
            )
            stopSelf()
            return
        }

        stepQueue.updateServiceState(true, "Starting", "Binding Ktor CIO to 127.0.0.1:$LOCAL_PORT…")
        serviceScope.launch {
            try {
                startKtorServer(domain)
                val localErr = verifyLocalServerReady()
                if (localErr != null) {
                    stepQueue.updateServiceState(false, "Local 8080 Failed", localErr)
                    stopBridge()
                    stopSelf()
                    return@launch
                }
                updateNotification("MCP server active on 127.0.0.1:$LOCAL_PORT")
                launchNgrokIfAvailable(domain)
            } catch (e: Exception) {
                stepQueue.updateServiceState(false, "Error", "Server failed: ${e.message}")
                stopBridge()
                stopSelf()
            } finally {
                isStarting.set(false)
            }
        }
    }

    private suspend fun verifyLocalServerReady(): String? {
        var lastError = "Unknown error"
        repeat(10) {
            var conn: HttpURLConnection? = null
            try {
                val url = URL("http://127.0.0.1:$LOCAL_PORT/health")
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 1000
                    readTimeout = 1000
                    useCaches = false
                }
                val code = conn.responseCode
                if (code in 200..299) {
                    return null
                }
                lastError = "GET /health returned HTTP $code"
            } catch (e: Exception) {
                lastError = e.message ?: e::class.java.simpleName
            } finally {
                try {
                    conn?.disconnect()
                } catch (_: Exception) {
                }
            }
            delay(300L)
        }
        return "Local server health check failed after 10 attempts: $lastError"
    }

    private fun startKtorServer(publicDomain: String) {
        val publicBase = "https://$publicDomain"
        val server = embeddedServer(CIO, host = "127.0.0.1", port = LOCAL_PORT) {
            routing {
                get("/health") {
                    val body = buildJsonObject {
                        put("ok", true)
                        put("webviewReady", stepQueue.isWebViewReady())
                        put("steps", stepQueue.getStepCount())
                    }.toString()
                    call.respondText(body, ContentType.Application.Json)
                }

                // OAuth 2.1 Protected Resource Metadata (RFC 9728) — NEVER advertises localhost!
                val protectedResourceBody = buildJsonObject {
                    put("resource", "$publicBase/mcp")
                    put("authorization_servers", buildJsonArray {
                        add(kotlinx.serialization.json.JsonPrimitive(publicBase))
                    })
                    put("bearer_methods_supported", buildJsonArray {
                        add(kotlinx.serialization.json.JsonPrimitive("header"))
                    })
                }.toString()

                get("/.well-known/oauth-protected-resource") {
                    Log.d(TAG, "GET /.well-known/oauth-protected-resource -> 200")
                    call.respondText(protectedResourceBody, ContentType.Application.Json)
                }
                get("/.well-known/oauth-protected-resource/mcp") {
                    Log.d(TAG, "GET /.well-known/oauth-protected-resource/mcp -> 200")
                    call.respondText(protectedResourceBody, ContentType.Application.Json)
                }

                // OAuth 2.1 Authorization Server Metadata (RFC 8414)
                get("/.well-known/oauth-authorization-server") {
                    val meta = buildJsonObject {
                        put("issuer", publicBase)
                        put("authorization_endpoint", "$publicBase/authorize")
                        put("token_endpoint", "$publicBase/token")
                        put("registration_endpoint", "$publicBase/register")
                        put("response_types_supported", buildJsonArray {
                            add(kotlinx.serialization.json.JsonPrimitive("code"))
                        })
                        put("grant_types_supported", buildJsonArray {
                            add(kotlinx.serialization.json.JsonPrimitive("authorization_code"))
                            add(kotlinx.serialization.json.JsonPrimitive("refresh_token"))
                        })
                        put("code_challenge_methods_supported", buildJsonArray {
                            add(kotlinx.serialization.json.JsonPrimitive("S256"))
                        })
                        put("token_endpoint_auth_methods_supported", buildJsonArray {
                            add(kotlinx.serialization.json.JsonPrimitive("none"))
                            add(kotlinx.serialization.json.JsonPrimitive("client_secret_post"))
                            add(kotlinx.serialization.json.JsonPrimitive("client_secret_basic"))
                        })
                    }.toString()
                    Log.d(TAG, "GET /.well-known/oauth-authorization-server -> 200")
                    call.respondText(meta, ContentType.Application.Json)
                }

                // RFC 7591 Dynamic Client Registration
                post("/register") {
                    val raw = call.receiveText()
                    val obj = try {
                        json.decodeFromString<JsonObject>(raw)
                    } catch (_: Exception) {
                        Log.d(TAG, "POST /register -> 400 (invalid JSON)")
                        call.respondText(
                            """{"error":"invalid_request","error_description":"Invalid JSON payload"}""",
                            ContentType.Application.Json,
                            HttpStatusCode.BadRequest
                        )
                        return@post
                    }
                    val clientName = obj["client_name"]?.jsonPrimitive?.content.orEmpty()
                    val redirectUris = obj["redirect_uris"]?.jsonArray?.mapNotNull {
                        it.jsonPrimitive.contentOrNull
                    } ?: emptyList()
                    val validUris = redirectUris.map { it.trim() }.filter {
                        it.startsWith("https://") || it.startsWith("http://127.0.0.1") || it.startsWith("http://localhost")
                    }
                    if (validUris.isEmpty()) {
                        Log.d(TAG, "POST /register -> 400 (invalid_redirect_uri)")
                        call.respondText(
                            """{"error":"invalid_redirect_uri","error_description":"At least one valid https:// or localhost redirect_uri is required."}""",
                            ContentType.Application.Json,
                            HttpStatusCode.BadRequest
                        )
                        return@post
                    }
                    val client = oauthStore.registerDynamicClient(clientName, validUris)
                    val res = buildJsonObject {
                        put("client_id", client.clientId)
                        put("client_name", client.clientName)
                        put("redirect_uris", buildJsonArray {
                            client.redirectUris.forEach { add(kotlinx.serialization.json.JsonPrimitive(it)) }
                        })
                        put("token_endpoint_auth_method", "none")
                        put("grant_types", buildJsonArray {
                            add(kotlinx.serialization.json.JsonPrimitive("authorization_code"))
                            add(kotlinx.serialization.json.JsonPrimitive("refresh_token"))
                        })
                        put("response_types", buildJsonArray {
                            add(kotlinx.serialization.json.JsonPrimitive("code"))
                        })
                    }.toString()
                    Log.d(TAG, "POST /register -> 201 (uris=${client.redirectUris.size})")
                    call.respondText(res, ContentType.Application.Json, HttpStatusCode.Created)
                }

                // OAuth 2.1 Consent Page (mobile-friendly HTML asking for local PIN)
                get("/authorize") {
                    val qp = call.request.queryParameters
                    val clientId = qp["client_id"].orEmpty()
                    val redirectUri = qp["redirect_uri"].orEmpty()
                    val state = qp["state"].orEmpty()
                    val codeChallenge = qp["code_challenge"].orEmpty()
                    val method = qp["code_challenge_method"].orEmpty()
                    val scope = qp["scope"].orEmpty().ifBlank { "mcp" }

                    if (!oauthStore.isClientKnown(clientId) || !oauthStore.isRedirectUriAllowed(clientId, redirectUri)) {
                        Log.d(TAG, "GET /authorize -> 400 (unknown client or redirect_uri)")
                        call.respondText(
                            buildErrorHtml("Unknown client or unapproved redirect URI."),
                            ContentType.Text.Html,
                            HttpStatusCode.BadRequest
                        )
                        return@get
                    }
                    if (method != "S256" || codeChallenge.isBlank()) {
                        Log.d(TAG, "GET /authorize -> 400 (PKCE S256 required)")
                        call.respondText(
                            buildErrorHtml("PKCE S256 code_challenge is required."),
                            ContentType.Text.Html,
                            HttpStatusCode.BadRequest
                        )
                        return@get
                    }

                    Log.d(TAG, "GET /authorize -> 200 (consent page)")
                    call.respondText(
                        buildConsentHtml(clientId, redirectUri, state, codeChallenge, scope, ""),
                        ContentType.Text.Html
                    )
                }

                post("/authorize") {
                    val form = call.receiveParameters()
                    val clientId = form["client_id"].orEmpty()
                    val redirectUri = form["redirect_uri"].orEmpty()
                    val state = form["state"].orEmpty()
                    val codeChallenge = form["code_challenge"].orEmpty()
                    val scope = form["scope"].orEmpty().ifBlank { "mcp" }
                    val pin = form["pin"].orEmpty()
                    val decision = form["decision"].orEmpty()

                    if (!oauthStore.isClientKnown(clientId) || !oauthStore.isRedirectUriAllowed(clientId, redirectUri)) {
                        Log.d(TAG, "POST /authorize -> 400 (unknown client or redirect_uri)")
                        call.respondText(
                            buildErrorHtml("Unknown client or unapproved redirect URI."),
                            ContentType.Text.Html,
                            HttpStatusCode.BadRequest
                        )
                        return@post
                    }

                    if (decision == "deny") {
                        val denyUrl = URLBuilder(redirectUri).apply {
                            parameters.append("error", "access_denied")
                            if (state.isNotEmpty()) parameters.append("state", state)
                        }.buildString()
                        Log.d(TAG, "POST /authorize -> 302 (denied)")
                        call.respondRedirect(denyUrl)
                        return@post
                    }

                    if (!oauthStore.verifyPin(pin)) {
                        Log.d(TAG, "POST /authorize -> 401 (invalid PIN)")
                        call.respondText(
                            buildConsentHtml(clientId, redirectUri, state, codeChallenge, scope, "Incorrect PIN. Please try again."),
                            ContentType.Text.Html,
                            HttpStatusCode.Unauthorized
                        )
                        return@post
                    }

                    val code = oauthStore.createAuthorizationCode(clientId, redirectUri, codeChallenge, scope)
                    val target = URLBuilder(redirectUri).apply {
                        parameters.append("code", code)
                        if (state.isNotEmpty()) parameters.append("state", state)
                    }.buildString()
                    stepQueue.updateServiceState(true, _runtimeStatePhase(), "Approved OAuth consent for Gemini client.")
                    Log.d(TAG, "POST /authorize -> 302 (approved)")
                    call.respondRedirect(target)
                }

                // OAuth 2.1 Token Exchange (PKCE S256 + non-rotating refresh token)
                post("/token") {
                    val form = call.receiveParameters()
                    val grantType = form["grant_type"].orEmpty()
                    val basicPair = parseBasicAuth(call.request.header(HttpHeaders.Authorization))
                    val clientId = form["client_id"] ?: basicPair?.first
                    val clientSecret = form["client_secret"] ?: basicPair?.second

                    val pair = when (grantType) {
                        "authorization_code" -> oauthStore.exchangeAuthorizationCode(
                            code = form["code"].orEmpty(),
                            redirectUri = form["redirect_uri"],
                            clientId = clientId,
                            codeVerifier = form["code_verifier"].orEmpty(),
                            clientSecret = clientSecret
                        )
                        "refresh_token" -> oauthStore.exchangeRefreshToken(
                            refreshToken = form["refresh_token"].orEmpty(),
                            clientId = clientId,
                            clientSecret = clientSecret
                        )
                        else -> {
                            Log.d(TAG, "POST /token grant=$grantType -> 400 (unsupported_grant_type)")
                            call.respondText(
                                """{"error":"unsupported_grant_type"}""",
                                ContentType.Application.Json,
                                HttpStatusCode.BadRequest
                            )
                            return@post
                        }
                    }

                    if (pair == null) {
                        Log.d(TAG, "POST /token grant=$grantType -> 400 (invalid_grant)")
                        call.respondText(
                            """{"error":"invalid_grant","error_description":"Invalid code, PKCE verifier, client credentials, or refresh token."}""",
                            ContentType.Application.Json,
                            HttpStatusCode.BadRequest
                        )
                        return@post
                    }

                    val tokenJson = buildJsonObject {
                        put("access_token", pair.accessToken)
                        put("token_type", "Bearer")
                        put("expires_in", pair.expiresInSec)
                        put("refresh_token", pair.refreshToken)
                        if (pair.scope.isNotBlank()) put("scope", pair.scope)
                    }.toString()
                    Log.d(TAG, "POST /token grant=$grantType -> 200")
                    call.respondText(tokenJson, ContentType.Application.Json)
                }

                // Protected MCP 2025-11-25 StreamableHTTP JSON-RPC Endpoint
                get("/mcp") {
                    Log.d(TAG, "GET /mcp -> 405")
                    call.response.headers.append(HttpHeaders.Allow, "POST, DELETE")
                    call.respondText(
                        """{"jsonrpc":"2.0","id":null,"error":{"code":-32601,"message":"Method Not Allowed: use POST for MCP requests."}}""",
                        ContentType.Application.Json,
                        HttpStatusCode.MethodNotAllowed
                    )
                }
                delete("/mcp") {
                    Log.d(TAG, "DELETE /mcp -> 204")
                    call.respondText("", ContentType.Application.Json, HttpStatusCode.NoContent)
                }
                post("/mcp") {
                    val authHeader = call.request.header(HttpHeaders.Authorization).orEmpty()
                    val token = if (authHeader.startsWith("Bearer ", ignoreCase = true)) {
                        authHeader.substring(7).trim()
                    } else {
                        ""
                    }
                    if (!oauthStore.validateAccessToken(token)) {
                        Log.d(TAG, "POST /mcp -> 401 (unauthorized)")
                        call.response.headers.append(
                            HttpHeaders.WWWAuthenticate,
                            "Bearer resource_metadata=\"$publicBase/.well-known/oauth-protected-resource/mcp\""
                        )
                        call.respondText(
                            """{"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"Unauthorized: valid Bearer token required."}}""",
                            ContentType.Application.Json,
                            HttpStatusCode.Unauthorized
                        )
                        return@post
                    }

                    val raw = call.receiveText()
                    val response = mcpHandler.handleRequest(raw)
                    if (response == null) {
                        Log.d(TAG, "POST /mcp -> 202 (notification)")
                        call.respondText("", ContentType.Application.Json, HttpStatusCode.Accepted)
                    } else {
                        Log.d(TAG, "POST /mcp -> 200")
                        call.respondText(response, ContentType.Application.Json, HttpStatusCode.OK)
                    }
                }
            }
        }
        server.start(wait = false)
        ktorServer = server
    }

    private fun launchNgrokIfAvailable(domain: String) {
        val token = oauthStore.getNgrokAuthtoken()
        if (token.isBlank()) {
            stepQueue.updateServiceState(
                running = true,
                phase = "Local Only",
                lastLog = "Ktor active on 127.0.0.1:$LOCAL_PORT (add ngrok authtoken to start tunnel)."
            )
            return
        }

        // Option B: Check if gomobile-generated tunnel.aar is linked.
        val (startedViaAar, detail) = tryStartOptionBTunnelAar(token, domain)
        if (startedViaAar) {
            tunnelAarActive = true
            val liveBase = detail.trim().trimEnd('/').ifBlank { "https://$domain" }
            stepQueue.updateServiceState(true, "Connected", "Tunnel active -> $liveBase/mcp")
            updateNotification("Connected: $liveBase/mcp")
            serviceScope.launch {
                delay(3000L)
                if (!tunnelAarActive) return@launch
                val logs = redactSecrets(readOptionBTunnelLogs(), token)
                if (logs.contains("STOPPED", ignoreCase = true) ||
                    logs.contains("disconnected", ignoreCase = true)
                ) {
                    val tail = logs.lines().filter { it.isNotBlank() }.takeLast(3).joinToString(" | ")
                    stepQueue.updateServiceState(true, "Tunnel Warn", tail.ifBlank { "Tunnel reported disconnect." }.take(220))
                    updateNotification("Tunnel warning — check LOG")
                }
            }
            return
        }

        // Option A: Check for nativeLibraryDir/libngrok.so.
        val binFile = File(applicationInfo.nativeLibraryDir, "libngrok.so")
        if (!binFile.exists() || !binFile.canExecute()) {
            if (detail != "NO_TUNNEL_AAR") {
                val safeDetail = redactSecrets(detail, token).take(220)
                stepQueue.updateServiceState(
                    running = true,
                    phase = "Tunnel Error",
                    lastLog = "tunnel.aar failed: $safeDetail"
                )
                updateNotification("Tunnel error (local MCP active)")
            } else {
                stepQueue.updateServiceState(
                    running = true,
                    phase = "Local Only",
                    lastLog = "Ktor active on 127.0.0.1:$LOCAL_PORT. Package libngrok.so or tunnel.aar to enable built-in ngrok."
                )
                updateNotification("Local MCP active (no ngrok binary packaged)")
            }
            return
        }

        try {
            val pb = ProcessBuilder(
                binFile.absolutePath,
                "http",
                LOCAL_PORT.toString(),
                "--authtoken=$token",
                "--url=$domain",
                "--log=stderr",
                "--log-format=json"
            ).redirectErrorStream(true)
            pb.environment()["HOME"] = filesDir.absolutePath
            pb.environment()["XDG_CONFIG_HOME"] = filesDir.absolutePath
            val process = pb.start()
            ngrokProcess = process
            stepQueue.updateServiceState(true, "Connecting…", "Connecting tunnel → https://$domain/mcp")
            updateNotification("Connecting: https://$domain/mcp")

            serviceScope.launch {
                BufferedReader(InputStreamReader(process.inputStream)).use { reader ->
                    var line: String?
                    while (reader.readLine().also { line = it } != null) {
                        val safeLine = redactSecrets(line.orEmpty(), token).trim()
                        if (safeLine.isEmpty()) continue
                        val parsedLog = try {
                            json.decodeFromString<JsonObject>(safeLine)
                        } catch (_: Exception) {
                            null
                        }
                        if (parsedLog != null) {
                            val lvl = parsedLog["lvl"]?.jsonPrimitive?.contentOrNull?.lowercase().orEmpty()
                            val msg = parsedLog["msg"]?.jsonPrimitive?.contentOrNull.orEmpty()
                            val errEl = parsedLog["err"]
                            val hasNonNullErr = errEl != null && errEl !is JsonNull &&
                                errEl.jsonPrimitive.contentOrNull?.isNotBlank() == true
                            val hasAssignedUrl = !parsedLog["url"]?.jsonPrimitive?.contentOrNull.isNullOrBlank()
                            if (lvl == "eror" || lvl == "error" || lvl == "crit" || hasNonNullErr) {
                                val detail = if (hasNonNullErr) "$msg: ${errEl.jsonPrimitive.contentOrNull}" else msg.ifBlank { safeLine }
                                stepQueue.updateServiceState(true, "Tunnel Warn", detail.take(180))
                            } else if (msg.contains("started tunnel", ignoreCase = true) ||
                                (hasAssignedUrl && (lvl == "info" || lvl.isEmpty()))
                            ) {
                                stepQueue.updateServiceState(true, "Connected", "ngrok tunnel live → https://$domain/mcp")
                                updateNotification("Connected: https://$domain/mcp")
                            }
                        } else {
                            if (safeLine.contains("ERR", ignoreCase = true) || safeLine.contains("error", ignoreCase = true)) {
                                stepQueue.updateServiceState(true, "Tunnel Warn", safeLine.take(180))
                            } else if (safeLine.contains("started tunnel", ignoreCase = true) || safeLine.contains("url=", ignoreCase = true)) {
                                stepQueue.updateServiceState(true, "Connected", "ngrok tunnel live → https://$domain/mcp")
                                updateNotification("Connected: https://$domain/mcp")
                            }
                        }
                    }
                }
                val code = process.waitFor()
                if (ngrokProcess === process) {
                    stepQueue.updateServiceState(true, "Local Only", "ngrok exited (code $code). Local Ktor still running.")
                    ngrokProcess = null
                }
            }
        } catch (e: Exception) {
            stepQueue.updateServiceState(true, "Tunnel Error", "ngrok launch failed: ${e.message}")
        }
    }

    private fun tryStartOptionBTunnelAar(token: String, domain: String): Pair<Boolean, String> {
        return try {
            val clazz = Class.forName("tunnel.Tunnel")
            val method = clazz.getMethod("startWithURL", String::class.java, String::class.java)
            val result = method.invoke(null, token, domain) as? String
            true to result.orEmpty()
        } catch (_: ClassNotFoundException) {
            false to "NO_TUNNEL_AAR"
        } catch (e: InvocationTargetException) {
            val cause = e.targetException ?: e
            val errMsg = cause.message ?: cause::class.java.simpleName
            val logTail = readOptionBTunnelLogs().lines().filter { it.isNotBlank() }.takeLast(3).joinToString(" | ")
            false to listOf(errMsg, logTail).filter { it.isNotBlank() }.joinToString(" ")
        } catch (t: Throwable) {
            val errMsg = t.message ?: t::class.java.simpleName
            val logTail = readOptionBTunnelLogs().lines().filter { it.isNotBlank() }.takeLast(3).joinToString(" | ")
            false to listOf(errMsg, logTail).filter { it.isNotBlank() }.joinToString(" ")
        }
    }

    private fun readOptionBTunnelLogs(): String {
        return try {
            val clazz = Class.forName("tunnel.Tunnel")
            val method = clazz.getMethod("getLogs")
            (method.invoke(null) as? String).orEmpty()
        } catch (_: Throwable) {
            ""
        }
    }

    private fun stopOptionBTunnelAar() {
        try {
            val clazz = Class.forName("tunnel.Tunnel")
            clazz.getMethod("stop").invoke(null)
        } catch (_: Throwable) {
            // Optional module not present
        }
    }

    private fun stopBridge() {
        isStarting.set(false)
        try {
            val proc = ngrokProcess
            ngrokProcess = null
            if (proc != null) {
                proc.destroy()
                if (!proc.waitFor(500, TimeUnit.MILLISECONDS)) {
                    proc.destroyForcibly()
                }
            }
        } catch (_: Exception) {
        }
        if (tunnelAarActive) {
            stopOptionBTunnelAar()
            tunnelAarActive = false
        }
        try {
            ktorServer?.stop(gracePeriodMillis = 400, timeoutMillis = 1200)
            ktorServer = null
        } catch (_: Exception) {
        }
        stepQueue.updateServiceState(false, "Stopped", "Bridge stopped.")
    }

    private fun redactSecrets(input: String, token: String): String {
        return if (token.isNotBlank()) input.replace(token, "[REDACTED]") else input
    }

    private fun parseBasicAuth(header: String?): Pair<String, String>? {
        if (header.isNullOrBlank() || !header.startsWith("Basic ", ignoreCase = true)) return null
        return try {
            val decoded = String(Base64.getDecoder().decode(header.substring(6).trim()), Charsets.UTF_8)
            val idx = decoded.indexOf(':')
            if (idx <= 0) null else decoded.substring(0, idx) to decoded.substring(idx + 1)
        } catch (_: Exception) {
            null
        }
    }

    private fun _runtimeStatePhase(): String = stepQueue.runtimeState.value.phase

    private fun buildConsentHtml(
        clientId: String,
        redirectUri: String,
        state: String,
        codeChallenge: String,
        scope: String,
        errorMsg: String
    ): String {
        val esc = SecurityGuard::escapeHtml
        val errorBanner = if (errorMsg.isNotBlank()) {
            """<div style="background:rgba(251,113,133,0.16);border:1px solid #fb7185;color:#fecdd3;padding:10px;border-radius:10px;margin-bottom:14px;font-size:13px;">${esc(errorMsg)}</div>"""
        } else ""
        return """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize Vynara Pro</title></head>
<body style="margin:0;background:#090c12;color:#eef2f9;font-family:-apple-system,Segoe UI,Roboto,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:18px;">
<form method="POST" action="/authorize" style="width:100%;max-width:380px;background:#111621;border:1px solid rgba(148,163,184,0.25);border-radius:16px;padding:22px;">
  <h2 style="margin:0 0 6px;font-size:19px;">Authorize Vynara Pro</h2>
  <p style="margin:0 0 16px;font-size:13px;color:#94a3b8;line-height:1.45;">Allow this Gemini client to build and inspect 3D models inside your Vynara Pro scene.</p>
  $errorBanner
  <input type="hidden" name="client_id" value="${esc(clientId)}">
  <input type="hidden" name="redirect_uri" value="${esc(redirectUri)}">
  <input type="hidden" name="state" value="${esc(state)}">
  <input type="hidden" name="code_challenge" value="${esc(codeChallenge)}">
  <input type="hidden" name="scope" value="${esc(scope)}">
  <label style="display:block;font-size:12px;font-weight:600;color:#94a3b8;margin-bottom:6px;">Local Approval PIN</label>
  <input type="password" name="pin" inputmode="numeric" required autofocus placeholder="Enter your Vynara Pro PIN"
    style="width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid rgba(148,163,184,0.3);background:#151b28;color:#eef2f9;font-size:16px;margin-bottom:14px;">
  <button type="submit" name="decision" value="allow"
    style="width:100%;padding:12px;border:none;border-radius:10px;background:linear-gradient(135deg,#38bdf8,#6366f1);color:#fff;font-weight:700;font-size:15px;cursor:pointer;margin-bottom:8px;">Allow Gemini</button>
  <button type="submit" name="decision" value="deny" formnovalidate
    style="width:100%;padding:10px;border:1px solid rgba(148,163,184,0.25);border-radius:10px;background:transparent;color:#94a3b8;font-weight:600;font-size:14px;cursor:pointer;">Cancel</button>
</form></body></html>"""
    }

    private fun buildErrorHtml(message: String): String {
        val safe = SecurityGuard.escapeHtml(message)
        return """<!DOCTYPE html><html><body style="background:#090c12;color:#fecdd3;font-family:sans-serif;padding:24px;"><h3>Authorization Error</h3><p>$safe</p></body></html>"""
    }

    private fun ensureNotificationChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.notif_channel_bridge),
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = getString(R.string.notif_channel_bridge_desc)
        }
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, VynaraServerService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(getString(R.string.notif_bridge_title))
            .setContentText(text)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .addAction(0, getString(R.string.notif_action_stop), stopIntent)
            .build()
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIF_ID, buildNotification(text))
    }

    companion object {
        private const val TAG = "VynaraMCP"
        const val LOCAL_PORT = 8080
        const val ACTION_START = "com.vineyard.vynaraPro.app.action.START_BRIDGE"
        const val ACTION_STOP = "com.vineyard.vynaraPro.app.action.STOP_BRIDGE"
        private const val CHANNEL_ID = "vynara_bridge_channel"
        private const val NOTIF_ID = 4201
    }
}
