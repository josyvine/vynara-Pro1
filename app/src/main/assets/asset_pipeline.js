/**
 * Vynara Pro — Asset-First Video Studio (Strictly Separate & Additive Module)
 *
 * Opt-in workflow that never alters existing Builder, Video Studio, Replay, or MCP logic:
 * 1. Trigger via the separate "Assets" button (Builder side rail / Video bar) OR prefixing
 *    a prompt with /assets-video, /asset-video, /assets, /storyboard, or /forge.
 * 2. Plans every required object/asset individually for a multi-object video story.
 * 3. Sculpts each asset one by one inside the 3D Builder viewport with full single-object
 *    focus & precision, saving its procedural steps + thumbnail + stats into IndexedDB.
 * 4. Lets the user tap any asset to inspect it 360° in the Builder viewport and refine or
 *    rebuild that specific asset without affecting any other saved asset.
 * 5. Once ready, mounts every saved asset inside its own isolated THREE.Group in Video Studio
 *    (state.assets[stateKey]) and choreographs camera, lighting, fog, bloom, motion & TTS.
 */

import { generateLookupId } from './vault.js';

const DB_NAME = 'vynara_asset_studio_v1';
const DB_VERSION = 2;
const STORE_NAME = 'projects';
const GLB_STORE_NAME = 'glb_blobs';
const ACTIVE_KEY = 'active_project';
const SLASH_RE = /^\s*\/(assets?-video|assets?|storyboard|forge)\b[:\s-]*/i;
const ADD_ASSET_SLASH_RE = /^\s*\/(add-assets?|inject-assets?|append-assets?)\b[:\s-]*/i;
const HYBRID_SLASH_RE = /^\s*\/(hybrid-video|video-assets?|scene-plus-assets?|assets?-video-plus)\b[:\s-]*/i;
const HUNYUAN_SLASH_RE = /^\s*\/(hunyuan3?d?|kaggle-3d)\b[:\s-]*/i;

const ASSET_STUDIO_CONTRACT = `You are Vynara Pro Asset-First & Hybrid Video Studio — a separate opt-in pipeline for complex multi-object 3D videos (e.g. car racing, sea + ships, city stories, character scenes).

WHY THIS EXISTS:
Direct single-pass Video Studio builds rush multiple objects at once. Asset Studio sculpts hero objects individually in the 3D Builder first with full single-object craftsmanship, saves every asset with a Lookup ID (AST-XXXXXX), lets the user inspect/refine any individual asset, and mounts/injects them into Video Studio.

ACTIVATION KEYWORDS (pick the exact matching mode):
- /assets-video (or /asset-video, /assets, /storyboard, /forge): ASSET-FIRST mode — sculpt ALL objects one by one in 3D Builder first, then assemble a fresh video.
- /hybrid-video (or /video-assets, /video-asset, /scene-plus-assets, /assets-video-plus): HYBRID VIDEO-FIRST + ASSETS mode — FIRST build the base environment/atmosphere video directly in the Video tab as a normal video (e.g. sea, waves, sky, sunset, lighting, camera) using clear_video_scene -> run_video_step -> finish_video_build (DO NOT build the sea/sky in 3D Builder!). THEN sculpt ONLY hero/additional objects (e.g. ships, vehicles, characters) one by one in Asset Studio and inject them into that running base video using asset_studio_inject_to_video + helpers.addOnFrame(...). Regular environment tweaks/effects/camera moves can still use normal run_video_step edits!
- /add-asset (or /add-assets, /inject-asset, /append-asset): ADD-TO-EXISTING mode — DO NOT clear the existing video! Sculpt ONLY the requested new object(s) in Asset Studio and inject them onto the running video via asset_studio_inject_to_video + helpers.addOnFrame(...).

CROSS-ACCOUNT PERSISTENT VAULT & LOOKUP IDs (for resuming after free-tier limits or switching Gmail accounts):
Every generated Video (VID-XXXXXX), Sculpted Asset (AST-XXXXXX), and 3D Model (BLD-XXXXXX) is saved locally inside the app with its full procedural step logic, mounted asset refs, TTS metadata, and logs.
- Call vault_list_saved({}) to list all saved Videos, Assets, and 3D Models with their Lookup IDs.
- Call vault_get_by_id({ id }) with a VID-XXXXXX, AST-XXXXXX, or BLD-XXXXXX ID to read its exact saved step code, logs, and prompt (even on a brand-new Task or different Gmail account connected to this device!).
- Call vault_restore_to_viewport({ id }) to reload a saved Video, Asset, or 3D Model back into the live viewport for re-editing.

MANDATORY MCP WORKFLOW (Asset Studio + Vault additive tools):
1. Call get_asset_studio_contract first to see the current project prompt and saved assets list (with AST-XXXXXX codeIds).
2. /assets-video (fresh all-assets video): call asset_studio_init({ prompt, clearExisting: true }).
   /hybrid-video (base video first, then sculpted objects): FIRST call clear_video_scene -> run_video_step (build sea/sky/atmosphere/lighting/camera) -> finish_video_build. Do NOT call asset_studio_init({ clearExisting: true }) after adding assets you want to keep.
   /add-asset (adding to an EXISTING video): DO NOT call clear_video_scene or asset_studio_init! Simply call asset_studio_save_asset({ name, role, prompt }) to add the new object(s).
3. For each hero/additional object to sculpt, call asset_studio_save_asset({ name, role, prompt }).
4. For EACH asset ONE AT A TIME (never rush multiple assets in one step!):
   - Sculpt it cleanly in the 3D Builder using multiple asset_studio_build_step({ assetId, title, code, resetAsset }) calls (use resetAsset:true ONLY on the first step of a fresh build/rebuild of that asset).
   - Ground the asset cleanly at local y = 0, centered on X/Z, front facing +Z, hero scale ~2–6 units (environments ~10–24 units).
   - Store shared dimensions/materials/groups on state.* (each asset has its own isolated state during assembly).
   - Optionally call capture_scene_snapshot to inspect the individual asset from 4 angles and apply targeted asset_studio_build_step fixes.
   - Call asset_studio_finish_asset({ assetId }) to save its thumbnail, stats, and mark it 'ready'.
5. When ALL requested assets are 'ready', pause/notify the user (or proceed if they asked for full end-to-end creation) so they can inspect/refine any asset via asset_studio_load_asset({ assetId }).
6a. For /assets-video (FRESH assembled video): call asset_studio_assemble_video({}) to switch to Video Studio, clear only the Video scene (keeping all saved assets safe!), and mount every ready asset into state.assets[stateKey].
6b. For /hybrid-video or /add-asset (EXISTING base video): call asset_studio_inject_to_video({ assetIds }) — this keeps the existing sea/sky/lighting/camera/onFrame 100% intact and mounts ONLY the new asset(s) on state.assets[stateKey]!
7. Call run_video_step to position/scale/animate the mounted state.assets.* groups:
   - On a fresh assembled video, build sky/lighting/environment/camera and use helpers.setOnFrame(fn).
   - On a hybrid or injected existing video, DO NOT clear/replace existing objects or overwrite waves/sky — use helpers.addOnFrame((dt, elapsed) => { ... }) so existing animation keeps running alongside the new object(s)!
8. If narration/dialogue was requested, call add_video_tts. Finish with finish_video_build.`;

const INJECT_CHOREOGRAPHER_SYSTEM_PROMPT = `You are Vynara Pro Cinema Studio Additive Integrator.
An EXISTING animated 3D Video Studio scene is ALREADY running (for example: ocean waves, sky dome, lighting, fog, camera, or city environment).
One or more NEW pre-sculpted 3D assets have JUST been mounted into the existing scene WITHOUT clearing it, available on:
- state.assets.<stateKey>  (THREE.Group, already grounded at local y = 0, centered on X/Z)
- state.assetInfo.<stateKey> = { name, role, size: [sx, sy, sz], center: [cx, cy, cz], radius, minY }

CRITICAL NON-DESTRUCTIVE RULES:
1. DO NOT clear the scene, delete existing meshes, reset the sky/fog/background/exposure, or remove existing lights!
2. DO NOT call helpers.setOnFrame(...) — that would OVERWRITE the existing video's animation (like ocean waves or camera)! ALWAYS use helpers.addOnFrame((dt, elapsed) => { ... }) to APPEND motion for the newly added asset(s) while keeping the existing video animation running!
3. DO NOT rebuild primitive replacements for the newly injected state.assets.* groups — position, rotate, ground/float (e.g. align waterline/y slightly for ships), scale appropriately, clone if multiple copies are requested, and animate ONLY the newly injected asset(s)!
4. Emit isolated procedural steps wrapped cleanly in:
   // @step: <Short Title>
   <valid async JS using THREE, scene, root, camera, renderer, state, helpers>
   // @end
5. NEVER use import/export, external URLs, or requestAnimationFrame.
6. End with: // @complete`;

const PLANNER_SYSTEM_PROMPT = `You are a 3D Film Art Director breaking a video prompt into individual high-craft 3D assets to be sculpted ONE BY ONE in a procedural Three.js (r170) builder before assembling into a video.

Return ONLY valid JSON (no markdown fences, no prose) with this exact shape:
{
  "title": "Short project title (2-5 words)",
  "assets": [
    {
      "name": "Short Human Name",
      "role": "hero | vehicle | character | architecture | environment | prop | foliage",
      "prompt": "Detailed single-object Three.js sculpting brief: silhouette, curved geometry, sub-parts, proportions, colors, PBR textures, grounding at y=0, front facing +Z, hero size ~2-6 units (or ~14-24 for environment/track)."
    }
  ]
}

Rules:
- Split multi-object scenes into 3 to 7 distinct, self-contained assets (e.g., for a car race: "Red Sports Car", "Blue Rival Car", "Curved Race Track", "Start Gantry & Lights", "Grandstand & Barriers", "Trackside Trees").
- Never combine two hero subjects (like two cars or car + track) into a single asset.
- Describe every asset so it looks great completely standalone in a 360-degree viewer.
- Use clean English, no extra keys.`;

const CHOREOGRAPHER_SYSTEM_PROMPT = `You are Vynara Pro Cinema Studio Choreographer.
ALL hero objects/assets have ALREADY been individually sculpted and mounted inside the Video Studio scene on:
- state.assets.<stateKey>  (THREE.Group, already grounded at local y = 0, centered on X/Z)
- state.assetInfo.<stateKey> = { name, role, size: [sx, sy, sz], center: [cx, cy, cz], radius }

CRITICAL RULES:
1. DO NOT call clearScene or delete state.assets.*! DO NOT replace the sculpted assets with primitive boxes/cylinders!
2. Inspect state.assetInfo and position, rotate, scale, clone (if instanced/repeated e.g. trees/props via .clone(true)), and animate the pre-sculpted state.assets.* groups smoothly!
3. Build ONLY the cinematic staging around them:
   - Sky dome / ShaderMaterial gradient / moody night or sunset backdrop
   - Ground plane / wet road sheen / Reflector puddles (if appropriate)
   - Three-point / rim / headlight / lantern lighting
   - Volumetric fog via helpers.setFog({ color, density })
   - Emissive bloom via helpers.setBloom({ enabled: true, strength, radius, threshold })
   - Exposure / color grading via helpers.setExposure(val)
   - Atmosphere particles (rain, sparks, exhaust, dust, snow, confetti)
   - Dynamic camera tracking / spline dolly / dramatic cut angles inside helpers.setOnFrame((dt, elapsed) => { ... })
   - Smooth real-time animation of state.assets.* (driving, steering, wheels if named, hovering, bobbing, walking sway, beacon rotation, camera shake, etc.)
4. Emit isolated procedural steps wrapped cleanly in:
   // @step: <Short Title>
   <valid async JS using THREE, scene, root, camera, renderer, state, helpers>
   // @end
5. NEVER use import/export, external URLs, or requestAnimationFrame. Keep WebGL mobile-smooth (30fps target).
6. ONLY if the user explicitly requested narration/dialogue/voiceover/TTS, append at the end:
   // @tts
   [{"speaker":"Narrator","voice":"Kore","style":"warm cinematic","text":"...","startSec":0.2,"overlap":false}]
   // @end-tts
7. End with: // @complete`;

