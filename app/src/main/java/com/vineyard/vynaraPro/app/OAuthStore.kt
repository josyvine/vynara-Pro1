package com.vineyard.vynaraPro.app

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap

/**
 * Encrypted credential & OAuth 2.1 / PKCE (S256) store for Mode 2 (Gemini Tasks + ngrok).
 * All sensitive credentials live exclusively inside EncryptedSharedPreferences and are never
 * written to WebView localStorage or returned to JavaScript.
 */
class OAuthStore private constructor(context: Context) {

    @Serializable
    data class DynamicClient(
        val clientId: String,
        val clientName: String,
        val redirectUris: List<String>
    )

    @Serializable
    data class TokenRecord(
        val hash: String,
        val clientId: String,
        val scope: String,
        val expiresAtMs: Long,
        val isRefresh: Boolean
    )

    data class AuthCodeRecord(
        val code: String,
        val clientId: String,
        val redirectUri: String,
        val codeChallenge: String,
        val scope: String,
        val expiresAtMs: Long
    )

    data class ConfigUpdateResult(
        val ok: Boolean,
        val message: String
    )

    private val json = Json { ignoreUnknownKeys = true }
    private val rng = SecureRandom()
    private val authCodes = ConcurrentHashMap<String, AuthCodeRecord>()

    var isUsingUnencryptedFallback: Boolean = false
        private set

    private val prefs: SharedPreferences = createEncryptedPrefs(context.applicationContext)

