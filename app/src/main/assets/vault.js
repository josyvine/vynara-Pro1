/**
 * Vynara Pro — Persistent Local Vault & Lookup ID Manager (Strictly Additive)
 *
 * Saves generated Video Studio sessions (VID-XXXXXX), 3D Builder sessions (BLD-XXXXXX),
 * procedural step logic/code, linked Asset Studio references, TTS cue metadata, and
 * diagnostic logs into IndexedDB so nothing is lost when Android kills/reloads the app
 * during free-tier cooldowns or when switching Gmail accounts in Gemini Tasks.
 */

const VAULT_DB_NAME = 'vynara_vault_v1';
const VAULT_DB_VERSION = 1;
const STORE_RECORDS = 'records';
const STORE_META = 'meta';
const META_ACTIVE_KEY = 'active_session';

const MAX_VIDEO_SAVES = 40;
const MAX_BUILDER_SAVES = 30;
const MAX_LOGS_PER_SAVE = 160;

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateLookupId(prefix = 'VID') {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return `${prefix}-${code}`;
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtRelativeTime(ts) {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function estimateBytes(obj) {
  try { return JSON.stringify(obj).length; } catch { return 0; }
}

function fmtKb(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function openVaultDb() {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      const req = indexedDB.open(VAULT_DB_NAME, VAULT_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_RECORDS)) {
          db.createObjectStore(STORE_RECORDS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetAll() {
  const db = await openVaultDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_RECORDS, 'readonly');
      const req = tx.objectStore(STORE_RECORDS).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch { resolve([]); }
  });
}

async function idbPut(record) {
  const db = await openVaultDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_RECORDS, 'readwrite');
      tx.objectStore(STORE_RECORDS).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}

async function idbDelete(id) {
  const db = await openVaultDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_RECORDS, 'readwrite');
      tx.objectStore(STORE_RECORDS).delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}

