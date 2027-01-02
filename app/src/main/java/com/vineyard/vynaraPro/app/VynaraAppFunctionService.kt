package com.vineyard.vynaraPro.app

import androidx.annotation.RequiresApi
import androidx.appfunctions.AppFunctionDeclaration
import androidx.appfunctions.AppFunctionInvalidArgumentException
import androidx.appfunctions.AppFunctionSerializable
import androidx.appfunctions.AppFunctionService
import androidx.appfunctions.AppFunctionServiceEntryPoint
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Input parameters for adding one procedural Three.js build step.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class BuildStepParams(
    /** Short descriptive title for the 3D component created by this step. */
    val title: String,
    /** Valid async JavaScript body using globals THREE, root, state, and helpers. */
    val code: String
)

/**
 * Response returned by getVynaraContract containing the Three.js r170 step protocol and scene summary.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class VynaraContractResponse(
    /** Authoritative procedural step rules and scope guidelines for Vynara Pro. */
    val systemInstruction: String,
    /** Summary of currently live or queued state properties and steps. */
    val stateSummary: String,
    /** Bounding box summary of the active 3D scene if available. */
    val bounds: String,
    /** Total number of recorded steps in the current build. */
    val stepCount: Int,
    /** Whether the Vynara Pro WebView is currently open for live execution. */
    val webviewReady: Boolean
)

/**
 * Response returned after clearing the scene or finishing a procedural build.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class VynaraStatusResponse(
    /** True when the operation succeeded. */
    val ok: Boolean,
    /** Human-readable status summary for the AI agent and user. */
    val message: String,
    /** Total number of steps currently recorded. */
    val stepCount: Int,
    /** Total number of meshes present when executed live. */
    val meshesTotal: Int,
    /** True if executed directly in an open Vynara Pro WebView. */
    val executedLive: Boolean
)

/**
 * Response returned after executing or persistently queuing a procedural build step.
 */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class VynaraStepResponse(
    /** True when the step executed cleanly or was saved persistently for replay. */
    val ok: Boolean,
    /** True when saved locally because the WebView UI is closed or backgrounded. */
    val queued: Boolean,
    /** True when executed live inside the open Three.js WebView scene. */
    val executedLive: Boolean,
    /** Count of meshes added to the scene during live execution. */
    val meshesAdded: Int,
    /** Updated bounding box summary after live execution. */
    val bounds: String,
    /** Updated state inventory summary after live execution. */
    val stateSummary: String,
    /** Error message if live execution failed; empty on success. */
    val error: String,
    /** Human-readable status note explaining where the step ran or was saved. */
    val message: String
)

/**
 * Mode 3: Native Jetpack AppFunctions 1.0.0 entry point (Android 16+ / API 36+).
 * KSP generates the concrete com.vineyard.vynaraPro.app.VynaraAppFunctionService subclass
 * and XML schema file (vynara_app_function_service.xml) registered in AndroidManifest.xml.
 */
@RequiresApi(36)
@AppFunctionServiceEntryPoint(
    serviceName = "VynaraAppFunctionService",
    appFunctionXmlFileName = "vynara_app_function_service"
)
abstract class BaseVynaraAppFunctionService : AppFunctionService() {

    private val stepQueue by lazy { BuildStepQueue.getInstance(applicationContext) }

    /**
     * Returns the Vynara Pro Three.js r170 step protocol, live or queued state inventory,
     * bounding box summary, and current step count. Call this first before building.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun getVynaraContract(): VynaraContractResponse = withContext(Dispatchers.IO) {
        val contract = stepQueue.getContract()
        VynaraContractResponse(
            systemInstruction = contract.systemInstruction,
            stateSummary = contract.stateSummary,
            bounds = contract.bounds,
            stepCount = contract.stepCount,
            webviewReady = contract.webviewReady
        )
    }

    /**
     * Clears the persistent build step queue and resets the live 3D scene if Vynara Pro is open.
     * Use before starting a brand new 3D model.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun clearScene(): VynaraStatusResponse = withContext(Dispatchers.IO) {
        val outcome = stepQueue.clearScene()
        VynaraStatusResponse(
            ok = outcome.ok,
            message = outcome.message,
            stepCount = outcome.stepCount,
            meshesTotal = outcome.meshesTotal,
            executedLive = outcome.executedLive
        )
    }

    /**
     * Validates and adds one procedural Three.js r170 build step.
     * Executes live if Vynara Pro is open (20s timeout); otherwise persists locally for replay.
     *
     * @param params The title and async JavaScript step body to run against THREE, root, state, and helpers.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun addBuildStep(params: BuildStepParams): VynaraStepResponse = withContext(Dispatchers.IO) {
        if (params.title.isBlank()) {
            throw AppFunctionInvalidArgumentException("Step title must not be blank.")
        }
        if (params.code.isBlank()) {
            throw AppFunctionInvalidArgumentException("Step code must not be blank.")
        }
        val outcome = stepQueue.runBuildStep(params.title, params.code)
        VynaraStepResponse(
            ok = outcome.ok,
            queued = outcome.queued,
            executedLive = outcome.executedLive,
            meshesAdded = outcome.meshesAdded,
            bounds = outcome.bounds,
            stateSummary = outcome.stateSummary,
            error = outcome.error,
            message = outcome.message
        )
    }

    /**
     * Marks the current procedural build complete, frames the 3D camera if open,
     * and returns summary statistics so the user can view and export .GLB in Vynara Pro.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun finishBuild(): VynaraStatusResponse = withContext(Dispatchers.IO) {
        val outcome = stepQueue.finishBuild()
        VynaraStatusResponse(
            ok = outcome.ok,
            message = outcome.message,
            stepCount = outcome.stepCount,
            meshesTotal = outcome.meshesTotal,
            executedLive = outcome.executedLive
        )
    }
}
