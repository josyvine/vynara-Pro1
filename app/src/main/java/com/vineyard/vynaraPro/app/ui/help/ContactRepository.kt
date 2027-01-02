package com.vineyard.vynaraPro.app.ui.help

import com.vineyard.vynaraPro.app.security.NativeBridge
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/**
 * Submits user feedback and bug reports to the Formspree endpoint retrieved from NativeBridge.
 */
class ContactRepository {

    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .build()

    sealed class SubmitResult {
        data object Success : SubmitResult()
        data class Error(val message: String) : SubmitResult()
    }

    suspend fun sendMessage(
        name: String,
        email: String,
        message: String
    ): SubmitResult = withContext(Dispatchers.IO) {
        val cleanName = name.trim()
        val cleanEmail = email.trim()
        val cleanMsg = message.trim()

        if (cleanName.isBlank() || cleanEmail.isBlank() || cleanMsg.isBlank()) {
            return@withContext SubmitResult.Error("Please fill in your name, email, and message.")
        }
        if (!cleanEmail.contains("@") || !cleanEmail.contains(".")) {
            return@withContext SubmitResult.Error("Please enter a valid email address.")
        }

        val endpoint = NativeBridge.getContactEndpoint()
        if (!endpoint.startsWith("https://")) {
            return@withContext SubmitResult.Error("Contact service endpoint is unavailable.")
        }

        val payload = buildJsonObject {
            put("name", cleanName)
            put("email", cleanEmail)
            put("message", cleanMsg)
            put("_subject", "Vynara Pro Feedback from $cleanName")
            put("app", "Vynara Pro v1.0 (Build 1)")
        }.toString()

        val request = Request.Builder()
            .url(endpoint)
            .addHeader("Accept", "application/json")
            .addHeader("Content-Type", "application/json")
            .post(payload.toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()

        return@withContext try {
            client.newCall(request).execute().use { response ->
                if (response.isSuccessful) {
                    SubmitResult.Success
                } else {
                    SubmitResult.Error("Could not send message (HTTP ${response.code}). Please try again later.")
                }
            }
        } catch (e: Exception) {
            SubmitResult.Error("Network error: ${e.localizedMessage ?: "Check your internet connection."}")
        }
    }
}