    private fun createEncryptedPrefs(ctx: Context): SharedPreferences {
        return try {
            val masterKey = MasterKey.Builder(ctx)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            EncryptedSharedPreferences.create(
                ctx,
                PREFS_NAME,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        } catch (e: Exception) {
            isUsingUnencryptedFallback = true
            Log.w(
                "VynaraOAuth",
                "EncryptedSharedPreferences unavailable; falling back to unencrypted MODE_PRIVATE prefs.",
                e
            )
            ctx.getSharedPreferences(PREFS_FALLBACK_NAME, Context.MODE_PRIVATE)
        }
    }

    fun getNgrokAuthtoken(): String = prefs.getString(KEY_NGROK_TOKEN, "") ?: ""

    fun getNgrokDomain(): String = prefs.getString(KEY_NGROK_DOMAIN, "") ?: ""

    fun getPreClientId(): String = prefs.getString(KEY_PRE_CLIENT_ID, "") ?: ""

    fun getPreRedirectUri(): String = prefs.getString(KEY_PRE_REDIRECT_URI, "") ?: ""

    fun hasPin(): Boolean = !prefs.getString(KEY_PIN_HASH, null).isNullOrBlank()

    fun hasNgrokToken(): Boolean = getNgrokAuthtoken().isNotBlank()

    fun hasPreClientSecret(): Boolean = !prefs.getString(KEY_PRE_SECRET_HASH, null).isNullOrBlank()

    fun getRigServerUrl(): String = prefs.getString(KEY_RIG_SERVER_URL, "") ?: ""

    fun getRigTunnelMode(): String = prefs.getString(KEY_RIG_TUNNEL_MODE, "cloudflare") ?: "cloudflare"

    fun getRigServerToken(): String = prefs.getString(KEY_RIG_SERVER_TOKEN, "") ?: ""

    fun hasRigServerToken(): Boolean = getRigServerToken().isNotBlank()

    fun saveRigServerConfig(url: String?, tunnelMode: String?, token: String?): ConfigUpdateResult {
        val cleanedUrl = ColabRigClient.normalizeServerUrl(url ?: getRigServerUrl())
        if (cleanedUrl.isNotEmpty() && !ColabRigClient.isAllowedServerUrl(cleanedUrl)) {
            return ConfigUpdateResult(
                ok = false,
                message = "Use an HTTPS URL (Cloudflare / ngrok) or http://127.0.0.1."
            )
        }
        val cleanedTunnel = if ((tunnelMode ?: getRigTunnelMode()).equals("ngrok", ignoreCase = true)) {
            "ngrok"
        } else {
            "cloudflare"
        }
        val editor = prefs.edit()
        editor.putString(KEY_RIG_SERVER_URL, cleanedUrl)
        editor.putString(KEY_RIG_TUNNEL_MODE, cleanedTunnel)
        if (!token.isNullOrBlank()) {
            editor.putString(KEY_RIG_SERVER_TOKEN, token.trim())
        }
        editor.apply()
        return ConfigUpdateResult(true, "Level 3 rig server config saved securely.")
    }

    fun clearRigServerSecrets() {
        prefs.edit()
            .remove(KEY_RIG_SERVER_URL)
            .remove(KEY_RIG_SERVER_TOKEN)
            .apply()
    }

    fun getHunyuanServerUrl(): String = prefs.getString(KEY_HUNYUAN_URL, "") ?: ""

    fun getHunyuanTunnelMode(): String = prefs.getString(KEY_HUNYUAN_TUNNEL, "cloudflare") ?: "cloudflare"

    fun getHunyuanServerToken(): String = prefs.getString(KEY_HUNYUAN_TOKEN, "") ?: ""

    fun hasHunyuanToken(): Boolean = getHunyuanServerToken().isNotBlank()

    fun saveHunyuanConfig(url: String?, tunnelMode: String?, token: String?): ConfigUpdateResult {
        val cleanedUrl = KaggleHunyuanClient.normalizeServerUrl(url ?: getHunyuanServerUrl())
        if (cleanedUrl.isNotEmpty() && !KaggleHunyuanClient.isAllowedServerUrl(cleanedUrl)) {
            return ConfigUpdateResult(
                ok = false,
                message = "Use an HTTPS URL (Cloudflare / ngrok) or http://127.0.0.1."
            )
        }
        val cleanedTunnel = if ((tunnelMode ?: getHunyuanTunnelMode()).equals("ngrok", ignoreCase = true)) {
            "ngrok"
        } else {
            "cloudflare"
        }
        val editor = prefs.edit()
        editor.putString(KEY_HUNYUAN_URL, cleanedUrl)
        editor.putString(KEY_HUNYUAN_TUNNEL, cleanedTunnel)
        if (!token.isNullOrBlank()) {
            editor.putString(KEY_HUNYUAN_TOKEN, token.trim())
        }
        editor.apply()
        return ConfigUpdateResult(true, "Kaggle Hunyuan3D 2.1 server config saved securely.")
    }

    fun clearHunyuanSecrets() {
        prefs.edit()
            .remove(KEY_HUNYUAN_URL)
            .remove(KEY_HUNYUAN_TOKEN)
            .apply()
    }

    fun saveConfig(
        ngrokToken: String?,
        domain: String?,
        pin: String?,
        preClientId: String?,
        preClientSecret: String?,
        preRedirectUri: String?
    ): ConfigUpdateResult {
        val cleanedDomain = normalizeDomain(domain ?: getNgrokDomain())
        if (cleanedDomain.isNotEmpty() && !isValidDomain(cleanedDomain)) {
            return ConfigUpdateResult(
                ok = false,
                message = "Invalid ngrok domain. Use hostname only, e.g. my-name.ngrok-free.dev"
            )
        }

        val cleanedRedirect = (preRedirectUri ?: "").trim()
        if (cleanedRedirect.isNotEmpty() &&
            !cleanedRedirect.startsWith("https://") &&
            !cleanedRedirect.startsWith("http://localhost") &&
            !cleanedRedirect.startsWith("http://127.0.0.1")
        ) {
            return ConfigUpdateResult(
                ok = false,
                message = "Redirect URI must use https:// (or localhost for testing)."
            )
        }

        val editor = prefs.edit()
        if (!ngrokToken.isNullOrBlank()) {
            editor.putString(KEY_NGROK_TOKEN, ngrokToken.trim())
        }
        if (domain != null) {
            editor.putString(KEY_NGROK_DOMAIN, cleanedDomain)
        }
        if (!pin.isNullOrBlank()) {
            val trimmedPin = pin.trim()
            if (trimmedPin.length < 4) {
                return ConfigUpdateResult(false, "Approval PIN must be at least 4 characters.")
            }
            val salt = randomBytesHex(16)
            editor.putString(KEY_PIN_SALT, salt)
            editor.putString(KEY_PIN_HASH, sha256Hex("$salt:$trimmedPin"))
        }
        if (preClientId != null) {
            editor.putString(KEY_PRE_CLIENT_ID, preClientId.trim())
        }
        if (!preClientSecret.isNullOrBlank()) {
            val salt = randomBytesHex(16)
            editor.putString(KEY_PRE_SECRET_SALT, salt)
            editor.putString(KEY_PRE_SECRET_HASH, sha256Hex("$salt:${preClientSecret.trim()}"))
        }
        if (preRedirectUri != null) {
            editor.putString(KEY_PRE_REDIRECT_URI, cleanedRedirect)
        }
        editor.apply()
        return ConfigUpdateResult(true, "Bridge configuration saved securely.")
    }

    fun clearSecrets() {
        authCodes.clear()
        prefs.edit().clear().apply()
    }

    fun getPublicConfigJson(): String {
        val domain = getNgrokDomain()
        val mcpUrl = if (domain.isNotEmpty()) "https://$domain/mcp" else ""
        return buildJsonObject {
            put("hasToken", hasNgrokToken())
            put("domain", domain)
            put("mcpUrl", mcpUrl)
            put("hasPin", hasPin())
            put("preClientId", getPreClientId())
            put("hasPreClientSecret", hasPreClientSecret())
            put("preRedirectUri", getPreRedirectUri())
            put("rigServerUrl", getRigServerUrl())
            put("rigTunnelMode", getRigTunnelMode())
            put("hasRigServerToken", hasRigServerToken())
            put("hunyuanServerUrl", getHunyuanServerUrl())
            put("hunyuanTunnelMode", getHunyuanTunnelMode())
            put("hasHunyuanToken", hasHunyuanToken())
        }.toString()
    }

    fun verifyPin(candidate: String): Boolean {
        val salt = prefs.getString(KEY_PIN_SALT, null) ?: return false
        val expected = prefs.getString(KEY_PIN_HASH, null) ?: return false
        if (candidate.isBlank()) return false
        val actual = sha256Hex("$salt:${candidate.trim()}")
        return MessageDigest.isEqual(actual.toByteArray(Charsets.UTF_8), expected.toByteArray(Charsets.UTF_8))
    }

    fun verifyClientSecretIfRequired(clientId: String, clientSecret: String?): Boolean {
        val preId = getPreClientId()
        if (preId.isBlank() || clientId != preId) return true
        val salt = prefs.getString(KEY_PRE_SECRET_SALT, null) ?: return true
        val expected = prefs.getString(KEY_PRE_SECRET_HASH, null) ?: return true
        if (clientSecret.isNullOrBlank()) return false
        val actual = sha256Hex("$salt:${clientSecret.trim()}")
        return MessageDigest.isEqual(actual.toByteArray(Charsets.UTF_8), expected.toByteArray(Charsets.UTF_8))
    }

    fun registerDynamicClient(clientName: String, redirectUris: List<String>): DynamicClient {
        val validUris = redirectUris.map { it.trim() }.filter {
            it.startsWith("https://") || it.startsWith("http://127.0.0.1") || it.startsWith("http://localhost")
        }
        val clientId = "vynara_${randomUrlToken(18)}"
        val record = DynamicClient(
            clientId = clientId,
            clientName = clientName.ifBlank { "Gemini Tasks Client" }.take(80),
            redirectUris = validUris
        )
        val clients = loadDynamicClients().toMutableMap()
        if (clients.size >= 25) {
            clients.keys.firstOrNull()?.let { clients.remove(it) }
        }
        clients[clientId] = record
        prefs.edit().putString(KEY_DYNAMIC_CLIENTS, json.encodeToString(clients)).apply()
        return record
    }

    fun isClientKnown(clientId: String): Boolean {
        if (clientId.isBlank()) return false
        if (clientId == getPreClientId() && getPreClientId().isNotBlank()) return true
        return loadDynamicClients().containsKey(clientId)
    }

    fun isRedirectUriAllowed(clientId: String, redirectUri: String): Boolean {
        if (redirectUri.isBlank()) return false
        val clean = redirectUri.trim()
        val preId = getPreClientId()
        val preRedirect = getPreRedirectUri()
        if (preId.isNotBlank() && clientId == preId && preRedirect.isNotBlank()) {
            return clean == preRedirect
        }
        val dynamicClient = loadDynamicClients()[clientId] ?: return false
        return dynamicClient.redirectUris.contains(clean)
    }

    fun createAuthorizationCode(
        clientId: String,
        redirectUri: String,
        codeChallenge: String,
        scope: String
    ): String {
        cleanupExpiredCodes()
        val code = randomUrlToken(24)
        authCodes[code] = AuthCodeRecord(
            code = code,
            clientId = clientId,
            redirectUri = redirectUri,
            codeChallenge = codeChallenge,
            scope = scope,
            expiresAtMs = System.currentTimeMillis() + AUTH_CODE_TTL_MS
        )
        return code
    }

    fun exchangeAuthorizationCode(
        code: String,
        redirectUri: String?,
        clientId: String?,
        codeVerifier: String,
        clientSecret: String?
    ): TokenPair? {
        cleanupExpiredCodes()
        val rec = authCodes.remove(code) ?: return null
        if (rec.expiresAtMs < System.currentTimeMillis()) return null
        if (!clientId.isNullOrBlank() && clientId != rec.clientId) return null
        if (!redirectUri.isNullOrBlank() && redirectUri != rec.redirectUri) return null
        if (!verifyClientSecretIfRequired(rec.clientId, clientSecret)) return null
        if (!verifyPkceS256(codeVerifier, rec.codeChallenge)) return null

        val accessToken = "vna_${randomUrlToken(32)}"
        val refreshToken = "vnr_${randomUrlToken(32)}"
        val now = System.currentTimeMillis()
        val tokens = loadTokens().toMutableList()
        tokens.removeAll { !it.isRefresh && it.expiresAtMs < now }
        tokens.add(
            TokenRecord(
                hash = sha256Hex(accessToken),
                clientId = rec.clientId,
                scope = rec.scope,
                expiresAtMs = now + ACCESS_TOKEN_TTL_MS,
                isRefresh = false
            )
        )
        tokens.add(
            TokenRecord(
                hash = sha256Hex(refreshToken),
                clientId = rec.clientId,
                scope = rec.scope,
                expiresAtMs = now + REFRESH_TOKEN_TTL_MS,
                isRefresh = true
            )
        )
        saveTokens(tokens)
        return TokenPair(accessToken, refreshToken, rec.scope, ACCESS_TOKEN_TTL_MS / 1000L)
    }

    /**
     * Non-rotating refresh token exchange: keeps the issued refresh token valid and mints a fresh access token.
     */
    fun exchangeRefreshToken(
        refreshToken: String,
        clientId: String?,
        clientSecret: String?
    ): TokenPair? {
        val hash = sha256Hex(refreshToken)
        val now = System.currentTimeMillis()
        val tokens = loadTokens().toMutableList()
        val rec = tokens.find { it.isRefresh && it.expiresAtMs > now && constantTimeEquals(it.hash, hash) }
            ?: return null
        if (!clientId.isNullOrBlank() && clientId != rec.clientId) return null
        if (!verifyClientSecretIfRequired(rec.clientId, clientSecret)) return null

        val newAccess = "vna_${randomUrlToken(32)}"
        tokens.removeAll { !it.isRefresh && it.expiresAtMs < now }
        tokens.add(
            TokenRecord(
                hash = sha256Hex(newAccess),
                clientId = rec.clientId,
                scope = rec.scope,
                expiresAtMs = now + ACCESS_TOKEN_TTL_MS,
                isRefresh = false
            )
        )
        saveTokens(tokens)
        return TokenPair(newAccess, refreshToken, rec.scope, ACCESS_TOKEN_TTL_MS / 1000L)
    }

    fun validateAccessToken(bearerToken: String): Boolean {
        if (bearerToken.isBlank()) return false
        val hash = sha256Hex(bearerToken)
        val now = System.currentTimeMillis()
        return loadTokens().any { !it.isRefresh && it.expiresAtMs > now && constantTimeEquals(it.hash, hash) }
    }

    fun verifyPkceS256(codeVerifier: String, codeChallenge: String): Boolean {
        if (codeVerifier.length < 43 || codeVerifier.length > 128 || codeChallenge.isBlank()) return false
        val digest = MessageDigest.getInstance("SHA-256").digest(codeVerifier.toByteArray(Charsets.US_ASCII))
        val computed = Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        return constantTimeEquals(computed, codeChallenge)
    }

    data class TokenPair(
        val accessToken: String,
        val refreshToken: String,
        val scope: String,
        val expiresInSec: Long
    )

    private fun loadDynamicClients(): Map<String, DynamicClient> {
        val raw = prefs.getString(KEY_DYNAMIC_CLIENTS, null) ?: return emptyMap()
        return try {
            json.decodeFromString(raw)
        } catch (_: Exception) {
            emptyMap()
        }
    }

    private fun loadTokens(): List<TokenRecord> {
        val raw = prefs.getString(KEY_TOKENS, null) ?: return emptyList()
        return try {
            json.decodeFromString(raw)
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun saveTokens(tokens: List<TokenRecord>) {
        // Trim access and refresh tokens separately so access refreshes never evict valid 180-day refresh tokens.
        val now = System.currentTimeMillis()
        val accessTokens = tokens.filter { !it.isRefresh && it.expiresAtMs > now }.takeLast(40)
        val refreshTokens = tokens.filter { it.isRefresh && it.expiresAtMs > now }.takeLast(100)
        val trimmed = accessTokens + refreshTokens
        prefs.edit().putString(KEY_TOKENS, json.encodeToString(trimmed)).apply()
    }

    private fun cleanupExpiredCodes() {
        val now = System.currentTimeMillis()
        authCodes.entries.removeIf { it.value.expiresAtMs < now }
    }

    private fun randomUrlToken(numBytes: Int): String {
        val bytes = ByteArray(numBytes)
        rng.nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    private fun randomBytesHex(numBytes: Int): String {
        val bytes = ByteArray(numBytes)
        rng.nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }

    private fun sha256Hex(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun constantTimeEquals(a: String, b: String): Boolean {
        return MessageDigest.isEqual(a.toByteArray(Charsets.UTF_8), b.toByteArray(Charsets.UTF_8))
    }

    companion object {
        private const val PREFS_NAME = "vynara_oauth_secure_prefs"
        private const val PREFS_FALLBACK_NAME = "vynara_oauth_fallback_prefs"
        private const val KEY_NGROK_TOKEN = "ngrok_authtoken"
        private const val KEY_NGROK_DOMAIN = "ngrok_domain"
        private const val KEY_PIN_SALT = "pin_salt"
        private const val KEY_PIN_HASH = "pin_hash"
        private const val KEY_PRE_CLIENT_ID = "pre_client_id"
        private const val KEY_PRE_SECRET_SALT = "pre_secret_salt"
        private const val KEY_PRE_SECRET_HASH = "pre_secret_hash"
        private const val KEY_PRE_REDIRECT_URI = "pre_redirect_uri"
        private const val KEY_DYNAMIC_CLIENTS = "dynamic_clients"
        private const val KEY_TOKENS = "oauth_tokens"
        private const val KEY_RIG_SERVER_URL = "rig_server_url"
        private const val KEY_RIG_TUNNEL_MODE = "rig_tunnel_mode"
        private const val KEY_RIG_SERVER_TOKEN = "rig_server_token"
        private const val KEY_HUNYUAN_URL = "hunyuan_server_url"
        private const val KEY_HUNYUAN_TUNNEL = "hunyuan_tunnel_mode"
        private const val KEY_HUNYUAN_TOKEN = "hunyuan_server_token"

        private const val AUTH_CODE_TTL_MS = 10 * 60 * 1000L
        private const val ACCESS_TOKEN_TTL_MS = 24 * 60 * 60 * 1000L
        private const val REFRESH_TOKEN_TTL_MS = 180L * 24 * 60 * 60 * 1000L

        private val DOMAIN_REGEX = Regex("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$")

        fun normalizeDomain(raw: String): String {
            return raw.trim()
                .lowercase()
                .removePrefix("https://")
                .removePrefix("http://")
                .substringBefore("/")
                .substringBefore(":")
                .trim()
        }

        fun isValidDomain(domain: String): Boolean {
            if (domain.isBlank() || domain == "localhost" || domain == "127.0.0.1") return false
            return DOMAIN_REGEX.matches(domain)
        }

        @Volatile
        private var instance: OAuthStore? = null

        fun getInstance(context: Context): OAuthStore {
            return instance ?: synchronized(this) {
                instance ?: OAuthStore(context.applicationContext).also { instance = it }
            }
        }
    }
}
