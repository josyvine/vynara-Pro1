package com.vineyard.vynaraPro.app

import android.util.Log
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * MCP StreamableHTTP JSON-RPC handler (spec up to 2025-11-25, no legacy SSE).
 * Maps the 11 Vynara Pro procedural, rigging, Video Studio, and TTS tools to BuildStepQueue.
 */
class McpHandler(
    private val stepQueue: BuildStepQueue,
    private val oauthStore: OAuthStore? = null
) {

    private val json = Json { ignoreUnknownKeys = true }

    /**
     * Processes a single JSON-RPC 2.0 POST /mcp request body.
     * Returns null for notifications (HTTP 202 Accepted) or a JSON-RPC response string.
     */
    suspend fun handleRequest(rawBody: String): String? {
        val reqObj = try {
            json.decodeFromString<JsonObject>(rawBody)
        } catch (e: Exception) {
            return errorResponse(JsonNull, -32700, "Parse error: ${e.message}")
        }

        val id: JsonElement = reqObj["id"] ?: JsonNull
        val method = reqObj["method"]?.jsonPrimitive?.content ?: ""
        val params = reqObj["params"]?.let { it as? JsonObject }

        // Notifications omit "id" and expect HTTP 202 with no JSON body.
        if (method.startsWith("notifications/") || !reqObj.containsKey("id")) {
            return null
        }

        return when (method) {
            "initialize" -> successResponse(id, buildJsonObject {
                put("protocolVersion", PROTOCOL_VERSION)
                put("capabilities", buildJsonObject {
                    put("tools", buildJsonObject {
                        put("listChanged", false)
                    })
                    put("prompts", buildJsonObject {
                        put("listChanged", false)
                    })
                })
                put("serverInfo", buildJsonObject {
                    put("name", "vynara-pro-mcp")
                    put("version", "1.0.0")
                })
            })

            "ping" -> successResponse(id, buildJsonObject {})

            "tools/list" -> {
                Log.d("VynaraMCP", "tools/list -> returning 26 tools (3D, snapshot, auto-rig, Video Studio, TTS, Asset Studio + Inject, Vault, Kaggle Hunyuan3D)")
                stepQueue.recordMcpActivity("tools/list sent (26 tools)")
                successResponse(id, buildJsonObject {
                    put("tools", toolDefinitionsJson())
                })
            }

            "tools/call" -> handleToolCall(id, params)

            "prompts/list" -> successResponse(id, buildJsonObject {
                put("prompts", promptDefinitionsJson())
            })

            "prompts/get" -> handlePromptGet(id, params)

            else -> errorResponse(id, -32601, "Method not found: $method")
        }
    }

    private suspend fun handleToolCall(id: JsonElement, params: JsonObject?): String {
        val name = params?.get("name")?.jsonPrimitive?.content?.trim().orEmpty()
        val args = params?.get("arguments")?.let { elem ->
            if (elem is JsonObject) elem else null
        }

        if (name.isBlank()) {
            return errorResponse(id, -32602, "Missing tool name in tools/call params.")
        }

        return try {
            val payload = when (name) {
                TOOL_GET_CONTRACT -> {
                    val c = stepQueue.getContract()
                    Log.d("VynaraMCP", "tools/call get_vynara_contract (mode=${stepQueue.getBuildQualityMode()})")
                    buildJsonObject {
                        put("ok", true)
                        put("buildQualityMode", stepQueue.getBuildQualityMode())
                        put("contract", c.systemInstruction)
                        put("stateSummary", c.stateSummary)
                        put("bounds", c.bounds)
                        put("stepCount", c.stepCount)
                        put("webviewReady", c.webviewReady)
                    }
                }

                TOOL_CLEAR_SCENE -> {
                    val s = stepQueue.clearScene()
                    buildJsonObject {
                        put("ok", s.ok)
                        put("message", s.message)
                        put("stepCount", s.stepCount)
                        put("executedLive", s.executedLive)
                    }
                }

                TOOL_RUN_STEP -> {
                    val title = args?.get("title")?.jsonPrimitive?.content.orEmpty()
                    val code = args?.get("code")?.jsonPrimitive?.content.orEmpty()
                    if (title.isBlank() || code.isBlank()) {
                        return errorResponse(
                            id,
                            -32602,
                            "run_build_step requires non-blank 'title' and 'code' string arguments."
                        )
                    }
                    val out = stepQueue.runBuildStep(title, code)
                    buildJsonObject {
                        put("ok", out.ok)
                        put("queued", out.queued)
                        put("executedLive", out.executedLive)
                        put("meshesAdded", out.meshesAdded)
                        put("bounds", out.bounds)
                        put("stateSummary", out.stateSummary)
                        put("error", out.error)
                        put("message", out.message)
                    }
                }

                TOOL_FINISH_BUILD -> {
                    val s = stepQueue.finishBuild()
                    buildJsonObject {
                        put("ok", s.ok)
                        put("message", s.message)
                        put("stepCount", s.stepCount)
                        put("meshesTotal", s.meshesTotal)
                        put("executedLive", s.executedLive)
                    }
                }

                TOOL_CAPTURE_SNAPSHOT -> {
                    Log.d("VynaraMCP", "tools/call capture_scene_snapshot requested")
                    stepQueue.recordMcpActivity("Snapshot requested by MCP client…")
                    val base64Img = stepQueue.captureCanvasSnapshot()
                    if (base64Img.isNullOrBlank()) {
                        Log.w("VynaraMCP", "tools/call capture_scene_snapshot failed (null/blank)")
                        return successResponse(id, buildJsonObject {
                            put("content", buildJsonArray {
                                add(buildJsonObject {
                                    put("type", "text")
                                    put("text", "Error: Failed to capture scene snapshot or WebView is detached.")
                                })
                            })
                            put("isError", true)
                        })
                    }
                    Log.d("VynaraMCP", "tools/call capture_scene_snapshot OK (${base64Img.length / 1024} KB)")
                    return successResponse(id, buildJsonObject {
                        put("content", buildJsonArray {
                            add(buildJsonObject {
                                put("type", "text")
                                put("text", "4-angle visual inspection snapshot (FRONT +Z, RIGHT +X, BACK -Z, HERO 3/4). Check grounding, seams, clipping, silhouettes, proportions, and materials before finishing.")
                            })
                            add(buildJsonObject {
                                put("type", "image")
                                put("data", base64Img)
                                put("mimeType", "image/jpeg")
                            })
                        })
                    })
                }

                TOOL_AUTO_RIG -> {
                    val mode = args?.get("mode")?.jsonPrimitive?.content ?: "local"
                    val rigType = args?.get("rigType")?.jsonPrimitive?.content ?: "auto"
                    val store = oauthStore
                    if (mode.equals("cloud", ignoreCase = true) && store == null) {
                        return errorResponse(id, -32000, "Cloud Auto-Rig unavailable: OAuthStore not attached.")
                    }
                    val out = if (store != null) {
                        stepQueue.autoRigScene(mode, rigType, store)
                    } else {
                        return errorResponse(id, -32000, "Auto-Rig store unavailable.")
                    }
                    buildJsonObject {
                        put("ok", out.ok)
                        put("mode", out.mode)
                        put("rigType", out.rigType)
                        put("bonesCount", out.bonesCount)
                        put("clipsCount", out.clipsCount)
                        put("message", out.message)
                        put("error", out.error)
                    }
                }

                TOOL_GET_VIDEO_CONTRACT -> {
                    val c = stepQueue.getVideoContract()
                    Log.d("VynaraMCP", "tools/call get_video_contract (mode=${stepQueue.getBuildQualityMode()})")
                    buildJsonObject {
                        put("ok", true)
                        put("buildQualityMode", stepQueue.getBuildQualityMode())
                        put("contract", c.systemInstruction)
                        put("stateSummary", c.stateSummary)
                        put("stepCount", c.stepCount)
                        put("webviewReady", c.webviewReady)
                    }
                }

                TOOL_CLEAR_VIDEO -> {
                    val s = stepQueue.clearVideoScene()
                    buildJsonObject {
                        put("ok", s.ok)
                        put("message", s.message)
                        put("executedLive", s.executedLive)
                    }
                }

                TOOL_RUN_VIDEO_STEP -> {
                    val title = args?.get("title")?.jsonPrimitive?.content.orEmpty()
                    val code = args?.get("code")?.jsonPrimitive?.content.orEmpty()
                    if (title.isBlank() || code.isBlank()) {
                        return errorResponse(id, -32602, "run_video_step requires non-blank 'title' and 'code'.")
                    }
                    val out = stepQueue.runVideoStep(title, code)
                    buildJsonObject {
                        put("ok", out.ok)
                        put("executedLive", out.executedLive)
                        put("meshesAdded", out.meshesAdded)
                        put("stateSummary", out.stateSummary)
                        put("error", out.error)
                        put("message", out.message)
                    }
                }

                TOOL_FINISH_VIDEO -> {
                    val s = stepQueue.finishVideoBuild()
                    buildJsonObject {
                        put("ok", s.ok)
                        put("message", s.message)
                        put("stepCount", s.stepCount)
                        put("meshesTotal", s.meshesTotal)
                        put("executedLive", s.executedLive)
                    }
                }

                TOOL_ADD_VIDEO_TTS -> {
                    val cuesEl = args?.get("cues")
                    val cuesArr = cuesEl as? JsonArray
                    if (cuesArr == null || cuesArr.isEmpty()) {
                        return errorResponse(id, -32602, "add_video_tts requires a non-empty 'cues' array.")
                    }
                    Log.d("VynaraMCP", "tools/call add_video_tts (${cuesArr.size} cue(s))")
                    val s = stepQueue.addVideoTts(cuesArr)
                    buildJsonObject {
                        put("ok", s.ok)
                        put("tracks", s.stepCount)
                        put("message", s.message)
                        put("executedLive", s.executedLive)
                    }
                }

                TOOL_ASSET_GET_CONTRACT -> stepQueue.invokeAssetStudioAction("assetStudioGetContract", buildJsonObject {}, 10_000L)

                TOOL_ASSET_INIT -> stepQueue.invokeAssetStudioAction(
                    "assetStudioInit",
                    buildJsonObject {
                        put("prompt", args?.get("prompt")?.jsonPrimitive?.content.orEmpty())
                        put("clearExisting", args?.get("clearExisting")?.jsonPrimitive?.content?.toBooleanStrictOrNull() ?: true)
                    },
                    10_000L
                )

                TOOL_ASSET_SAVE -> stepQueue.invokeAssetStudioAction(
                    "assetStudioSaveAsset",
                    args ?: buildJsonObject {},
                    10_000L
                )

                TOOL_ASSET_LIST -> stepQueue.invokeAssetStudioAction("assetStudioList", buildJsonObject {}, 10_000L)

                TOOL_ASSET_LOAD -> stepQueue.invokeAssetStudioAction(
                    "assetStudioLoadAsset",
                    buildJsonObject {
                        put("assetId", args?.get("assetId")?.jsonPrimitive?.content ?: args?.get("name")?.jsonPrimitive?.content.orEmpty())
                    },
                    30_000L
                )

                TOOL_ASSET_BUILD_STEP -> {
                    val assetId = args?.get("assetId")?.jsonPrimitive?.content.orEmpty()
                    val title = args?.get("title")?.jsonPrimitive?.content.orEmpty()
                    val code = args?.get("code")?.jsonPrimitive?.content.orEmpty()
                    if (assetId.isBlank() || code.isBlank()) {
                        return errorResponse(id, -32602, "asset_studio_build_step requires 'assetId' and 'code'.")
                    }
                    stepQueue.invokeAssetStudioAction(
                        "assetStudioBuildStep",
                        buildJsonObject {
                            put("assetId", assetId)
                            put("title", title)
                            put("code", code)
                            put("resetAsset", args?.get("resetAsset")?.jsonPrimitive?.content?.toBooleanStrictOrNull() ?: false)
                        },
                        30_000L
                    )
                }

                TOOL_ASSET_FINISH -> stepQueue.invokeAssetStudioAction(
                    "assetStudioFinishAsset",
                    buildJsonObject {
                        put("assetId", args?.get("assetId")?.jsonPrimitive?.content ?: args?.get("name")?.jsonPrimitive?.content.orEmpty())
                    },
                    15_000L
                )

                TOOL_ASSET_ASSEMBLE -> stepQueue.invokeAssetStudioAction("assetStudioAssembleVideo", buildJsonObject {}, 45_000L)

                TOOL_ASSET_INJECT -> stepQueue.invokeAssetStudioAction(
                    "assetStudioInjectToVideo",
                    args ?: buildJsonObject {},
                    45_000L
                )

                TOOL_VAULT_LIST -> stepQueue.invokeAssetStudioAction("vaultListSaved", buildJsonObject {}, 15_000L)

                TOOL_VAULT_GET -> stepQueue.invokeAssetStudioAction(
                    "vaultGetById",
                    buildJsonObject {
                        put("id", args?.get("id")?.jsonPrimitive?.content ?: args?.get("assetId")?.jsonPrimitive?.content.orEmpty())
                    },
                    15_000L
                )

                TOOL_VAULT_RESTORE -> stepQueue.invokeAssetStudioAction(
                    "vaultRestoreToViewport",
                    buildJsonObject {
                        put("id", args?.get("id")?.jsonPrimitive?.content ?: args?.get("assetId")?.jsonPrimitive?.content.orEmpty())
                    },
                    45_000L
                )

                TOOL_HUNYUAN_STATUS -> {
                    val url = oauthStore?.getHunyuanServerUrl().orEmpty()
                    val token = oauthStore?.getHunyuanServerToken().orEmpty()
                    val res = KaggleHunyuanClient.testHealth(url, token)
                    buildJsonObject {
                        put("ok", res.ok)
                        put("configured", url.isNotBlank())
                        put("engine", res.engine)
                        put("tunnel", res.tunnel)
                        put("gpuCount", res.gpuCount)
                        put("shapeDevice", res.shapeDevice)
                        put("paintDevice", res.paintDevice)
                        put("message", res.message)
                    }
                }

                TOOL_HUNYUAN_GENERATE -> {
                    val url = oauthStore?.getHunyuanServerUrl().orEmpty()
                    val token = oauthStore?.getHunyuanServerToken().orEmpty()
                    val prompt = args?.get("prompt")?.jsonPrimitive?.content.orEmpty()
                    val name = args?.get("name")?.jsonPrimitive?.content ?: prompt.take(40).ifBlank { "Hunyuan Asset" }
                    val role = args?.get("role")?.jsonPrimitive?.content ?: "hero"
                    val imgB64 = args?.get("imageBase64")?.jsonPrimitive?.content.orEmpty()
                    val genTex = args?.get("generateTexture")?.jsonPrimitive?.content?.toBooleanStrictOrNull() ?: true
                    val job = KaggleHunyuanClient.generateAndWait(url, token, prompt, imgB64, genTex, maxWaitMs = 95_000L)
                    if (job.ok && job.status == "done" && job.glbBase64.isNotBlank()) {
                        stepQueue.invokeAssetStudioAction(
                            "hunyuanImportGlb",
                            buildJsonObject {
                                put("name", name)
                                put("role", role)
                                put("prompt", prompt)
                                put("glbBase64", job.glbBase64)
                                put("textured", job.textured)
                            },
                            45_000L
                        )
                    } else {
                        buildJsonObject {
                            put("ok", job.ok)
                            put("jobId", job.jobId)
                            put("status", job.status)
                            put("progress", job.progress)
                            put("error", job.error)
                        }
                    }
                }

                TOOL_HUNYUAN_POLL -> {
                    val url = oauthStore?.getHunyuanServerUrl().orEmpty()
                    val token = oauthStore?.getHunyuanServerToken().orEmpty()
                    val jobId = args?.get("jobId")?.jsonPrimitive?.content.orEmpty()
                    val name = args?.get("name")?.jsonPrimitive?.content ?: "Hunyuan $jobId"
                    val role = args?.get("role")?.jsonPrimitive?.content ?: "hero"
                    val job = KaggleHunyuanClient.pollStatus(url, token, jobId)
                    if (job.ok && job.status == "done" && job.glbBase64.isNotBlank()) {
                        stepQueue.invokeAssetStudioAction(
                            "hunyuanImportGlb",
                            buildJsonObject {
                                put("name", name)
                                put("role", role)
                                put("prompt", name)
                                put("glbBase64", job.glbBase64)
                                put("textured", job.textured)
                            },
                            45_000L
                        )
                    } else {
                        buildJsonObject {
                            put("ok", job.ok)
                            put("jobId", job.jobId)
                            put("status", job.status)
                            put("progress", job.progress)
                            put("error", job.error)
                        }
                    }
                }

                else -> return errorResponse(id, -32602, "Unknown tool: $name")
            }

            val isToolError = payload["ok"] == JsonPrimitive(false)
            successResponse(id, buildJsonObject {
                put("content", buildJsonArray {
                    add(buildJsonObject {
                        put("type", "text")
                        put("text", payload.toString())
                    })
                })
                put("structuredContent", payload)
                put("isError", isToolError)
            })
        } catch (e: Exception) {
            errorResponse(id, -32000, "Tool execution error in '$name': ${e.message ?: "unexpected error"}")
        }
    }

    private fun toolDefinitionsJson() = buildJsonArray {
        add(buildJsonObject {
            put("name", TOOL_GET_CONTRACT)
            put("description", "Returns the Vynara Pro Three.js r170 procedural step contract, active scene bounds, step count, and state inventory.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {})
            })
            put("annotations", buildJsonObject {
                put("readOnlyHint", true)
                put("destructiveHint", false)
            })
        })
        add(buildJsonObject {
            put("name", TOOL_CLEAR_SCENE)
            put("description", "Clears the active 3D scene and persistent step queue to begin building a fresh model.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {})
            })
            put("annotations", buildJsonObject {
                put("readOnlyHint", false)
                put("destructiveHint", true)
            })
        })
        add(buildJsonObject {
            put("name", TOOL_RUN_STEP)
            put("description", "Executes or queues one isolated procedural Three.js r170 step using globals THREE, root, state, and helpers.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("title", buildJsonObject {
                        put("type", "string")
                        put("description", "Short descriptive name for this 3D part.")
                    })
                    put("code", buildJsonObject {
                        put("type", "string")
                        put("description", "Valid async JavaScript body using THREE, root, state, and helpers.")
                    })
                })
                put("required", buildJsonArray {
                    add(JsonPrimitive("title"))
                    add(JsonPrimitive("code"))
                })
            })
            put("annotations", buildJsonObject {
                put("readOnlyHint", false)
                put("destructiveHint", false)
            })
        })
        add(buildJsonObject {
            put("name", TOOL_FINISH_BUILD)
            put("description", "Marks the current procedural build complete, frames the camera if open, and returns scene statistics.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {})
            })
            put("annotations", buildJsonObject {
                put("readOnlyHint", true)
                put("destructiveHint", false)
            })
        })
        add(buildJsonObject {
            put("name", TOOL_CAPTURE_SNAPSHOT)
            put("description", "Captures a labeled 2x2 multi-angle JPEG snapshot (FRONT, RIGHT, BACK, HERO 3/4) of the live 3D scene in Vynara Pro so you can inspect grounding, alignment, silhouettes, and materials before finishing.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {})
            })
            put("annotations", buildJsonObject {
                put("readOnlyHint", true)
                put("destructiveHint", false)
            })
        })
        add(buildJsonObject {
            put("name", TOOL_AUTO_RIG)
            put("description", "Automatically rigs the current 3D model with zero manual pin placement using either on-device Level 2 skinning ('local') or the configured Level 3 Google Colab Blender server ('cloud').")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("mode", buildJsonObject {
                        put("type", "string")
                        put("description", "'local' (default, offline on-device) or 'cloud' (Level 3 Colab/Blender server).")
                    })
                    put("rigType", buildJsonObject {
                        put("type", "string")
                        put("description", "'auto' (default), 'humanoid', or 'quadruped'.")
                    })
                })
            })
            put("annotations", buildJsonObject {
                put("readOnlyHint", false)
                put("destructiveHint", false)
            })
        })
        add(buildJsonObject {
            put("name", TOOL_GET_VIDEO_CONTRACT)
            put("description", "Returns the Vynara Pro Video Studio (Cinema) contract supporting ShaderMaterial, Reflector planar reflections, UnrealBloomPass, volumetric fog, particles, and onFrame animation.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {})
            })
            put("annotations", buildJsonObject {
                put("readOnlyHint", true)
                put("destructiveHint", false)
            })
        })
        add(buildJsonObject {
            put("name", TOOL_CLEAR_VIDEO)
            put("description", "Clears the Video Studio Cinema scene and switches Vynara Pro to the Video tab.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {})
            })
            put("annotations", buildJsonObject {
                put("readOnlyHint", false)
                put("destructiveHint", true)
            })
        })
        add(buildJsonObject {
            put("name", TOOL_RUN_VIDEO_STEP)
            put("description", "Executes one procedural Cinema Three.js r170 step live inside Vynara Pro Video Studio (supports ShaderMaterial, Reflector, bloom, fog, animated camera/onFrame).")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("title", buildJsonObject {
                        put("type", "string")
                        put("description", "Short name for this video scene layer/step.")
                    })
                    put("code", buildJsonObject {
                        put("type", "string")
                        put("description", "Valid async JS code using THREE, scene, root, camera, renderer, state, and Cinema helpers.")
                    })
                })
                put("required", buildJsonArray {
                    add(JsonPrimitive("title"))
                    add(JsonPrimitive("code"))
                })
            })
            put("annotations", buildJsonObject {
                put("readOnlyHint", false)
                put("destructiveHint", false)
            })
        })
        add(buildJsonObject {
            put("name", TOOL_FINISH_VIDEO)
            put("description", "Finalizes the Video Studio build and starts real-time cinematic playback ready for recording.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {})
            })
            put("annotations", buildJsonObject {
                put("readOnlyHint", true)
                put("destructiveHint", false)
            })
        })
        add(buildJsonObject {
            put("name", TOOL_ADD_VIDEO_TTS)
            put("description", "Synthesizes and mixes 1, 2, 3+ character Gemini Dedicated TTS voice tracks (sequential or simultaneous/overlapping) into Vynara Pro Video Studio and muxes them into recorded videos. Call ONLY when the user explicitly requests narration, dialogue, tutorial voiceover, or TTS.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("cues", buildJsonObject {
                        put("type", "array")
                        put("description", "Ordered/timed voice cues: [{ speaker, voice, style, text, startSec, overlap, volume }].")
                        put("items", buildJsonObject {
                            put("type", "object")
                            put("properties", buildJsonObject {
                                put("speaker", buildJsonObject { put("type", "string") })
                                put("voice", buildJsonObject { put("type", "string") })
                                put("style", buildJsonObject { put("type", "string") })
                                put("text", buildJsonObject { put("type", "string") })
                                put("startSec", buildJsonObject { put("type", "number") })
                                put("overlap", buildJsonObject { put("type", "boolean") })
                                put("volume", buildJsonObject { put("type", "number") })
                            })
                            put("required", buildJsonArray { add(JsonPrimitive("text")) })
                        })
                    })
                })
                put("required", buildJsonArray { add(JsonPrimitive("cues")) })
            })
            put("annotations", buildJsonObject {
                put("readOnlyHint", false)
                put("destructiveHint", false)
            })
        })
        add(buildJsonObject {
            put("name", TOOL_ASSET_GET_CONTRACT)
            put("description", "Separate opt-in Asset-First & Hybrid Video Studio workflow contract. Use for /assets-video (sculpt all objects first), /hybrid-video (build base environment video directly in Video tab first, then sculpt & inject hero objects from Asset Studio), or /add-asset (add sculpted object to an existing live video). Also documents cross-account Vault lookup IDs (VID-/AST-/BLD-).")
            put("inputSchema", buildJsonObject { put("type", "object"); put("properties", buildJsonObject {}) })
            put("annotations", buildJsonObject { put("readOnlyHint", true); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_ASSET_INIT)
            put("description", "Creates or resets the separate Asset-First Video Studio project manifest.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("prompt", buildJsonObject { put("type", "string"); put("description", "Overall video story prompt.") })
                    put("clearExisting", buildJsonObject { put("type", "boolean"); put("description", "Clear previously saved assets (default true).") })
                })
            })
            put("annotations", buildJsonObject { put("readOnlyHint", false); put("destructiveHint", true) })
        })
        add(buildJsonObject {
            put("name", TOOL_ASSET_SAVE)
            put("description", "Adds or updates a single named object entry in the separate Asset Library (returns assetId and stateKey).")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("id", buildJsonObject { put("type", "string") })
                    put("name", buildJsonObject { put("type", "string"); put("description", "Short object name (e.g. Red Sports Car).") })
                    put("role", buildJsonObject { put("type", "string"); put("description", "hero, vehicle, character, architecture, environment, foliage, or prop.") })
                    put("prompt", buildJsonObject { put("type", "string"); put("description", "Detailed standalone sculpting brief.") })
                    put("status", buildJsonObject { put("type", "string") })
                })
                put("required", buildJsonArray { add(JsonPrimitive("name")) })
            })
            put("annotations", buildJsonObject { put("readOnlyHint", false); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_ASSET_LIST)
            put("description", "Lists all saved assets in the Asset-First Video Studio library with status, step count, mesh count, and bounds.")
            put("inputSchema", buildJsonObject { put("type", "object"); put("properties", buildJsonObject {}) })
            put("annotations", buildJsonObject { put("readOnlyHint", true); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_ASSET_LOAD)
            put("description", "Loads one saved asset individually into the 3D Builder viewport so you can inspect it with capture_scene_snapshot or refine it.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("assetId", buildJsonObject { put("type", "string"); put("description", "Asset id, stateKey, or name.") })
                })
                put("required", buildJsonArray { add(JsonPrimitive("assetId")) })
            })
            put("annotations", buildJsonObject { put("readOnlyHint", false); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_ASSET_BUILD_STEP)
            put("description", "Sculpts one isolated Three.js r170 step for a specific saved asset in the 3D Builder viewport and persists it to the Asset Library.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("assetId", buildJsonObject { put("type", "string") })
                    put("title", buildJsonObject { put("type", "string") })
                    put("code", buildJsonObject { put("type", "string") })
                    put("resetAsset", buildJsonObject { put("type", "boolean"); put("description", "Set true only on the first step of a fresh build/rebuild of this asset.") })
                })
                put("required", buildJsonArray { add(JsonPrimitive("assetId")); add(JsonPrimitive("title")); add(JsonPrimitive("code")) })
            })
            put("annotations", buildJsonObject { put("readOnlyHint", false); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_ASSET_FINISH)
            put("description", "Finalizes one sculpted asset, captures its thumbnail, marks it ready, and reports remaining assets (or signals ALL ASSETS READY).")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("assetId", buildJsonObject { put("type", "string") })
                })
                put("required", buildJsonArray { add(JsonPrimitive("assetId")) })
            })
            put("annotations", buildJsonObject { put("readOnlyHint", false); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_ASSET_ASSEMBLE)
            put("description", "Switches to Video Studio, clears only the Video scene (keeping saved assets safe), and mounts every ready asset as an isolated THREE.Group on state.assets.<stateKey> ready for run_video_step choreography.")
            put("inputSchema", buildJsonObject { put("type", "object"); put("properties", buildJsonObject {}) })
            put("annotations", buildJsonObject { put("readOnlyHint", false); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_ASSET_INJECT)
            put("description", "Non-destructively injects one or more saved ready assets from Asset Studio into the EXISTING live Video Studio scene WITHOUT clearing it (e.g., after building a sea video, sculpt a ship in Asset Studio and inject it into the existing ocean). Mounts each asset on state.assets.<stateKey> so run_video_step can place/animate it using helpers.addOnFrame(...) while preserving existing waves/lighting/camera.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("assetIds", buildJsonObject {
                        put("type", "array")
                        put("description", "Optional list of asset IDs, stateKeys, or names to inject. Omit to inject all ready assets not yet mounted.")
                        put("items", buildJsonObject { put("type", "string") })
                    })
                    put("includeAlreadyMounted", buildJsonObject {
                        put("type", "boolean")
                        put("description", "If true, re-mounts already mounted assets (default false).")
                    })
                })
            })
            put("annotations", buildJsonObject { put("readOnlyHint", false); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_VAULT_LIST)
            put("description", "Lists all locally saved Videos (VID-XXXXXX), 3D Builder Models (BLD-XXXXXX), and Sculpted Assets (AST-XXXXXX) stored on this device so ANY Gmail account or new Gemini Task can resume and re-edit previous work after free-tier cooldowns.")
            put("inputSchema", buildJsonObject { put("type", "object"); put("properties", buildJsonObject {}) })
            put("annotations", buildJsonObject { put("readOnlyHint", true); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_VAULT_GET)
            put("description", "Looks up a saved Video (VID-XXXXXX), Sculpted Asset (AST-XXXXXX), or 3D Model (BLD-XXXXXX) by ID and returns its full saved procedural step logic, mounted asset refs, TTS cue metadata, prompt, and recent logs — accessible from ANY Gmail account connected to this device.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("id", buildJsonObject {
                        put("type", "string")
                        put("description", "Lookup ID (e.g. VID-ABC123, AST-XYZ789, or BLD-QRS456), or asset name/stateKey.")
                    })
                })
                put("required", buildJsonArray { add(JsonPrimitive("id")) })
            })
            put("annotations", buildJsonObject { put("readOnlyHint", true); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_VAULT_RESTORE)
            put("description", "Restores a saved Video (VID-XXXXXX), 3D Builder Model (BLD-XXXXXX), or Sculpted Asset (AST-XXXXXX) directly back into the live viewport so you can immediately continue re-editing or injecting additional objects.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("id", buildJsonObject {
                        put("type", "string")
                        put("description", "Lookup ID (VID-XXXXXX, AST-XXXXXX, or BLD-XXXXXX).")
                    })
                })
                put("required", buildJsonArray { add(JsonPrimitive("id")) })
            })
            put("annotations", buildJsonObject { put("readOnlyHint", false); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_HUNYUAN_STATUS)
            put("description", "Checks whether the user's own Kaggle Hunyuan3D 2.1 GPU server (configured in Settings) is online and reports GPU count and tunnel status.")
            put("inputSchema", buildJsonObject { put("type", "object"); put("properties", buildJsonObject {}) })
            put("annotations", buildJsonObject { put("readOnlyHint", true); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_HUNYUAN_GENERATE)
            put("description", "Sends a reference image (imageBase64) and/or brief to the user's own Kaggle Hunyuan3D 2.1 GPU T4 x2 server, waits/polls asynchronously, downloads the textured PBR .glb, and imports it directly into Asset Studio with an AST-XXXXXX Lookup ID so it can be placed and animated on the phone.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("name", buildJsonObject { put("type", "string"); put("description", "Short name for the asset in Asset Studio.") })
                    put("role", buildJsonObject { put("type", "string"); put("description", "hero, vehicle, character, prop, etc.") })
                    put("prompt", buildJsonObject { put("type", "string"); put("description", "Brief describing the object.") })
                    put("imageBase64", buildJsonObject { put("type", "string"); put("description", "Base64 reference image (PNG/JPEG) recommended for Hunyuan3D 2.1 shape + PBR paint.") })
                    put("generateTexture", buildJsonObject { put("type", "boolean"); put("description", "True for PBR textures (default), false for fast shape-only draft.") })
                })
                put("required", buildJsonArray { add(JsonPrimitive("name")) })
            })
            put("annotations", buildJsonObject { put("readOnlyHint", false); put("destructiveHint", false) })
        })
        add(buildJsonObject {
            put("name", TOOL_HUNYUAN_POLL)
            put("description", "Polls an in-progress Kaggle Hunyuan3D 2.1 jobId and automatically downloads & imports the finished .glb into Asset Studio with an AST-XXXXXX Lookup ID.")
            put("inputSchema", buildJsonObject {
                put("type", "object")
                put("properties", buildJsonObject {
                    put("jobId", buildJsonObject { put("type", "string") })
                    put("name", buildJsonObject { put("type", "string") })
                    put("role", buildJsonObject { put("type", "string") })
                })
                put("required", buildJsonArray { add(JsonPrimitive("jobId")) })
            })
            put("annotations", buildJsonObject { put("readOnlyHint", false); put("destructiveHint", false) })
        })
    }

    private fun promptDefinitionsJson() = buildJsonArray {
        add(buildJsonObject {
            put("name", "assets-video")
            put("description", "Asset-First Video: sculpt every object one by one in 3D Builder, then assemble a fresh video.")
            put("arguments", buildJsonArray {
                add(buildJsonObject { put("name", "scene"); put("description", "Video story description"); put("required", true) })
            })
        })
        add(buildJsonObject {
            put("name", "hybrid-video")
            put("description", "Hybrid Video-First + Assets: build base environment video directly in Video tab first, then sculpt & inject hero objects from Asset Studio.")
            put("arguments", buildJsonArray {
                add(buildJsonObject { put("name", "scene"); put("description", "Base scene and hero objects to add"); put("required", true) })
            })
        })
        add(buildJsonObject {
            put("name", "add-asset")
            put("description", "Non-destructively sculpt new object(s) in Asset Studio and inject into the existing running video.")
            put("arguments", buildJsonArray {
                add(buildJsonObject { put("name", "object"); put("description", "Object(s) to add to the current video"); put("required", true) })
            })
        })
        add(buildJsonObject {
            put("name", "hunyuan-asset")
            put("description", "Generate a PBR textured .glb hero asset on your own Kaggle Hunyuan3D 2.1 GPU server and import it into Asset Studio.")
            put("arguments", buildJsonArray {
                add(buildJsonObject { put("name", "name"); put("description", "Asset name"); put("required", true) })
            })
        })
    }

    private fun handlePromptGet(id: JsonElement, params: JsonObject?): String {
        val pName = params?.get("name")?.jsonPrimitive?.content.orEmpty()
        val pArgs = params?.get("arguments")?.let { it as? JsonObject }
        val text = when (pName) {
            "assets-video" -> "Call get_asset_studio_contract first. Run the /assets-video workflow for: ${pArgs?.get("scene")?.jsonPrimitive?.content.orEmpty()}. Sculpt each object individually in Asset Studio, then assemble into Video Studio."
            "hybrid-video" -> "Call get_asset_studio_contract first. Run the /hybrid-video workflow for: ${pArgs?.get("scene")?.jsonPrimitive?.content.orEmpty()}. First build the base environment directly in Video Studio (no Builder step), then sculpt ONLY hero objects in Asset Studio and inject them with asset_studio_inject_to_video + helpers.addOnFrame."
            "add-asset" -> "DO NOT clear the existing video! Call get_asset_studio_contract, sculpt ONLY ${pArgs?.get("object")?.jsonPrimitive?.content.orEmpty()} in Asset Studio, then inject via asset_studio_inject_to_video and animate with helpers.addOnFrame."
            "hunyuan-asset" -> "Check hunyuan_status, then call hunyuan_generate_asset for \"${pArgs?.get("name")?.jsonPrimitive?.content.orEmpty()}\" using the user's own Kaggle Hunyuan3D 2.1 GPU server. Once imported with an AST-XXXXXX ID, animate it inside Vynara Pro."
            else -> return errorResponse(id, -32602, "Unknown prompt: $pName")
        }
        return successResponse(id, buildJsonObject {
            put("description", pName)
            put("messages", buildJsonArray {
                add(buildJsonObject {
                    put("role", "user")
                    put("content", buildJsonObject {
                        put("type", "text")
                        put("text", text)
                    })
                })
            })
        })
    }

    private fun successResponse(id: JsonElement, result: JsonObject): String {
        return buildJsonObject {
            put("jsonrpc", "2.0")
            put("id", id)
            put("result", result)
        }.toString()
    }

    private fun errorResponse(id: JsonElement, code: Int, message: String): String {
        return buildJsonObject {
            put("jsonrpc", "2.0")
            put("id", id)
            put("error", buildJsonObject {
                put("code", code)
                put("message", message)
            })
        }.toString()
    }

    companion object {
        const val PROTOCOL_VERSION = "2025-11-25"
        const val TOOL_GET_CONTRACT = "get_vynara_contract"
        const val TOOL_CLEAR_SCENE = "clear_scene"
        const val TOOL_RUN_STEP = "run_build_step"
        const val TOOL_FINISH_BUILD = "finish_build"
        const val TOOL_CAPTURE_SNAPSHOT = "capture_scene_snapshot"
        const val TOOL_AUTO_RIG = "auto_rig_scene"
        const val TOOL_GET_VIDEO_CONTRACT = "get_video_contract"
        const val TOOL_CLEAR_VIDEO = "clear_video_scene"
        const val TOOL_RUN_VIDEO_STEP = "run_video_step"
        const val TOOL_FINISH_VIDEO = "finish_video_build"
        const val TOOL_ADD_VIDEO_TTS = "add_video_tts"
        const val TOOL_ASSET_GET_CONTRACT = "get_asset_studio_contract"
        const val TOOL_ASSET_INIT = "asset_studio_init"
        const val TOOL_ASSET_SAVE = "asset_studio_save_asset"
        const val TOOL_ASSET_LIST = "asset_studio_list"
        const val TOOL_ASSET_LOAD = "asset_studio_load_asset"
        const val TOOL_ASSET_BUILD_STEP = "asset_studio_build_step"
        const val TOOL_ASSET_FINISH = "asset_studio_finish_asset"
        const val TOOL_ASSET_ASSEMBLE = "asset_studio_assemble_video"
        const val TOOL_ASSET_INJECT = "asset_studio_inject_to_video"
        const val TOOL_VAULT_LIST = "vault_list_saved"
        const val TOOL_VAULT_GET = "vault_get_by_id"
        const val TOOL_VAULT_RESTORE = "vault_restore_to_viewport"
        const val TOOL_HUNYUAN_STATUS = "hunyuan_status"
        const val TOOL_HUNYUAN_GENERATE = "hunyuan_generate_asset"
        const val TOOL_HUNYUAN_POLL = "hunyuan_poll_job"
    }
}
