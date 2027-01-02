package com.vineyard.vynaraPro.app

import android.app.Application

/**
 * Application entry point for Vynara Pro.
 * Initializes the shared persistent step queue and encrypted OAuth credential store
 * so both Mode 2 (Ktor/ngrok foreground service) and Mode 3 (AppFunctions service)
 * operate reliably even when MainActivity is closed.
 */
class VynaraApp : Application() {
    lateinit var stepQueue: BuildStepQueue
        private set

    lateinit var oauthStore: OAuthStore
        private set

    override fun onCreate() {
        super.onCreate()
        stepQueue = BuildStepQueue.getInstance(this)
        oauthStore = OAuthStore.getInstance(this)
    }
}