async function idbGetMeta(key) {
  const db = await openVaultDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function idbPutMeta(key, val) {
  const db = await openVaultDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put(val, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}

export function createVaultManager(deps) {
  const {
    renderer,
    scene,
    camera,
    viewportEl,
    cinemaEngine,
    getDiagLogs,
    getExecutedSteps,
    getVideoQualityMode,
    getTtsCuesSnapshot,
    getAssetPipeline,
    runVideoStepRaw,
    finishVideoBuildRaw,
    loadBuilderStepsRaw,
    switchTab,
    toast,
    addLog,
    getIsVideoActive
  } = deps;

  let records = [];
  let activeVideoId = null;
  let activeBuilderId = null;
  let saveVideoTimer = null;
  let saveBuilderTimer = null;
  let currentPromptHint = '';
  let hydrated = false;

  const listEl = document.getElementById('vault-list');
  const statsEl = document.getElementById('vault-stats-line');
  const detailEl = document.getElementById('vault-detail-panel');
  const detailTitleEl = document.getElementById('vault-detail-title');
  const detailBodyEl = document.getElementById('vault-detail-body');
  const btnDetailClose = document.getElementById('btn-vault-detail-close');
  const btnClearVideos = document.getElementById('btn-vault-clear-videos');
  const btnClearBuilders = document.getElementById('btn-vault-clear-builders');
  const btnSaveNow = document.getElementById('btn-vault-save-now');
  const vaultTabBadge = document.getElementById('vault-tab-badge');
  const activeIdChip = document.getElementById('vid-active-id-chip');

  function captureThumb(maxDim = 180) {
    try {
      const c = viewportEl?.querySelector('canvas');
      if (!c || c.width === 0 || c.height === 0) return '';
      if (getIsVideoActive?.()) {
        cinemaEngine.tickAndRender(0);
      } else {
        renderer.render(scene, camera);
      }
      const scale = Math.min(1, maxDim / Math.max(c.width, c.height));
      const w = Math.max(64, Math.round(c.width * scale));
      const h = Math.max(64, Math.round(c.height * scale));
      const tmp = document.createElement('canvas');
      tmp.width = w;
      tmp.height = h;
      const ctx = tmp.getContext('2d');
      ctx.fillStyle = '#090c12';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(c, 0, 0, w, h);
      return tmp.toDataURL('image/jpeg', 0.72);
    } catch {
      return '';
    }
  }

  function snapshotLogs() {
    const all = typeof getDiagLogs === 'function' ? getDiagLogs() : [];
    return all.slice(-MAX_LOGS_PER_SAVE).map((l) => ({
      ts: l.ts || '',
      cat: l.cat || 'SYS',
      msg: String(l.msg || '').slice(0, 320),
      detail: l.detail ? String(l.detail).slice(0, 600) : ''
    }));
  }

  function findRecord(id) {
    if (!id) return null;
    const norm = String(id).trim().toUpperCase();
    return records.find((r) => String(r.id).toUpperCase() === norm) || null;
  }

  function upsertInMemory(rec) {
    const idx = records.findIndex((r) => r.id === rec.id);
    if (idx >= 0) records[idx] = rec;
    else records.unshift(rec);
    records.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async function pruneLimits() {
    const vids = records.filter((r) => r.kind === 'video').sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (vids.length > MAX_VIDEO_SAVES) {
      for (const old of vids.slice(MAX_VIDEO_SAVES)) {
        await idbDelete(old.id);
        records = records.filter((r) => r.id !== old.id);
      }
    }
    const blds = records.filter((r) => r.kind === 'builder').sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (blds.length > MAX_BUILDER_SAVES) {
      for (const old of blds.slice(MAX_BUILDER_SAVES)) {
        await idbDelete(old.id);
        records = records.filter((r) => r.id !== old.id);
      }
    }
  }

  function updateActiveChip() {
    if (activeIdChip) {
      const idToShow = activeVideoId || '';
      activeIdChip.textContent = idToShow;
      activeIdChip.style.display = idToShow ? 'inline-flex' : 'none';
      activeIdChip.title = idToShow ? `Current Video ID: ${idToShow} (tap to copy)` : '';
    }
    if (vaultTabBadge) {
      const total = records.length;
      vaultTabBadge.textContent = total > 0 ? String(total) : '';
      vaultTabBadge.style.display = total > 0 ? 'inline-flex' : 'none';
    }
  }

  async function saveActiveMeta() {
    await idbPutMeta(META_ACTIVE_KEY, {
      activeVideoId,
      activeBuilderId,
      updatedAt: Date.now()
    });
    updateActiveChip();
  }

  function setPromptHint(promptText) {
    const clean = String(promptText || '').trim();
    if (clean) currentPromptHint = clean.slice(0, 400);
  }

  function ensureActiveVideoId() {
    if (!activeVideoId) activeVideoId = generateLookupId('VID');
    updateActiveChip();
    return activeVideoId;
  }

  function startNewVideoSession(promptText = '') {
    activeVideoId = generateLookupId('VID');
    if (promptText) currentPromptHint = String(promptText).trim().slice(0, 400);
    saveActiveMeta().catch(() => {});
    return activeVideoId;
  }

  function clearActiveVideoPointer() {
    // Leaves previously saved VID-... intact in Vault History so user never loses work!
    activeVideoId = null;
    saveActiveMeta().catch(() => {});
  }

  function startNewBuilderSession() {
    activeBuilderId = generateLookupId('BLD');
    saveActiveMeta().catch(() => {});
    return activeBuilderId;
  }

  function clearActiveBuilderPointer() {
    activeBuilderId = null;
    saveActiveMeta().catch(() => {});
  }

  async function persistVideoNow(opts = {}) {
    const steps = (cinemaEngine.executedSteps || []).map((s) => ({
      title: s.title || 'Layer',
      code: String(s.code || ''),
      status: s.status || 'done',
      ms: s.ms || 0
    }));
    if (steps.length === 0) return null;

    const id = ensureActiveVideoId();
    const existing = findRecord(id);
    const assetInfo = cinemaEngine.state?.assetInfo || {};
    const mountedAssets = Object.keys(assetInfo).map((stateKey) => ({
      stateKey,
      name: assetInfo[stateKey]?.name || stateKey,
      role: assetInfo[stateKey]?.role || 'prop'
    }));

    const firstStepTitle = steps[0]?.title || 'Video Scene';
    const title = String(opts.title || existing?.title || currentPromptHint?.slice(0, 42) || firstStepTitle).trim();
    const thumbDataUrl = opts.captureThumb ? (captureThumb(180) || existing?.thumbDataUrl || '') : (existing?.thumbDataUrl || '');

    const rec = {
      id,
      kind: 'video',
      title,
      prompt: currentPromptHint || existing?.prompt || title,
      mode: getVideoQualityMode?.() || existing?.mode || 'fast',
      steps,
      mountedAssets,
      ttsCues: typeof getTtsCuesSnapshot === 'function' ? getTtsCuesSnapshot() : (existing?.ttsCues || []),
      logs: snapshotLogs(),
      thumbDataUrl,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now()
    };

    upsertInMemory(rec);
    await idbPut(rec);
    await saveActiveMeta();
    await pruneLimits();
    render();
    return rec;
  }

  function schedulePersistVideo(opts = {}) {
    if (saveVideoTimer) clearTimeout(saveVideoTimer);
    saveVideoTimer = setTimeout(() => { persistVideoNow(opts).catch(() => {}); }, 250);
  }

  async function persistBuilderNow(opts = {}) {
    const rawSteps = typeof getExecutedSteps === 'function' ? getExecutedSteps() : [];
    const steps = rawSteps.filter((s) => s && s.code && s.status === 'done').map((s) => ({
      title: s.title || 'Step',
      code: String(s.code || ''),
      status: s.status || 'done',
      ms: s.ms || 0
    }));
    if (steps.length === 0) return null;

    if (!activeBuilderId) activeBuilderId = generateLookupId('BLD');
    const existing = findRecord(activeBuilderId);
    const title = String(opts.title || existing?.title || steps[0]?.title || '3D Model').trim();
    const thumbDataUrl = opts.captureThumb ? (captureThumb(180) || existing?.thumbDataUrl || '') : (existing?.thumbDataUrl || '');

    const rec = {
      id: activeBuilderId,
      kind: 'builder',
      title,
      prompt: existing?.prompt || title,
      steps,
      logs: snapshotLogs(),
      thumbDataUrl,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now()
    };

    upsertInMemory(rec);
    await idbPut(rec);
    await saveActiveMeta();
    await pruneLimits();
    render();
    return rec;
  }

  function schedulePersistBuilder(opts = {}) {
    if (saveBuilderTimer) clearTimeout(saveBuilderTimer);
    saveBuilderTimer = setTimeout(() => { persistBuilderNow(opts).catch(() => {}); }, 300);
  }

  async function restoreVideoRecord(record) {
    if (!record || record.kind !== 'video') return { ok: false, error: 'Video record not found.' };
    switchTab('video');
    cinemaEngine.clearScene();
    activeVideoId = record.id;
    currentPromptHint = record.prompt || record.title || '';

    // 1. Remount any linked saved assets referenced by this video FIRST (if they still exist in Asset Studio)
    const pipe = typeof getAssetPipeline === 'function' ? getAssetPipeline() : null;
    const mountedNames = Array.isArray(record.mountedAssets) ? record.mountedAssets : [];
    const stepList = Array.isArray(record.steps) ? record.steps : [];

    // Reconstruct in order: mount steps invoke Asset Studio injection, normal steps invoke runVideoStepRaw
    let restoredSteps = 0;
    let errors = 0;
    for (const s of stepList) {
      const mountMatch = String(s.title || '').match(/^(?:Mounted|Injected) Asset:\s*([^(]+)/i);
      if (mountMatch && pipe?.mcpMethods?.assetStudioInjectToVideo) {
        const assetName = mountMatch[1].trim();
        const mRes = await pipe.mcpMethods.assetStudioInjectToVideo({ assetIds: [assetName], includeAlreadyMounted: true });
        if (mRes?.ok) { restoredSteps++; continue; }
      }
      if (String(s.code || '').trim() && !String(s.code).startsWith('// Loaded ') && !String(s.code).startsWith('// Non-destructively mounted ')) {
        const res = await runVideoStepRaw(s.title || 'Restored Layer', s.code);
        if (res?.ok) restoredSteps++;
        else errors++;
      }
    }

    cinemaEngine.sanitizeScene();
    finishVideoBuildRaw?.();
    await saveActiveMeta();
    updateActiveChip();
    addLog('PROC', `[Vault] Restored Video ${record.id} ("${record.title}") — ${restoredSteps} layer(s), ${errors} error(s).`);
    return {
      ok: true,
      id: record.id,
      kind: 'video',
      title: record.title,
      restoredSteps,
      errors,
      mountedAssets: mountedNames.length,
      ttsCues: record.ttsCues || []
    };
  }

  async function restoreBuilderRecord(record) {
    if (!record || record.kind !== 'builder') return { ok: false, error: 'Builder record not found.' };
    switchTab('builder');
    activeBuilderId = record.id;
    const ok = await loadBuilderStepsRaw(record.steps || []);
    await saveActiveMeta();
    addLog('PROC', `[Vault] Restored Builder ${record.id} ("${record.title}") — ${record.steps?.length || 0} step(s).`);
    return { ok, id: record.id, kind: 'builder', title: record.title, steps: record.steps?.length || 0 };
  }

  async function copyTextToClipboard(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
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
    } catch {
      return false;
    }
  }

  function showRecordDetails(rec) {
    if (!detailEl || !detailTitleEl || !detailBodyEl) return;
    detailTitleEl.textContent = `${rec.id} — ${rec.title}`;
    const stepsTxt = (rec.steps || []).map((s, i) => `### Step ${i + 1}: ${s.title}\n${s.code || ''}`).join('\n\n');
    const logsTxt = (rec.logs || []).slice(-60).map((l) => `[${l.ts}] ${l.cat}: ${l.msg}`).join('\n');
    const ttsTxt = Array.isArray(rec.ttsCues) && rec.ttsCues.length > 0
      ? `\n\n--- TTS CUES ---\n${JSON.stringify(rec.ttsCues, null, 2)}`
      : '';
    detailBodyEl.textContent = `PROMPT: ${rec.prompt || '(none)'}\nUPDATED: ${new Date(rec.updatedAt || Date.now()).toLocaleString()}${ttsTxt}\n\n--- SAVED LOGIC (${rec.steps?.length || 0} steps) ---\n${stepsTxt}\n\n--- SAVED LOGS (${rec.logs?.length || 0}) ---\n${logsTxt}`;
    detailEl.style.display = 'flex';
  }

  function render() {
    updateActiveChip();
    const pipe = typeof getAssetPipeline === 'function' ? getAssetPipeline() : null;
    const savedAssets = pipe?.getAssetsSummaryForVault?.() || [];
    const videos = records.filter((r) => r.kind === 'video');
    const builders = records.filter((r) => r.kind === 'builder');
    const totalBytes = estimateBytes(records);

    if (statsEl) {
      statsEl.textContent = `${videos.length} video(s) · ${savedAssets.length} asset(s) · ${builders.length} model(s) · ~${fmtKb(totalBytes)} local`;
    }
    if (!listEl) return;

    const cards = [];
    for (const r of records) {
      const thumb = r.thumbDataUrl
        ? `<img class="asset-thumb" src="${r.thumbDataUrl}" alt="${escHtml(r.title)}" />`
        : `<div class="asset-thumb asset-thumb-placeholder"><span>${r.kind === 'video' ? 'VID' : '3D'}</span></div>`;
      const isCurrent = (r.kind === 'video' && r.id === activeVideoId) || (r.kind === 'builder' && r.id === activeBuilderId);
      const kindCls = r.kind === 'video' ? 'busy' : 'pending';
      cards.push(`
        <div class="asset-card ${isCurrent ? 'selected' : ''}">
          <div class="asset-card-top">
            ${thumb}
            <div class="asset-card-meta">
              <div class="asset-card-title-row">
                <span class="asset-card-name">${escHtml(r.title)}</span>
                <span class="asset-badge ${kindCls}">${escHtml(r.id)}</span>
              </div>
              <div class="asset-card-sub">${escHtml(r.kind.toUpperCase())} · ${r.steps?.length || 0} steps · ${r.logs?.length || 0} logs · ${fmtRelativeTime(r.updatedAt)}</div>
              <div class="asset-card-prompt">${escHtml(r.prompt || '')}</div>
            </div>
          </div>
          <div class="asset-card-actions vault-card-actions">
            <button type="button" class="btn asset-act-btn" data-vact="copy" data-id="${escHtml(r.id)}">Copy ID</button>
            <button type="button" class="btn asset-act-btn asset-act-inject" data-vact="restore" data-id="${escHtml(r.id)}">Restore</button>
            <button type="button" class="btn asset-act-btn" data-vact="logs" data-id="${escHtml(r.id)}">Code/Log</button>
            <button type="button" class="btn asset-act-btn asset-act-del" data-vact="delete" data-id="${escHtml(r.id)}">Delete</button>
          </div>
        </div>`);
    }

    if (cards.length === 0) {
      listEl.innerHTML = `<div class="asset-empty">No saved videos or builder models yet.<br/>Every generated video and 3D model is auto-saved here with a Lookup ID (<code>VID-…</code> / <code>BLD-…</code>), full logic &amp; logs so you can resume after free-tier limits or on another Gmail account.</div>`;
    } else {
      listEl.innerHTML = cards.join('');
    }
  }

  // Event listeners
  btnDetailClose?.addEventListener('click', () => {
    if (detailEl) detailEl.style.display = 'none';
  });
  btnSaveNow?.addEventListener('click', async () => {
    const v = await persistVideoNow({ captureThumb: true });
    const b = await persistBuilderNow({ captureThumb: true });
    if (v || b) toast(`Saved ${(v?.id || b?.id)} to local Vault!`, 'ok', 2600);
    else toast('Build a video or 3D model first to save.', 'warn', 2400);
  });
  btnClearVideos?.addEventListener('click', async () => {
    const vids = records.filter((r) => r.kind === 'video');
    for (const v of vids) await idbDelete(v.id);
    records = records.filter((r) => r.kind !== 'video');
    if (activeVideoId) clearActiveVideoPointer();
    render();
    toast(`Cleared ${vids.length} saved video(s). Saved Assets kept intact!`, 'ok', 3000);
  });
  btnClearBuilders?.addEventListener('click', async () => {
    const blds = records.filter((r) => r.kind === 'builder');
    for (const b of blds) await idbDelete(b.id);
    records = records.filter((r) => r.kind !== 'builder');
    if (activeBuilderId) clearActiveBuilderPointer();
    render();
    toast(`Cleared ${blds.length} saved builder model(s).`, 'ok', 2600);
  });

  listEl?.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-vact]');
    if (!btn) return;
    const act = btn.dataset.vact;
    const id = btn.dataset.id;
    const rec = findRecord(id);
    if (!rec) return;
    if (act === 'copy') {
      const ok = await copyTextToClipboard(rec.id);
      toast(ok ? `Copied ID: ${rec.id}` : rec.id, 'ok', 2200);
    } else if (act === 'restore') {
      if (rec.kind === 'video') {
        const res = await restoreVideoRecord(rec);
        if (res.ok) {
          getAssetPipeline?.()?.closeOverlay?.();
          toast(`Restored ${rec.id} into Video Studio!`, 'ok', 3000);
        } else {
          toast(`Restore error: ${res.error}`, 'err', 3500);
        }
      } else {
        const res = await restoreBuilderRecord(rec);
        if (res.ok) {
          getAssetPipeline?.()?.closeOverlay?.();
          toast(`Restored ${rec.id} into Builder!`, 'ok', 3000);
        }
      }
    } else if (act === 'logs') {
      showRecordDetails(rec);
    } else if (act === 'delete') {
      await idbDelete(rec.id);
      records = records.filter((r) => r.id !== rec.id);
      if (activeVideoId === rec.id) clearActiveVideoPointer();
      if (activeBuilderId === rec.id) clearActiveBuilderPointer();
      render();
      toast(`Deleted ${rec.id} (freed storage).`, 'ok', 2200);
    }
  });

  activeIdChip?.addEventListener('click', async () => {
    if (!activeVideoId) return;
    await copyTextToClipboard(activeVideoId);
    toast(`Copied Video ID: ${activeVideoId}`, 'ok', 2400);
  });

  // Flush pending saves when Android hides/suspends the WebView
  const flushSaves = () => {
    if (cinemaEngine.executedSteps?.length > 0) persistVideoNow({ captureThumb: false }).catch(() => {});
    if ((getExecutedSteps?.() || []).some((s) => s?.status === 'done')) persistBuilderNow({ captureThumb: false }).catch(() => {});
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushSaves();
  });
  window.addEventListener('pagehide', flushSaves);

  // Hydrate & auto-restore last active session so inactivity kills never wipe user work!
  async function hydrateAndRestore() {
    if (hydrated) return;
    hydrated = true;
    records = (await idbGetAll()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const meta = await idbGetMeta(META_ACTIVE_KEY);
    if (meta) {
      activeVideoId = meta.activeVideoId || null;
      activeBuilderId = meta.activeBuilderId || null;
    }
    updateActiveChip();
    render();

    // Auto-restore only if viewport is currently empty on fresh launch after app kill
    const noCurrentVideo = (cinemaEngine.executedSteps?.length || 0) === 0;
    const noCurrentBuilder = (getExecutedSteps?.()?.length || 0) === 0;

    if (noCurrentVideo && activeVideoId) {
      const savedVid = findRecord(activeVideoId);
      if (savedVid && savedVid.steps?.length > 0) {
        addLog('SYS', `[Vault] Auto-restoring last active video ${savedVid.id} ("${savedVid.title}") after app reload…`);
        setTimeout(async () => {
          await restoreVideoRecord(savedVid);
          toast(`Restored saved video ${savedVid.id} (${savedVid.steps.length} layers)`, 'ok', 3400);
        }, 350);
        return;
      }
    }
    if (noCurrentBuilder && activeBuilderId) {
      const savedBld = findRecord(activeBuilderId);
      if (savedBld && savedBld.steps?.length > 0) {
        addLog('SYS', `[Vault] Auto-restoring last active 3D model ${savedBld.id} ("${savedBld.title}") after app reload…`);
        setTimeout(async () => {
          await restoreBuilderRecord(savedBld);
          toast(`Restored saved model ${savedBld.id}`, 'ok', 3000);
        }, 350);
      }
    }
  }
  hydrateAndRestore().catch(() => {});

  // Additive MCP bridge methods (accessible from ANY Gmail account connected to this device!)
  const mcpMethods = {
    vaultListSaved() {
      const pipe = typeof getAssetPipeline === 'function' ? getAssetPipeline() : null;
      const assets = pipe?.getAssetsSummaryForVault?.() || [];
      return {
        ok: true,
        activeVideoId,
        activeBuilderId,
        storageApproxBytes: estimateBytes(records),
        videos: records.filter((r) => r.kind === 'video').map((r) => ({
          id: r.id,
          title: r.title,
          prompt: r.prompt,
          mode: r.mode,
          stepCount: r.steps?.length || 0,
          mountedAssets: r.mountedAssets || [],
          logCount: r.logs?.length || 0,
          updatedAt: r.updatedAt
        })),
        builders: records.filter((r) => r.kind === 'builder').map((r) => ({
          id: r.id,
          title: r.title,
          prompt: r.prompt,
          stepCount: r.steps?.length || 0,
          logCount: r.logs?.length || 0,
          updatedAt: r.updatedAt
        })),
        assets
      };
    },
    vaultGetById(idOrName) {
      const clean = String(idOrName || '').trim();
      if (!clean) return { ok: false, error: 'id is required (e.g. VID-XXXXXX, AST-XXXXXX, or BLD-XXXXXX).' };

      // 1. Check Saved Videos & Builders
      const rec = findRecord(clean);
      if (rec) {
        return {
          ok: true,
          kind: rec.kind,
          id: rec.id,
          title: rec.title,
          prompt: rec.prompt,
          mode: rec.mode || 'fast',
          steps: rec.steps || [],
          mountedAssets: rec.mountedAssets || [],
          ttsCues: rec.ttsCues || [],
          recentLogs: (rec.logs || []).slice(-40),
          updatedAt: rec.updatedAt,
          instruction: rec.kind === 'video'
            ? `Call vault_restore_to_viewport({ id: "${rec.id}" }) to reload this saved video, then edit with run_video_step (use helpers.addOnFrame to preserve animation) or inject sculpted assets with asset_studio_inject_to_video.`
            : `Call vault_restore_to_viewport({ id: "${rec.id}" }) to reload this saved 3D model into Builder.`
        };
      }

      // 2. Check Asset Studio saved assets by codeId (AST-XXXX), id, stateKey, or name
      const pipe = typeof getAssetPipeline === 'function' ? getAssetPipeline() : null;
      const assetFull = pipe?.getAssetFullById?.(clean);
      if (assetFull) {
        return {
          ok: true,
          kind: 'asset',
          ...assetFull,
          instruction: `Call asset_studio_load_asset({ assetId: "${assetFull.codeId || assetFull.id}" }) to inspect or refine it with asset_studio_build_step, or asset_studio_inject_to_video({ assetIds: ["${assetFull.codeId || assetFull.id}"] }) to add it to a live video.`
        };
      }

      return { ok: false, error: `No saved video, asset, or builder session found for ID: ${clean}` };
    },
    async vaultRestoreToViewport(idOrName) {
      const clean = String(idOrName || '').trim();
      if (!clean) return { ok: false, error: 'id is required.' };
      const rec = findRecord(clean);
      if (rec) {
        return rec.kind === 'video' ? await restoreVideoRecord(rec) : await restoreBuilderRecord(rec);
      }
      const pipe = typeof getAssetPipeline === 'function' ? getAssetPipeline() : null;
      if (pipe?.mcpMethods?.assetStudioLoadAsset) {
        const res = await pipe.mcpMethods.assetStudioLoadAsset(clean);
        if (res?.ok) return { ...res, kind: 'asset' };
      }
      return { ok: false, error: `Nothing found to restore for ID: ${clean}` };
    }
  };

  return {
    getActiveVideoId: () => activeVideoId,
    getActiveBuilderId: () => activeBuilderId,
    setPromptHint,
    startNewVideoSession,
    clearActiveVideoPointer,
    startNewBuilderSession,
    clearActiveBuilderPointer,
    schedulePersistVideo,
    persistVideoNow,
    schedulePersistBuilder,
    persistBuilderNow,
    render,
    mcpMethods
  };
}