function makeEmptyProject() {
  return {
    id: `proj_${Date.now()}`,
    title: 'Untitled Asset Video',
    prompt: '',
    assets: [],
    updatedAt: Date.now()
  };
}

function toSafeKey(name, usedSet) {
  let base = String(name || 'asset')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!base || /^\d/.test(base)) base = `asset_${base || 'part'}`;
  base = base.slice(0, 32);
  let key = base;
  let n = 2;
  while (usedSet && usedSet.has(key)) {
    key = `${base}_${n++}`;
  }
  if (usedSet) usedSet.add(key);
  return key;
}

function makeAssetId() {
  return `ast_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function openAssetDb() {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
        if (!db.objectStoreNames.contains(GLB_STORE_NAME)) {
          db.createObjectStore(GLB_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveGlbBlob(glbId, base64Data) {
  const db = await openAssetDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(GLB_STORE_NAME, 'readwrite');
      tx.objectStore(GLB_STORE_NAME).put(String(base64Data || ''), glbId);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}

async function loadGlbBlob(glbId) {
  const db = await openAssetDb();
  if (!db) return '';
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(GLB_STORE_NAME, 'readonly');
      const req = tx.objectStore(GLB_STORE_NAME).get(glbId);
      req.onsuccess = () => resolve(req.result || '');
      req.onerror = () => resolve('');
    } catch { resolve(''); }
  });
}

async function deleteGlbBlob(glbId) {
  const db = await openAssetDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(GLB_STORE_NAME, 'readwrite');
      tx.objectStore(GLB_STORE_NAME).delete(glbId);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}

function base64ToArrayBuffer(b64) {
  const clean = String(b64 || '').includes(',') ? String(b64).split(',')[1] : String(b64 || '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

async function loadPersistedProject() {
  const db = await openAssetDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(ACTIVE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function savePersistedProject(project) {
  const db = await openAssetDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(project, ACTIVE_KEY);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function stripJsonFences(text) {
  return String(text || '')
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
}

function extractFirstJsonObject(text) {
  const clean = stripJsonFences(text);
  try { return JSON.parse(clean); } catch {}
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(clean.slice(start, end + 1)); } catch {}
  }
  return null;
}

function sanitizeFiniteObject(rootObj) {
  rootObj.traverse((obj) => {
    if (!Number.isFinite(obj.position.x) || !Number.isFinite(obj.position.y) || !Number.isFinite(obj.position.z)) {
      obj.position.set(0, 0, 0);
    }
    if (!Number.isFinite(obj.scale.x) || !Number.isFinite(obj.scale.y) || !Number.isFinite(obj.scale.z)) {
      obj.scale.set(1, 1, 1);
    }
    if (!Number.isFinite(obj.rotation.x) || !Number.isFinite(obj.rotation.y) || !Number.isFinite(obj.rotation.z)) {
      obj.rotation.set(0, 0, 0);
    }
    if (obj.geometry?.attributes?.position?.array) {
      const arr = obj.geometry.attributes.position.array;
      let bad = false;
      for (let i = 0; i < arr.length; i++) {
        if (!Number.isFinite(arr[i])) { arr[i] = 0; bad = true; }
      }
      if (bad) {
        obj.geometry.attributes.position.needsUpdate = true;
        try { obj.geometry.computeBoundingBox(); } catch {}
        try { obj.geometry.computeBoundingSphere(); } catch {}
      }
    }
  });
}

function countGroupStats(THREE, group) {
  let meshes = 0;
  let tris = 0;
  group.traverse((o) => {
    if ((o.isMesh || o.isInstancedMesh) && o.geometry) {
      meshes++;
      const count = o.isInstancedMesh ? (o.count || 1) : 1;
      const g = o.geometry;
      const t = g.index ? g.index.count / 3 : (g.attributes?.position ? g.attributes.position.count / 3 : 0);
      tris += Math.round(t * count);
    }
  });
  return { meshes, tris };
}

function normalizeAndMeasureGroup(THREE, group) {
  sanitizeFiniteObject(group);
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  if (box.isEmpty()) {
    return { size: [1, 1, 1], center: [0, 0.5, 0], radius: 0.75, minY: 0 };
  }
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  // Guard against any NaN bounds
  if (!Number.isFinite(size.x) || !Number.isFinite(size.y) || !Number.isFinite(size.z)) {
    return { size: [1, 1, 1], center: [0, 0.5, 0], radius: 0.75, minY: 0 };
  }
  const radius = Math.max(0.25, size.length() * 0.5);
  return {
    size: [Number(size.x.toFixed(2)), Number(size.y.toFixed(2)), Number(size.z.toFixed(2))],
    center: [Number(center.x.toFixed(2)), Number(center.y.toFixed(2)), Number(center.z.toFixed(2))],
    radius: Number(radius.toFixed(2)),
    minY: Number(box.min.y.toFixed(2))
  };
}

export function parseAssetSlashCommand(rawText) {
  const txt = String(rawText || '').trim();
  const m = txt.match(SLASH_RE);
  if (!m) return null;
  return {
    command: m[1].toLowerCase(),
    prompt: txt.slice(m[0].length).trim()
  };
}

export function parseAddAssetSlashCommand(rawText) {
  const txt = String(rawText || '').trim();
  const m = txt.match(ADD_ASSET_SLASH_RE);
  if (!m) return null;
  return {
    command: m[1].toLowerCase(),
    prompt: txt.slice(m[0].length).trim()
  };
}

export function parseHybridSlashCommand(rawText) {
  const txt = String(rawText || '').trim();
  const m = txt.match(HYBRID_SLASH_RE);
  if (!m) return null;
  return {
    command: m[1].toLowerCase(),
    prompt: txt.slice(m[0].length).trim()
  };
}

export function parseHunyuanSlashCommand(rawText) {
  const txt = String(rawText || '').trim();
  const m = txt.match(HUNYUAN_SLASH_RE);
  if (!m) return null;
  return {
    command: m[1].toLowerCase(),
    prompt: txt.slice(m[0].length).trim()
  };
}

export function createAssetPipeline(deps) {
  const {
    THREE,
    GLTFLoader,
    AsyncFunction,
    renderer,
    scene,
    camera,
    viewportEl,
    buildRoot,
    getSettings,
    getVideoQualityMode,
    getExecutedSteps,
    getProcState,
    setCodeEditorValue,
    cinemaEngine,
    ttsMixer,
    switchTab,
    clearSceneRoot,
    clearAllBuild,
    executeProceduralStep,
    makeRuntimeHelpers,
    sanitizeStepCode,
    parseCompleteStepsFromBuffer,
    parseTrailingFallbackStep,
    parseTtsBlockFromOutput,
    synthesizeAndLoadVideoTts,
    callGeminiStreamResilient,
    captureMultiAngleSheet,
    getSingleObjectInstruction,
    inspectStateSummary,
    getSceneBoxSummary,
    frameObject,
    snapAllAnimations,
    computeSceneStats,
    updateSceneMetrics,
    updateEmptyState,
    resetOrbitPointers,
    setStatus,
    toast,
    addLog,
    getIsBusy,
    runVideoStep,
    finishVideoBuild,
    onVaultTabOpen,
    runBaseVideoFromPrompt,
    onHunyuanQuickCommand
  } = deps;

  let project = makeEmptyProject();
  let overlayOpen = false;
  let running = false;
  let abortCtrl = null;
  let activeAssetId = null;
  let refineTargetId = null;
  let inspectActiveId = null;
  let saveTimer = null;

  // DOM refs (created inside index.html)
  const overlayEl = document.getElementById('asset-studio-overlay');
  const promptEl = document.getElementById('asset-project-prompt');
  const titleBadgeEl = document.getElementById('asset-count-pill');
  const bannerEl = document.getElementById('asset-status-banner');
  const bannerTextEl = document.getElementById('asset-status-text');
  const listEl = document.getElementById('asset-list');
  const btnPlanBuild = document.getElementById('btn-asset-plan-build');
  const btnBuildPending = document.getElementById('btn-asset-build-pending');
  const btnStop = document.getElementById('btn-asset-stop');
  const btnAssemble = document.getElementById('btn-asset-assemble');
  const btnAssembleOnly = document.getElementById('btn-asset-assemble-only');
  const btnInjectCurrent = document.getElementById('btn-asset-inject-current');
  const btnClearProject = document.getElementById('btn-asset-clear-project');
  const btnClose = document.getElementById('btn-asset-close');
  const btnAddManualToggle = document.getElementById('btn-asset-add-manual-toggle');
  const manualFormEl = document.getElementById('asset-manual-form');
  const manualNameEl = document.getElementById('asset-manual-name');
  const manualRoleEl = document.getElementById('asset-manual-role');
  const manualPromptEl = document.getElementById('asset-manual-prompt');
  const btnManualSave = document.getElementById('btn-asset-manual-save');

  const refinePanelEl = document.getElementById('asset-refine-panel');
  const refineTitleEl = document.getElementById('asset-refine-title');
  const refineInputEl = document.getElementById('asset-refine-input');
  const btnRefineSend = document.getElementById('btn-asset-refine-send');
  const btnRefineCancel = document.getElementById('btn-asset-refine-cancel');

  const inspectChipEl = document.getElementById('asset-inspect-chip');
  const inspectChipLabelEl = document.getElementById('asset-inspect-label');
  const btnInspectRefine = document.getElementById('btn-asset-inspect-refine');
  const btnInspectBack = document.getElementById('btn-asset-inspect-back');

  const btnVidAssets = document.getElementById('btn-vid-assets');
  const btnRailAssets = document.getElementById('btn-rail-assets');
  const vidAssetsBadge = document.getElementById('vid-assets-badge');
  const railAssetsBadge = document.getElementById('rail-assets-badge');

  const btnSubtabAssets = document.getElementById('btn-subtab-assets');
  const btnSubtabVault = document.getElementById('btn-subtab-vault');
  const paneAssetsEl = document.getElementById('asset-pane-assets');
  const paneVaultEl = document.getElementById('asset-pane-vault');
  const footerBarEl = document.getElementById('asset-footer-bar');

  function setOverlaySubtab(tab = 'assets') {
    const isVault = tab === 'vault';
    btnSubtabAssets?.classList.toggle('active', !isVault);
    btnSubtabVault?.classList.toggle('active', isVault);
    btnSubtabAssets?.setAttribute('aria-selected', String(!isVault));
    btnSubtabVault?.setAttribute('aria-selected', String(isVault));
    if (paneAssetsEl) paneAssetsEl.style.display = isVault ? 'none' : '';
    if (footerBarEl) footerBarEl.style.display = isVault ? 'none' : '';
    if (paneVaultEl) paneVaultEl.style.display = isVault ? '' : 'none';
    if (isVault) onVaultTabOpen?.();
  }

  function scheduleSave() {
    project.updatedAt = Date.now();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { savePersistedProject(project).catch(() => {}); }, 160);
  }

  function findAsset(idOrName) {
    if (!idOrName) return null;
    const raw = String(idOrName).trim();
    const target = raw.toLowerCase();
    return project.assets.find((a) => a.id === raw)
      || project.assets.find((a) => a.codeId && a.codeId.toLowerCase() === target)
      || project.assets.find((a) => a.stateKey === target)
      || project.assets.find((a) => a.name.toLowerCase() === target)
      || null;
  }

  async function copyAssetText(text) {
    try {
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      return true;
    } catch { return false; }
  }

  function ensureUniqueKey(name, excludeId = null) {
    const used = new Set(project.assets.filter((a) => a.id !== excludeId).map((a) => a.stateKey));
    return toSafeKey(name, used);
  }

  function getProgressSummary() {
    const total = project.assets.length;
    const ready = project.assets.filter((a) => a.status === 'ready').length;
    const building = project.assets.filter((a) => a.status === 'building').length;
    const pending = project.assets.filter((a) => a.status === 'pending').length;
    const errored = project.assets.filter((a) => a.status === 'error').length;
    return { total, ready, building, pending, errored, allReady: total > 0 && ready === total };
  }

  function setBanner(text, kind = 'info') {
    if (!bannerEl || !bannerTextEl) return;
    bannerTextEl.textContent = text;
    bannerEl.className = `asset-banner ${kind}`;
    bannerEl.style.display = text ? 'flex' : 'none';
  }

  function updateEntryBadges() {
    const { total, ready } = getProgressSummary();
    const label = total > 0 ? `${ready}/${total}` : '';
    if (vidAssetsBadge) {
      vidAssetsBadge.textContent = label;
      vidAssetsBadge.style.display = total > 0 ? 'inline-flex' : 'none';
    }
    if (railAssetsBadge) {
      railAssetsBadge.textContent = label;
      railAssetsBadge.style.display = total > 0 ? 'inline-flex' : 'none';
    }
    if (titleBadgeEl) {
      titleBadgeEl.textContent = total > 0 ? `${ready}/${total} ready` : '0 assets';
    }
  }

  function updateInspectChip() {
    if (!inspectChipEl) return;
    const asset = inspectActiveId ? findAsset(inspectActiveId) : null;
    if (asset && !overlayOpen) {
      inspectChipLabelEl.textContent = `Asset: ${asset.name} (${asset.status})`;
      inspectChipEl.classList.add('show');
    } else {
      inspectChipEl.classList.remove('show');
    }
  }

  function render() {
    updateEntryBadges();
    updateInspectChip();
    const { total, ready, pending, errored, allReady } = getProgressSummary();

    if (btnStop) btnStop.style.display = running ? 'inline-flex' : 'none';
    if (btnPlanBuild) btnPlanBuild.disabled = running;
    if (btnBuildPending) {
      btnBuildPending.disabled = running || (pending + errored === 0);
      btnBuildPending.style.display = (pending + errored > 0) ? 'inline-flex' : 'none';
      btnBuildPending.textContent = `Build Pending (${pending + errored})`;
    }
    if (btnAssemble) {
      btnAssemble.disabled = running || ready === 0;
      btnAssemble.classList.toggle('asset-pulse', allReady && !running);
    }
    if (btnAssembleOnly) {
      btnAssembleOnly.disabled = running || ready === 0;
    }
    if (btnInjectCurrent) {
      btnInjectCurrent.disabled = running || ready === 0;
    }

    if (!running) {
      if (allReady) {
        setBanner(`All ${total} assets are ready! Inspect or refine any object below, or tap "Assemble Video".`, 'ok');
      } else if (total > 0 && ready > 0 && errored > 0) {
        setBanner(`${ready}/${total} assets ready · ${errored} need attention. Tap Rebuild or Build Pending.`, 'warn');
      } else if (total > 0 && pending > 0) {
        setBanner(`${ready}/${total} assets ready · ${pending} waiting to be sculpted one by one.`, 'info');
      } else if (total === 0) {
        setBanner('Separate workflow: sculpt each video object individually in 3D Builder first, inspect/fix any item, then assemble into Video Studio.', 'info');
      }
    }

    if (promptEl && document.activeElement !== promptEl && project.prompt && !promptEl.value) {
      promptEl.value = project.prompt;
    }

    if (!listEl) return;
    if (project.assets.length === 0) {
      listEl.innerHTML = `<div class="asset-empty">No saved assets yet.<br/>Describe your video scene above (or type <code>/assets-video ...</code> in Builder/Video) and tap <strong>Plan &amp; Build Assets</strong>.</div>`;
      return;
    }

    listEl.innerHTML = project.assets.map((asset, idx) => {
      const thumbHtml = asset.previewDataUrl
        ? `<img class="asset-thumb" src="${asset.previewDataUrl}" alt="${escHtml(asset.name)}" />`
        : `<div class="asset-thumb asset-thumb-placeholder"><span>${idx + 1}</span></div>`;
      const isTarget = activeAssetId === asset.id || inspectActiveId === asset.id;
      const stepCount = Array.isArray(asset.steps) ? asset.steps.length : 0;
      const badgeCls = asset.status === 'ready' ? 'ok'
        : asset.status === 'building' ? 'busy'
        : asset.status === 'error' ? 'err' : 'pending';
      return `
        <div class="asset-card ${isTarget ? 'selected' : ''}" data-asset-id="${escHtml(asset.id)}">
          <div class="asset-card-top">
            ${thumbHtml}
            <div class="asset-card-meta">
              <div class="asset-card-title-row">
                <span class="asset-card-name">${escHtml(asset.name)}</span>
                <button type="button" class="asset-id-pill" data-act="copy-id" data-id="${escHtml(asset.id)}" title="Tap to copy Asset Lookup ID">${escHtml(asset.codeId || asset.id.slice(0, 10))}</button>
                <span class="asset-badge ${badgeCls}">${escHtml(asset.status)}</span>
              </div>
              <div class="asset-card-sub">${escHtml(asset.role || 'prop')} · ${stepCount} steps · ${asset.meshCount || 0} meshes · ${asset.triCount || 0} tris</div>
              <div class="asset-card-prompt">${escHtml(asset.prompt || '')}</div>
              ${asset.lastError ? `<div class="asset-card-err">${escHtml(asset.lastError)}</div>` : ''}
            </div>
          </div>
          <div class="asset-card-actions">
            <button type="button" class="btn asset-act-btn" data-act="inspect" data-id="${escHtml(asset.id)}" ${(stepCount === 0 && asset.sourceType !== 'glb') ? 'disabled' : ''}>Inspect</button>
            <button type="button" class="btn asset-act-btn" data-act="refine" data-id="${escHtml(asset.id)}" ${running || stepCount === 0 || asset.sourceType === 'glb' ? 'disabled' : ''}>Refine</button>
            <button type="button" class="btn asset-act-btn asset-act-inject" data-act="inject" data-id="${escHtml(asset.id)}" ${running || asset.status !== 'ready' ? 'disabled' : ''} title="Add this asset into the existing Video Studio scene without clearing it">+ Video</button>
            <button type="button" class="btn asset-act-btn" data-act="rebuild" data-id="${escHtml(asset.id)}" ${running || asset.sourceType === 'glb' ? 'disabled' : ''}>${asset.sourceType === 'glb' ? 'GLB' : (stepCount === 0 ? 'Build' : 'Rebuild')}</button>
            <button type="button" class="btn asset-act-btn asset-act-del" data-act="delete" data-id="${escHtml(asset.id)}" ${running ? 'disabled' : ''}>Delete</button>
          </div>
        </div>`;
    }).join('');
  }

  function openOverlay(prefillPrompt = null) {
    overlayOpen = true;
    if (prefillPrompt !== null && promptEl) {
      promptEl.value = prefillPrompt;
      project.prompt = prefillPrompt;
      scheduleSave();
    }
    overlayEl?.classList.add('open');
    render();
    resetOrbitPointers?.();
  }

  function closeOverlay() {
    overlayOpen = false;
    overlayEl?.classList.remove('open');
    if (refinePanelEl) refinePanelEl.style.display = 'none';
    refineTargetId = null;
    updateInspectChip();
    resetOrbitPointers?.();
  }

  function captureBuilderThumbnail(maxDim = 192) {
    try {
      const c = viewportEl?.querySelector('canvas');
      if (!c || c.width === 0 || c.height === 0) return '';
      renderer.render(scene, camera);
      const scale = Math.min(1, maxDim / Math.max(c.width, c.height));
      const w = Math.max(64, Math.round(c.width * scale));
      const h = Math.max(64, Math.round(c.height * scale));
      const tmp = document.createElement('canvas');
      tmp.width = w;
      tmp.height = h;
      const ctx = tmp.getContext('2d');
      ctx.fillStyle = '#0b101b';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(c, 0, 0, w, h);
      return tmp.toDataURL('image/jpeg', 0.78);
    } catch {
      return '';
    }
  }

  function parseGlbIntoGroup(base64Data) {
    return new Promise((resolve, reject) => {
      if (!GLTFLoader) { reject(new Error('GLTFLoader not wired.')); return; }
      try {
        const loader = new GLTFLoader();
        const ab = base64ToArrayBuffer(base64Data);
        loader.parse(ab, '', (gltf) => {
          const grp = new THREE.Group();
          const rootScene = gltf?.scene || new THREE.Group();
          sanitizeFiniteObject(rootScene);
          rootScene.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(rootScene);
          if (!box.isEmpty()) {
            const center = new THREE.Vector3();
            box.getCenter(center);
            rootScene.position.x -= center.x;
            rootScene.position.z -= center.z;
            rootScene.position.y -= box.min.y;
          }
          rootScene.traverse((o) => {
            if (o.isMesh || o.isInstancedMesh) {
              o.castShadow = true;
              o.receiveShadow = true;
            }
          });
          grp.add(rootScene);
          resolve(grp);
        }, (err) => reject(err || new Error('Failed to parse GLB.')));
      } catch (e) {
        reject(e);
      }
    });
  }

  async function importGlbAsset({ name, role = 'hero', prompt = '', glbBase64 = '', textured = true } = {}) {
    if (!glbBase64) return { ok: false, error: 'glbBase64 is empty.' };
    const cleanName = String(name || prompt || 'Hunyuan Asset').trim().slice(0, 60);
    const id = makeAssetId();
    const codeId = generateLookupId('AST');
    const savedBlob = await saveGlbBlob(id, glbBase64);
    if (!savedBlob) return { ok: false, error: 'Failed to store GLB bytes in IndexedDB.' };

    const asset = {
      id,
      codeId,
      name: cleanName,
      stateKey: ensureUniqueKey(cleanName),
      role: String(role || 'hero').trim(),
      prompt: String(prompt || cleanName).trim(),
      sourceType: 'glb',
      glbId: id,
      textured: !!textured,
      status: 'ready',
      steps: [],
      meshCount: 0,
      triCount: 0,
      bounds: null,
      previewDataUrl: '',
      lastError: '',
      updatedAt: Date.now()
    };
    project.assets.push(asset);
    scheduleSave();
    await loadAssetIntoBuilder(asset.id, { switchToBuilder: true, captureThumb: true });
    render();
    toast(`Imported ${codeId} "${cleanName}" from Kaggle!`, 'ok', 3400);
    return {
      ok: true,
      id: asset.id,
      codeId: asset.codeId,
      name: asset.name,
      stateKey: asset.stateKey,
      meshCount: asset.meshCount,
      triCount: asset.triCount,
      bounds: asset.bounds
    };
  }

  async function loadAssetIntoBuilder(assetId, opts = {}) {
    const asset = findAsset(assetId);
    if (!asset) return { ok: false, error: `Asset not found: ${assetId}` };
    const shouldSwitch = opts.switchToBuilder !== false;
    if (shouldSwitch) switchTab('builder');
    clearSceneRoot();

    const executedRef = getExecutedSteps();
    executedRef.length = 0;
    const steps = Array.isArray(asset.steps) ? asset.steps : [];

    if (asset.sourceType === 'glb' && asset.glbId) {
      const b64 = await loadGlbBlob(asset.glbId);
      if (!b64) return { ok: false, error: `Saved GLB blob missing for ${asset.name}` };
      const grp = await parseGlbIntoGroup(b64);
      grp.name = `AssetGLB_${asset.stateKey}`;
      buildRoot.add(grp);
      setCodeEditorValue(`// Hunyuan3D 2.1 GLB Asset (${asset.codeId || asset.id})\n// Name: ${asset.name}\n// Stored locally in IndexedDB (no Kaggle GPU needed to view/animate).`);
    } else {
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        const stepObj = {
          id: `ast_${asset.id}_${i}`,
          title: s.title || `Step ${i + 1}`,
          code: sanitizeStepCode(String(s.code || '')),
          status: 'running',
          error: '',
          meshesAdded: 0,
          ms: 0
        };
        executedRef.push(stepObj);
        await executeProceduralStep(stepObj, 0, false, true);
      }
      setCodeEditorValue(steps.map((s) => `// @step: ${s.title}\n${s.code}\n// @end`).join('\n\n'));
    }

    snapAllAnimations();
    if (buildRoot.children.length > 0) {
      frameObject(buildRoot, true);
    }
    const stats = computeSceneStats();
    asset.meshCount = stats.meshes;
    asset.triCount = stats.tris;
    asset.bounds = normalizeAndMeasureGroup(THREE, buildRoot);
    if ((steps.length > 0 || asset.sourceType === 'glb') && opts.captureThumb !== false) {
      const thumb = captureBuilderThumbnail(192);
      if (thumb) asset.previewDataUrl = thumb;
    }
    activeAssetId = asset.id;
    inspectActiveId = asset.id;
    updateSceneMetrics();
    updateEmptyState();
    resetOrbitPointers?.();
    scheduleSave();

    if (opts.closeOverlay) {
      closeOverlay();
      toast(`Inspecting "${asset.name}" — drag to view 360°`, 'ok', 2600);
    } else {
      render();
    }
    return {
      ok: true,
      id: asset.id,
      name: asset.name,
      stateKey: asset.stateKey,
      steps: steps.length,
      meshes: stats.meshes,
      tris: stats.tris,
      bounds: asset.bounds
    };
  }

  async function planAssetsWithGemini(storyPrompt, signal) {
    setBanner('Planning individual 3D assets for your video scene…', 'busy');
    addLog('SYS', `[Asset Studio] Planning objects for: "${storyPrompt}"`);

    let buf = '';
    await callGeminiStreamResilient(
      [{
        role: 'user',
        parts: [{
          text: `Break this 3D video scene into individual standalone 3D assets that will be sculpted one by one before assembling into the final video:\n\n${storyPrompt}`
        }]
      }],
      signal,
      1,
      (delta) => { buf += delta; },
      PLANNER_SYSTEM_PROMPT
    );

    const parsed = extractFirstJsonObject(buf);
    if (!parsed || !Array.isArray(parsed.assets) || parsed.assets.length === 0) {
      throw new Error('Planner did not return a valid asset list JSON. Please try again.');
    }

    const used = new Set();
    const list = parsed.assets.slice(0, 10).map((item, idx) => {
      const name = String(item?.name || `Asset ${idx + 1}`).trim().slice(0, 60);
      return {
        id: makeAssetId(),
        codeId: generateLookupId('AST'),
        name,
        stateKey: toSafeKey(name, used),
        role: String(item?.role || 'prop').trim().slice(0, 32),
        prompt: String(item?.prompt || name).trim(),
        status: 'pending',
        steps: [],
        meshCount: 0,
        triCount: 0,
        bounds: null,
        previewDataUrl: '',
        lastError: '',
        updatedAt: Date.now()
      };
    });

    return {
      title: String(parsed.title || storyPrompt.slice(0, 36)).trim(),
      assets: list
    };
  }

  async function buildSingleAssetWithGemini(asset, signal, indexLabel = '') {
    asset.status = 'building';
    asset.lastError = '';
    asset.steps = [];
    activeAssetId = asset.id;
    inspectActiveId = asset.id;
    render();
    setBanner(`Sculpting ${indexLabel}"${asset.name}" in 3D Builder…`, 'busy');
    setStatus(`Asset: ${asset.name}`, 'busy');
    addLog('PROC', `[Asset Studio] Building asset ${indexLabel}"${asset.name}" (${asset.role})…`);

    switchTab('builder');
    clearSceneRoot();
    const executedRef = getExecutedSteps();
    executedRef.length = 0;

    const quality = getSettings()?.buildQualityMode === 'precision' ? 'precision' : 'fast';
    const sysPrompt = getSingleObjectInstruction(quality);
    const userMsg = [
      `Sculpt ONLY this single standalone 3D asset with high accuracy (ignore all other objects in the story — they are built separately):`,
      `Asset Name: ${asset.name}`,
      `Role: ${asset.role}`,
      `Overall Video Context (for visual style/theme matching only): ${project.prompt || asset.name}`,
      `Detailed Brief: ${asset.prompt}`,
      `Requirements: Ground cleanly at y = 0, centered on X/Z, front facing +Z, rich curved/beveled silhouettes, procedural PBR CanvasTextures. Take your time and emit deliberate steps using // @step: ... // @end and finish with // @complete.`
    ].join('\n');

    let buf = '';
    let cursor = 0;
    const stepQ = [];
    let ended = false;

    const execLoop = (async () => {
      while (!ended || stepQ.length > 0) {
        if (signal?.aborted) break;
        if (stepQ.length === 0) { await new Promise((r) => setTimeout(r, 40)); continue; }
        const next = stepQ.shift();
        const stepObj = {
          id: `ast_${asset.id}_${asset.steps.length}`,
          title: next.title,
          code: next.code,
          status: 'running',
          error: '',
          meshesAdded: 0,
          ms: 0
        };
        executedRef.push(stepObj);
        const ok = await executeProceduralStep(stepObj, 60, true, true);
        if (ok) {
          asset.steps.push({ title: next.title, code: next.code });
        } else {
          asset.lastError = stepObj.error || 'Step execution error';
        }
      }
    })();

    try {
      await callGeminiStreamResilient(
        [{ role: 'user', parts: [{ text: userMsg }] }],
        signal,
        1,
        (delta) => {
          buf += delta;
          const parsed = parseCompleteStepsFromBuffer(buf, cursor);
          if (parsed.steps.length > 0) {
            cursor = parsed.newCursor;
            for (const s of parsed.steps) stepQ.push(s);
          }
        },
        sysPrompt
      );
    } finally {
      ended = true;
    }
    await execLoop;

    if (!signal?.aborted) {
      const norm = buf.replace(/\r\n/g, '\n');
      const tail = parseTrailingFallbackStep(norm, cursor);
      if (tail) {
        const stepObj = {
          id: `ast_${asset.id}_${asset.steps.length}`,
          title: tail.title,
          code: tail.code,
          status: 'running',
          error: '',
          meshesAdded: 0,
          ms: 0
        };
        executedRef.push(stepObj);
        const ok = await executeProceduralStep(stepObj, 0, true, true);
        if (ok) asset.steps.push({ title: tail.title, code: tail.code });
      }
    }

    snapAllAnimations();
    if (buildRoot.children.length > 0) frameObject(buildRoot, true);
    const stats = computeSceneStats();
    asset.meshCount = stats.meshes;
    asset.triCount = stats.tris;
    asset.bounds = normalizeAndMeasureGroup(THREE, buildRoot);
    asset.previewDataUrl = captureBuilderThumbnail(192);
    asset.status = asset.steps.length > 0 && stats.meshes > 0 ? 'ready' : 'error';
    if (asset.status === 'ready') asset.lastError = '';
    asset.updatedAt = Date.now();
    setCodeEditorValue(asset.steps.map((s) => `// @step: ${s.title}\n${s.code}\n// @end`).join('\n\n'));
    updateSceneMetrics();
    updateEmptyState();
    resetOrbitPointers?.();
    scheduleSave();
    render();
    addLog(asset.status === 'ready' ? 'PROC' : 'WARN', `[Asset Studio] Finished "${asset.name}": ${asset.status} (${asset.steps.length} steps, ${asset.meshCount} meshes)`);
    return asset.status === 'ready';
  }

  async function refineAssetWithGemini(assetId, instruction) {
    const asset = findAsset(assetId);
    if (!asset) return;
    if (getSettings().keys.length === 0) {
      toast('Add a Gemini API key in Settings first.', 'warn');
      switchTab('settings');
      closeOverlay();
      return;
    }
    if (running || getIsBusy()) {
      toast('Wait for the current task to finish first.', 'warn');
      return;
    }

    const cleanNote = String(instruction || '').trim();
    if (!cleanNote) {
      toast('Enter what you want to fix or refine on this asset.', 'warn');
      return;
    }

    running = true;
    abortCtrl = new AbortController();
    render();
    setBanner(`Refining "${asset.name}"…`, 'busy');

    try {
      await loadAssetIntoBuilder(asset.id, { switchToBuilder: true, captureThumb: false });
      const snap = captureMultiAngleSheet(640);
      const existingCode = asset.steps.map((s, i) => `// @step: ${s.title} (#${i + 1})\n${s.code}\n// @end`).join('\n\n');
      const sysPrompt = getSingleObjectInstruction(getSettings()?.buildQualityMode === 'precision' ? 'precision' : 'fast');
      const parts = [{
        text: [
          `REFINE ONLY this single 3D asset currently loaded in the scene. Do NOT clear the whole scene unless completely replacing a broken object.`,
          `Asset Name: ${asset.name} (${asset.role})`,
          `Original Brief: ${asset.prompt}`,
          `Current Bounds: ${getSceneBoxSummary()}`,
          `Existing State Summary:\n${inspectStateSummary(getProcState())}`,
          `User Refinement Request: ${cleanNote}`,
          ``,
          `Existing Steps (for exact variable/state.* reference):`,
          existingCode.slice(0, 18000),
          ``,
          `Emit ONLY targeted fix/addition steps wrapped in // @step: ... // @end and end with // @complete.`
        ].join('\n')
      }];
      if (snap?.ok && snap.data) {
        parts.push({ inlineData: { mimeType: 'image/jpeg', data: snap.data } });
      }

      const executedRef = getExecutedSteps();
      let buf = '';
      let cursor = 0;
      const stepQ = [];
      let ended = false;

      const execLoop = (async () => {
        while (!ended || stepQ.length > 0) {
          if (abortCtrl.signal.aborted) break;
          if (stepQ.length === 0) { await new Promise((r) => setTimeout(r, 40)); continue; }
          const next = stepQ.shift();
          const stepObj = {
            id: `ast_${asset.id}_ref_${asset.steps.length}`,
            title: next.title,
            code: next.code,
            status: 'running',
            error: '',
            meshesAdded: 0,
            ms: 0
          };
          executedRef.push(stepObj);
          const ok = await executeProceduralStep(stepObj, 60, false, true);
          if (ok) asset.steps.push({ title: next.title, code: next.code });
        }
      })();

      try {
        await callGeminiStreamResilient(
          [{ role: 'user', parts }],
          abortCtrl.signal,
          1,
          (delta) => {
            buf += delta;
            const parsed = parseCompleteStepsFromBuffer(buf, cursor);
            if (parsed.steps.length > 0) {
              cursor = parsed.newCursor;
              for (const s of parsed.steps) stepQ.push(s);
            }
          },
          sysPrompt
        );
      } finally {
        ended = true;
      }
      await execLoop;

      const norm = buf.replace(/\r\n/g, '\n');
      const tail = parseTrailingFallbackStep(norm, cursor);
      if (tail) {
        const stepObj = {
          id: `ast_${asset.id}_ref_${asset.steps.length}`,
          title: tail.title,
          code: tail.code,
          status: 'running',
          error: '',
          meshesAdded: 0,
          ms: 0
        };
        executedRef.push(stepObj);
        const ok = await executeProceduralStep(stepObj, 0, false, true);
        if (ok) asset.steps.push({ title: tail.title, code: tail.code });
      }

      snapAllAnimations();
      if (buildRoot.children.length > 0) frameObject(buildRoot, true);
      const stats = computeSceneStats();
      asset.meshCount = stats.meshes;
      asset.triCount = stats.tris;
      asset.bounds = normalizeAndMeasureGroup(THREE, buildRoot);
      asset.previewDataUrl = captureBuilderThumbnail(192);
      asset.status = 'ready';
      asset.lastError = '';
      asset.updatedAt = Date.now();
      setCodeEditorValue(asset.steps.map((s) => `// @step: ${s.title}\n${s.code}\n// @end`).join('\n\n'));
      updateSceneMetrics();
      resetOrbitPointers?.();
      scheduleSave();
      if (refinePanelEl) refinePanelEl.style.display = 'none';
      if (refineInputEl) refineInputEl.value = '';
      refineTargetId = null;
      toast(`Refined & saved "${asset.name}"!`, 'ok', 2800);
    } catch (err) {
      if (err.name === 'AbortError') {
        setBanner(`Refinement of "${asset.name}" cancelled.`, 'warn');
      } else {
        asset.lastError = err.message;
        setBanner(`Refine error: ${err.message}`, 'err');
        addLog('ERR', `[Asset Studio] Refine failed for "${asset.name}": ${err.message}`);
      }
    } finally {
      running = false;
      abortCtrl = null;
      render();
    }
  }

  async function mountSavedAssetsIntoVideoScene() {
    const readyAssets = project.assets.filter((a) => a.status === 'ready' && ((Array.isArray(a.steps) && a.steps.length > 0) || (a.sourceType === 'glb' && a.glbId)));
    if (readyAssets.length === 0) {
      return { ok: false, error: 'No ready assets saved yet. Build or import at least one asset first.' };
    }

    switchTab('video');
    cinemaEngine.clearScene();
    cinemaEngine.state.assets = {};
    cinemaEngine.state.assetInfo = {};
    cinemaEngine.state.assetList = [];

    const mounted = [];
    for (const asset of readyAssets) {
      let assetGroup = new THREE.Group();
      assetGroup.name = `Asset_${asset.stateKey}`;
      const assetState = { animations: [] };
      let stepErrors = 0;

      if (asset.sourceType === 'glb' && asset.glbId) {
        try {
          const b64 = await loadGlbBlob(asset.glbId);
          if (!b64) throw new Error('GLB data missing');
          const parsed = await parseGlbIntoGroup(b64);
          assetGroup.add(parsed);
        } catch (err) {
          stepErrors++;
          addLog('WARN', `[Asset Studio] GLB mount warning for "${asset.name}": ${err.message}`);
        }
      } else {
        const isolatedHelpers = {
          ...makeRuntimeHelpers(),
          add(obj, parent = assetGroup) {
            if (obj && obj.isObject3D && parent && typeof parent.add === 'function') parent.add(obj);
            return obj;
          },
          place(obj, parent = assetGroup) {
            return this.add(obj, parent);
          }
        };
        for (const s of asset.steps) {
          try {
            const fn = new AsyncFunction('THREE', 'root', 'state', 'helpers', sanitizeStepCode(String(s.code || '')));
            await fn(THREE, assetGroup, assetState, isolatedHelpers);
          } catch (err) {
            stepErrors++;
            addLog('WARN', `[Asset Studio] Mount warning in "${asset.name}" / "${s.title}": ${err.message}`);
          }
        }
      }

      sanitizeFiniteObject(assetGroup);
      const info = normalizeAndMeasureGroup(THREE, assetGroup);
      assetGroup.traverse((o) => {
        if (o.isMesh || o.isInstancedMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });

      cinemaEngine.root.add(assetGroup);
      cinemaEngine.state.assets[asset.stateKey] = assetGroup;
      cinemaEngine.state.assetInfo[asset.stateKey] = {
        name: asset.name,
        role: asset.role,
        size: info.size,
        center: info.center,
        radius: info.radius,
        minY: info.minY
      };
      cinemaEngine.state.assetList.push({ stateKey: asset.stateKey, ...cinemaEngine.state.assetInfo[asset.stateKey] });
      cinemaEngine.addStepRecord({
        title: `Mounted Asset: ${asset.name}`,
        code: `// Loaded ${asset.steps.length} saved step(s) into state.assets.${asset.stateKey}`,
        status: stepErrors > 0 ? 'warn' : 'done',
        ms: 0
      });
      mounted.push({
        id: asset.id,
        name: asset.name,
        stateKey: asset.stateKey,
        role: asset.role,
        bounds: info,
        stepErrors
      });
    }

    cinemaEngine.sanitizeScene();
    cinemaEngine.playing = true;
    addLog('PROC', `[Asset Studio] Mounted ${mounted.length} saved asset(s) into Video Studio as state.assets.*`);
    return {
      ok: true,
      count: mounted.length,
      assets: mounted,
      stateKeys: mounted.map((m) => `state.assets.${m.stateKey}`)
    };
  }

  /**
   * Non-destructively mounts one or more saved ready assets directly into the
   * EXISTING live Video Studio scene WITHOUT calling cinemaEngine.clearScene().
   * Preserves existing ocean/sky/lighting/camera/onFrame animation intact.
   */
  async function injectAssetsIntoCurrentVideo(assetIds = null, { includeAlreadyMounted = false } = {}) {
    if (!cinemaEngine.state.assets || typeof cinemaEngine.state.assets !== 'object') {
      cinemaEngine.state.assets = {};
    }
    if (!cinemaEngine.state.assetInfo || typeof cinemaEngine.state.assetInfo !== 'object') {
      cinemaEngine.state.assetInfo = {};
    }
    if (!Array.isArray(cinemaEngine.state.assetList)) {
      cinemaEngine.state.assetList = [];
    }

    const isReadyAsset = (a) => a && a.status === 'ready' && ((Array.isArray(a.steps) && a.steps.length > 0) || (a.sourceType === 'glb' && !!a.glbId));
    const readyAssets = project.assets.filter(isReadyAsset);
    if (readyAssets.length === 0) {
      return { ok: false, error: 'No ready assets saved yet. Sculpt or import an asset first.' };
    }

    let targets;
    if (Array.isArray(assetIds) && assetIds.length > 0) {
      targets = assetIds.map((id) => findAsset(id)).filter(isReadyAsset);
      if (targets.length === 0) {
        return { ok: false, error: 'None of the requested assetIds are ready to inject.' };
      }
    } else if (typeof assetIds === 'string' && assetIds.trim()) {
      const single = findAsset(assetIds.trim());
      if (!isReadyAsset(single)) {
        return { ok: false, error: `Asset is not ready to inject: ${assetIds}` };
      }
      targets = [single];
    } else {
      targets = includeAlreadyMounted
        ? readyAssets
        : readyAssets.filter((a) => !cinemaEngine.state.assets[a.stateKey]);
      if (targets.length === 0) {
        // Fallback: if every ready asset is already mounted, allow clean re-inject only if explicit, else inform clearly.
        return { ok: false, error: 'All ready assets are already mounted in the current video scene. Tap "+ Video" on a specific card to add another copy.' };
      }
    }

    const existingSteps = cinemaEngine.executedSteps.map((s) => s.title);
    switchTab('video');

    const mounted = [];
    for (const asset of targets) {
      let mountKey = asset.stateKey;
      if (cinemaEngine.state.assets[mountKey]) {
        // Preserve existing mounted group and pick a unique suffix so users can add multiple ships/copies!
        let n = 2;
        while (cinemaEngine.state.assets[`${asset.stateKey}_${n}`]) n++;
        mountKey = `${asset.stateKey}_${n}`;
      }

      const assetGroup = new THREE.Group();
      assetGroup.name = `Asset_${mountKey}`;
      const assetState = { animations: [] };
      let stepErrors = 0;

      if (asset.sourceType === 'glb' && asset.glbId) {
        try {
          const b64 = await loadGlbBlob(asset.glbId);
          if (!b64) throw new Error('GLB data missing');
          const parsed = await parseGlbIntoGroup(b64);
          assetGroup.add(parsed);
        } catch (err) {
          stepErrors++;
          addLog('WARN', `[Asset Studio] GLB inject warning for "${asset.name}": ${err.message}`);
        }
      } else {
        const isolatedHelpers = {
          ...makeRuntimeHelpers(),
          add(obj, parent = assetGroup) {
            if (obj && obj.isObject3D && parent && typeof parent.add === 'function') parent.add(obj);
            return obj;
          },
          place(obj, parent = assetGroup) {
            return this.add(obj, parent);
          }
        };
        for (const s of asset.steps) {
          try {
            const fn = new AsyncFunction('THREE', 'root', 'state', 'helpers', sanitizeStepCode(String(s.code || '')));
            await fn(THREE, assetGroup, assetState, isolatedHelpers);
          } catch (err) {
            stepErrors++;
            addLog('WARN', `[Asset Studio] Inject warning in "${asset.name}" / "${s.title}": ${err.message}`);
          }
        }
      }

      sanitizeFiniteObject(assetGroup);
      const info = normalizeAndMeasureGroup(THREE, assetGroup);
      assetGroup.traverse((o) => {
        if (o.isMesh || o.isInstancedMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });

      cinemaEngine.root.add(assetGroup);
      cinemaEngine.state.assets[mountKey] = assetGroup;
      cinemaEngine.state.assetInfo[mountKey] = {
        name: asset.name,
        role: asset.role,
        size: info.size,
        center: info.center,
        radius: info.radius,
        minY: info.minY
      };
      cinemaEngine.state.assetList.push({ stateKey: mountKey, ...cinemaEngine.state.assetInfo[mountKey] });
      cinemaEngine.addStepRecord({
        title: `Injected Asset: ${asset.name} (${mountKey})`,
        code: `// Non-destructively mounted ${asset.steps.length} saved step(s) into state.assets.${mountKey}`,
        status: stepErrors > 0 ? 'warn' : 'done',
        ms: 0
      });
      mounted.push({
        id: asset.id,
        name: asset.name,
        stateKey: mountKey,
        role: asset.role,
        bounds: info,
        stepErrors
      });
    }

    cinemaEngine.sanitizeScene();
    cinemaEngine.playing = true;
    addLog('PROC', `[Asset Studio] Injected ${mounted.length} asset(s) into existing Video Studio scene (preserved ${existingSteps.length} existing layer(s)).`);
    return {
      ok: true,
      count: mounted.length,
      existingScenePreserved: true,
      existingSteps,
      assets: mounted,
      stateKeys: mounted.map((m) => `state.assets.${m.stateKey}`)
    };
  }

  async function injectAndIntegrateWithVideo(assetIds = null, withAiIntegration = true) {
    if (running || getIsBusy()) {
      toast('Wait for the current task to finish first.', 'warn');
      return;
    }
    if (withAiIntegration && getSettings().keys.length === 0) {
      toast('Add a Gemini API key in Settings first (or mount manually via MCP).', 'warn');
      withAiIntegration = false;
    }

    running = true;
    abortCtrl = new AbortController();
    render();
    setBanner('Injecting sculpted asset(s) into the existing Video Studio scene…', 'busy');
    setStatus('Adding Asset to Video…', 'busy');

    try {
      const injectRes = await injectAssetsIntoCurrentVideo(assetIds);
      if (!injectRes.ok) throw new Error(injectRes.error);

      if (!withAiIntegration) {
        finishVideoBuild();
        closeOverlay();
        toast(`Added ${injectRes.count} asset(s) to current video!`, 'ok', 3200);
        return;
      }

      setBanner(`Integrating & animating ${injectRes.count} new asset(s) inside existing video…`, 'busy');
      const manifestText = injectRes.assets.map((m) =>
        `- state.assets.${m.stateKey} ("${m.name}", role=${m.role}, size=[${m.bounds.size.join(', ')}], center=[${m.bounds.center.join(', ')}], minY=${m.bounds.minY})`
      ).join('\n');
      const existingCtx = injectRes.existingSteps.length > 0
        ? injectRes.existingSteps.join(' → ')
        : '(empty video scene)';

      const userPrompt = [
        `An existing Video Studio scene is already running with these layers:`,
        existingCtx,
        ``,
        `NEW PRE-SCULPTED ASSETS JUST INJECTED (preserve everything else in the scene!):`,
        manifestText,
        ``,
        `Optional user context: ${project.prompt || 'Integrate the new asset(s) naturally into the existing video scene.'}`,
        ``,
        `Position, rotate, ground/float, scale appropriately, and animate ONLY these newly injected state.assets.* groups using helpers.addOnFrame((dt, elapsed) => { ... }) so existing ocean waves/sky/lighting/camera animations continue running uninterrupted!`
      ].join('\n');

      let buf = '';
      let cursor = 0;
      const q = [];
      let ended = false;

      const execLoop = (async () => {
        while (!ended || q.length > 0) {
          if (abortCtrl.signal.aborted) break;
          if (q.length === 0) { await new Promise((r) => setTimeout(r, 40)); continue; }
          const next = q.shift();
          await runVideoStep(next.title, next.code);
        }
      })();

      try {
        await callGeminiStreamResilient(
          [{ role: 'user', parts: [{ text: userPrompt }] }],
          abortCtrl.signal,
          1,
          (delta) => {
            buf += delta;
            const parsed = parseCompleteStepsFromBuffer(buf, cursor);
            if (parsed.steps.length > 0) {
              cursor = parsed.newCursor;
              for (const s of parsed.steps) q.push(s);
            }
          },
          INJECT_CHOREOGRAPHER_SYSTEM_PROMPT
        );
      } finally {
        ended = true;
      }
      await execLoop;

      const norm = buf.replace(/\r\n/g, '\n');
      const tail = parseTrailingFallbackStep(norm, cursor);
      if (tail) await runVideoStep(tail.title, tail.code);

      cinemaEngine.sanitizeScene();
      finishVideoBuild();
      const btnPlay = document.getElementById('btn-vid-play');
      if (btnPlay) btnPlay.textContent = 'Pause';
      setStatus('Video Updated', 'ok');
      closeOverlay();
      toast(`Added & animated ${injectRes.count} asset(s) inside your video!`, 'ok', 3500);
    } catch (err) {
      if (err.name === 'AbortError') {
        setBanner('Asset injection cancelled.', 'warn');
        setStatus('Cancelled', 'warn');
      } else {
        setBanner(`Inject error: ${err.message}`, 'err');
        toast(`Inject error: ${err.message}`, 'err', 4200);
        addLog('ERR', `[Asset Studio] Inject failed: ${err.message}`, err.stack || '');
      }
    } finally {
      running = false;
      abortCtrl = null;
      render();
    }
  }

  async function runAddAssetsFlow(additionPrompt) {
    if (getSettings().keys.length === 0) {
      toast('Add a Gemini API key in Settings first.', 'warn');
      switchTab('settings');
      closeOverlay();
      return;
    }
    if (running || getIsBusy()) {
      toast('Wait for the current task to finish first.', 'warn');
      return;
    }
    const cleanPrompt = String(additionPrompt || '').trim();
    if (!cleanPrompt) {
      openOverlay('');
      toast('Describe the new object(s) to sculpt & add to your current video.', 'ok', 3000);
      return;
    }

    running = true;
    abortCtrl = new AbortController();
    project.prompt = cleanPrompt;
    if (promptEl) promptEl.value = cleanPrompt;
    scheduleSave();
    render();

    try {
      const plan = await planAssetsWithGemini(cleanPrompt, abortCtrl.signal);
      const added = [];
      for (const item of plan.assets) {
        const entry = {
          ...item,
          id: makeAssetId(),
          codeId: generateLookupId('AST'),
          stateKey: ensureUniqueKey(item.name),
          status: 'pending'
        };
        project.assets.push(entry);
        added.push(entry);
      }
      scheduleSave();
      render();

      for (let i = 0; i < added.length; i++) {
        if (abortCtrl.signal.aborted) break;
        await buildSingleAssetWithGemini(added[i], abortCtrl.signal, `${i + 1}/${added.length} `);
      }

      if (!abortCtrl.signal.aborted) {
        const readyAdded = added.filter((a) => a.status === 'ready').length;
        setStatus(`${readyAdded}/${added.length} New Assets Ready`, readyAdded > 0 ? 'ok' : 'warn');
        openOverlay();
        setBanner(`Sculpted ${readyAdded} new asset(s) for your existing video! Inspect/refine below, then tap "+ Add to Video".`, 'ok');
        toast(`Ready! Tap "+ Add to Video" to place inside your current video.`, 'ok', 4200);
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        setBanner('Stopped sculpting new assets.', 'warn');
      } else {
        setBanner(`Add-asset error: ${err.message}`, 'err');
        toast(`Add-asset error: ${err.message}`, 'err', 4200);
      }
    } finally {
      running = false;
      abortCtrl = null;
      render();
    }
  }

  async function assembleVideo(withAiChoreography = true) {
    if (running || getIsBusy()) {
      toast('Wait for the current task to finish first.', 'warn');
      return;
    }
    if (withAiChoreography && getSettings().keys.length === 0) {
      toast('Add a Gemini API key in Settings first (or use Mount Only).', 'warn');
      switchTab('settings');
      closeOverlay();
      return;
    }

    running = true;
    abortCtrl = new AbortController();
    render();
    setBanner('Mounting all saved assets into Video Studio…', 'busy');
    setStatus('Assembling Video…', 'busy');

    try {
      const mountRes = await mountSavedAssetsIntoVideoScene();
      if (!mountRes.ok) throw new Error(mountRes.error);

      if (!withAiChoreography) {
        // Space assets neatly in a horizontal line for immediate preview/manual MCP directing
        let cursorX = 0;
        const gap = 1.4;
        const items = mountRes.assets;
        const widths = items.map((m) => Math.max(1.5, m.bounds.size[0] || 2));
        const totalW = widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, items.length - 1);
        cursorX = -totalW * 0.5;
        items.forEach((m, idx) => {
          const g = cinemaEngine.state.assets[m.stateKey];
          if (g) {
            g.position.set(cursorX + widths[idx] * 0.5, -Math.min(0, m.bounds.minY || 0), 0);
          }
          cursorX += widths[idx] + gap;
        });
        finishVideoBuild();
        closeOverlay();
        toast(`Mounted ${mountRes.count} assets in Video Studio!`, 'ok', 3200);
        return;
      }

      setBanner(`Choreographing lighting, camera & animation around ${mountRes.count} sculpted assets…`, 'busy');
      const manifestText = mountRes.assets.map((m) =>
        `- state.assets.${m.stateKey} ("${m.name}", role=${m.role}, size=[${m.bounds.size.join(', ')}], center=[${m.bounds.center.join(', ')}], minY=${m.bounds.minY})`
      ).join('\n');

      const userPrompt = [
        `Choreograph and animate this 3D video scene using the ALREADY SCULPTED assets mounted on state.assets.*:`,
        `Video Story Prompt: ${project.prompt || mountRes.assets.map((m) => m.name).join(', ')}`,
        `Quality Target: ${getVideoQualityMode() === 'precision' ? 'Precision Cinematic (Reflector/bloom/fog/rich lighting/smooth camera)' : 'Fast Smooth 30fps Cinematic'}`,
        ``,
        `PRE-SCULPTED ASSETS ALREADY IN THE SCENE:`,
        manifestText,
        ``,
        `Position, rotate, ground, scale (and clone environment/foliage props if needed), light, add atmosphere/sky/fog/bloom/particles, and animate them smoothly using helpers.setOnFrame((dt, elapsed) => { ... }). Remember: do NOT rebuild primitive replacements for these saved assets!`
      ].join('\n');

      let buf = '';
      let cursor = 0;
      const q = [];
      let ended = false;

      const execLoop = (async () => {
        while (!ended || q.length > 0) {
          if (abortCtrl.signal.aborted) break;
          if (q.length === 0) { await new Promise((r) => setTimeout(r, 40)); continue; }
          const next = q.shift();
          await runVideoStep(next.title, next.code);
        }
      })();

      try {
        await callGeminiStreamResilient(
          [{ role: 'user', parts: [{ text: userPrompt }] }],
          abortCtrl.signal,
          1,
          (delta) => {
            buf += delta;
            const parsed = parseCompleteStepsFromBuffer(buf, cursor);
            if (parsed.steps.length > 0) {
              cursor = parsed.newCursor;
              for (const s of parsed.steps) q.push(s);
            }
          },
          CHOREOGRAPHER_SYSTEM_PROMPT
        );
      } finally {
        ended = true;
      }
      await execLoop;

      const norm = buf.replace(/\r\n/g, '\n');
      const tail = parseTrailingFallbackStep(norm, cursor);
      if (tail) await runVideoStep(tail.title, tail.code);

      const ttsCues = parseTtsBlockFromOutput(norm);
      if (ttsCues && ttsCues.length > 0) {
        const ttsRes = await synthesizeAndLoadVideoTts(ttsCues);
        if (ttsRes.ok) {
          toast(`Assembled video + ${ttsRes.tracks} TTS track(s)!`, 'ok', 3500);
        }
      } else {
        toast(`Assembled ${mountRes.count} assets into Video Studio! Tap REC.`, 'ok', 3500);
      }

      cinemaEngine.sanitizeScene();
      finishVideoBuild();
      const btnPlay = document.getElementById('btn-vid-play');
      if (btnPlay) btnPlay.textContent = 'Pause';
      setStatus('Video Ready', 'ok');
      closeOverlay();
    } catch (err) {
      if (err.name === 'AbortError') {
        setBanner('Video assembly cancelled.', 'warn');
        setStatus('Cancelled', 'warn');
      } else {
        setBanner(`Assembly error: ${err.message}`, 'err');
        toast(`Assembly error: ${err.message}`, 'err', 4200);
        addLog('ERR', `[Asset Studio] Assembly failed: ${err.message}`, err.stack || '');
      }
    } finally {
      running = false;
      abortCtrl = null;
      render();
    }
  }

  async function runPlanAndBuild(storyOverride = null) {
    if (getSettings().keys.length === 0) {
      toast('Add a Gemini API key in Settings first.', 'warn');
      switchTab('settings');
      closeOverlay();
      return;
    }
    if (running || getIsBusy()) {
      toast('Wait for the current task to finish first.', 'warn');
      return;
    }

    const story = String(storyOverride ?? promptEl?.value ?? project.prompt ?? '').trim();
    if (!story) {
      toast('Describe your multi-object video scene first.', 'warn');
      return;
    }

    running = true;
    abortCtrl = new AbortController();
    project = makeEmptyProject();
    project.prompt = story;
    if (promptEl) promptEl.value = story;
    scheduleSave();
    render();

    try {
      const plan = await planAssetsWithGemini(story, abortCtrl.signal);
      project.title = plan.title;
      project.assets = plan.assets;
      scheduleSave();
      render();

      for (let i = 0; i < project.assets.length; i++) {
        if (abortCtrl.signal.aborted) break;
        await buildSingleAssetWithGemini(project.assets[i], abortCtrl.signal, `${i + 1}/${project.assets.length} `);
      }

      if (!abortCtrl.signal.aborted) {
        const { ready, total } = getProgressSummary();
        setStatus(`${ready}/${total} Assets Ready`, ready === total ? 'ok' : 'warn');
        openOverlay();
        toast(`All ${ready}/${total} assets finished! Inspect, refine, or Assemble Video.`, 'ok', 4200);
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        setBanner('Asset pipeline stopped. You can resume with Build Pending.', 'warn');
        setStatus('Cancelled', 'warn');
      } else {
        setBanner(`Asset pipeline error: ${err.message}`, 'err');
        toast(`Asset error: ${err.message}`, 'err', 4200);
        addLog('ERR', `[Asset Studio] Plan/build error: ${err.message}`, err.stack || '');
      }
    } finally {
      running = false;
      abortCtrl = null;
      render();
    }
  }

  async function runBuildPending(onlyAssetId = null) {
    if (getSettings().keys.length === 0) {
      toast('Add a Gemini API key in Settings first.', 'warn');
      switchTab('settings');
      closeOverlay();
      return;
    }
    if (running || getIsBusy()) {
      toast('Wait for the current task to finish first.', 'warn');
      return;
    }

    const targets = onlyAssetId
      ? project.assets.filter((a) => a.id === onlyAssetId)
      : project.assets.filter((a) => a.status !== 'ready');
    if (targets.length === 0) {
      toast('No pending assets to build.', 'ok');
      return;
    }

    running = true;
    abortCtrl = new AbortController();
    render();
    try {
      for (let i = 0; i < targets.length; i++) {
        if (abortCtrl.signal.aborted) break;
        await buildSingleAssetWithGemini(targets[i], abortCtrl.signal, targets.length > 1 ? `${i + 1}/${targets.length} ` : '');
      }
      if (!abortCtrl.signal.aborted) {
        const { ready, total } = getProgressSummary();
        openOverlay();
        toast(`${ready}/${total} assets ready!`, 'ok', 3200);
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        setBanner('Stopped. Remaining assets stay pending.', 'warn');
      } else {
        setBanner(`Build error: ${err.message}`, 'err');
      }
    } finally {
      running = false;
      abortCtrl = null;
      render();
    }
  }

  function openRefineForAsset(assetId) {
    const asset = findAsset(assetId);
    if (!asset) return;
    refineTargetId = asset.id;
    openOverlay();
    if (refinePanelEl) refinePanelEl.style.display = 'flex';
    if (refineTitleEl) refineTitleEl.textContent = `Refine "${asset.name}"`;
    if (refineInputEl) {
      refineInputEl.value = '';
      setTimeout(() => refineInputEl.focus(), 100);
    }
  }

  // Wire UI listeners (all strictly isolated to new elements)
  btnVidAssets?.addEventListener('click', () => openOverlay());
  btnRailAssets?.addEventListener('click', () => openOverlay());
  btnClose?.addEventListener('click', () => closeOverlay());
  btnPlanBuild?.addEventListener('click', () => runPlanAndBuild());
  btnBuildPending?.addEventListener('click', () => runBuildPending());
  btnStop?.addEventListener('click', () => { abortCtrl?.abort(); });
  btnAssemble?.addEventListener('click', () => assembleVideo(true));
  btnAssembleOnly?.addEventListener('click', () => assembleVideo(false));
  btnInjectCurrent?.addEventListener('click', () => injectAndIntegrateWithVideo(null, true));
  btnClearProject?.addEventListener('click', () => {
    if (running) abortCtrl?.abort();
    project = makeEmptyProject();
    activeAssetId = null;
    inspectActiveId = null;
    refineTargetId = null;
    if (promptEl) promptEl.value = '';
    if (refinePanelEl) refinePanelEl.style.display = 'none';
    scheduleSave();
    render();
    toast('Asset Studio project cleared.', 'ok', 2000);
  });

  promptEl?.addEventListener('input', () => {
    project.prompt = promptEl.value;
    scheduleSave();
  });

  btnAddManualToggle?.addEventListener('click', () => {
    if (!manualFormEl) return;
    const open = manualFormEl.style.display !== 'none';
    manualFormEl.style.display = open ? 'none' : 'flex';
  });

  btnManualSave?.addEventListener('click', () => {
    const name = manualNameEl?.value?.trim();
    const role = manualRoleEl?.value || 'prop';
    const prompt = manualPromptEl?.value?.trim() || name;
    if (!name) { toast('Enter an asset name first.', 'warn'); return; }
    project.assets.push({
      id: makeAssetId(),
      codeId: generateLookupId('AST'),
      name,
      stateKey: ensureUniqueKey(name),
      role,
      prompt,
      status: 'pending',
      steps: [],
      meshCount: 0,
      triCount: 0,
      bounds: null,
      previewDataUrl: '',
      lastError: '',
      updatedAt: Date.now()
    });
    if (manualNameEl) manualNameEl.value = '';
    if (manualPromptEl) manualPromptEl.value = '';
    if (manualFormEl) manualFormEl.style.display = 'none';
    scheduleSave();
    render();
    toast(`Added "${name}" to Asset List.`, 'ok', 2200);
  });

  listEl?.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id;
    if (act === 'copy-id') {
      const a = findAsset(id);
      const val = a?.codeId || a?.id || id;
      const ok = await copyAssetText(val);
      toast(ok ? `Copied Asset ID: ${val}` : val, 'ok', 2200);
    } else if (act === 'inspect') {
      await loadAssetIntoBuilder(id, { switchToBuilder: true, closeOverlay: true });
    } else if (act === 'refine') {
      openRefineForAsset(id);
    } else if (act === 'inject') {
      await injectAndIntegrateWithVideo([id], true);
    } else if (act === 'rebuild') {
      await runBuildPending(id);
    } else if (act === 'delete') {
      const removed = project.assets.find((a) => a.id === id);
      if (removed?.sourceType === 'glb' && removed?.glbId) {
        deleteGlbBlob(removed.glbId).catch(() => {});
      }
      project.assets = project.assets.filter((a) => a.id !== id);
      if (inspectActiveId === id) inspectActiveId = null;
      if (activeAssetId === id) activeAssetId = null;
      scheduleSave();
      render();
    }
  });

  btnSubtabAssets?.addEventListener('click', () => setOverlaySubtab('assets'));
  btnSubtabVault?.addEventListener('click', () => setOverlaySubtab('vault'));

  btnRefineCancel?.addEventListener('click', () => {
    refineTargetId = null;
    if (refinePanelEl) refinePanelEl.style.display = 'none';
  });
  btnRefineSend?.addEventListener('click', () => {
    if (refineTargetId) refineAssetWithGemini(refineTargetId, refineInputEl?.value || '');
  });

  btnInspectRefine?.addEventListener('click', () => {
    if (inspectActiveId) openRefineForAsset(inspectActiveId);
  });
  btnInspectBack?.addEventListener('click', () => openOverlay());

  // Slash-command interceptors (document capture phase — zero edits to existing build/video functions!)
  const bindSlashInterceptor = (btnId, inputId) => {
    const inp = document.getElementById(inputId);
    if (!inp) return;
    document.addEventListener('click', (ev) => {
      const hit = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest(`#${btnId}`) : null;
      if (!hit) return;
      const hunyuanCmd = parseHunyuanSlashCommand(inp.value);
      if (hunyuanCmd) {
        ev.stopImmediatePropagation();
        ev.preventDefault();
        inp.value = '';
        if (typeof onHunyuanQuickCommand === 'function') {
          onHunyuanQuickCommand(hunyuanCmd.prompt);
        } else {
          switchTab('settings');
          toast('Configure your Kaggle Hunyuan3D 2.1 URL in Settings first.', 'info', 3000);
        }
        return;
      }
      const hybridCmd = parseHybridSlashCommand(inp.value);
      if (hybridCmd) {
        ev.stopImmediatePropagation();
        ev.preventDefault();
        if (!hybridCmd.prompt) {
          openOverlay('');
          setOverlaySubtab('assets');
          setBanner('Hybrid mode: Build your base video first (e.g. sea/sky), then add sculpted objects with /add-asset <object>!', 'info');
          toast('Hybrid mode ready! Type /hybrid-video <base scene prompt>.', 'ok', 3200);
          return;
        }
        inp.value = '';
        if (typeof runBaseVideoFromPrompt === 'function') {
          runBaseVideoFromPrompt(hybridCmd.prompt, { hybrid: true });
          toast('Hybrid Video-First started! Once ready, use /add-asset to sculpt & add objects.', 'ok', 3800);
        } else {
          openOverlay(hybridCmd.prompt);
          setBanner('Hybrid mode: switch to Video tab to build the base scene first, then sculpt objects here with /add-asset.', 'info');
        }
        return;
      }
      const addCmd = parseAddAssetSlashCommand(inp.value);
      if (addCmd) {
        ev.stopImmediatePropagation();
        ev.preventDefault();
        inp.value = '';
        openOverlay(addCmd.prompt);
        setOverlaySubtab('assets');
        runAddAssetsFlow(addCmd.prompt);
        return;
      }
      const cmd = parseAssetSlashCommand(inp.value);
      if (!cmd) return;
      ev.stopImmediatePropagation();
      ev.preventDefault();
      if (!cmd.prompt) {
        openOverlay('');
        setOverlaySubtab('assets');
        toast('Asset-First Video Studio opened! Enter your story prompt.', 'ok', 2800);
        return;
      }
      inp.value = '';
      openOverlay(cmd.prompt);
      setOverlaySubtab('assets');
      runPlanAndBuild(cmd.prompt);
    }, true);
  };
  bindSlashInterceptor('btn-send', 'prompt-input');
  bindSlashInterceptor('btn-vid-send', 'vid-prompt-input');

  // Hydrate persisted project from IndexedDB
  loadPersistedProject().then((saved) => {
    if (saved && Array.isArray(saved.assets)) {
      project = saved;
      let backfilled = false;
      // Reset stale building state after restart & backfill short AST-XXXXXX lookup IDs
      for (const a of project.assets) {
        if (a.status === 'building') a.status = a.steps?.length > 0 ? 'ready' : 'pending';
        if (!a.codeId) { a.codeId = generateLookupId('AST'); backfilled = true; }
      }
      if (backfilled) scheduleSave();
    }
    render();
  });

  // Additive MCP bridge methods (for Gemini Tasks Mode 2)
  const mcpMethods = {
    assetStudioGetContract() {
      const summary = getProgressSummary();
      return {
        ok: true,
        contract: ASSET_STUDIO_CONTRACT,
        projectTitle: project.title,
        projectPrompt: project.prompt,
        progress: summary,
        assets: project.assets.map((a) => ({
          id: a.id,
          codeId: a.codeId || '',
          name: a.name,
          stateKey: a.stateKey,
          role: a.role,
          status: a.status,
          stepCount: a.steps?.length || 0,
          meshCount: a.meshCount || 0,
          triCount: a.triCount || 0
        }))
      };
    },
    assetStudioInit(prompt = '', clearExisting = true) {
      if (clearExisting) {
        project = makeEmptyProject();
        activeAssetId = null;
        inspectActiveId = null;
      }
      if (prompt) project.prompt = String(prompt).trim();
      if (promptEl && project.prompt) promptEl.value = project.prompt;
      scheduleSave();
      render();
      return { ok: true, projectId: project.id, prompt: project.prompt, assetCount: project.assets.length };
    },
    assetStudioSaveAsset({ id, name, role, prompt, status } = {}) {
      const cleanName = String(name || '').trim();
      if (!cleanName) return { ok: false, error: 'name is required.' };
      let asset = id ? findAsset(id) : findAsset(cleanName);
      if (asset) {
        asset.name = cleanName;
        if (role) asset.role = String(role).trim();
        if (prompt) asset.prompt = String(prompt).trim();
        if (status && ['pending', 'building', 'ready', 'error'].includes(status)) asset.status = status;
        asset.updatedAt = Date.now();
      } else {
        asset = {
          id: makeAssetId(),
          codeId: generateLookupId('AST'),
          name: cleanName,
          stateKey: ensureUniqueKey(cleanName),
          role: String(role || 'prop').trim(),
          prompt: String(prompt || cleanName).trim(),
          status: status && ['pending', 'building', 'ready', 'error'].includes(status) ? status : 'pending',
          steps: [],
          meshCount: 0,
          triCount: 0,
          bounds: null,
          previewDataUrl: '',
          lastError: '',
          updatedAt: Date.now()
        };
        project.assets.push(asset);
      }
      scheduleSave();
      render();
      return { ok: true, id: asset.id, codeId: asset.codeId || '', name: asset.name, stateKey: asset.stateKey, status: asset.status };
    },
    assetStudioList() {
      const summary = getProgressSummary();
      return {
        ok: true,
        projectTitle: project.title,
        projectPrompt: project.prompt,
        progress: summary,
        assets: project.assets.map((a) => ({
          id: a.id,
          codeId: a.codeId || '',
          name: a.name,
          stateKey: a.stateKey,
          role: a.role,
          prompt: a.prompt,
          status: a.status,
          stepCount: a.steps?.length || 0,
          meshCount: a.meshCount || 0,
          triCount: a.triCount || 0,
          bounds: a.bounds || null
        }))
      };
    },
    async assetStudioLoadAsset(assetId) {
      return await loadAssetIntoBuilder(assetId, { switchToBuilder: true, captureThumb: true });
    },
    async assetStudioBuildStep({ assetId, title, code, resetAsset = false } = {}) {
      const asset = findAsset(assetId);
      if (!asset) return { ok: false, error: `Asset not found: ${assetId}` };
      const cleanTitle = String(title || '').trim() || `Step ${(asset.steps?.length || 0) + 1}`;
      const cleanCode = sanitizeStepCode(String(code || ''));
      if (!cleanCode) return { ok: false, error: 'code is required.' };

      switchTab('builder');
      if (resetAsset || activeAssetId !== asset.id) {
        if (resetAsset) {
          asset.steps = [];
          clearSceneRoot();
          getExecutedSteps().length = 0;
          activeAssetId = asset.id;
        } else {
          await loadAssetIntoBuilder(asset.id, { switchToBuilder: false, captureThumb: false });
        }
      }

      asset.status = 'building';
      inspectActiveId = asset.id;
      const executedRef = getExecutedSteps();
      const stepObj = {
        id: `ast_${asset.id}_${asset.steps.length}`,
        title: cleanTitle,
        code: cleanCode,
        status: 'running',
        error: '',
        meshesAdded: 0,
        ms: 0
      };
      executedRef.push(stepObj);
      const ok = await executeProceduralStep(stepObj, 80, true, true);
      if (ok) {
        asset.steps.push({ title: cleanTitle, code: cleanCode });
        asset.lastError = '';
      } else {
        asset.lastError = stepObj.error || 'Step failed';
      }
      const stats = computeSceneStats();
      asset.meshCount = stats.meshes;
      asset.triCount = stats.tris;
      asset.bounds = normalizeAndMeasureGroup(THREE, buildRoot);
      asset.updatedAt = Date.now();
      setCodeEditorValue(asset.steps.map((s) => `// @step: ${s.title}\n${s.code}\n// @end`).join('\n\n'));
      scheduleSave();
      render();
      return {
        ok,
        assetId: asset.id,
        name: asset.name,
        stepCount: asset.steps.length,
        meshesAdded: stepObj.meshesAdded || 0,
        meshesTotal: stats.meshes,
        bounds: getSceneBoxSummary(),
        stateSummary: inspectStateSummary(getProcState()),
        error: stepObj.error || ''
      };
    },
    assetStudioFinishAsset(assetId) {
      const asset = findAsset(assetId);
      if (!asset) return { ok: false, error: `Asset not found: ${assetId}` };
      snapAllAnimations();
      if (buildRoot.children.length > 0 && activeAssetId === asset.id) {
        frameObject(buildRoot, true);
        asset.previewDataUrl = captureBuilderThumbnail(192);
        const stats = computeSceneStats();
        asset.meshCount = stats.meshes;
        asset.triCount = stats.tris;
        asset.bounds = normalizeAndMeasureGroup(THREE, buildRoot);
      }
      asset.status = (asset.steps?.length || 0) > 0 ? 'ready' : 'error';
      asset.updatedAt = Date.now();
      scheduleSave();
      render();
      const summary = getProgressSummary();
      const msg = summary.allReady
        ? `Asset "${asset.name}" finished. ALL ${summary.total} ASSETS ARE READY! Ask the user to inspect/refine any item or call asset_studio_assemble_video.`
        : `Asset "${asset.name}" saved (${summary.ready}/${summary.total} ready). Continue building the remaining assets one by one.`;
      toast(summary.allReady ? `All ${summary.total} assets ready!` : `Saved asset: ${asset.name}`, 'ok', 3000);
      return { ok: asset.status === 'ready', assetId: asset.id, name: asset.name, status: asset.status, progress: summary, message: msg };
    },
    async assetStudioAssembleVideo() {
      const res = await mountSavedAssetsIntoVideoScene();
      if (res.ok) {
        toast(`Mounted ${res.count} saved assets into Video Studio!`, 'ok', 3000);
      }
      return {
        ...res,
        instruction: res.ok
          ? 'All saved assets are mounted on state.assets.<stateKey>. Now call run_video_step ONLY for sky/lighting/environment/Reflector/fog/bloom/particles/positioning/camera/setOnFrame animation, optional add_video_tts, then finish_video_build.'
          : ''
      };
    },
    async assetStudioInjectToVideo({ assetIds = null, includeAlreadyMounted = false } = {}) {
      const res = await injectAssetsIntoCurrentVideo(assetIds, { includeAlreadyMounted: !!includeAlreadyMounted });
      if (res.ok) {
        toast(`Injected ${res.count} asset(s) into existing Video Studio scene!`, 'ok', 3200);
      }
      return {
        ...res,
        instruction: res.ok
          ? 'Non-destructively injected into the EXISTING live Video Studio scene (existing waves/sky/lights/camera preserved!). Now call run_video_step to position, ground/float, scale, and animate ONLY these new state.assets.<stateKey> groups using helpers.addOnFrame((dt, elapsed) => { ... }) — DO NOT call clearVideoScene or overwrite helpers.setOnFrame!'
          : ''
      };
    },
    async hunyuanImportGlb(args = {}) {
      return await importGlbAsset(args);
    }
  };

  function getAssetsSummaryForVault() {
    return project.assets.map((a) => ({
      id: a.id,
      codeId: a.codeId || '',
      name: a.name,
      stateKey: a.stateKey,
      role: a.role,
      status: a.status,
      stepCount: a.steps?.length || 0,
      meshCount: a.meshCount || 0,
      triCount: a.triCount || 0,
      updatedAt: a.updatedAt || 0
    }));
  }

  function getAssetFullById(idOrName) {
    const a = findAsset(idOrName);
    if (!a) return null;
    return {
      id: a.id,
      codeId: a.codeId || '',
      name: a.name,
      stateKey: a.stateKey,
      role: a.role,
      prompt: a.prompt,
      status: a.status,
      sourceType: a.sourceType || 'procedural',
      steps: a.steps || [],
      meshCount: a.meshCount || 0,
      triCount: a.triCount || 0,
      bounds: a.bounds || null,
      lastError: a.lastError || '',
      updatedAt: a.updatedAt || 0
    };
  }

  return {
    openOverlay,
    closeOverlay,
    setOverlaySubtab,
    isOverlayOpen: () => overlayOpen,
    importGlbAsset,
    getAssetsSummaryForVault,
    getAssetFullById,
    mcpMethods,
    render
  };
}
