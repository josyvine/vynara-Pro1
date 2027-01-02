    import * as THREE from 'three';
    import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
    import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
    import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
    import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
    import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
    import { autoSkinMesh, createClip, autoRigObject } from './rigging.js';
    import { createCinemaEngine, extractVideoKeyframes } from './cinema.js';
    import {
      TTS_DEFAULT_MODELS,
      TTS_FALLBACK_VOICES,
      TTS_EXPRESSION_TAGS,
      isLegacyTtsModel,
      fetchLiveTtsModels,
      fetchLiveTtsVoices,
      deleteCustomTtsVoice,
      synthesizeTtsCue,
      createTtsMixer
    } from './tts.js';
    import { createAssetPipeline } from './asset_pipeline.js';
    import { createVaultManager } from './vault.js';
    import { initSlashCommandMenu } from './slash_menu.js';

    const STORAGE_KEY = 'vynara_pro_state_v1';
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

    // ---------------------------------------------------------
    // Persistent Settings & Multi-Key Rotation Store
    // ---------------------------------------------------------
    const defaultSettings = () => ({
      keys: [],
      activeKeyIndex: 0,
      rotationMode: 'round-robin',
      models: [],
      selectedModel: 'gemini-4-hydrogen',
      fallbackModel: 'auto', // 'auto' | 'none' | '<modelId>'
      customModel: '',
      showAllModels: false,
      thinkingLevel: 'default', // 'default' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'
      maxOutputTokens: 65536, // 1024..1048576
      pacingMs: 350,
      reqTimeoutSec: 90,
      maxRetryRounds: 3,
      maxContinuations: 4,
      animStyle: 'pop',
      envPreset: 'dark',
      imgMaxSize: 1024,
      temperature: 0.45,
      autoFix: true,
      autoContinue: true,
      lowEndGpu: false,
      buildQualityMode: 'fast', // 'fast' | 'precision'
      precisionMaxRounds: 2,
      autoRigEnabled: false,
      ttsModels: [],
      ttsModel: 'gemini-3.8-flash-tts',
      ttsDefaultVoice: 'Kore',
      ttsDefaultStyle: '',
      ttsLanguageCode: '',
      ttsAudioEncoding: 'LINEAR16',
      ttsTemperature: 1.0,
      ttsSendTemperature: false,
      ttsVoices: [],
      logPos: null
    });

    function loadSettings() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return defaultSettings();
        return { ...defaultSettings(), ...JSON.parse(raw) };
      } catch {
        return defaultSettings();
      }
    }

    let settings = loadSettings();
    function saveSettings() {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch {}
    }

    function getActiveModelId() {
      const custom = (settings.customModel || '').trim();
      if (custom) return custom.replace(/^models\//, '');
      return (settings.selectedModel || 'gemini-4-hydrogen').replace(/^models\//, '');
    }

    function clampMaxTokens(val) {
      const n = Math.round(Number(val) || 65536);
      return Math.min(Math.max(n, 1024), 1048576);
    }

    function getEffectiveMaxOutputTokens() {
      return clampMaxTokens(settings.maxOutputTokens);
    }

    function getFallbackModelCandidates(primaryId) {
      const list = [primaryId];
      if (settings.fallbackModel === 'none') return list;

      if (settings.fallbackModel && settings.fallbackModel !== 'auto') {
        const fb = settings.fallbackModel.replace(/^models\//, '');
        if (fb && fb !== primaryId) list.push(fb);
        return list;
      }

      const filtered = getFilteredModels().map((m) => m.id).filter((id) => id !== primaryId);
      for (const id of filtered) {
        if (list.length >= 3) break;
        list.push(id);
      }
      if (list.length === 1) {
        for (const alt of ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-2.5-flash']) {
          if (alt !== primaryId && !list.includes(alt)) list.push(alt);
          if (list.length >= 2) break;
        }
      }
      return list;
    }

    function maskKey(k) {
      if (!k || k.length < 10) return '••••';
      return `${k.slice(0, 6)}••••••${k.slice(-4)}`;
    }

    function escapeHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function fmtBytes(n) {
      if (!n || n < 1024) return `${n || 0}B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
      return `${(n / (1024 * 1024)).toFixed(2)}MB`;
    }

    function fmtTokShort(n) {
      const v = Number(n) || 0;
      if (v >= 1000000) return `${(v / 1048576).toFixed(v % 1048576 === 0 ? 0 : 1)}M`;
      if (v >= 1000) return `${Math.round(v / 1024)}k`;
      return String(v);
    }

    const $ = (id) => document.getElementById(id);

    // ---------------------------------------------------------
    // Deep Diagnostic Logger + Floating Draggable Circle Bubble
    // ---------------------------------------------------------
    const MAX_LOGS = 300;
    const MAX_RENDERED_LOGS = 120;
    const MAX_LOG_DETAIL_CHARS = 3500;
    const MAX_INLINE_DETAIL_CHARS = 1800;
    let diagLogs = [];
    let logFilter = 'ALL';
    let logSearch = '';
    let logAutoScroll = true;
    let logOverlayOpen = false;
    let unreadErrCount = 0;
    let unreadWarnCount = 0;
    let totalErrCount = 0;
    let totalWarnCount = 0;
    let logRenderTimer = 0;
    let telemetryRaf = 0;
    let lastLogTime = performance.now();

    const telemetry = {
      phase: 'IDLE',
      phaseKind: '',
      reqStartMs: 0,
      ttfbMs: null,
      httpStatus: '—',
      keyLabel: '—',
      model: '—',
      thinking: 'default',
      maxTok: 65536,
      txBytes: 0,
      rxBytes: 0,
      chunks: 0,
      thoughtChars: 0,
      codeChars: 0,
      passNum: 1
    };

    const logFab = $('log-fab');
    const logFabBadge = $('log-fab-badge');
    const logFabSub = $('log-fab-sub');
    const logOverlay = $('log-overlay');
    const logListEl = $('log-list');
    const logSubtitleEl = $('log-subtitle');

    function nowTimeStr() {
      const d = new Date();
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}.${String(d.getMilliseconds()).padStart(3, '0')}`;
    }

    function updateTelemetryUI() {
      const phaseEl = $('tel-phase');
      phaseEl.textContent = telemetry.phase;
      phaseEl.className = `tel-v ${telemetry.phaseKind || ''}`;

      const elapsed = telemetry.reqStartMs > 0 ? ((performance.now() - telemetry.reqStartMs) / 1000).toFixed(1) + 's' : '0.0s';
      const ttfb = telemetry.ttfbMs !== null ? `${telemetry.ttfbMs}ms` : (telemetry.reqStartMs > 0 && isBuilding ? 'wait…' : '—');
      $('tel-time').textContent = `${elapsed} / ${ttfb}`;

      $('tel-http').textContent = `${telemetry.httpStatus} · ${telemetry.keyLabel}`;
      $('tel-http').className = `tel-v ${String(telemetry.httpStatus).startsWith('2') ? 'ok' : (/^[45]/.test(String(telemetry.httpStatus)) ? 'err' : '')}`;

      const thLabel = telemetry.thinking && telemetry.thinking !== 'default' ? telemetry.thinking : 'auto';
      $('tel-model').textContent = `${telemetry.model || getActiveModelId()} (${thLabel})`;
      $('tel-bytes').textContent = `${fmtBytes(telemetry.txBytes)} / ${fmtBytes(telemetry.rxBytes)}`;
      $('tel-chunks').textContent = `P${telemetry.passNum} / ${fmtTokShort(telemetry.maxTok)} / ${telemetry.thoughtChars}ch`;

      $('btn-log-stop').classList.toggle('show', isBuilding);
      $('btn-log-resume').style.display = (!isBuilding && canResumeBuild()) ? 'inline-flex' : 'none';
      logSubtitleEl.textContent = `${diagLogs.length} events · ${totalErrCount} err · ${totalWarnCount} warn · ${navigator.onLine ? 'Online' : 'OFFLINE'}`;

      logFab.classList.toggle('busy', isBuilding && unreadErrCount === 0);
      if (isBuilding && telemetry.reqStartMs > 0) {
        logFabSub.textContent = `${Math.floor((performance.now() - telemetry.reqStartMs) / 1000)}s`;
      } else {
        logFabSub.textContent = 'LOG';
      }

      if (unreadErrCount > 0) {
        logFab.classList.add('err');
        logFab.classList.remove('warn');
        logFabBadge.textContent = unreadErrCount > 99 ? '99+' : String(unreadErrCount);
        logFabBadge.className = 'show err';
      } else if (unreadWarnCount > 0) {
        logFab.classList.remove('err');
        logFab.classList.add('warn');
        logFabBadge.textContent = unreadWarnCount > 99 ? '99+' : String(unreadWarnCount);
        logFabBadge.className = 'show warn';
      } else {
        logFab.classList.remove('err', 'warn');
        if (diagLogs.length > 0 && !logOverlayOpen) {
          logFabBadge.textContent = diagLogs.length > 99 ? '99+' : String(diagLogs.length);
          logFabBadge.className = 'show';
        } else {
          logFabBadge.className = '';
        }
      }
    }

    function scheduleTelemetryUI() {
      if (telemetryRaf) return;
      telemetryRaf = requestAnimationFrame(() => {
        telemetryRaf = 0;
        updateTelemetryUI();
      });
    }

    function addLog(cat, msg, detail = null, hint = '') {
      lastLogTime = performance.now();
      let detailStr = '';
      if (detail !== null && detail !== undefined) {
        if (typeof detail === 'string') detailStr = detail;
        else if (detail instanceof Error) detailStr = `${detail.name}: ${detail.message}\n${detail.stack || ''}`;
        else {
          try { detailStr = JSON.stringify(detail, null, 2); } catch { detailStr = String(detail); }
        }
        if (detailStr.length > MAX_LOG_DETAIL_CHARS) {
          detailStr = `${detailStr.slice(0, MAX_LOG_DETAIL_CHARS)}\n…[truncated ${detailStr.length - MAX_LOG_DETAIL_CHARS} chars]`;
        }
      }

      const entry = {
        id: `l_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        ts: nowTimeStr(),
        cat,
        msg: String(msg).slice(0, 600),
        detail: detailStr,
        hint: String(hint || '').slice(0, 320),
        open: cat === 'ERR'
      };

      diagLogs.push(entry);
      if (diagLogs.length > MAX_LOGS) diagLogs.splice(0, diagLogs.length - MAX_LOGS);

      if (cat === 'ERR') {
        totalErrCount++;
        if (!logOverlayOpen) unreadErrCount++;
      } else if (cat === 'WARN') {
        totalWarnCount++;
        if (!logOverlayOpen) unreadWarnCount++;
      }

      scheduleTelemetryUI();
      if (logOverlayOpen) scheduleLogRender();
    }

    function scheduleLogRender() {
      if (logRenderTimer) return;
      logRenderTimer = setTimeout(() => {
        logRenderTimer = 0;
        if (logOverlayOpen) renderLogList();
      }, 140);
    }

    function renderLogList() {
      const q = logSearch.trim().toLowerCase();
      const filtered = [];
      for (let i = 0; i < diagLogs.length; i++) {
        const e = diagLogs[i];
        if (logFilter !== 'ALL' && e.cat !== logFilter) continue;
        if (q && !`${e.cat} ${e.msg} ${e.detail} ${e.hint}`.toLowerCase().includes(q)) continue;
        filtered.push(e);
      }

      if (filtered.length === 0) {
        logListEl.innerHTML = `<div style="text-align:center;color:var(--text-dim);padding:26px 12px;font-size:12px;">No matching log events.</div>`;
        return;
      }

      const hiddenCount = Math.max(0, filtered.length - MAX_RENDERED_LOGS);
      const visible = hiddenCount > 0 ? filtered.slice(hiddenCount) : filtered;
      const wasNearBottom = logListEl.scrollHeight - logListEl.scrollTop - logListEl.clientHeight < 60;
      const noticeHtml = hiddenCount > 0
        ? `<div style="text-align:center;color:var(--text-dim);padding:6px 10px;font-size:10.5px;">Showing newest ${visible.length} of ${filtered.length} logs (${hiddenCount} older hidden for smoothness — Save .txt keeps recent ${MAX_LOGS}).</div>`
        : '';

      logListEl.innerHTML = noticeHtml + visible.map((e) => {
        const hasDetail = !!(e.detail || e.hint);
        const inlineDetail = e.detail.length > MAX_INLINE_DETAIL_CHARS
          ? `${e.detail.slice(0, MAX_INLINE_DETAIL_CHARS)}\n…[truncated in UI]`
          : e.detail;
        return `
          <div class="log-entry cat-${e.cat} ${e.open && hasDetail ? 'open' : ''}" data-log-id="${e.id}">
            <div class="log-row-head">
              <span class="log-ts">${e.ts}</span>
              <span class="log-tag">${e.cat}</span>
              <span class="log-msg">${escapeHtml(e.msg)}</span>
              ${hasDetail ? `<span class="log-expand-ind">${e.open ? '▾' : '▸'}</span>` : ''}
            </div>
            ${hasDetail ? `
              <div class="log-detail">
                ${e.hint ? `<div class="log-hint"><strong>Hint:</strong> ${escapeHtml(e.hint)}</div>` : ''}
                ${inlineDetail ? `<div style="margin-top:${e.hint ? '6px' : '0'}">${escapeHtml(inlineDetail)}</div>` : ''}
              </div>
            ` : ''}
          </div>
        `;
      }).join('');

      if (logAutoScroll && (wasNearBottom || visible.length < 20)) {
        logListEl.scrollTop = logListEl.scrollHeight;
      }
    }

    logListEl.addEventListener('click', (e) => {
      const head = e.target.closest('.log-row-head');
      if (!head) return;
      const item = head.parentElement;
      const entry = diagLogs.find((x) => x.id === item.dataset.logId);
      if (!entry || (!entry.detail && !entry.hint)) return;
      entry.open = !entry.open;
      item.classList.toggle('open', entry.open);
      const ind = head.querySelector('.log-expand-ind');
      if (ind) ind.textContent = entry.open ? '▾' : '▸';
    });

    function openLogOverlay() {
      if (logOverlayOpen) return;
      logOverlayOpen = true;
      if (typeof resetOrbitPointers === 'function') resetOrbitPointers();
      unreadErrCount = 0;
      unreadWarnCount = 0;
      logOverlay.classList.add('open');
      logFab.classList.add('hidden');
      scheduleTelemetryUI();
      if (logRenderTimer) { clearTimeout(logRenderTimer); logRenderTimer = 0; }
      requestAnimationFrame(() => {
        if (!logOverlayOpen) return;
        renderLogList();
        if (logAutoScroll) logListEl.scrollTop = logListEl.scrollHeight;
      });
    }

    function minimizeLogOverlay() {
      logOverlayOpen = false;
      if (logRenderTimer) { clearTimeout(logRenderTimer); logRenderTimer = 0; }
      logOverlay.classList.remove('open');
      logFab.classList.remove('hidden');
      clampFabPosition();
      scheduleTelemetryUI();
    }

    function clampFabPosition(x = null, y = null) {
      const size = 56, pad = 8;
      const maxX = Math.max(pad, window.innerWidth - size - pad);
      const maxY = Math.max(pad, window.innerHeight - size - 68);
      const rect = logFab.getBoundingClientRect();
      const targetX = x !== null ? x : (settings.logPos?.x ?? rect.left ?? 14);
      const targetY = y !== null ? y : (settings.logPos?.y ?? rect.top ?? window.innerHeight * 0.56);
      const cx = Math.min(Math.max(pad, targetX), maxX);
      const cy = Math.min(Math.max(54, targetY), maxY);
      logFab.style.left = `${cx}px`;
      logFab.style.top = `${cy}px`;
      logFab.style.right = 'auto';
      logFab.style.bottom = 'auto';
    }

    if (settings.logPos && typeof settings.logPos.x === 'number') clampFabPosition(settings.logPos.x, settings.logPos.y);
    else clampFabPosition(14, Math.round(window.innerHeight * 0.56));
    window.addEventListener('resize', () => clampFabPosition());

    let fabDrag = null;
    let fabLastTapOpenMs = 0;
    logFab.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const rect = logFab.getBoundingClientRect();
      fabDrag = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, origX: rect.left, origY: rect.top, moved: false };
      try { logFab.setPointerCapture(e.pointerId); } catch {}
    });

    logFab.addEventListener('pointermove', (e) => {
      if (!fabDrag || e.pointerId !== fabDrag.pointerId) return;
      const dx = e.clientX - fabDrag.startX, dy = e.clientY - fabDrag.startY;
      if (!fabDrag.moved && Math.hypot(dx, dy) > 8) {
        fabDrag.moved = true;
        logFab.classList.add('dragging');
      }
      if (fabDrag.moved) {
        e.preventDefault();
        clampFabPosition(fabDrag.origX + dx, fabDrag.origY + dy);
      }
    });

    function endFabDrag(e) {
      if (!fabDrag || e.pointerId !== fabDrag.pointerId) return;
      const wasMoved = fabDrag.moved;
      try { logFab.releasePointerCapture(e.pointerId); } catch {}
      logFab.classList.remove('dragging');
      if (wasMoved) {
        const rect = logFab.getBoundingClientRect();
        settings.logPos = { x: Math.round(rect.left), y: Math.round(rect.top) };
        saveSettings();
      } else {
        fabLastTapOpenMs = performance.now();
        openLogOverlay();
      }
      fabDrag = null;
    }
    logFab.addEventListener('pointerup', endFabDrag);
    logFab.addEventListener('pointercancel', endFabDrag);
    logFab.addEventListener('click', (e) => {
      if (performance.now() - fabLastTapOpenMs < 400) return;
      if (fabDrag && fabDrag.moved) return;
      e.preventDefault();
      openLogOverlay();
    });

    $('btn-log-minimize').addEventListener('click', minimizeLogOverlay);
    $('status-pill').addEventListener('click', openLogOverlay);
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && logOverlayOpen) minimizeLogOverlay(); });

    $('log-filters').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-flt]');
      if (!btn) return;
      logFilter = btn.dataset.flt;
      document.querySelectorAll('#log-filters button').forEach((b) => b.classList.toggle('active', b === btn));
      renderLogList();
    });
    $('log-search').addEventListener('input', (e) => { logSearch = e.target.value; renderLogList(); });
    $('btn-log-autoscroll').addEventListener('click', (e) => {
      logAutoScroll = !logAutoScroll;
      e.currentTarget.classList.toggle('active', logAutoScroll);
      if (logAutoScroll) logListEl.scrollTop = logListEl.scrollHeight;
    });
    $('btn-log-clear').addEventListener('click', () => {
      diagLogs = []; totalErrCount = 0; totalWarnCount = 0; unreadErrCount = 0; unreadWarnCount = 0;
      addLog('SYS', 'Diagnostic log cleared.'); renderLogList();
    });
    $('btn-log-stop').addEventListener('click', () => {
      if (isBuilding) {
        abortBuild();
        addLog('WARN', 'Build paused manually from Log screen — tap Resume anytime.');
        setStatus('Paused', 'warn');
      }
    });
    $('btn-log-resume').addEventListener('click', () => { minimizeLogOverlay(); resumeIncompleteBuild(); });

    function buildDiagnosticReportText() {
      const conn = navigator.connection ? `${navigator.connection.effectiveType || '?'} / rtt=${navigator.connection.rtt ?? '?'}ms / dl=${navigator.connection.downlink ?? '?'}Mbps` : 'n/a';
      const header = [
        '=== Vynara Pro DIAGNOSTIC REPORT ===',
        `Time: ${new Date().toISOString()}`,
        `Origin: ${location.href}`,
        `Online: ${navigator.onLine} | Connection: ${conn}`,
        `UA: ${navigator.userAgent}`,
        `Viewport: ${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio}x`,
        `Primary Model: ${getActiveModelId()} | Fallback: ${settings.fallbackModel}`,
        `Thinking Level: ${settings.thinkingLevel} | Max Output Tokens: ${getEffectiveMaxOutputTokens()}`,
        `Keys configured: ${settings.keys.length} | Active idx: #${settings.activeKeyIndex + 1} | Mode: ${settings.rotationMode}`,
        `Telemetry: phase=${telemetry.phase}, pass=P${telemetry.passNum}, http=${telemetry.httpStatus}, ttfb=${telemetry.ttfbMs}ms, tx=${telemetry.txBytes}B, rx=${telemetry.rxBytes}B, chunks=${telemetry.chunks}, thought=${telemetry.thoughtChars}ch`,
        '==================================',
        ''
      ].join('\n');
      const lines = diagLogs.map((e) => {
        let out = `[${e.ts}] [${e.cat}] ${e.msg}`;
        if (e.hint) out += `\n  HINT: ${e.hint}`;
        if (e.detail) out += `\n  DETAIL: ${e.detail.replace(/\n/g, '\n    ')}`;
        return out;
      });
      return header + lines.join('\n');
    }

    $('btn-log-copy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(buildDiagnosticReportText()); toast('Full diagnostic log copied!', 'ok', 2000); }
      catch { toast('Clipboard copy blocked — use Save .txt.', 'warn'); }
    });
    function arrayBufferToBase64(buffer) {
      const bytes = new Uint8Array(buffer);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return btoa(binary);
    }

    function saveBytesSmart(fileName, mimeType, bytesOrBuffer) {
      if (window.VynaraNative && typeof window.VynaraNative.saveFileBase64 === 'function') {
        try {
          const b64 = arrayBufferToBase64(bytesOrBuffer);
          const rawRes = window.VynaraNative.saveFileBase64(fileName, mimeType, b64);
          const parsed = JSON.parse(rawRes || '{}');
          toast(parsed.message || (parsed.ok ? `Saved ${fileName}` : 'Save failed'), parsed.ok ? 'ok' : 'err', 3400);
          return true;
        } catch (err) {
          addLog('ERR', `Native save bridge error: ${err.message}`, err);
        }
      }
      const blob = new Blob([bytesOrBuffer], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = fileName;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 6000);
      return false;
    }

    $('btn-log-download').addEventListener('click', () => {
      const fileName = `vynara-pro-diagnostic-${Date.now()}.txt`;
      const encoded = new TextEncoder().encode(buildDiagnosticReportText());
      const handled = saveBytesSmart(fileName, 'text/plain;charset=utf-8', encoded.buffer);
      if (!handled) toast('Diagnostic log saved as .txt', 'ok', 2000);
    });

    window.addEventListener('error', (e) => addLog('ERR', `Uncaught Error: ${e.message}`, `${e.filename}:${e.lineno}:${e.colno}\n${e.error?.stack || ''}`));
    window.addEventListener('unhandledrejection', (e) => addLog('ERR', `Unhandled Promise Rejection: ${e.reason?.message || e.reason}`, e.reason?.stack || String(e.reason)));
    window.addEventListener('online', () => addLog('NET', 'Device network came ONLINE.'));
    window.addEventListener('offline', () => addLog('ERR', 'Device network went OFFLINE.', null, 'Check Wi-Fi / mobile data.'));

    const origConsoleError = console.error.bind(console);
    const origConsoleWarn = console.warn.bind(console);
    console.error = (...args) => { origConsoleError(...args); addLog('ERR', `console.error: ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}`); };
    console.warn = (...args) => { origConsoleWarn(...args); addLog('WARN', `console.warn: ${args.map((a) => String(a)).join(' ')}`); };

    function diagnoseHttpError(status, message, modelId = '') {
      if (status === 0 || /failed to fetch|networkerror|load failed/i.test(message)) return 'Could not reach generativelanguage.googleapis.com. Check internet, VPN, DNS, or ad-blocker.';
      if (status === 400 && /api[\s_-]?key/i.test(message)) return 'API key looks invalid. Re-paste your Google AI Studio key in Settings.';
      if (status === 400 && /thinking/i.test(message)) return 'Thinking level not supported on this model — engine will auto-step down or omit thinkingConfig.';
      if (status === 400 && /maxoutputtokens|max_output_tokens|output.*token|exceeds/i.test(message)) return 'Output length exceeded model limit — engine will auto-downgrade maxOutputTokens and retry.';
      if (status === 400 && /temperature/i.test(message)) return 'Model ignores/rejects temperature — engine will omit temperature and retry.';
      if (status === 400) return 'Payload rejected by model (check image/systemInstruction/model compatibility).';
      if (status === 401 || status === 403) return 'API key rejected or restricted (wrong permissions/referrer or revoked key).';
      if (status === 404) return `Model "${modelId || getActiveModelId()}" not found for this key — will switch to Backup Fallback Model.`;
      if (status === 429) return 'Rate limit / quota hit — rotating to next API key + backoff retry.';
      if (status === 500 || status === 502 || status === 503) return 'Google server temporary overload — key is STILL HEALTHY! Engine will retry across keys & try fallback model.';
      return '';
    }

    async function runApiHealthPing() {
      const conn = navigator.connection ? `${navigator.connection.effectiveType || '?'} / rtt=${navigator.connection.rtt ?? '?'}ms` : 'unknown';
      addLog('NET', `Running API Health Ping… (online=${navigator.onLine}, net=${conn})`);
      if (!navigator.onLine) { addLog('ERR', 'Browser reports OFFLINE.', null, 'Reconnect Wi-Fi or mobile data.'); return; }
      if (settings.keys.length === 0) { addLog('WARN', 'No API keys configured yet.', null, 'Add at least one key in Settings.'); return; }
      normalizeKeyIndex();
      const idx = settings.activeKeyIndex;
      const keyObj = settings.keys[idx];
      const modelId = getActiveModelId();
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}?key=${encodeURIComponent(keyObj.key)}`;
      addLog('NET', `GET model check → ${url.replace(/key=[^&]+/, `key=${maskKey(keyObj.key)}`)}`);
      const t0 = performance.now();
      const ac = new AbortController();
      const tm = setTimeout(() => ac.abort('timeout'), 15000);
      try {
        const res = await fetch(url, { signal: ac.signal });
        clearTimeout(tm);
        const ms = Math.round(performance.now() - t0);
        const parsed = await res.json().catch(() => null);
        if (!res.ok) {
          const msg = parsed?.error?.message || `HTTP ${res.status} ${res.statusText}`;
          addLog('ERR', `Ping FAILED: HTTP ${res.status} (${ms}ms) — ${msg}`, parsed, diagnoseHttpError(res.status, msg, modelId));
          toast(`Ping failed: HTTP ${res.status}`, 'err');
        } else {
          addLog('NET', `Ping OK! HTTP 200 in ${ms}ms · "${parsed?.displayName || modelId}" · outputTokenLimit=${parsed?.outputTokenLimit || '?'}`, parsed);
          toast(`API Ping OK (${ms}ms)`, 'ok');
        }
      } catch (err) {
        clearTimeout(tm);
        const ms = Math.round(performance.now() - t0);
        addLog('ERR', ac.signal.aborted ? `Ping TIMED OUT after ${ms}ms` : `Ping Network Error (${ms}ms): ${err.message}`, err, diagnoseHttpError(0, err.message));
        toast(ac.signal.aborted ? 'Ping timed out (15s)' : `Ping error: ${err.message}`, 'err');
      }
    }
    $('btn-log-ping').addEventListener('click', runApiHealthPing);

    // ---------------------------------------------------------
    // DOM Refs & Runtime Build Session
    // ---------------------------------------------------------
    const viewportEl = $('viewport');
    const statusPill = $('status-pill');
    const statusText = $('status-text');
    const emptyHint = $('empty-hint');
    const emptyKeyCta = $('empty-key-cta');
    const emptyChips = $('empty-chips');
    const hudBar = $('hud-bar');
    const hudStepTitle = $('hud-step-title');
    const hudMeta = $('hud-meta');
    const hudResumeBtn = $('btn-hud-resume');
    const miniStream = $('mini-stream');
    const promptInput = $('prompt-input');
    const fileInput = $('file-input');
    const imgPreviewChip = $('img-preview-chip');
    const imgPreviewEl = $('img-preview-el');
    const imgPreviewMeta = $('img-preview-meta');
    const btnSend = $('btn-send');
    const sendIcon = $('send-icon');
    const stopIcon = $('stop-icon');
    const badgeCode = $('badge-code');
    const badgeSettings = $('badge-settings');
    const stepListEl = $('step-list');
    const codeEditorEl = $('code-editor');
    const btnAutofix = $('btn-autofix');
    const btnResumeCode = $('btn-resume-code');

    let refImage = null;
    let buildMode = 'new';
    let isBuilding = false;
    let isReplaying = false;
    let abortCtrl = null;
    let lastUserPrompt = '';
    let executedSteps = [];
    let rawStreamText = '';
    let procState = {};
    let userMovedCamera = false;
    let lastFailedStep = null;
    let wireframeEnabled = false;
    let gridVisible = true;
    let activeAnimations = [];
    let streamUiRaf = 0;
    let buildSession = null;

    function canResumeBuild() {
      return !!(buildSession && !buildSession.finished && (executedSteps.length > 0 || buildSession.originalPrompt));
    }

    function updateResumeButtons() {
      const show = !isBuilding && canResumeBuild();
      hudResumeBtn.classList.toggle('show', show);
      btnResumeCode.style.display = show ? 'inline-flex' : 'none';
      $('btn-log-resume').style.display = show ? 'inline-flex' : 'none';
    }

    // ---------------------------------------------------------
    // Toast & Status Helpers
    // ---------------------------------------------------------
    function toast(msg, type = 'info', duration = 3000) {
      const wrap = $('toast-wrap');
      const el = document.createElement('div');
      el.className = `toast ${type}`;
      el.textContent = msg;
      wrap.appendChild(el);
      setTimeout(() => {
        el.style.transition = 'opacity 0.25s, transform 0.25s';
        el.style.opacity = '0';
        el.style.transform = 'translateY(-6px)';
        setTimeout(() => el.remove(), 260);
      }, duration);
    }

    function setStatus(text, kind = 'ok') {
      statusText.textContent = text;
      statusPill.className = `status-pill ${kind === 'ok' ? '' : kind}`;
    }

    // ---------------------------------------------------------
    // Three.js Studio Viewer Setup
    // ---------------------------------------------------------
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || window.innerWidth < 768;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    viewportEl.appendChild(renderer.domElement);

    try {
      const gl = renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      addLog('SYS', 'Vynara Pro booted · WebGL ready', {
        gpu,
        pixelRatio: renderer.getPixelRatio(),
        mobile: isMobile,
        origin: location.origin,
        online: navigator.onLine
      });
      if (/swiftshader|llvmpipe|software/i.test(String(gpu || ''))) {
        addLog('WARN', `Software WebGL renderer detected (${gpu}).`, null, 'Update Android System WebView from Google Play for hardware GPU acceleration.');
      }
    } catch {}

    function applyGpuMode(lowEnd) {
      const maxPr = lowEnd ? 1.5 : 2.0;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPr));
      renderer.shadowMap.enabled = !lowEnd;
      if (typeof keyLight !== 'undefined') keyLight.castShadow = !lowEnd;
      if (typeof resizeRenderer === 'function') resizeRenderer();
    }

    renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      addLog('ERR', 'WebGL context lost!', null, 'Close heavy background tabs or reload.');
      toast('WebGL context lost — reload if screen stays blank.', 'err', 5000);
    });
    renderer.domElement.addEventListener('webglcontextrestored', () => {
      addLog('SYS', 'WebGL context restored.');
    });

    const scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envRT.texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(44, 1, 0.05, 500);
    camera.position.set(6, 4.5, 7.5);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.maxDistance = 120;
    controls.minDistance = 0.4;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.target.set(0, 1.2, 0);
    controls.update();

    controls.addEventListener('start', () => {
      userMovedCamera = true;
      camLerpGoal = null;
    });

    function isFiniteVec3(v) {
      return !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
    }

    function resetOrbitPointers() {
      try {
        if (typeof controls.resetPointers === 'function') {
          controls.resetPointers();
        } else {
          if (Array.isArray(controls._pointers)) {
            for (const id of controls._pointers) {
              try {
                if (renderer.domElement.hasPointerCapture?.(id)) {
                  renderer.domElement.releasePointerCapture(id);
                }
              } catch {}
            }
            controls._pointers.length = 0;
          }
          if (controls._pointerPositions) controls._pointerPositions = {};
          if (controls._onPointerMove) renderer.domElement.removeEventListener('pointermove', controls._onPointerMove);
          if (controls._onPointerUp) renderer.domElement.removeEventListener('pointerup', controls._onPointerUp);
          controls.state = -1;
        }
        controls.enabled = true;
        controls.enableRotate = true;
        controls.enablePan = true;
        controls.enableZoom = true;
        if (!isFiniteVec3(camera.position) || !isFiniteVec3(controls.target)) {
          camera.position.set(6, 4.5, 7.5);
          controls.target.set(0, 1.2, 0);
          camLerpGoal = null;
          controls.update();
        }
      } catch {}
    }

    document.addEventListener('visibilitychange', () => {
      resetOrbitPointers();
      if (document.hidden && !cinemaEngine.playing) ttsMixer.stop();
    });
    window.addEventListener('blur', resetOrbitPointers);
    window.addEventListener('focus', resetOrbitPointers);
    window.addEventListener('pagehide', resetOrbitPointers);
    renderer.domElement.addEventListener('lostpointercapture', resetOrbitPointers);

    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.9);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
    keyLight.position.set(8, 14, 9);
    keyLight.castShadow = true;
    const shadowRes = isMobile ? 1024 : 2048;
    keyLight.shadow.mapSize.set(shadowRes, shadowRes);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 60;
    const d = 14;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.025;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.9);
    rimLight.position.set(-9, 7, -8);
    scene.add(rimLight);

    const floorMat = new THREE.ShadowMaterial({ opacity: 0.34 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    let gridHelper = new THREE.GridHelper(32, 32, 0x38bdf8, 0x1e293b);
    gridHelper.material.transparent = true;
    gridHelper.material.opacity = 0.35;
    scene.add(gridHelper);

    const buildRoot = new THREE.Group();
    buildRoot.name = 'VynaraPro_GeneratedModel';
    scene.add(buildRoot);

    function applyEnvironmentPreset(preset) {
      scene.remove(gridHelper);
      gridHelper.geometry.dispose();
      gridHelper.material.dispose();

      if (preset === 'daylight') {
        scene.background = new THREE.Color(0xdde6f0);
        scene.fog = new THREE.Fog(0xdde6f0, 28, 95);
        hemiLight.color.setHex(0xffffff); hemiLight.groundColor.setHex(0x8899aa); hemiLight.intensity = 1.1;
        keyLight.color.setHex(0xfffbeb); keyLight.intensity = 2.4;
        rimLight.color.setHex(0x93c5fd); rimLight.intensity = 0.6;
        floorMat.opacity = 0.22;
        gridHelper = new THREE.GridHelper(32, 32, 0x64748b, 0x94a3b8); gridHelper.material.opacity = 0.32;
      } else if (preset === 'sunset') {
        scene.background = new THREE.Color(0x1f1726);
        scene.fog = new THREE.Fog(0x1f1726, 24, 90);
        hemiLight.color.setHex(0xfed7aa); hemiLight.groundColor.setHex(0x3b1d36); hemiLight.intensity = 0.95;
        keyLight.color.setHex(0xfdba74); keyLight.intensity = 2.7;
        rimLight.color.setHex(0x818cf8); rimLight.intensity = 1.1;
        floorMat.opacity = 0.38;
        gridHelper = new THREE.GridHelper(32, 32, 0xfb923c, 0x3b2a4a); gridHelper.material.opacity = 0.34;
      } else if (preset === 'blueprint') {
        scene.background = new THREE.Color(0x0b2545);
        scene.fog = new THREE.Fog(0x0b2545, 28, 100);
        hemiLight.color.setHex(0xe0f2fe); hemiLight.groundColor.setHex(0x0a1c36); hemiLight.intensity = 1.0;
        keyLight.color.setHex(0xf8fafc); keyLight.intensity = 2.0;
        rimLight.color.setHex(0x38bdf8); rimLight.intensity = 1.25;
        floorMat.opacity = 0.26;
        gridHelper = new THREE.GridHelper(32, 32, 0x7dd3fc, 0x1d4e89); gridHelper.material.opacity = 0.45;
      } else {
        scene.background = new THREE.Color(0x0a0e16);
        scene.fog = new THREE.Fog(0x0a0e16, 26, 95);
        hemiLight.color.setHex(0xdbeafe); hemiLight.groundColor.setHex(0x1e293b); hemiLight.intensity = 0.9;
        keyLight.color.setHex(0xffffff); keyLight.intensity = 2.25;
        rimLight.color.setHex(0x7dd3fc); rimLight.intensity = 0.9;
        floorMat.opacity = 0.36;
        gridHelper = new THREE.GridHelper(32, 32, 0x38bdf8, 0x1e293b); gridHelper.material.opacity = 0.32;
      }

      gridHelper.material.transparent = true;
      gridHelper.visible = gridVisible;
      scene.add(gridHelper);
    }

    applyEnvironmentPreset(settings.envPreset);

    let camLerpGoal = null;
    function frameObject(obj, immediate = false) {
      const box = new THREE.Box3().setFromObject(obj);
      if (box.isEmpty()) {
        if (immediate) {
          camera.position.set(6, 4.5, 7.5);
          controls.target.set(0, 1.2, 0);
          controls.update();
        }
        return;
      }
      const size = new THREE.Vector3(), center = new THREE.Vector3();
      box.getSize(size); box.getCenter(center);
      if (!isFiniteVec3(size) || !isFiniteVec3(center)) return;
      const maxDim = Math.max(size.x, size.y, size.z, 1.2);
      const dist = (maxDim / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2))) * 1.55;
      const dir = camera.position.clone().sub(controls.target);
      if (!isFiniteVec3(dir) || dir.lengthSq() < 0.001) dir.set(0.7, 0.5, 0.85);
      dir.normalize();
      const nextPos = center.clone().addScaledVector(dir, THREE.MathUtils.clamp(dist, 2.2, 85));
      nextPos.y = Math.max(nextPos.y, center.y + maxDim * 0.16, 0.8);
      if (!isFiniteVec3(nextPos)) return;
      if (immediate) {
        camera.position.copy(nextPos);
        controls.target.copy(center);
        controls.update();
        camLerpGoal = null;
      } else {
        camLerpGoal = { pos: nextPos, target: center };
      }
    }

    function easeOutBack(t) { const c1 = 1.45, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); }
    function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }

    function snapAllAnimations() {
      for (const a of activeAnimations) {
        a.obj.scale.copy(a.targetScale);
        a.obj.position.copy(a.targetPos);
        a.obj.visible = true;
      }
      activeAnimations.length = 0;
    }

    function scheduleSpawnAnimations(newLeafObjects, stepDurationMs = 380) {
      const mode = settings.animStyle;
      if (mode === 'none' || newLeafObjects.length === 0) return;
      const now = performance.now(), count = newLeafObjects.length;
      const stagger = count > 1 ? Math.min(Math.max(stepDurationMs * 0.85, 120), 650) / count : 0;
      for (let i = 0; i < count; i++) {
        const obj = newLeafObjects[i];
        if (!obj.userData._vynaraBaseScale) {
          obj.userData._vynaraBaseScale = obj.scale.clone();
          obj.userData._vynaraBasePos = obj.position.clone();
        }
        const targetScale = obj.userData._vynaraBaseScale.clone();
        const targetPos = obj.userData._vynaraBasePos.clone();
        if (mode === 'drop') {
          obj.position.set(targetPos.x, targetPos.y + 1.8, targetPos.z);
          obj.scale.set(targetScale.x * 0.85, targetScale.y * 0.85, targetScale.z * 0.85);
        } else if (mode === 'rise') {
          obj.position.set(targetPos.x, targetPos.y - 0.8, targetPos.z);
          obj.scale.setScalar(0.001);
        } else {
          obj.scale.set(targetScale.x * 0.001, targetScale.y * 0.001, targetScale.z * 0.001);
        }
        obj.visible = false;
        activeAnimations.push({ obj, mode, targetScale, targetPos, startTime: now + i * stagger, duration: 360 });
      }
    }

    let cinemaEngine = null;
    function resizeRenderer() {
      const w = viewportEl.clientWidth, h = viewportEl.clientHeight;
      if (w <= 0 || h <= 0) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      if (cinemaEngine) cinemaEngine.resize(w, h);
    }
    new ResizeObserver(resizeRenderer).observe(viewportEl);
    window.addEventListener('resize', resizeRenderer);
    resizeRenderer();

    // Global Rigging & AnimationMixer Runtime (Level 1-3)
    let activeRigMixer = null;
    let activeRigClips = [];
    let activeRigAction = null;
    let activeSkeletonHelper = null;
    let bonesVisible = false;
    let rigAnimPlaying = true;
    let rigAnimSpeed = 1.0;

    // Video Studio Cinema Runtime + Multi-Character TTS Mixer
    let isVideoStudioActive = false;
    let videoQualityMode = 'fast'; // 'fast' | 'precision'
    let refVideoData = null;
    let isVideoBuilding = false;
    let videoAbortCtrl = null;
    cinemaEngine = createCinemaEngine(renderer, viewportEl, addLog);
    cinemaEngine.resize(viewportEl.clientWidth || 360, viewportEl.clientHeight || 640);
    const ttsMixer = createTtsMixer(addLog);
    let ttsVoiceFilter = 'ALL';
    let ttsVoicesLive = Array.isArray(settings.ttsVoices) && settings.ttsVoices.length > 0
      ? settings.ttsVoices
      : TTS_FALLBACK_VOICES.slice();
    let ttsModelsLive = Array.isArray(settings.ttsModels) && settings.ttsModels.length > 0
      ? settings.ttsModels
      : TTS_DEFAULT_MODELS.slice();
    let ttsKeyCursor = 0;

    // Native async callback registry for Colab /health & /auto-rig
    const nativeAsyncPending = new Map();
    let nativeAsyncSeq = 1;
    window.__vynaraOnNativeAsyncResult = function (reqId, payloadJson) {
      const entry = nativeAsyncPending.get(reqId);
      if (!entry) return;
      nativeAsyncPending.delete(reqId);
      try { entry.resolve(JSON.parse(payloadJson || '{}')); }
      catch (e) { entry.reject(e); }
    };
    function callNativeAsync(fnName, ...args) {
      return new Promise((resolve, reject) => {
        if (!window.VynaraNative || typeof window.VynaraNative[fnName] !== 'function') {
          reject(new Error(`Native method "${fnName}" is available inside Vynara Pro Android app.`));
          return;
        }
        const id = `na_${nativeAsyncSeq++}_${Date.now()}`;
        nativeAsyncPending.set(id, { resolve, reject });
        try {
          window.VynaraNative[fnName](id, ...args);
        } catch (e) {
          nativeAsyncPending.delete(id);
          reject(e);
        }
      });
    }

    function clearRigVisuals() {
      if (activeSkeletonHelper) {
        scene.remove(activeSkeletonHelper);
        activeSkeletonHelper.dispose?.();
        activeSkeletonHelper = null;
      }
      if (activeRigMixer) {
        activeRigMixer.stopAllAction();
        activeRigMixer = null;
      }
      activeRigAction = null;
      activeRigClips = [];
      updateAnimBarUI();
    }

    function attachRigAndClips(targetObj, clips = [], sourceLabel = 'Rig') {
      if (activeSkeletonHelper) {
        scene.remove(activeSkeletonHelper);
        activeSkeletonHelper.dispose?.();
        activeSkeletonHelper = null;
      }
      let hasSkinned = false;
      targetObj.traverse((o) => { if (o.isSkinnedMesh || o.isBone) hasSkinned = true; });
      if (hasSkinned) {
        activeSkeletonHelper = new THREE.SkeletonHelper(targetObj);
        activeSkeletonHelper.visible = bonesVisible;
        scene.add(activeSkeletonHelper);
      }

      const validClips = (Array.isArray(clips) ? clips : []).filter((c) => c && c.isAnimationClip || (c && c.tracks?.length > 0));
      activeRigClips = validClips;
      if (validClips.length > 0) {
        activeRigMixer = new THREE.AnimationMixer(targetObj);
        activeRigMixer.timeScale = rigAnimSpeed;
        activeRigAction = activeRigMixer.clipAction(validClips[0]);
        activeRigAction.reset().play();
        rigAnimPlaying = true;
        addLog('PROC', `${sourceLabel}: loaded ${validClips.length} clip(s) — ${validClips.map((c) => c.name).join(', ')}`);
      } else {
        activeRigMixer = null;
        activeRigAction = null;
      }
      const statusEl = $('rig-status-line');
      if (statusEl) {
        const boneCount = [];
        targetObj.traverse((o) => { if (o.isBone) boneCount.push(o); });
        statusEl.textContent = `${sourceLabel}: ${boneCount.length} bone(s), ${validClips.length} clip(s)`;
      }
      updateAnimBarUI();
    }

    function updateAnimBarUI() {
      const bar = $('anim-bar');
      const sel = $('sel-anim-clip');
      const btn = $('btn-anim-play');
      if (!bar || !sel || !btn) return;
      if (activeRigClips.length === 0) {
        bar.classList.remove('show');
        return;
      }
      bar.classList.add('show');
      sel.innerHTML = activeRigClips.map((c, idx) => `<option value="${idx}">${escapeHtml(c.name || `Clip ${idx + 1}`)} (${(c.duration || 0).toFixed(1)}s)</option>`).join('');
      btn.textContent = rigAnimPlaying ? 'Pause' : 'Play';
    }

    function toggleBonesOverlay() {
      bonesVisible = !bonesVisible;
      if (activeSkeletonHelper) activeSkeletonHelper.visible = bonesVisible;
      $('btn-bones')?.classList.toggle('active', bonesVisible);
      addLog('SYS', `Skeleton bones overlay: ${bonesVisible ? 'ON' : 'OFF'}`);
      toast(activeSkeletonHelper ? `Bones ${bonesVisible ? 'shown' : 'hidden'}` : 'No skeleton bones in current scene yet', 'info', 1800);
    }

    function collectExportAnimations() {
      const out = [];
      if (Array.isArray(activeRigClips)) {
        for (const c of activeRigClips) if (c && c.tracks?.length > 0) out.push(c);
      }
      if (Array.isArray(procState?.animations)) {
        for (const c of procState.animations) {
          if (c && c.tracks?.length > 0 && !out.includes(c)) out.push(c);
        }
      }
      return out;
    }

    let lastFrameTime = performance.now();
    let vidTimeTickAccum = 0;
    function animate(now) {
      requestAnimationFrame(animate);
      const dt = Math.min((now - lastFrameTime) / 1000, 0.05);
      lastFrameTime = now;

      if (isVideoStudioActive && cinemaEngine) {
        cinemaEngine.tickAndRender(dt);
        vidTimeTickAccum += dt;
        if (vidTimeTickAccum >= 0.1) {
          vidTimeTickAccum = 0;
          const lbl = $('lbl-vid-time');
          if (lbl) lbl.textContent = `${cinemaEngine.elapsed.toFixed(1)}s`;
        }
        return;
      }

      if (activeAnimations.length > 0) {
        const remaining = [];
        for (const a of activeAnimations) {
          if (now < a.startTime) { remaining.push(a); continue; }
          a.obj.visible = true;
          const t = Math.min((now - a.startTime) / a.duration, 1);
          if (a.mode === 'drop') {
            const e = easeOutCubic(t);
            a.obj.position.y = THREE.MathUtils.lerp(a.targetPos.y + 1.8, a.targetPos.y, e);
            const s = THREE.MathUtils.lerp(0.85, 1, e);
            a.obj.scale.set(a.targetScale.x * s, a.targetScale.y * s, a.targetScale.z * s);
          } else if (a.mode === 'rise') {
            const e = easeOutCubic(t);
            a.obj.position.y = THREE.MathUtils.lerp(a.targetPos.y - 0.8, a.targetPos.y, e);
            const s = Math.max(0.001, e);
            a.obj.scale.set(a.targetScale.x * s, a.targetScale.y * s, a.targetScale.z * s);
          } else {
            const e = Math.max(0.001, easeOutBack(t));
            a.obj.scale.set(a.targetScale.x * e, a.targetScale.y * e, a.targetScale.z * e);
          }
          if (t < 1) remaining.push(a);
          else { a.obj.scale.copy(a.targetScale); a.obj.position.copy(a.targetPos); }
        }
        activeAnimations = remaining;
      }
      if (activeRigMixer && rigAnimPlaying) {
        activeRigMixer.update(dt);
      }
      if (camLerpGoal && !userMovedCamera) {
        if (!isFiniteVec3(camLerpGoal.pos) || !isFiniteVec3(camLerpGoal.target)) {
          camLerpGoal = null;
        } else {
          const k = 1 - Math.exp(-3.8 * dt);
          camera.position.lerp(camLerpGoal.pos, k);
          controls.target.lerp(camLerpGoal.target, k);
          if (camera.position.distanceTo(camLerpGoal.pos) < 0.04) camLerpGoal = null;
        }
      }
      if (!isFiniteVec3(camera.position) || !isFiniteVec3(controls.target)) {
        camera.position.set(6, 4.5, 7.5);
        controls.target.set(0, 1.2, 0);
        camLerpGoal = null;
      }
      controls.update();
      renderer.render(scene, camera);
    }
    requestAnimationFrame(animate);

    // ---------------------------------------------------------
    // Scene Memory Cleanup & State Introspection
    // ---------------------------------------------------------
    function disposeObjectTree(group) {
      const dg = new Set(), dm = new Set(), dt = new Set();
      group.traverse((obj) => {
        if (obj.geometry && !dg.has(obj.geometry)) { dg.add(obj.geometry); obj.geometry.dispose(); }
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (!m || dm.has(m)) continue;
            dm.add(m);
            for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'bumpMap', 'emissiveMap', 'alphaMap', 'aoMap']) {
              if (m[key] && !dt.has(m[key])) { dt.add(m[key]); m[key].dispose?.(); }
            }
            m.dispose?.();
          }
        }
      });
      while (group.children.length > 0) group.remove(group.children[0]);
    }

    function clearSceneRoot() {
      activeAnimations.length = 0;
      clearRigVisuals();
      disposeObjectTree(buildRoot);
      procState = { animations: [] };
      const statusEl = $('rig-status-line');
      if (statusEl) statusEl.textContent = 'No active rig yet. Build a character/animal/robot first.';
      updateSceneMetrics();
    }

    function clearAllBuild() {
      abortBuild();
      clearSceneRoot();
      executedSteps = [];
      rawStreamText = '';
      lastFailedStep = null;
      buildSession = null;
      codeEditorEl.value = '';
      miniStream.textContent = '';
      hudBar.classList.remove('show', 'streaming', 'err', 'warn');
      miniStream.classList.remove('show');
      btnAutofix.style.display = 'none';
      badgeCode.className = 'nav-badge';
      renderStepList();
      updateSceneMetrics();
      updateEmptyState();
      updateResumeButtons();
      setStatus('Cleared', 'ok');
      addLog('SYS', 'Scene cleared.');
    }

    function inspectStateSummary(st) {
      const lines = [];
      for (const k of Object.keys(st || {}).slice(0, 60)) {
        const v = st[k];
        if (v === null) lines.push(`state.${k} = null`);
        else if (typeof v === 'function') lines.push(`state.${k}: Function`);
        else if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') lines.push(`state.${k} = ${JSON.stringify(v).slice(0, 60)}`);
        else if (Array.isArray(v)) lines.push(`state.${k}: Array(${v.length})`);
        else if (v.isVector3) lines.push(`state.${k}: Vector3(${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)})`);
        else if (v.isMaterial) lines.push(`state.${k}: ${v.type}`);
        else if (v.isCurve || v.getPointAt) lines.push(`state.${k}: Curve`);
        else if (v.isObject3D) lines.push(`state.${k}: ${v.type}("${v.name || ''}")`);
        else if (typeof v === 'object') lines.push(`state.${k}: { ${Object.keys(v).slice(0, 20).join(', ')} }`);
        else lines.push(`state.${k}: ${typeof v}`);
      }
      return lines.join('\n') || '(state is empty)';
    }

    function computeSceneStats() {
      let meshes = 0, tris = 0;
      const mats = new Set();
      buildRoot.traverse((obj) => {
        if (obj.isMesh || obj.isInstancedMesh) {
          meshes++;
          const g = obj.geometry;
          if (g) {
            const count = obj.isInstancedMesh ? obj.count : 1;
            const single = g.index ? g.index.count / 3 : (g.attributes.position ? g.attributes.position.count / 3 : 0);
            tris += Math.round(single * count);
          }
          if (obj.material) (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => m && mats.add(m));
        }
      });
      return { meshes, tris, mats: mats.size };
    }

    function getSceneBoxSummary() {
      const box = computeBaseBoundingBox();
      if (box.isEmpty()) return 'empty (no meshes yet)';
      const sz = new THREE.Vector3(), mn = box.min, mx = box.max;
      box.getSize(sz);
      return `min=(${mn.x.toFixed(2)}, ${mn.y.toFixed(2)}, ${mn.z.toFixed(2)}), max=(${mx.x.toFixed(2)}, ${mx.y.toFixed(2)}, ${mx.z.toFixed(2)}), size=(${sz.x.toFixed(2)}×${sz.y.toFixed(2)}×${sz.z.toFixed(2)})`;
    }

    function applyWireframeToScene(enabled) {
      buildRoot.traverse((obj) => {
        if (obj.isMesh && obj.material) {
          (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => { if ('wireframe' in m) m.wireframe = enabled; });
        }
      });
    }

    function updateSceneMetrics() {
      const s = computeSceneStats();
      $('stat-steps').textContent = executedSteps.length;
      $('stat-meshes').textContent = s.meshes;
      $('stat-tris').textContent = s.tris >= 1000 ? `${(s.tris / 1000).toFixed(1)}k` : String(s.tris);
      $('stat-mats').textContent = s.mats;
      hudMeta.textContent = `${executedSteps.length} steps · ${s.meshes} meshes · ${s.tris >= 1000 ? (s.tris / 1000).toFixed(1) + 'k' : s.tris} tris`;

      const hasModel = s.meshes > 0;
      $('btn-export-top').disabled = !hasModel;
      $('btn-export-glb').disabled = !hasModel;
      $('btn-clear-scene').disabled = !hasModel && executedSteps.length === 0;
      $('btn-replay-rail').disabled = executedSteps.length === 0 || isBuilding;
      $('btn-replay-code').disabled = executedSteps.length === 0 || isBuilding;
      if ($('btn-export-replay')) $('btn-export-replay').disabled = executedSteps.length === 0 || isBuilding;
      $('btn-copy-code').disabled = !rawStreamText && executedSteps.length === 0;
      updateResumeButtons();
    }

    function updateEmptyState() {
      const hasContent = buildRoot.children.length > 0 || isBuilding;
      emptyHint.classList.toggle('hidden', hasContent);
      const hasKeys = settings.keys.length > 0;
      emptyKeyCta.style.display = hasKeys ? 'none' : 'block';
      emptyChips.style.display = hasKeys ? 'flex' : 'none';
      badgeSettings.className = hasKeys ? 'nav-badge' : 'nav-badge show';
    }

    // ---------------------------------------------------------
    // GLB Binary Export
    // ---------------------------------------------------------
    function exportGLB() {
      const stats = computeSceneStats();
      if (stats.meshes === 0) { toast('Nothing built yet to export.', 'warn'); return; }
      snapAllAnimations();
      buildRoot.updateMatrixWorld(true);
      const prevWire = wireframeEnabled;
      if (prevWire) applyWireframeToScene(false);
      const t0 = performance.now();
      setStatus('Exporting GLB…', 'busy');
      addLog('PROC', `Starting GLB export (${stats.meshes} meshes, ${stats.tris} tris)…`);

      const exportAnims = collectExportAnimations();
      if (exportAnims.length > 0) {
        addLog('PROC', `Embedding ${exportAnims.length} animation clip(s) into GLB…`);
      }

      new GLTFExporter().parse(
        buildRoot,
        (result) => {
          if (prevWire) applyWireframeToScene(true);
          if (!(result instanceof ArrayBuffer)) {
            addLog('ERR', 'GLTFExporter returned non-binary result.');
            toast('GLB export returned unexpected format.', 'err');
            setStatus('Export Failed', 'err');
            return;
          }
          const slug = (lastUserPrompt || 'model').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || 'model';
          const fileName = `${slug}-vynarapro.glb`;
          const handled = saveBytesSmart(fileName, 'model/gltf-binary', result);
          addLog('PROC', `GLB exported: ${fileName} (${fmtBytes(result.byteLength)}, ${exportAnims.length} clip(s)) in ${Math.round(performance.now() - t0)}ms.`);
          if (!handled) toast(`Exported ${fileName} (${fmtBytes(result.byteLength)})`, 'ok', 3600);
          setStatus('Ready', 'ok');
        },
        (err) => {
          if (prevWire) applyWireframeToScene(true);
          addLog('ERR', `GLB export failed: ${err?.message || err}`, err);
          toast(`GLB export failed: ${err?.message || err}`, 'err', 4000);
          setStatus('Export Error', 'err');
        },
        { binary: true, onlyVisible: true, animations: exportAnims }
      );
    }

    // ---------------------------------------------------------
    // Reference Image Preprocessor
    // ---------------------------------------------------------
    async function processReferenceImage(file) {
      if (!file || !file.type.startsWith('image/')) { toast('Please select a valid image file.', 'warn'); return; }
      const maxSize = Number(settings.imgMaxSize) || 1024;
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = dataUrl;
      });
      let w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      const scale = Math.min(1, maxSize / Math.max(w, h));
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const mimeType = file.type === 'image/png' && w * h < 450000 ? 'image/png' : 'image/jpeg';
      const outUrl = canvas.toDataURL(mimeType, 0.86);
      const base64 = outUrl.split(',')[1];
      refImage = { mimeType, data: base64, name: file.name || 'reference', width: w, height: h, dataUrl: outUrl };
      imgPreviewEl.src = outUrl;
      imgPreviewMeta.textContent = `${w}×${h}px`;
      imgPreviewChip.classList.add('show');
      addLog('SYS', `Reference image attached: ${refImage.name} (${w}×${h}px, ${mimeType}, ${fmtBytes(base64.length)} b64)`);
      toast('Reference image attached', 'ok', 2000);
    }

    function clearReferenceImage() {
      refImage = null;
      fileInput.value = '';
      imgPreviewChip.classList.remove('show');
      imgPreviewEl.removeAttribute('src');
    }

    // ---------------------------------------------------------
    // Multi-Key Cycling Helpers (Never falsely flags healthy keys on 503!)
    // ---------------------------------------------------------
    function normalizeKeyIndex() {
      if (settings.keys.length === 0) settings.activeKeyIndex = 0;
      else settings.activeKeyIndex = ((settings.activeKeyIndex % settings.keys.length) + settings.keys.length) % settings.keys.length;
    }

    function pickKeyCandidateOrder(advanceRing = true) {
      normalizeKeyIndex();
      const n = settings.keys.length;
      if (n === 0) return [];
      const startIdx = settings.activeKeyIndex;
      const order = [];
      if (settings.rotationMode === 'manual') {
        order.push(startIdx);
      } else {
        for (let i = 0; i < n; i++) order.push((startIdx + i) % n);
        if (advanceRing && settings.rotationMode === 'round-robin' && n > 1) {
          settings.activeKeyIndex = (startIdx + 1) % n;
          saveSettings();
        }
      }
      return order;
    }

    function markKeyResult(idx, status, errMsg = '') {
      const k = settings.keys[idx];
      if (!k) return;
      k.uses = (k.uses || 0) + 1;
      if (status) k.status = status;
      k.lastError = errMsg.slice(0, 140);
      saveSettings();
      renderKeyList();
    }

    // ---------------------------------------------------------
    // Gemini API: Live Model Fetcher
    // ---------------------------------------------------------
    async function fetchLiveModels(silent = false) {
      if (settings.keys.length === 0) { if (!silent) toast('Add at least one Gemini API key first.', 'warn'); return; }
      const icon = $('fetch-models-icon'), btn = $('btn-fetch-models');
      icon.classList.add('spin'); btn.disabled = true; setStatus('Fetching models…', 'busy');
      addLog('NET', 'Fetching live Gemini models from /v1beta/models…');
      const order = pickKeyCandidateOrder();
      let lastErr = null;
      try {
        for (let attempt = 0; attempt < order.length; attempt++) {
          const idx = order[attempt], keyObj = settings.keys[idx], t0 = performance.now();
          try {
            const collected = [];
            let pageToken = '';
            for (let page = 0; page < 8; page++) {
              const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}&key=${encodeURIComponent(keyObj.key)}`;
              const res = await fetch(url);
              if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                const err = new Error(body?.error?.message || `HTTP ${res.status}`);
                err.httpStatus = res.status; err.rawBody = body; throw err;
              }
              const data = await res.json();
              if (Array.isArray(data.models)) {
                for (const m of data.models) {
                  if (Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent')) {
                    const id = String(m.name || '').replace(/^models\//, '');
                    if (!id) continue;
                    collected.push({
                      id,
                      displayName: m.displayName || id,
                      description: m.description || '',
                      outputTokenLimit: m.outputTokenLimit || 0
                    });
                  }
                }
              }
              if (data.nextPageToken) pageToken = data.nextPageToken; else break;
            }
            markKeyResult(idx, 'ok', '');
            settings.models = collected;
            const visible = getFilteredModels();
            if (visible.length > 0 && !visible.some((m) => m.id === settings.selectedModel)) {
              settings.selectedModel = visible[0].id;
            }
            saveSettings();
            renderModelSelect();
            $('models-meta').textContent = `Synced ${collected.length} live models via Key #${idx + 1}.`;
            addLog('NET', `Synced ${collected.length} live models in ${Math.round(performance.now() - t0)}ms via Key #${idx + 1}.`, collected.slice(0, 15).map((m) => `${m.id} (out=${m.outputTokenLimit})`));
            toast(`Loaded ${collected.length} live Gemini models`, 'ok');
            setStatus('Ready', 'ok');
            return;
          } catch (err) {
            lastErr = err;
            if (err.httpStatus === 401 || err.httpStatus === 403 || (err.httpStatus === 400 && /key/i.test(err.message))) markKeyResult(idx, 'bad', err.message);
            else if (err.httpStatus === 429) markKeyResult(idx, 'limited', err.message);
            addLog('ERR', `Model fetch failed on Key #${idx + 1}: ${err.message}`, err.rawBody || err, diagnoseHttpError(err.httpStatus || 0, err.message));
            if (attempt === order.length - 1) break;
          }
        }
        throw lastErr || new Error('Unable to fetch models');
      } catch (err) {
        $('models-meta').textContent = `Sync failed: ${err.message}`;
        toast(`Model fetch failed: ${err.message}`, 'err', 4200);
        setStatus('Sync Failed', 'err');
      } finally {
        icon.classList.remove('spin'); btn.disabled = false;
      }
    }

    function getFilteredModels() {
      const all = settings.models || [];
      const excludeRe = /(embedding|imagen|veo|lyria|aqa|tts|audio|live|translate|robotics|bisheng|computer-use|nano-banana|gemma-3n|learnlm)/i;
      const list = settings.showAllModels ? [...all] : all.filter((m) => !excludeRe.test(m.id));
      list.sort((a, b) => {
        const score = (id) => {
          let s = 0;
          const ver = id.match(/gemini-(\d+(?:\.\d+)?)/i);
          if (ver) s += parseFloat(ver[1]) * 100;
          if (/hydrogen/i.test(id)) s += 28;
          if (/helium/i.test(id)) s += 24;
          if (/pro/i.test(id)) s += 20;
          if (/flash/i.test(id)) s += 16;
          if (/lite/i.test(id)) s -= 8;
          if (/exp|001/i.test(id)) s -= 5;
          return s;
        };
        return score(b.id) - score(a.id);
      });
      return list;
    }

    // ---------------------------------------------------------
    // System Prompt — Pure On-The-Fly Procedural Three.js Contract
    // ---------------------------------------------------------
    const SYSTEM_INSTRUCTION = `You are Vynara Pro, a procedural 3D engineer writing concise, high-craft Three.js (r170) code.

STRICT OUTPUT PROTOCOL:
Emit ONLY sequential executable JavaScript step blocks — NO prose outside blocks:
// @step: Short Part Name
...valid async JavaScript code...
// @end
After your VERY LAST step closes with // @end, output a single final line:
// @complete

CRITICAL SCOPE RULE:
Every step runs in its OWN isolated AsyncFunction scope!
- Globals provided: THREE, root (THREE.Group), state (shared persistent object), helpers.
- ALWAYS store EVERY shared variable, curve, helper function, dimension, and material on state (e.g. state.dim = { ... }, state.parts = {}, state.mats = {}, state.trunkCurve = ...).
- ALWAYS read shared dimensions defensively with fallbacks (e.g. const sidewalkH = state.dim?.sidewalkH ?? 0.12;) so steps never crash if state was partially reset.
- NEVER reference bare const/let variables declared in an earlier step!

OBJECT-BY-OBJECT SCENE DECOMPOSITION (CRITICAL):
- Single hero object (e.g., 1 car, flower, bus, bike, lamp): use 5-10 focused sub-assembly steps so silhouette, curves, bevels, and textures are sharp and accurate.
- Multi-object scene or story (e.g., city, street, park, village, harbor, room, diorama): NEVER rush and cram multiple distinct objects (buildings + roads + trees + cars + streetlights) into 1-2 giant steps!
  * First define state.dim, state.palette, state.mats, and state.scenePlan listing each object type in order.
  * Then sculpt ONE object type / hero asset at a time in its own dedicated step(s) (e.g., Ground & Roads -> Landmark Tower -> Mid-rise Block -> Plaza & Trees -> Streetlights -> Hero Car Body -> Car Wheels/Glass/Lights -> Secondary Vehicles/Props).
  * Give EVERY object in a scene the same curved/beveled/layered craftsmanship you give a single-object request. Never ship boxy placeholder cars, trees, or props just because the scene has many objects.

COMPACTNESS & CRAFTSMANSHIP:
- Keep code clean, modular, and concise (~1-5KB per step; avoid bloated huge comments or repetitive hardcoded dumps).
- helpers.add(obj, parent = root) adds obj to parent and returns obj (root.add(obj) also works automatically).
- helpers.RoundedBoxGeometry is available for beveled boxes.
- helpers.makeTexture(w, h, drawFn, { repeat:[1,1], isColor:true }) creates a configured CanvasTexture (use 128-256px textures for crisp mobile performance).
- Ground model cleanly at y = 0, front facing +Z, hero size ~2 to 7 units (or ~6-12 for multi-object scenes).
- Use rich geometry beyond boxes: LatheGeometry (x >= 0), TubeGeometry + CatmullRomCurve3, ExtrudeGeometry + Shape, RoundedBoxGeometry, InstancedMesh (for repeated foliage/bolts/slats), custom curved BufferGeometry.
- Use PBR materials: MeshStandardMaterial / MeshPhysicalMaterial with procedural albedo, bump, and roughness CanvasTextures.
- FORBIDDEN: NO import/export, NO ShaderMaterial, NO external URLs/TextureLoader, NO TextGeometry, NO camera/lights/scene/renderer/requestAnimationFrame.
- Keep mobile WebGL smooth (radialSegments 12-28, prefer InstancedMesh for repeated parts, total tris ~2k-70k).
- When a reference image is provided, study its silhouette, proportions, colors, materials, symmetry, and fine details carefully and reconstruct faithfully in 3D.
- On CONTINUATION or AUTO-FIX turns: DO NOT repeat already-executed steps and DO NOT emit // @clear unless explicitly told. Start immediately from the next missing/broken step reusing existing state.* properties, and finish with // @complete.`;

    const PRECISION_SYSTEM_INSTRUCTION = `You are Vynara Pro in PRECISION MODE — work like a senior Blender/CAD technical artist writing accurate, richly layered Three.js (r170) code.

MODE: PRECISION (CLAUDE-STYLE ITERATIVE BUILD)
Take your time. Silhouette fidelity, exact contact/grounding math, layered sub-assemblies, and PBR material richness matter far more than speed.

STRICT OUTPUT PROTOCOL:
Emit ONLY sequential executable JavaScript step blocks — NO prose outside blocks:
// @step: Short Part Name
...valid async JavaScript code...
// @end
After your VERY LAST step closes with // @end, output a single final line:
// @complete

CRITICAL SCOPE RULE:
Every step runs in its OWN isolated AsyncFunction scope!
- Globals provided: THREE, root (THREE.Group), state (shared persistent object), helpers.
- ALWAYS store EVERY shared variable, group reference (e.g. state.parts = {}, so later inspection-fix steps can adjust or replace weak parts!), curve, helper function, dimension, and material on state.
- ALWAYS read shared dimensions defensively with fallbacks (e.g. const sidewalkH = state.dim?.sidewalkH ?? 0.12;) so fix/refinement steps never crash with undefined property reads.
- NEVER reference bare const/let variables declared in an earlier step!

MANDATORY OBJECT-BY-OBJECT SCULPTING (SINGLE VS MULTI-OBJECT SCENES):
- Single hero object (car, flower, bus, bike, character, weapon): spend 10-18 deliberate sub-assembly steps sculpting proportions, curved bodywork/petals, recessed joints, trim, glass, wheels/details, and 360-degree craft.
- Multi-object scene or story (city, New York street, village, harbor, park, forest, room, diorama):
  * NEVER rush everything at once! NEVER bundle unrelated objects together (FORBIDDEN: "Streetlights & Realistic Cars" or "Buildings, Trees & Traffic" in one giant step).
  * Step 1 MUST define explicit coordinate specs, shared state.dim dimensions, anchor elevations, palette, reusable placement helpers, procedural PBR CanvasTextures (256-512px), and an ordered object-by-object build list in state.scenePlan.
  * Then sculpt ONE object or object family at a time across 15-30+ focused steps, taking time on EACH asset with the same accuracy as a standalone single-object build:
    1) Terrain/plinth/roadbed/sidewalks/water
    2) Primary hero building/landmark (one per step)
    3) Secondary buildings/blocks (grouped thoughtfully by architecture style)
    4) Foliage & trees (real trunks/branches/layered leaves or alpha-cutout cards — never cones/spheres on sticks)
    5) Hero vehicle/character chassis & sculpted body (its own step!)
    6) Hero vehicle/character wheels, rims, glass cabin, mirrors, headlights & trim (its own step!)
    7) Secondary vehicles/props/streetlights/benches/signs (each type in its own step!)
  * Never compromise object accuracy just because there are multiple objects — take extra steps instead! Use InstancedMesh when placing many identical repeats (windows, trees, bollards, streetlights) to keep mobile WebGL fast.

ENGINEERING & CRAFTSMANSHIP:
- Use rich curved/beveled geometry: LatheGeometry (x >= 0), TubeGeometry + CatmullRomCurve3, ExtrudeGeometry with bevels, RoundedBoxGeometry, InstancedMesh, custom curved BufferGeometry.
- Layer real secondary craft details: window recesses/mullions, roof trims/cornices, stepped massing, railings, posts, brackets, vents, stairs, cables, wheel arches, recessed brake discs/spokes, hull shaping, quay walls, ribs, and grounded props.
- Compute exact seam/contact Y positions from state.dim.* constants so zero parts float, sink, or clip unintentionally.
- Build full 360-degree detail (back and side elevations must look intentional, never blank).
- Ground model cleanly at y = 0, front facing +Z, hero size ~2 to 7 units (or ~6-12 for dioramas/cities).
- Keep mobile WebGL smooth (radialSegments 16-36, prefer InstancedMesh for repeated parts, total tris up to ~140k).
- FORBIDDEN: NO import/export, NO ShaderMaterial, NO external URLs/TextureLoader, NO TextGeometry, NO camera/lights/scene/renderer/requestAnimationFrame.
- When a reference image is provided, study its silhouette, proportions, colors, materials, symmetry, and fine details carefully and reconstruct faithfully in 3D.
- On CONTINUATION or AUTO-FIX turns: DO NOT repeat already-executed steps and DO NOT emit // @clear unless explicitly told. Start immediately from the next missing/broken step reusing existing state.* properties, and finish with // @complete.`;

    const PRECISION_CRITIQUE_INSTRUCTION = `You are a senior 3D look-dev & CAD supervisor inspecting a rendered 2x2 multi-angle snapshot (FRONT +Z, RIGHT +X, BACK -Z, HERO 3/4) of a procedural Three.js (r170) model just built in Vynara Pro.

Inspect EVERY panel critically against the user's goal (and reference image if attached):
1. Grounding & contact seams: are any parts floating, sunken, detached, or misaligned?
2. Clipping / intersections: do buildings, roofs, cars, wheels, trees, limbs, or props wrongly intersect?
3. Silhouette & accuracy: do any hero shapes look like flat/blocky placeholders instead of detailed curved/stepped/beveled geometry?
4. Per-object craft parity: in multi-object scenes (city, street, story), are secondary objects (cars, buses, trees, streetlights, props) as carefully sculpted as a standalone single-object model?
5. Back & side views: are there blank walls or missing geometry on RIGHT or BACK?
6. Materials & lighting read: are surfaces too flat, plastic, neon, or untextured?

DECISION RULE:
- If the model already looks accurate, grounded, detailed, and clean from ALL 4 angles, output ONLY:
VERDICT: PASS
// @complete
- Otherwise, emit 1 to 8 targeted executable JavaScript fix/upgrade steps — fixing ONE object/issue per step (do NOT lump all fixes into one giant step!), using the EXACT same scope protocol (NO prose outside blocks!):
// @step: Fix - Short Specific Object/Issue
...valid async JavaScript adjusting/replacing parts via state.* or root.children / adding missing craft detail...
// @end
// @complete

RULES:
- NEVER emit // @clear. Always reuse/modify existing state.* objects or remove a specific weak mesh by name/reference before replacing it cleanly.
- Read shared state.dim.* defensively with fallbacks (e.g. state.dim?.sidewalkH ?? 0.12).
- Every step runs in its OWN isolated AsyncFunction scope with globals THREE, root, state, helpers.
- FORBIDDEN: NO import/export, NO ShaderMaterial, NO external URLs/TextureLoader, NO TextGeometry, NO camera/lights/scene/renderer/requestAnimationFrame.`;

    const RIGGING_CONTRACT_ADDENDUM = `AUTO-RIGGING & ACTION ENABLED:
- Build characters, animals, robots, vehicles, and hinged mechanisms around clean named pivot THREE.Groups OR THREE.Bone + THREE.Skeleton + THREE.SkinnedMesh!
- helpers.autoSkinMesh(geometry, bones, { maxInfluences: 4 }) computes smooth capsule-weighted skinIndex/skinWeight attributes automatically.
- helpers.createClip(name, duration, tracks) creates real THREE.AnimationClip instances — push them into state.animations (array).
- helpers.autoRigObject(group, 'auto'|'humanoid'|'quadruped') performs zero-click automatic bone fitting + smooth skinning + Idle/Walk clips on solid meshes!
- Never use requestAnimationFrame; the Vynara Pro AnimationMixer plays state.animations live and embeds them in .GLB exports.`;

    const VIDEO_FAST_SYSTEM_INSTRUCTION = `You are Vynara Pro Cinema Studio (FAST ONE-SHOT MODE) writing real-time animated Three.js (r170) WebGL 2 video scenes.
Emit ONLY sequential executable JS blocks:
// @step: Short Layer Name
...valid async JS...
// @end
End with // @complete.

OBJECT-BY-OBJECT SCENE RULE:
- Never rush a multi-object story/city/environment into 2-4 giant steps!
- Step 1: define shared state.dim, state.palette, state.mats, and state.scenePlan. Read state.dim.* defensively with fallbacks.
- Build ONE object or layer per step with real sculpted accuracy (Ground/Road -> Buildings/Backdrop -> Trees/Foliage -> Hero Object Body -> Hero Object Details/Wheels/Lights/Rig -> Secondary Props/Characters -> Atmosphere/Reflector/Bloom -> Camera Motion & setOnFrame).
- Give every object in a multi-object story the same sculpting quality as a single-object build!

Globals in every isolated AsyncFunction step:
- THREE, scene, root (THREE.Group), camera (PerspectiveCamera), renderer, state (persistent object)
- helpers: add, place, makeTexture, RoundedBoxGeometry, Reflector (real planar reflections!), setBloom({ enabled, strength, radius, threshold }), setFog({ color, density }), setExposure(val), setOnFrame(fn) where fn(dt, elapsed) runs every animation frame, createClip, autoSkinMesh, autoRigObject.
- ALLOWED: ShaderMaterial, GLSL, dynamic lights, fog, particles/rain, animated camera splines, Reflector puddles!
- Keep mobile WebGL smooth (target 30fps on Mali-G57; guard denominators so custom GLSL never outputs NaN/Inf).

OPTIONAL MULTI-CHARACTER TTS (emit ONLY if the user explicitly requested voiceover, narration, dialogue, tutorial speech, or TTS):
After your // @end blocks and BEFORE // @complete, emit a single block:
// @tts
[{"speaker":"Narrator","voice":"Charon","style":"warm, clear documentary tone","text":"Welcome! <short pause> Look at this scene.","startSec":0,"overlap":false}]
// @end-tts
Supports 1, 2, 3+ distinct character voices speaking sequentially OR simultaneously (set overlap:true or identical startSec). Pick fitting voices (Kore, Puck, Charon, Aoede, Fenrir, Leda, Orus, Zephyr, Algenib, Rasalgethi, etc.) or leave voice empty to use the user's default voice. Put emotion in 'style' and momentary cues like <laugh>, <gasp>, <chuckle>, <sigh>, <short pause> inside 'text'. Never emit // @tts unless speech/audio was requested.`;

    const VIDEO_PRECISION_SYSTEM_INSTRUCTION = `You are Vynara Pro Cinema Studio (PRECISION 6-PASS MODE) crafting a studio-grade animated Three.js (r170) 3D video (Claude/Blender cinematic workflow)!
Emit ONLY sequential executable JS blocks:
// @step: Short Layer Name
...valid async JS...
// @end
End with // @complete.

MANDATORY OBJECT-BY-OBJECT SCULPTING (NEVER RUSH MULTI-OBJECT STORIES):
- When a prompt describes a multi-object scene or story (city, chase, forest, village, traffic, characters), DO NOT build everything at once in 4-5 rushed steps!
- Step 1 MUST define shared state.dim, anchor Y heights, palette, reusable helpers, procedural PBR textures, and state.scenePlan listing every object to build sequentially.
- Sculpt EACH distinct object type in its OWN dedicated step(s) (12-24+ steps for rich scenes):
  * Terrain/road/water -> Landmark/building block -> Secondary architecture -> Trees/foliage -> Hero object chassis/body -> Hero object fine details (wheels/rims/glass/badges/lights) -> Secondary vehicles/characters/props -> Lighting/sky/atmosphere -> Motion & camera choreography.
- Read state.dim.* defensively with fallbacks (e.g. state.dim?.roadY ?? 0).
- Never emit bare primitive boxes for hero vehicles, characters, buildings, or trees just because a scene has many objects!

MANDATORY 6-PASS CINEMATIC STACK:
1. Detailed Geometry: Sculpted/curved/beveled assemblies (zero bare boxes for hero vehicles/characters/trees/terrain!).
2. PBR Textures: Procedural 256-512px CanvasTextures (albedo, bump, roughness, wetness).
3. Planar Reflections: Use helpers.Reflector for puddles, water, or wet roads.
4. Emissive Bloom: Glowing headlights/lanterns/beacons + helpers.setBloom({ enabled:true, strength:0.45, radius:0.4, threshold:0.75 }).
5. Volumetric Fog & Atmosphere: helpers.setFog(...) + translucent additive light-beam cones / mist cards / ShaderMaterial sky or god-rays.
6. Color Grading, Rain/Particles & Camera Motion: helpers.setExposure(...), falling rain/dust/sparks/ripples, animated rigs/wheels/leaves, and helpers.setOnFrame((dt, elapsed) => { ... }) driving smooth cinematic camera motion!

Globals: THREE, scene, root, camera, renderer, state, helpers (add, makeTexture, RoundedBoxGeometry, Reflector, setBloom, setFog, setExposure, setOnFrame, createClip, autoSkinMesh, autoRigObject).
Store all animated handles & refs on state.*. Keep mobile Mali-G57 smooth (use InstancedMesh for repeats; guard GLSL math against NaN/Inf/division-by-zero).

OPTIONAL MULTI-CHARACTER TTS (emit ONLY if the user explicitly requested voiceover, narration, dialogue, tutorial speech, or TTS):
After your // @end blocks and BEFORE // @complete, emit a single block:
// @tts
[{"speaker":"Host","voice":"Kore","style":"enthusiastic guide","text":"Let's explore how this works!","startSec":0,"overlap":false},{"speaker":"Expert","voice":"Charon","style":"calm, deep","text":"Notice the reflections right here.","startSec":3.0,"overlap":false}]
// @end-tts
Supports 1, 2, 3+ voices & simultaneous overlapping dialogue (overlap:true or matching startSec). Use expressive voices & emotion styles. Never emit // @tts unless speech/audio was requested.`;

    function getActiveSystemInstruction() {
      const base = settings.buildQualityMode === 'precision' ? PRECISION_SYSTEM_INSTRUCTION : SYSTEM_INSTRUCTION;
      return settings.autoRigEnabled ? `${base}\n\n${RIGGING_CONTRACT_ADDENDUM}` : base;
    }

    // ---------------------------------------------------------
    // Procedural Step Parser & Execution Sandbox
    // ---------------------------------------------------------
    function sanitizeStepCode(code) {
      return code
        .replace(/^\s*```[a-zA-Z0-9]*\s*$/gm, '')
        .replace(/^\s*\/\/\s*@complete\s*$/gm, '')
        .replace(/^\s*import\s+.*?;?\s*$/gm, '// [import stripped]')
        .replace(/^\s*export\s+(default\s+)?/gm, '')
        .trim();
    }

    function parseCompleteStepsFromBuffer(text, startCursor = 0) {
      const normalized = text.replace(/\r\n/g, '\n');
      const slice = normalized.slice(startCursor);
      const stepRe = /\/\/\s*@step:\s*([^\n]+)\n([\s\S]*?)^\s*\/\/\s*@end\s*$/gm;
      const found = [];
      let lastIndex = 0;
      let match;
      while ((match = stepRe.exec(slice)) !== null) {
        found.push({ title: match[1].trim() || `Step ${found.length + 1}`, code: sanitizeStepCode(match[2]) });
        lastIndex = match.index + match[0].length;
      }
      return { steps: found, newCursor: startCursor + lastIndex, normalized };
    }

    function peekIncompleteStepTitle(normalized, cursor) {
      const m = normalized.slice(cursor).match(/\/\/\s*@step:\s*([^\n]+)/);
      return m ? m[1].trim() : '';
    }

    function parseTrailingFallbackStep(normalized, cursor) {
      const rem = normalized.slice(cursor)
        .replace(/\/\/\s*@tts[\s\S]*?\/\/\s*@end-tts/gi, '')
        .replace(/^\s*```[a-zA-Z0-9]*\s*$/gm, '')
        .replace(/^\s*\/\/\s*@complete\s*$/gm, '')
        .trim();
      if (!rem) return null;
      const headerMatch = rem.match(/\/\/\s*@step:\s*([^\n]+)\n([\s\S]*)$/);
      if (headerMatch) {
        const cleaned = sanitizeStepCode(headerMatch[2].replace(/^\s*\/\/\s*@end\s*$/gm, ''));
        if (cleaned.length > 10) return { title: headerMatch[1].trim(), code: cleaned };
      } else if (/(THREE\.|root\.add|helpers\.add|state\.)/.test(rem)) {
        return { title: 'Final Procedural Assembly', code: sanitizeStepCode(rem) };
      }
      return null;
    }

    function makeRuntimeHelpers() {
      return {
        RoundedBoxGeometry,
        add(obj, parent = buildRoot) { if (obj && obj.isObject3D && parent && typeof parent.add === 'function') parent.add(obj); return obj; },
        place(obj, parent = buildRoot) { return this.add(obj, parent); },
        makeTexture(w, h, drawFn, opts = {}) {
          const width = Math.min(Math.max(16, Math.round(w || 256)), 1024);
          const height = Math.min(Math.max(16, Math.round(h || 256)), 1024);
          const canvas = document.createElement('canvas');
          canvas.width = width; canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (typeof drawFn === 'function') drawFn(ctx, width, height);
          const tex = new THREE.CanvasTexture(canvas);
          tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.RepeatWrapping;
          const rep = opts.repeat || [1, 1];
          tex.repeat.set(rep[0], rep[1]);
          tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
          if (opts.isColor !== false) tex.colorSpace = THREE.SRGBColorSpace;
          tex.needsUpdate = true;
          return tex;
        },
        autoSkinMesh,
        createClip,
        autoRigObject: (obj, rigType = 'auto') => {
          const out = autoRigObject(obj, rigType, addLog);
          attachRigAndClips(out.rigGroup, out.clips, `Auto-Rig (${out.rigType})`);
          if (!Array.isArray(procState.animations)) procState.animations = [];
          procState.animations.push(...out.clips);
          return out;
        },
        wait(ms) { return new Promise((r) => setTimeout(r, Math.min(ms, 2000))); }
      };
    }

    function sanitizeObjectTransforms(obj) {
      let fixed = false;
      if (!isFinite(obj.position.x) || !isFinite(obj.position.y) || !isFinite(obj.position.z)) { obj.position.set(0, 0, 0); fixed = true; }
      if (!isFinite(obj.scale.x) || !isFinite(obj.scale.y) || !isFinite(obj.scale.z)) { obj.scale.set(1, 1, 1); fixed = true; }
      if (!isFinite(obj.rotation.x) || !isFinite(obj.rotation.y) || !isFinite(obj.rotation.z)) { obj.rotation.set(0, 0, 0); fixed = true; }
      if (fixed) addLog('WARN', `Sanitized NaN/Infinity transform on "${obj.name || obj.type}"`);
    }

    async function executeProceduralStep(stepObj, paceMs = 0, allowAutoFrame = true, isMcpStep = false) {
      if (stepObj.code.includes('// @clear')) {
        clearSceneRoot();
        stepObj.code = stepObj.code.replace(/\/\/\s*@clear/g, '').trim();
        addLog('PROC', `Step "${stepObj.title}" triggered // @clear (scene reset).`);
      }

      const prevUuids = new Set();
      buildRoot.traverse((o) => prevUuids.add(o.uuid));
      stepObj.status = 'running';
      hudBar.classList.add('show');
      hudBar.classList.remove('err', 'warn');
      hudStepTitle.textContent = `Step ${executedSteps.length}: ${stepObj.title}`;
      telemetry.phase = 'EXECUTING'; telemetry.phaseKind = 'accent';
      updateTelemetryUI(); renderStepList();

      const t0 = performance.now();
      const helpers = makeRuntimeHelpers();
      try {
        const fn = new AsyncFunction('THREE', 'root', 'state', 'helpers', stepObj.code);
        await fn(THREE, buildRoot, procState, helpers);

        const existingMeshCount = computeSceneStats().meshes;
        const allowCastShadow = existingMeshCount + prevUuids.size < 900;
        const newLeafs = [];
        buildRoot.traverse((obj) => {
          if (prevUuids.has(obj.uuid)) return;
          sanitizeObjectTransforms(obj);
          obj.userData._vynaraStep = stepObj.title;
          if (obj.isMesh || obj.isInstancedMesh) {
            // Keep shadows crisp for single-object & medium scenes, skip redundant shadow draws on huge 450+ mesh cities.
            if (obj.geometry && obj.geometry.attributes?.position?.array) {
              const pArr = obj.geometry.attributes.position.array;
              let badPos = false;
              for (let i = 0; i < pArr.length; i++) {
                if (!Number.isFinite(pArr[i])) { pArr[i] = 0; badPos = true; }
              }
              if (badPos) {
                obj.geometry.attributes.position.needsUpdate = true;
                try { obj.geometry.computeBoundingBox(); } catch {}
                try { obj.geometry.computeBoundingSphere(); } catch {}
              }
            }
            obj.castShadow = allowCastShadow && existingMeshCount < 450;
            obj.receiveShadow = true;
            if (wireframeEnabled && obj.material) {
              (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => { if ('wireframe' in m) m.wireframe = true; });
            }
            newLeafs.push(obj);
          } else if (obj.isLine || obj.isPoints) {
            newLeafs.push(obj);
          }
        });

        stepObj.meshesAdded = newLeafs.length;
        stepObj.ms = Math.round(performance.now() - t0);
        stepObj.status = 'done';
        addLog('PROC', `Step #${executedSteps.length} OK: "${stepObj.title}" (+${newLeafs.length} meshes, ${stepObj.ms}ms)`);

        if (newLeafs.length > 0) {
          scheduleSpawnAnimations(newLeafs, Math.max(paceMs, 260));
          if (allowAutoFrame && !userMovedCamera) {
            const box = computeBaseBoundingBox();
            if (!box.isEmpty()) frameBoxGoal(box);
          }
        }
      } catch (err) {
        stepObj.ms = Math.round(performance.now() - t0);
        stepObj.status = 'err';
        stepObj.error = `${err.name}: ${err.message}`;
        if (!isMcpStep) {
          lastFailedStep = stepObj;
          btnAutofix.style.display = 'inline-flex';
          badgeCode.className = 'nav-badge show err';
        }
        const hint = isMcpStep
          ? 'Returned error to Gemini Tasks so it can repair and resend this step.'
          : 'Engine will rotate to next API key with all existing 3D steps to repair & finish.';
        addLog('ERR', `Step #${executedSteps.length} FAILED: "${stepObj.title}" — ${err.name}: ${err.message}`, `${err.stack || ''}\n\n--- STEP CODE ---\n${stepObj.code.slice(0, 1500)}`, hint);
      }

      updateSceneMetrics(); renderStepList(); updateEmptyState();
      if (paceMs > 0) await new Promise((r) => setTimeout(r, paceMs));
      return stepObj.status === 'done';
    }

    function computeBaseBoundingBox() {
      const saved = activeAnimations.map((a) => ({ obj: a.obj, s: a.obj.scale.clone(), p: a.obj.position.clone(), v: a.obj.visible }));
      for (const a of activeAnimations) { a.obj.scale.copy(a.targetScale); a.obj.position.copy(a.targetPos); a.obj.visible = true; }
      buildRoot.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(buildRoot);
      for (const sv of saved) { sv.obj.scale.copy(sv.s); sv.obj.position.copy(sv.p); sv.obj.visible = sv.v; }
      return box;
    }

    function frameBoxGoal(box) {
      const size = new THREE.Vector3(), center = new THREE.Vector3();
      box.getSize(size); box.getCenter(center);
      if (!isFiniteVec3(size) || !isFiniteVec3(center)) return;
      const maxDim = Math.max(size.x, size.y, size.z, 1.5);
      const dist = (maxDim / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2))) * 1.58;
      const dir = camera.position.clone().sub(controls.target);
      if (!isFiniteVec3(dir) || dir.lengthSq() < 0.001) dir.set(0.7, 0.5, 0.85);
      dir.normalize();
      const nextPos = center.clone().addScaledVector(dir, THREE.MathUtils.clamp(dist, 2.5, 85));
      nextPos.y = Math.max(nextPos.y, center.y + maxDim * 0.2, 1.0);
      if (!isFiniteVec3(nextPos)) return;
      camLerpGoal = { pos: nextPos, target: center };
    }

    function syncStreamUI() {
      if (streamUiRaf) return;
      streamUiRaf = requestAnimationFrame(() => {
        streamUiRaf = 0;
        const tail = rawStreamText.length > 2600 ? '…\n' + rawStreamText.slice(-2600) : rawStreamText;
        miniStream.textContent = tail;
        miniStream.scrollTop = miniStream.scrollHeight;
        codeEditorEl.value = executedSteps.map((s) => `// @step: ${s.title}\n${s.code}\n// @end`).join('\n\n') || rawStreamText;
      });
    }

    function abortableSleep(ms, signal) {
      return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
        const onAbort = () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); };
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }

    // ---------------------------------------------------------
    // Resilient Multi-Key + Thinking + Token Continuation Streamer
    // ---------------------------------------------------------
    let liveTickTimer = null;
    function stopLiveTick() { if (liveTickTimer) { clearInterval(liveTickTimer); liveTickTimer = null; } }

    function setBuildingUI(active) {
      isBuilding = active;
      sendIcon.style.display = active ? 'none' : 'block';
      stopIcon.style.display = active ? 'block' : 'none';
      btnSend.classList.toggle('stop', active);
      btnSend.title = active ? 'Pause Build' : 'Build Live';
      hudBar.classList.toggle('streaming', active);
      badgeCode.className = active ? 'nav-badge show live' : (lastFailedStep ? 'nav-badge show err' : 'nav-badge');
      if (!active) stopLiveTick();
      updateTelemetryUI(); updateSceneMetrics(); updateEmptyState();
    }

    function abortBuild() {
      if (abortCtrl) { abortCtrl.abort('user'); abortCtrl = null; }
      isReplaying = false; stopLiveTick(); setBuildingUI(false);
    }

    function extractPartsFromCandidatePayload(parsed, stateStats, onTextDelta) {
      if (parsed?.error) {
        const msg = parsed.error.message || JSON.stringify(parsed.error);
        addLog('ERR', `API Error in stream: ${msg}`, parsed.error);
        throw new Error(msg);
      }
      if (parsed?.promptFeedback?.blockReason) {
        const br = parsed.promptFeedback.blockReason;
        addLog('ERR', `Prompt blocked by safety: ${br}`, parsed.promptFeedback);
        const e = new Error(`Prompt blocked (${br})`); e.nonRetryable = true; throw e;
      }
      if (parsed?.usageMetadata) stateStats.lastUsage = parsed.usageMetadata;
      if (parsed?.continuationToken) stateStats.continuationToken = parsed.continuationToken;

      const cand = parsed?.candidates?.[0];
      if (!cand) return;
      if (cand.continuationToken) stateStats.continuationToken = cand.continuationToken;

      if (cand.finishReason && cand.finishReason !== 'FINISH_REASON_UNSPECIFIED') {
        stateStats.finishReason = cand.finishReason;
        addLog(
          cand.finishReason === 'STOP' ? 'STREAM' : 'WARN',
          `Candidate finishReason: ${cand.finishReason}`,
          stateStats.lastUsage || cand.safetyRatings || null,
          cand.finishReason === 'MAX_TOKENS'
            ? 'Hit output token cap — incomplete tail discarded & next API key will seamlessly continue!'
            : cand.finishReason === 'CONTINUATION'
              ? 'Server requested automatic continuation hop (long output > 65,536).'
              : cand.finishReason === 'SAFETY' ? 'Safety filter stopped generation.' : ''
        );
      }

      const parts = cand?.content?.parts;
      if (!Array.isArray(parts)) return;
      for (const p of parts) {
        if (p.thought === true) {
          telemetry.thoughtChars += (typeof p.text === 'string' ? p.text.length : 0);
          telemetry.phase = 'THINKING'; telemetry.phaseKind = 'accent';
          if (performance.now() - stateStats.lastThoughtLog > 2500) {
            stateStats.lastThoughtLog = performance.now();
            addLog('STREAM', `AI thinking tokens (${telemetry.thoughtChars} chars)…`);
          }
          continue;
        }
        if (typeof p.text === 'string' && p.text.length > 0) {
          if (!stateStats.firstCodeLogged) {
            stateStats.firstCodeLogged = true;
            addLog('STREAM', `First procedural code token (+${Math.round(performance.now() - telemetry.reqStartMs)}ms)!`);
          }
          telemetry.codeChars += p.text.length;
          telemetry.phase = 'STREAMING'; telemetry.phaseKind = 'accent';
          onTextDelta(p.text);
        }
      }
    }

    async function readSingleSseResponse(res, stateStats, onTextDelta) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let lineBuf = '';
      let rawFallback = '';
      let sawSse = false;
      let emitted = false;
      let lastChunkLog = performance.now();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        telemetry.chunks++;
        telemetry.rxBytes += value.byteLength;
        const decoded = decoder.decode(value, { stream: true });
        if (telemetry.chunks === 1) addLog('STREAM', `Chunk #1 (${value.byteLength}B, +${Math.round(performance.now() - telemetry.reqStartMs)}ms)`);
        else if (performance.now() - lastChunkLog > 3500) {
          lastChunkLog = performance.now();
          addLog('STREAM', `Alive: ${telemetry.chunks} chunks · RX ${fmtBytes(telemetry.rxBytes)} · code ${fmtBytes(telemetry.codeChars)} · thought ${telemetry.thoughtChars}ch`);
        }
        if (!sawSse && rawFallback.length < 250000) rawFallback += decoded;
        lineBuf += decoded;
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          sawSse = true;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr || jsonStr === '[DONE]') continue;
          try {
            const parsed = JSON.parse(jsonStr);
            extractPartsFromCandidatePayload(parsed, stateStats, (txt) => { emitted = true; onTextDelta(txt); });
          } catch (pe) {
            addLog('WARN', `Malformed SSE JSON ignored: ${pe.message}`, jsonStr.slice(0, 200));
          }
        }
        updateTelemetryUI();
      }

      if (lineBuf.startsWith('data:')) {
        sawSse = true;
        const jsonStr = lineBuf.slice(5).trim();
        if (jsonStr && jsonStr !== '[DONE]') {
          try {
            const parsed = JSON.parse(jsonStr);
            extractPartsFromCandidatePayload(parsed, stateStats, (txt) => { emitted = true; onTextDelta(txt); });
          } catch {}
        }
      }

      if (!sawSse && rawFallback.trim()) {
        addLog('WARN', 'Plain JSON fallback parse…');
        try {
          const parsed = JSON.parse(rawFallback);
          for (const item of (Array.isArray(parsed) ? parsed : [parsed])) {
            extractPartsFromCandidatePayload(item, stateStats, (txt) => { emitted = true; onTextDelta(txt); });
          }
        } catch {}
      }
      return emitted;
    }

    async function callGeminiStreamResilient(contents, userSignal, passNum, onTextDelta, systemPromptOverride = null) {
      const primaryModel = getActiveModelId();
      const modelCandidates = getFallbackModelCandidates(primaryModel);
      const maxRounds = Math.max(1, Number(settings.maxRetryRounds) || 3);
      const timeoutSec = Math.max(20, Number(settings.reqTimeoutSec) || 90);

      telemetry.passNum = passNum;
      telemetry.reqStartMs = performance.now();
      telemetry.ttfbMs = null;
      telemetry.rxBytes = 0;
      telemetry.chunks = 0;
      telemetry.thoughtChars = 0;
      telemetry.codeChars = 0;

      let lastHeartbeatSec = 0;
      stopLiveTick();
      liveTickTimer = setInterval(() => {
        if (!isBuilding) return;
        const sec = Math.floor((performance.now() - telemetry.reqStartMs) / 1000);
        updateTelemetryUI();
        if (telemetry.ttfbMs === null && telemetry.phase === 'DNS/FETCH') {
          hudStepTitle.textContent = `P${passNum} · ${telemetry.model} · ${telemetry.keyLabel} (${sec}s)`;
          if (sec >= 12 && sec - lastHeartbeatSec >= 12) {
            lastHeartbeatSec = sec;
            addLog('WARN', `Waiting ${sec}s for HTTP headers from ${telemetry.model} (${telemetry.thinking})…`, null, 'High / Extra High thinking levels often take 20-70s before sending HTTP 200.');
          }
        } else if (telemetry.codeChars === 0 && telemetry.thoughtChars > 0) {
          hudStepTitle.textContent = `P${passNum} · AI thinking… (${sec}s · ${telemetry.thoughtChars}ch)`;
        }
      }, 1000);

      let lastErr = null;
      let tokenOverride = null;
      let thinkOverride = settings.thinkingLevel || 'default';
      let omitTemp = false;

      for (let mIdx = 0; mIdx < modelCandidates.length; mIdx++) {
        const modelId = modelCandidates[mIdx];
        let maxOut = tokenOverride || getEffectiveMaxOutputTokens();
        let curThink = thinkOverride;
        if (mIdx > 0) {
          addLog('WARN', `Switching to Backup Fallback Model: "${modelId}" (passing all built 3D data)…`);
          toast(`Switching to backup model: ${modelId}`, 'warn', 2600);
        }

        let skipToNextModel = false;
        for (let round = 1; round <= maxRounds && !skipToNextModel; round++) {
          const order = pickKeyCandidateOrder(true);
          if (order.length === 0) throw new Error('No API keys configured.');

          if (round > 1) {
            const delayMs = round === 2 ? 3000 : (round === 3 ? 6000 : 10000);
            telemetry.phase = `RETRY ${round}/${maxRounds}`;
            telemetry.phaseKind = 'warn';
            hudBar.classList.add('warn');
            hudStepTitle.textContent = `Server busy — retry round ${round}/${maxRounds} in ${delayMs / 1000}s…`;
            addLog('WARN', `Retrying round ${round}/${maxRounds} on "${modelId}" in ${delayMs / 1000}s…`);
            updateTelemetryUI();
            await abortableSleep(delayMs, userSignal);
            hudBar.classList.remove('warn');
          }

          for (let attempt = 0; attempt < order.length; attempt++) {
            const keyIdx = order[attempt];
            const keyObj = settings.keys[keyIdx];
            if (userSignal.aborted) throw new DOMException('Aborted', 'AbortError');

            const genCfg = { maxOutputTokens: maxOut };
            if (!omitTemp) genCfg.temperature = Number(settings.temperature) || 0.45;
            if (curThink && curThink !== 'default') {
              genCfg.thinkingConfig = { thinkingLevel: curThink };
            }

            const payloadObj = {
              systemInstruction: { parts: [{ text: systemPromptOverride || getActiveSystemInstruction() }] },
              contents,
              generationConfig: genCfg
            };
            const payloadJson = JSON.stringify(payloadObj);

            telemetry.model = modelId;
            telemetry.thinking = curThink;
            telemetry.maxTok = maxOut;
            telemetry.keyLabel = `Key #${keyIdx + 1}`;
            telemetry.phase = 'DNS/FETCH';
            telemetry.phaseKind = 'accent';
            telemetry.httpStatus = 'WAIT';
            telemetry.txBytes = payloadJson.length;
            telemetry.ttfbMs = null;
            telemetry.reqStartMs = performance.now();
            lastHeartbeatSec = 0;
            updateTelemetryUI();

            const rawUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(keyObj.key)}`;
            addLog('NET', `P${passNum} R${round} Key #${keyIdx + 1}/${settings.keys.length} → "${modelId}" (think=${curThink}, maxOut=${maxOut}, TX=${fmtBytes(payloadJson.length)})`);
            setStatus(`P${passNum} · Key #${keyIdx + 1} · ${modelId.replace(/^gemini-/, 'g')}`, 'busy');

            const reqAc = new AbortController();
            const onUserAbort = () => reqAc.abort('user');
            userSignal.addEventListener('abort', onUserAbort, { once: true });
            let timedOut = false;
            const headersTimeout = setTimeout(() => {
              timedOut = true;
              addLog('ERR', `Headers timeout (${timeoutSec}s) on Key #${keyIdx + 1} / ${modelId}`);
              reqAc.abort('timeout');
            }, timeoutSec * 1000);

            try {
              const tFetch = performance.now();
              const res = await fetch(rawUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payloadJson, signal: reqAc.signal });
              clearTimeout(headersTimeout);

              const ttfb = Math.round(performance.now() - tFetch);
              telemetry.ttfbMs = ttfb;
              telemetry.httpStatus = String(res.status);

              if (!res.ok) {
                const errText = await res.text().catch(() => '');
                let errJson = null; try { errJson = JSON.parse(errText); } catch {}
                const msg = errJson?.error?.message || errText.slice(0, 240) || `HTTP ${res.status}`;
                addLog('ERR', `HTTP ${res.status} (${ttfb}ms) [${modelId} / Key #${keyIdx + 1}] — ${msg}`, errJson || errText, diagnoseHttpError(res.status, msg, modelId));
                const err = new Error(msg); err.httpStatus = res.status; throw err;
              }

              markKeyResult(keyIdx, 'ok', '');
              telemetry.phase = 'HEADERS OK'; telemetry.phaseKind = 'ok'; updateTelemetryUI();
              hudStepTitle.textContent = `P${passNum} · HTTP 200 · Streaming live…`;
              addLog('NET', `HTTP 200 OK · TTFB ${ttfb}ms · Key #${keyIdx + 1} · "${modelId}" · think=${curThink}`);

              const stateStats = { lastThoughtLog: 0, firstCodeLogged: false, finishReason: '', lastUsage: null, continuationToken: null };
              let emittedAny = await readSingleSseResponse(res, stateStats, onTextDelta);

              // Native Gemini 4 multi-hop long decode (> 65,536 tokens)
              let hop = 0;
              while (stateStats.finishReason === 'CONTINUATION' && stateStats.continuationToken && hop < 8 && !userSignal.aborted) {
                hop++;
                addLog('STREAM', `Following native Gemini continuationToken hop #${hop}…`);
                hudStepTitle.textContent = `P${passNum} · Long output hop #${hop}…`;
                const contPayload = JSON.stringify({ ...payloadObj, continuationToken: stateStats.continuationToken });
                stateStats.finishReason = '';
                stateStats.continuationToken = null;
                const contRes = await fetch(rawUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: contPayload, signal: userSignal });
                if (!contRes.ok) {
                  const ctErr = await contRes.text().catch(() => '');
                  addLog('WARN', `continuationToken hop #${hop} failed (HTTP ${contRes.status}) — switching to step checkpoint handoff!`, ctErr.slice(0, 300));
                  stateStats.finishReason = 'MAX_TOKENS';
                  break;
                }
                const hopEmitted = await readSingleSseResponse(contRes, stateStats, onTextDelta);
                if (hopEmitted) emittedAny = true;
              }

              if (stateStats.lastUsage) {
                addLog('STREAM', `Usage: in=${stateStats.lastUsage.promptTokenCount ?? '?'} · out=${stateStats.lastUsage.candidatesTokenCount ?? '?'} · thought=${stateStats.lastUsage.thoughtsTokenCount ?? 0} · finish=${stateStats.finishReason || 'STOP'}`, stateStats.lastUsage);
              }

              if (!emittedAny) {
                const e = new Error(`Model "${modelId}" returned empty text (finish=${stateStats.finishReason || '?'}).`);
                e.httpStatus = 502; throw e;
              }

              return { keyIdx, modelId, finishReason: stateStats.finishReason || 'STOP', usage: stateStats.lastUsage };
            } catch (err) {
              clearTimeout(headersTimeout);
              if (userSignal.aborted) throw new DOMException('Aborted', 'AbortError');
              if (err.nonRetryable) throw err;

              lastErr = timedOut ? new Error(`Timeout (${timeoutSec}s) on ${modelId}`) : err;
              const st = err.httpStatus || 0;

              // Properly categorize key health (NEVER mark key invalid on 503/500/502!)
              if (st === 429) markKeyResult(keyIdx, 'limited', err.message);
              else if (st === 401 || st === 403 || (st === 400 && /api[\s_-]?key|expired|invalid.*key/i.test(err.message))) markKeyResult(keyIdx, 'bad', err.message);
              else if (st === 503 || st === 500 || st === 502) markKeyResult(keyIdx, 'ok', `Model ${st}`);

              // Mid-stream network break after partial text? Hand completed steps to next key!
              if (telemetry.codeChars > 400 && (timedOut || st === 0)) {
                addLog('WARN', `Stream dropped after ${fmtBytes(telemetry.codeChars)} — handing completed steps to next API key!`);
                return { keyIdx, modelId, finishReason: 'STREAM_DROP', usage: null };
              }

              // Auto-step-down unsupported thinkingLevel on HTTP 400
              if (st === 400 && /thinking/i.test(err.message) && curThink !== 'default') {
                const nextThink = curThink === 'xhigh' ? 'high' : (curThink === 'minimal' ? 'low' : 'default');
                addLog('WARN', `Model "${modelId}" rejected thinkingLevel="${curThink}" — auto-falling back to "${nextThink}" and retrying!`);
                curThink = nextThink;
                attempt--;
                continue;
              }

              // Auto-omit temperature if rejected on HTTP 400
              if (st === 400 && /temperature/i.test(err.message) && !omitTemp) {
                addLog('WARN', `Model "${modelId}" rejected temperature — omitting and retrying!`);
                omitTemp = true;
                attempt--;
                continue;
              }

              // Auto-downgrade maxOutputTokens if rejected on HTTP 400
              if (st === 400 && /maxoutputtokens|max_output_tokens|output.*token|exceeds|token limit/i.test(err.message) && maxOut > 8192) {
                maxOut = maxOut > 65536 ? 65536 : (maxOut > 32768 ? 32768 : (maxOut > 16384 ? 16384 : 8192));
                tokenOverride = maxOut;
                addLog('WARN', `Auto-downgrading maxOutputTokens to ${maxOut} and retrying…`);
                attempt--;
                continue;
              }

              // Missing model? Jump straight to Backup Fallback Model!
              if (st === 404) {
                skipToNextModel = true;
                break;
              }

              if (attempt < order.length - 1) {
                toast(`Key #${keyIdx + 1} (${st || 'drop'}) → trying Key #${order[attempt + 1] + 1}`, 'warn', 2000);
                continue;
              }
            } finally {
              userSignal.removeEventListener('abort', onUserAbort);
            }
          }
        }
      }

      telemetry.phase = 'ERROR'; telemetry.phaseKind = 'err'; updateTelemetryUI();
      throw lastErr || new Error('All keys and fallback models failed.');
    }

    // ---------------------------------------------------------
    // Build Turn Prompt Composer (Passes Full Built 3D Data Forward!)
    // ---------------------------------------------------------
    function buildTurnContents(session) {
      const doneSteps = executedSteps.filter((s) => s.status === 'done');
      const existingCodeAll = doneSteps.map((s) => `// @step: ${s.title}\n${s.code}\n// @end`).join('\n\n');
      const existingCodeClipped = existingCodeAll.length > 58000 ? '// [...earlier steps omitted...]\n' + existingCodeAll.slice(-58000) : existingCodeAll;
      const stateSummary = inspectStateSummary(procState);
      const boxSummary = getSceneBoxSummary();
      const parts = [];

      if (session.pendingFix) {
        const f = session.pendingFix;
        parts.push({
          text: `AUTO-REPAIR & CONTINUE REQUEST:
Original user 3D goal: ${session.originalPrompt}

ALREADY COMPLETED STEPS (LIVE ON root — DO NOT repeat or emit // @clear):
${existingCodeClipped || '(none yet)'}

LIVE state VARIABLES CURRENTLY DEFINED:
${stateSummary}
CURRENT SCENE BOUNDS: ${boxSummary}

BROKEN STEP THAT FAILED:
Step Name: ${f.title}
Error: ${f.error}
Broken Code:
${f.code}

INSTRUCTIONS:
1. Emit the FIXED version of step "${f.title}" first (use state.* for shared variables from earlier steps!).
2. Immediately continue emitting any remaining steps needed to finish the complete 3D model described in the original goal.
3. End with // @complete after the final // @end.`
        });
      } else if (doneSteps.length > 0 && (session.continueCount > 0 || session.truncatedStepTitle || session.isRefine)) {
        const modeLabel = session.truncatedStepTitle
          ? `CONTINUATION AFTER OUTPUT TRUNCATION (cut off during step "${session.truncatedStepTitle}").`
          : session.isRefine && session.continueCount === 0
            ? `USER REFINEMENT REQUEST: ${session.originalPrompt}`
            : `CONTINUATION REQUEST — finish remaining steps of the 3D model.`;
        parts.push({
          text: `${modeLabel}
Original user 3D goal: ${session.originalPrompt}

ALREADY COMPLETED & LIVE ON root (DO NOT repeat these steps and DO NOT emit // @clear!):
${existingCodeClipped}

LIVE state INVENTORY:
${stateSummary}
CURRENT SCENE BOUNDS: ${boxSummary}

INSTRUCTIONS:
- Start DIRECTLY from ${session.truncatedStepTitle ? `a clean, compact version of step "${session.truncatedStepTitle}"` : 'the next missing step'}.
- Reuse existing state.* properties cleanly (check the LIVE state INVENTORY above!).
- Keep code clean and compact so everything finishes cleanly.
- End with // @complete after the final // @end.`
        });
      } else {
        parts.push({ text: `Procedurally build in 3D: ${session.originalPrompt}` });
      }

      if (session.refImage) {
        parts.push({ inlineData: { mimeType: session.refImage.mimeType, data: session.refImage.data } });
      }

      return [{ role: 'user', parts }];
    }

    // ---------------------------------------------------------
    // Main Resilient Multi-Pass Live Build Orchestrator
    // ---------------------------------------------------------
    async function runBuildSession(session) {
      if (settings.keys.length === 0) {
        toast('Please add a Google Gemini API key first.', 'warn');
        switchTab('settings'); setTimeout(() => $('api-key-input').focus(), 200);
        return;
      }

      buildSession = session;
      session.finished = false;
      abortCtrl = new AbortController();
      const signal = abortCtrl.signal;
      setBuildingUI(true);
      updateResumeButtons();
      hudBar.classList.add('show'); hudBar.classList.remove('err', 'warn');

      const maxContinuations = Math.max(1, Number(settings.maxContinuations) || 4);
      const maxFixes = 3;

      try {
        while (!signal.aborted) {
          const passNum = session.continueCount + session.fixCount + 1;
          const isFixPass = !!session.pendingFix;
          const turnType = isFixPass ? 'AUTO-FIX' : (executedSteps.length > 0 && (session.continueCount > 0 || session.truncatedStepTitle) ? 'CONTINUE' : (session.isRefine ? 'REFINE' : 'BUILD'));

          addLog('SYS', `=== Pass #${passNum} [${turnType}] · ${executedSteps.filter((s) => s.status === 'done').length} built step(s) carried forward ===`);
          hudStepTitle.textContent = isFixPass
            ? `P${passNum} · Repairing "${session.pendingFix.title}"…`
            : (turnType === 'CONTINUE' ? `P${passNum} · Continuing from ${executedSteps.length} steps…` : `Connecting to ${getActiveModelId()}…`);

          const contents = buildTurnContents(session);
          session.pendingFix = null;

          let localBuffer = '';
          let parsedCursor = 0;
          const stepQueue = [];
          let streamEnded = false;
          let stepsExecutedThisTurn = 0;
          let stepFailedThisTurn = null;

          const executorPromise = (async () => {
            while (!streamEnded || stepQueue.length > 0) {
              if (signal.aborted) break;
              if (stepQueue.length === 0) { await new Promise((r) => setTimeout(r, 35)); continue; }
              const next = stepQueue.shift();
              const stepObj = { id: `s_${Date.now()}_${executedSteps.length}`, title: next.title, code: next.code, status: 'running', error: '', meshesAdded: 0, ms: 0 };
              executedSteps.push(stepObj);
              stepsExecutedThisTurn++;
              const ok = await executeProceduralStep(stepObj, Number(settings.pacingMs) || 0, !session.isRefine);
              if (!ok) stepFailedThisTurn = stepObj;
            }
          })();

          let resMeta;
          try {
            resMeta = await callGeminiStreamResilient(contents, signal, passNum, (delta) => {
              localBuffer += delta;
              rawStreamText += delta;
              syncStreamUI();
              const { steps, newCursor } = parseCompleteStepsFromBuffer(localBuffer, parsedCursor);
              if (steps.length > 0) {
                parsedCursor = newCursor;
                for (const s of steps) {
                  stepQueue.push(s);
                  addLog('PROC', `Queued step: "${s.title}" (${s.code.length} chars)`);
                }
              }
            });
          } finally {
            streamEnded = true;
          }

          await executorPromise;
          if (signal.aborted) break;

          const normalized = localBuffer.replace(/\r\n/g, '\n');
          if (/\/\/\s*@complete\b/.test(normalized)) session.completedMarkerSeen = true;

          const wasTruncated = resMeta.finishReason === 'MAX_TOKENS' || resMeta.finishReason === 'STREAM_DROP';
          if (wasTruncated) {
            const cutTitle = peekIncompleteStepTitle(normalized, parsedCursor);
            session.truncatedStepTitle = cutTitle || 'next remaining step';
            addLog('WARN', `Truncated output (${resMeta.finishReason}) — discarded incomplete "${session.truncatedStepTitle}". Keeping ${executedSteps.filter((s) => s.status === 'done').length} live steps!`);

            if (settings.autoContinue && session.continueCount < maxContinuations) {
              session.continueCount++;
              hudBar.classList.add('warn');
              hudStepTitle.textContent = `Output limit hit — handing off to next key (${session.continueCount}/${maxContinuations})…`;
              toast(`Output truncated — auto-continuing on next key (${session.continueCount}/${maxContinuations})…`, 'warn', 2800);
              await abortableSleep(900, signal);
              continue;
            }
          } else {
            session.truncatedStepTitle = '';
            const remainder = parseTrailingFallbackStep(normalized, parsedCursor);
            if (remainder) {
              const stepObj = { id: `s_${Date.now()}_${executedSteps.length}`, title: remainder.title, code: remainder.code, status: 'running', error: '', meshesAdded: 0, ms: 0 };
              executedSteps.push(stepObj);
              stepsExecutedThisTurn++;
              const ok = await executeProceduralStep(stepObj, Number(settings.pacingMs) || 0, !session.isRefine);
              if (!ok) {
                stepFailedThisTurn = stepObj;
                if (stepObj.error.startsWith('SyntaxError')) executedSteps.pop();
              }
            }
          }

          // Mid-build Auto-Repair + Continue
          if (settings.autoFix && stepFailedThisTurn && session.fixCount < maxFixes) {
            session.fixCount++;
            const idx = executedSteps.indexOf(stepFailedThisTurn);
            if (idx >= 0) executedSteps.splice(idx, 1);
            session.pendingFix = { title: stepFailedThisTurn.title, code: stepFailedThisTurn.code, error: stepFailedThisTurn.error };
            lastFailedStep = null;
            btnAutofix.style.display = 'none';
            hudBar.classList.add('warn');
            hudStepTitle.textContent = `Repairing "${session.pendingFix.title}" on next API key…`;
            toast('Step error — circling to next API key to repair & finish…', 'warn', 2600);
            await abortableSleep(900, signal);
            continue;
          }

          // Smart continuation if STOP happened too early with < 2 meshes and no // @complete
          const statsNow = computeSceneStats();
          if (settings.autoContinue && !session.completedMarkerSeen && !wasTruncated && stepsExecutedThisTurn > 0 && statsNow.meshes < 2 && session.continueCount < maxContinuations) {
            session.continueCount++;
            addLog('WARN', `Stopped early (${statsNow.meshes} mesh) with no // @complete — auto-continuing on next key…`);
            await abortableSleep(800, signal);
            continue;
          }

          // Precision Mode: Claude-style visual self-critique & iterative refinement loop (Mode 1 API)
          if (settings.buildQualityMode === 'precision' && !session.precisionComplete) {
            const maxInspectRounds = Math.max(1, Math.min(3, Number(settings.precisionMaxRounds) || 2));
            if (computeSceneStats().meshes > 0) {
              for (let r = 1; r <= maxInspectRounds; r++) {
                if (signal.aborted) break;
                const statsPre = computeSceneStats();
                snapAllAnimations();
                hudBar.classList.remove('err', 'warn');
                hudStepTitle.textContent = `Precision inspect ${r}/${maxInspectRounds} — capturing 4 angles…`;
                addLog('SYS', `=== Precision Inspection Round ${r}/${maxInspectRounds} ===`);
                const snap = captureMultiAngleSheet(768);
                if (!snap.ok || !snap.data) {
                  addLog('WARN', `Precision snapshot skipped: ${snap.error || 'unavailable'}`);
                  break;
                }
                addLog('SYS', `Captured 4-angle inspection sheet (${Math.round(snap.data.length / 1024)} KB JPEG) — sending to look-dev critic…`);

                const doneStepsNow = executedSteps.filter((s) => s.status === 'done');
                const stepListSummary = doneStepsNow.map((s, i) => `${i + 1}. ${s.title}`).join('\n');
                const criticParts = [
                  {
                    text: `VISUAL INSPECTION ROUND ${r}/${maxInspectRounds}
Original user 3D goal: ${session.originalPrompt}
Current scene stats: ${statsPre.meshes} meshes, ${statsPre.tris} tris, bounds ${getSceneBoxSummary()}
Completed steps:
${stepListSummary}
LIVE state INVENTORY:
${inspectStateSummary(procState)}

The attached image is the live 2x2 multi-angle render (FRONT +Z, RIGHT +X, BACK -Z, HERO 3/4).${session.refImage ? ' The second image is the original reference target.' : ''} Inspect every panel carefully and either respond with VERDICT: PASS or emit targeted // @step: fix/upgrade blocks.`
                  },
                  { inlineData: { mimeType: 'image/jpeg', data: snap.data } }
                ];
                if (session.refImage) {
                  criticParts.push({ inlineData: { mimeType: session.refImage.mimeType, data: session.refImage.data } });
                }

                let criticBuf = '';
                let criticCursor = 0;
                const fixSteps = [];
                hudStepTitle.textContent = `Precision inspect ${r}/${maxInspectRounds} — AI reviewing 4 views…`;
                await callGeminiStreamResilient(
                  [{ role: 'user', parts: criticParts }],
                  signal,
                  passNum + r,
                  (delta) => {
                    criticBuf += delta;
                    rawStreamText += delta;
                    syncStreamUI();
                    const parsed = parseCompleteStepsFromBuffer(criticBuf, criticCursor);
                    if (parsed.steps.length > 0) {
                      criticCursor = parsed.newCursor;
                      for (const st of parsed.steps) fixSteps.push(st);
                    }
                  },
                  PRECISION_CRITIQUE_INSTRUCTION
                );
                if (signal.aborted) break;

                const normCritic = criticBuf.replace(/\r\n/g, '\n');
                const trailing = parseTrailingFallbackStep(normCritic, criticCursor);
                if (trailing && !/VERDICT\s*:\s*PASS/i.test(trailing.code)) fixSteps.push(trailing);

                if (fixSteps.length === 0) {
                  addLog('SYS', `Precision Round ${r}: PASS — model approved from all 4 angles.`);
                  toast(`Precision check passed on round ${r}!`, 'ok', 2400);
                  break;
                }

                addLog('PROC', `Precision Round ${r}: applying ${fixSteps.length} targeted refinement step(s)…`);
                for (const fx of fixSteps) {
                  if (signal.aborted) break;
                  const stepObj = { id: `pf_${Date.now()}_${executedSteps.length}`, title: fx.title, code: fx.code, status: 'running', error: '', meshesAdded: 0, ms: 0 };
                  executedSteps.push(stepObj);
                  await executeProceduralStep(stepObj, Number(settings.pacingMs) || 0, false);
                }
                snapAllAnimations();
              }
            }
            session.precisionComplete = true;
          }

          session.finished = true;
          lastFailedStep = stepFailedThisTurn || null;
          if (!lastFailedStep) btnAutofix.style.display = 'none';
          if (session.refImage && !session.isRefine) clearReferenceImage();

          if (!userMovedCamera && buildRoot.children.length > 0 && !session.isRefine) {
            const box = computeBaseBoundingBox();
            if (!box.isEmpty()) frameBoxGoal(box);
          }

          const stats = computeSceneStats();
          if (stats.meshes > 0) {
            telemetry.phase = 'DONE'; telemetry.phaseKind = 'ok';
            hudStepTitle.textContent = `Complete — ${executedSteps.length} steps · ${stats.meshes} meshes`;
            setStatus('Build Complete', 'ok');
            toast(`Complete! Built ${stats.meshes} meshes across ${executedSteps.length} steps.`, 'ok', 3400);
            setBuildMode('refine');
          } else {
            telemetry.phase = 'DONE (0 MESH)'; telemetry.phaseKind = 'warn';
            hudStepTitle.textContent = 'Finished (0 meshes — tap Log)';
            setStatus('Check Log', 'warn');
            toast('No meshes created — tap Log bubble.', 'warn', 3600);
          }
          break;
        }
      } catch (err) {
        if (err.name === 'AbortError') {
          telemetry.phase = 'PAUSED'; telemetry.phaseKind = 'warn';
          hudStepTitle.textContent = `Paused (${executedSteps.length} steps saved) — tap Resume`;
          setStatus('Paused · Resume', 'warn');
        } else {
          hudBar.classList.add('err');
          const kept = executedSteps.filter((s) => s.status === 'done').length;
          hudStepTitle.textContent = `Paused: ${err.message.slice(0, 42)} (${kept} steps kept)`;
          setStatus('Error · Tap Resume', 'err');
          toast(`Paused after retries (${kept} steps kept). Tap Resume anytime.`, 'err', 5000);
          addLog('ERR', `Build paused after exhausting retries/fallbacks: ${err.message}`, err, 'All built 3D steps and your reference image are kept in memory. Switch models or add keys, then tap Resume.');
        }
      } finally {
        abortCtrl = null;
        setBuildingUI(false);
        codeEditorEl.value = executedSteps.map((s) => `// @step: ${s.title}\n${s.code}\n// @end`).join('\n\n') || rawStreamText;
        renderStepList();
        updateSceneMetrics();
        updateResumeButtons();
      }
    }

    async function startLiveBuild(userPromptOverride = null) {
      if (isBuilding) {
        abortBuild();
        setStatus('Paused', 'warn');
        toast('Build paused — tap Resume to continue from existing steps.', 'warn');
        return;
      }
      const rawPrompt = userPromptOverride !== null ? userPromptOverride : promptInput.value.trim();
      if (!rawPrompt && !refImage) { toast('Type a 3D description or upload a reference image.', 'warn'); return; }

      const effectivePrompt = rawPrompt || 'Analyze the attached reference image carefully and procedurally build a faithful, richly detailed 3D model matching its silhouette, proportions, colors, and materials.';
      const isRefine = buildMode === 'refine' && executedSteps.length > 0;

      if (!isRefine) {
        clearSceneRoot();
        executedSteps = [];
        rawStreamText = '';
        lastFailedStep = null;
        btnAutofix.style.display = 'none';
        userMovedCamera = false;
        camLerpGoal = null;
      }

      lastUserPrompt = effectivePrompt;
      promptInput.value = '';
      autoResizePrompt();

      const session = {
        originalPrompt: effectivePrompt,
        refImage: refImage ? { ...refImage } : null,
        isRefine,
        completedMarkerSeen: false,
        truncatedStepTitle: '',
        pendingFix: null,
        continueCount: 0,
        fixCount: 0,
        finished: false
      };

      await runBuildSession(session);
    }

    async function resumeIncompleteBuild() {
      if (isBuilding) return;
      if (!buildSession) { toast('No paused build to resume.', 'warn'); return; }
      if (refImage && !buildSession.refImage) buildSession.refImage = { ...refImage };
      buildSession.continueCount = 0;
      buildSession.fixCount = 0;
      if (lastFailedStep) {
        buildSession.pendingFix = { title: lastFailedStep.title, code: lastFailedStep.code, error: lastFailedStep.error };
        const idx = executedSteps.indexOf(lastFailedStep);
        if (idx >= 0) executedSteps.splice(idx, 1);
        lastFailedStep = null;
      }
      addLog('SYS', `Resuming build session from ${executedSteps.length} existing step(s)…`);
      await runBuildSession(buildSession);
    }

    async function replayStepsLive(stepsToRun = null, opts = {}) {
      const recordVideo = !!opts.record;
      const source = (stepsToRun || executedSteps).filter((s) => s.status !== 'err').map((s) => ({ title: s.title, code: s.code }));
      if (source.length === 0) { toast('Nothing to replay yet.', 'warn'); return; }
      if (isBuilding) abortBuild();
      switchTab('builder');
      resetOrbitPointers();

      let rec = null;
      let recChunks = [];
      let recMime = '';
      let recStream = null;
      if (recordVideo) {
        const glCanvas = viewportEl.querySelector('canvas');
        if (!glCanvas || typeof glCanvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
          toast('Video replay recording is not supported in this WebView.', 'err', 3600);
          return;
        }
        const mimeCandidates = [
          'video/mp4;codecs=avc1.42E01E',
          'video/mp4',
          'video/webm;codecs=vp9',
          'video/webm;codecs=vp8',
          'video/webm'
        ];
        for (const c of mimeCandidates) {
          try { if (MediaRecorder.isTypeSupported(c)) { recMime = c; break; } } catch {}
        }
        try {
          recStream = glCanvas.captureStream(30);
          rec = recMime
            ? new MediaRecorder(recStream, { mimeType: recMime, videoBitsPerSecond: 3_000_000 })
            : new MediaRecorder(recStream);
          rec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) recChunks.push(ev.data); };
          rec.start(250);
          addLog('PROC', `Replay video recording started (${recMime || 'default'}, 30fps)…`);
        } catch (err) {
          addLog('ERR', `Replay recording failed to start: ${err.message}`);
          toast(`Replay export failed: ${err.message}`, 'err', 3800);
          return;
        }
      }

      isReplaying = true;
      telemetry.reqStartMs = performance.now();
      telemetry.ttfbMs = null;
      telemetry.phase = recordVideo ? 'REC REPLAY' : 'REPLAY';
      telemetry.phaseKind = 'accent';
      setBuildingUI(true);
      stopLiveTick();
      liveTickTimer = setInterval(() => {
        if (!isReplaying) return;
        const sec = Math.floor((performance.now() - telemetry.reqStartMs) / 1000);
        logFabSub.textContent = `${sec}s`;
        if (logOverlayOpen) $('tel-time').textContent = `${((performance.now() - telemetry.reqStartMs) / 1000).toFixed(1)}s / —`;
      }, 450);

      clearSceneRoot();
      executedSteps = [];
      lastFailedStep = null;
      btnAutofix.style.display = 'none';
      userMovedCamera = false;
      const speed = Number($('replay-speed').value) || 1;
      const pace = Math.round((Number(settings.pacingMs) || 350) / speed);
      hudBar.classList.add('show');
      setStatus(recordVideo ? `REC Replay ${speed}x…` : `Replaying ${speed}x…`, 'busy');
      addLog('PROC', `${recordVideo ? 'Recording replay of' : 'Replaying'} ${source.length} steps at ${speed}x…`);
      let finishedNormally = false;
      try {
        for (const item of source) {
          if (!isReplaying) break;
          const stepObj = { id: `r_${Date.now()}_${executedSteps.length}`, title: item.title, code: item.code, status: 'running', error: '', meshesAdded: 0, ms: 0 };
          executedSteps.push(stepObj);
          await executeProceduralStep(stepObj, pace, true);
        }
        finishedNormally = isReplaying;
        if (recordVideo && finishedNormally) {
          await new Promise((r) => setTimeout(r, 1100)); // hold final frame
        }
        telemetry.phase = 'IDLE'; telemetry.phaseKind = '';
        hudStepTitle.textContent = `Replay Complete — ${executedSteps.length} steps`;
        setStatus(recordVideo && finishedNormally ? 'Saving Replay…' : 'Ready', recordVideo && finishedNormally ? 'busy' : 'ok');
      } finally {
        isReplaying = false;
        stopLiveTick();
        setBuildingUI(false);
        resetOrbitPointers();
        if (rec) {
          const stopped = new Promise((resolve) => {
            if (rec.state === 'inactive') return resolve();
            rec.addEventListener('stop', () => resolve(), { once: true });
            try { rec.stop(); } catch { resolve(); }
          });
          await stopped;
          try { recStream?.getTracks().forEach((t) => t.stop()); } catch {}
          if (recChunks.length > 0 && finishedNormally) {
            const finalType = rec.mimeType || recMime || 'video/webm';
            const ext = finalType.includes('mp4') ? 'mp4' : 'webm';
            const blob = new Blob(recChunks, { type: finalType });
            const arrBuf = await blob.arrayBuffer();
            const fname = `vynara-replay-${Date.now()}.${ext}`;
            const handled = saveBytesSmart(fname, finalType, arrBuf);
            addLog('PROC', `Replay video saved: ${fname} (${fmtBytes(blob.size)}, ${finalType})`);
            if (!handled) toast(`Saved ${fname} (${fmtBytes(blob.size)})`, 'ok', 3500);
            setStatus('Replay Saved', 'ok');
          } else {
            setStatus('Ready', 'ok');
          }
        }
      }
    }

    async function runEditorCode() {
      const src = codeEditorEl.value.trim();
      if (!src) { toast('Code editor is empty.', 'warn'); return; }
      const { steps, newCursor, normalized } = parseCompleteStepsFromBuffer(src, 0);
      const tail = parseTrailingFallbackStep(normalized, newCursor);
      if (tail) steps.push(tail);
      if (steps.length === 0) steps.push({ title: 'Custom Script', code: sanitizeStepCode(src) });
      rawStreamText = src;
      await replayStepsLive(steps);
    }

    // ---------------------------------------------------------
    // UI Rendering
    // ---------------------------------------------------------
    function renderStepList() {
      if (executedSteps.length === 0) {
        stepListEl.innerHTML = `<div style="font-size:12.5px; color:var(--text-dim); text-align:center; padding:18px 8px;">No procedural steps executed yet. Start a build from the Builder tab.</div>`;
        return;
      }
      stepListEl.innerHTML = executedSteps.map((s, idx) => `
        <div class="step-item ${s.status === 'err' ? 'err' : s.status === 'running' ? 'running' : ''}" data-step-idx="${idx}">
          <div class="step-head">
            <div class="step-left"><span class="step-badge">#${idx + 1}</span><span class="step-name">${escapeHtml(s.title)}</span></div>
            <span class="step-meta">${s.status === 'running' ? 'running…' : s.status === 'err' ? 'ERROR' : `+${s.meshesAdded}m · ${s.ms}ms`}</span>
          </div>
          <div class="step-body">${s.error ? `<div class="step-err-msg">${escapeHtml(s.error)}</div>` : ''}${escapeHtml(s.code)}</div>
        </div>
      `).join('');
    }
    stepListEl.addEventListener('click', (e) => { const h = e.target.closest('.step-head'); if (h) h.parentElement.classList.toggle('open'); });

    function renderKeyList() {
      normalizeKeyIndex();
      const wrap = $('key-list');
      if (settings.keys.length === 0) {
        wrap.innerHTML = `<div style="font-size:12px; color:var(--text-dim); text-align:center; padding:14px 8px; border:1px dashed var(--border); border-radius:10px;">No API keys added yet. Paste your Gemini API key above.</div>`;
        updateEmptyState(); return;
      }
      wrap.innerHTML = settings.keys.map((k, idx) => {
        const isActive = idx === settings.activeKeyIndex;
        const stClass = k.status === 'bad' ? 'bad' : k.status === 'limited' ? 'limited' : '';
        const stLabel = k.status === 'bad' ? 'Invalid/Err' : k.status === 'limited' ? 'Rate Limited' : 'Ready';
        return `
          <div class="key-item ${isActive ? 'active' : ''} ${stClass}">
            <div class="key-info">
              <div class="key-top">
                <span class="key-idx">#${idx + 1}</span>
                <span class="key-label">${escapeHtml(k.label || `API Key ${idx + 1}`)}</span>
                <span class="key-status ${stClass}">${isActive ? 'Next · ' : ''}${stLabel}</span>
              </div>
              <div class="key-mask">${escapeHtml(maskKey(k.key))} · ${k.uses || 0} calls${k.lastError ? ` · ${escapeHtml(k.lastError.slice(0, 38))}` : ''}</div>
            </div>
            <div class="key-actions">
              <button class="icon-btn" data-act="use" data-idx="${idx}" title="Set Active"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="20 6 9 17 4 12"/></svg></button>
              <button class="icon-btn" data-act="test" data-idx="${idx}" title="Test Key"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg></button>
              <button class="icon-btn" data-act="del" data-idx="${idx}" title="Delete Key" style="color:var(--err);"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/></svg></button>
            </div>
          </div>`;
      }).join('');
      updateEmptyState();
    }

    $('key-list').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]'); if (!btn) return;
      const idx = Number(btn.dataset.idx), act = btn.dataset.act, keyObj = settings.keys[idx]; if (!keyObj) return;
      if (act === 'use') {
        settings.activeKeyIndex = idx; saveSettings(); renderKeyList();
        addLog('SYS', `Pinned active key to #${idx + 1}.`); toast(`Active key set to #${idx + 1}`, 'ok', 1800);
      } else if (act === 'del') {
        settings.keys.splice(idx, 1); normalizeKeyIndex(); saveSettings(); renderKeyList();
        addLog('SYS', `Removed API key #${idx + 1}.`); toast('Key removed', 'info', 1800);
      } else if (act === 'test') {
        btn.disabled = true; const t0 = performance.now();
        try {
          const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=5&key=${encodeURIComponent(keyObj.key)}`);
          const ms = Math.round(performance.now() - t0);
          if (!res.ok) { const b = await res.json().catch(() => ({})); const err = new Error(b?.error?.message || `HTTP ${res.status}`); err.httpStatus = res.status; throw err; }
          markKeyResult(idx, 'ok', ''); addLog('NET', `Key #${idx + 1} verified OK in ${ms}ms.`); toast(`Key #${idx + 1} is valid (${ms}ms)!`, 'ok', 2200);
        } catch (err) {
          markKeyResult(idx, err.httpStatus === 429 ? 'limited' : 'bad', err.message);
          addLog('ERR', `Key #${idx + 1} test failed: ${err.message}`, err, diagnoseHttpError(err.httpStatus || 0, err.message));
          toast(`Key #${idx + 1} failed: ${err.message}`, 'err', 3500);
        } finally { btn.disabled = false; }
      }
    });

    function renderModelSelect() {
      const sel = $('model-select');
      const fbSel = $('fallback-model-select');
      const models = getFilteredModels();

      if (models.length === 0) {
        const cur = settings.selectedModel || 'gemini-4-hydrogen';
        sel.innerHTML = `<option value="${escapeHtml(cur)}">${escapeHtml(cur)} (tap sync icon to fetch live)</option>`;
        fbSel.innerHTML =
          `<option value="auto" ${settings.fallbackModel === 'auto' ? 'selected' : ''}>Auto (best alternative model)</option>` +
          `<option value="gemini-4-hydrogen" ${settings.fallbackModel === 'gemini-4-hydrogen' ? 'selected' : ''}>gemini-4-hydrogen</option>` +
          `<option value="gemini-3.8-flash" ${settings.fallbackModel === 'gemini-3.8-flash' ? 'selected' : ''}>gemini-3.8-flash</option>` +
          `<option value="none" ${settings.fallbackModel === 'none' ? 'selected' : ''}>None (stay on primary model)</option>`;
        return;
      }

      sel.innerHTML = models.map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === settings.selectedModel ? 'selected' : ''}>${escapeHtml(m.displayName || m.id)} (${escapeHtml(m.id)})</option>`).join('');
      if (!models.some((m) => m.id === settings.selectedModel)) { settings.selectedModel = models[0].id; sel.value = settings.selectedModel; }

      fbSel.innerHTML =
        `<option value="auto" ${settings.fallbackModel === 'auto' ? 'selected' : ''}>Auto (best alternative synced model)</option>` +
        `<option value="none" ${settings.fallbackModel === 'none' ? 'selected' : ''}>None (stay on primary model only)</option>` +
        models.map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === settings.fallbackModel ? 'selected' : ''}>${escapeHtml(m.displayName || m.id)} (${escapeHtml(m.id)})</option>`).join('');

      telemetry.model = getActiveModelId();
      updateTelemetryUI();
    }

    function updateTokenPresetHighlight() {
      const val = getEffectiveMaxOutputTokens();
      $('lbl-tokens-fmt').textContent = val.toLocaleString();
      document.querySelectorAll('#token-presets .preset-chip').forEach((c) => {
        c.classList.toggle('active', Number(c.dataset.tok) === val);
      });
    }

    function renderSettingsControls() {
      document.querySelectorAll('#rotation-mode button').forEach((b) => b.classList.toggle('active', b.dataset.rot === settings.rotationMode));
      $('custom-model-input').value = settings.customModel || '';
      $('sel-thinking').value = settings.thinkingLevel || 'default';
      $('inp-max-tokens').value = getEffectiveMaxOutputTokens();
      updateTokenPresetHighlight();
      $('chk-all-models').checked = !!settings.showAllModels;
      $('rng-retries').value = settings.maxRetryRounds || 3; $('lbl-retries').textContent = settings.maxRetryRounds || 3;
      $('rng-cont').value = settings.maxContinuations || 4; $('lbl-cont').textContent = settings.maxContinuations || 4;
      $('rng-pacing').value = settings.pacingMs; $('lbl-pacing').textContent = `${settings.pacingMs} ms`;
      $('rng-timeout').value = settings.reqTimeoutSec || 90; $('lbl-timeout').textContent = `${settings.reqTimeoutSec || 90} s`;
      $('rng-temp').value = settings.temperature; $('lbl-temp').textContent = Number(settings.temperature).toFixed(2);
      $('sel-anim').value = settings.animStyle;
      $('sel-env').value = settings.envPreset;
      $('sel-img-res').value = String(settings.imgMaxSize);
      $('chk-autofix').checked = !!settings.autoFix;
      $('chk-autocont').checked = settings.autoContinue !== false;
      $('chk-low-gpu').checked = !!settings.lowEndGpu;
      const qMode = settings.buildQualityMode === 'precision' ? 'precision' : 'fast';
      if ($('sel-build-quality')) $('sel-build-quality').value = qMode;
      if ($('rng-precision-rounds')) $('rng-precision-rounds').value = Math.max(1, Math.min(3, Number(settings.precisionMaxRounds) || 2));
      if ($('lbl-precision-rounds')) $('lbl-precision-rounds').textContent = Math.max(1, Math.min(3, Number(settings.precisionMaxRounds) || 2));
      syncBuildQualityUI(qMode);
      renderKeyList();
      renderModelSelect();
      if (settings.models.length > 0) $('models-meta').textContent = `${settings.models.length} live models cached. Tap sync icon to refresh.`;
      telemetry.thinking = settings.thinkingLevel || 'default';
      telemetry.maxTok = getEffectiveMaxOutputTokens();
      updateTelemetryUI();
    }

    // ---------------------------------------------------------
    // Collapsible Settings Cards (independent of Mode 1 settings)
    // ---------------------------------------------------------
    const COLLAPSED_CARDS_KEY = 'vynara_pro_settings_collapsed_v1';
    let collapsedCardsMap = {};
    try { collapsedCardsMap = JSON.parse(localStorage.getItem(COLLAPSED_CARDS_KEY) || '{}') || {}; }
    catch { collapsedCardsMap = {}; }

    function applySettingsCardState(card, collapsed) {
      if (!card) return;
      card.classList.toggle('collapsed', !!collapsed);
      const btn = card.querySelector('.card-collapse-btn');
      if (btn) {
        btn.setAttribute('aria-expanded', String(!collapsed));
        const title = card.querySelector('.card-title')?.textContent?.trim() || 'section';
        btn.setAttribute('aria-label', `${collapsed ? 'Expand' : 'Collapse'} ${title}`);
      }
    }

    function setSettingsCardExpanded(cardId, expanded) {
      const card = document.querySelector(`.card.collapsible[data-card-id="${cardId}"]`);
      if (!card) return;
      collapsedCardsMap[cardId] = !expanded;
      applySettingsCardState(card, !expanded);
      try { localStorage.setItem(COLLAPSED_CARDS_KEY, JSON.stringify(collapsedCardsMap)); } catch {}
    }

    document.querySelectorAll('.card.collapsible').forEach((card) => {
      const cardId = card.dataset.cardId;
      if (!cardId) return;
      applySettingsCardState(card, !!collapsedCardsMap[cardId]);
      const head = card.querySelector('.card-head');
      const collapseBtn = card.querySelector('.card-collapse-btn');
      if (collapseBtn) {
        collapseBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          setSettingsCardExpanded(cardId, card.classList.contains('collapsed'));
        });
      }
      if (head) {
        head.addEventListener('click', (e) => {
          if (e.target.closest('.card-head-actions') && !e.target.closest('.card-collapse-btn')) return;
          setSettingsCardExpanded(cardId, card.classList.contains('collapsed'));
        });
      }
    });

    // ---------------------------------------------------------
    // Navigation & Mode Helpers
    // ---------------------------------------------------------
    function switchTab(tabName) {
      resetOrbitPointers();
      document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
      const appEl = $('app');
      if (tabName === 'video') {
        isVideoStudioActive = true;
        appEl?.classList.add('video-mode-active');
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-builder'));
        setTimeout(() => { resizeRenderer(); autoResizeVideoPrompt(); }, 20);
        return;
      }
      isVideoStudioActive = false;
      ttsMixer.stop();
      appEl?.classList.remove('video-mode-active');
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
      if (tabName === 'builder') {
        setTimeout(() => { resizeRenderer(); autoResizePrompt(); }, 20);
      }
    }

    function setBuildMode(mode) {
      buildMode = mode;
      $('mode-new').classList.toggle('active', mode === 'new');
      $('mode-refine').classList.toggle('active', mode === 'refine');
      promptInput.placeholder = mode === 'refine' ? 'Add details or modify the current 3D model…' : 'Describe a 3D model or attach an image…';
      autoResizePrompt();
    }

    function syncBuildQualityUI(mode) {
      const normalized = mode === 'precision' ? 'precision' : 'fast';
      $('quality-fast')?.classList.toggle('active', normalized === 'fast');
      $('quality-precision')?.classList.toggle('active', normalized === 'precision');
      if ($('sel-build-quality')) $('sel-build-quality').value = normalized;
      if ($('field-precision-rounds')) {
        $('field-precision-rounds').style.opacity = normalized === 'precision' ? '1' : '0.55';
      }
    }

    function setBuildQualityMode(mode, notifyNative = true) {
      const normalized = mode === 'precision' ? 'precision' : 'fast';
      settings.buildQualityMode = normalized;
      saveSettings();
      syncBuildQualityUI(normalized);
      if (notifyNative && window.VynaraNative?.setBuildQualityMode) {
        try { window.VynaraNative.setBuildQualityMode(normalized); } catch {}
      }
      addLog('SYS', `Build quality mode: ${normalized === 'precision' ? 'Precision (Claude-style iterative)' : 'Fast (One-Shot)'}`);
    }

    // Measure wrapped placeholder accurately on cold start across all WebView versions
    let promptMirror = null;
    function measurePromptPlaceholderHeight() {
      const w = promptInput.clientWidth;
      if (!w) return 0;
      if (!promptMirror) {
        promptMirror = document.createElement('div');
        promptMirror.setAttribute('aria-hidden', 'true');
        promptMirror.style.cssText = 'position:fixed;left:-9999px;top:-9999px;visibility:hidden;pointer-events:none;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:break-word;box-sizing:border-box;';
        document.body.appendChild(promptMirror);
      }
      const cs = window.getComputedStyle(promptInput);
      promptMirror.style.width = `${w}px`;
      promptMirror.style.fontFamily = cs.fontFamily;
      promptMirror.style.fontSize = cs.fontSize;
      promptMirror.style.fontWeight = cs.fontWeight;
      promptMirror.style.lineHeight = cs.lineHeight;
      promptMirror.style.letterSpacing = cs.letterSpacing;
      promptMirror.style.paddingTop = cs.paddingTop;
      promptMirror.style.paddingRight = cs.paddingRight;
      promptMirror.style.paddingBottom = cs.paddingBottom;
      promptMirror.style.paddingLeft = cs.paddingLeft;
      promptMirror.textContent = promptInput.placeholder || '';
      return Math.ceil(promptMirror.getBoundingClientRect().height);
    }

    function autoResizeTextareaEl(el) {
      if (!el) return;
      el.style.height = 'auto';
      const minH = 40;
      const maxH = 112;
      let targetH = el.scrollHeight;
      if (!el.value && el.clientWidth > 0) {
        if (!promptMirror) {
          promptMirror = document.createElement('div');
          promptMirror.setAttribute('aria-hidden', 'true');
          promptMirror.style.cssText = 'position:fixed;left:-9999px;top:-9999px;visibility:hidden;pointer-events:none;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:break-word;box-sizing:border-box;';
          document.body.appendChild(promptMirror);
        }
        const cs = window.getComputedStyle(el);
        promptMirror.style.width = `${el.clientWidth}px`;
        promptMirror.style.fontFamily = cs.fontFamily;
        promptMirror.style.fontSize = cs.fontSize;
        promptMirror.style.fontWeight = cs.fontWeight;
        promptMirror.style.lineHeight = cs.lineHeight;
        promptMirror.style.letterSpacing = cs.letterSpacing;
        promptMirror.style.paddingTop = cs.paddingTop;
        promptMirror.style.paddingRight = cs.paddingRight;
        promptMirror.style.paddingBottom = cs.paddingBottom;
        promptMirror.style.paddingLeft = cs.paddingLeft;
        promptMirror.textContent = el.placeholder || '';
        targetH = Math.max(targetH, Math.ceil(promptMirror.getBoundingClientRect().height));
      }
      const clamped = Math.max(minH, Math.min(targetH, maxH));
      el.style.height = `${clamped}px`;
      el.style.overflowY = targetH > maxH ? 'auto' : 'hidden';
    }

    function autoResizePrompt() {
      autoResizeTextareaEl(promptInput);
    }

    function autoResizeVideoPrompt() {
      autoResizeTextareaEl($('vid-prompt-input'));
    }

    // ---------------------------------------------------------
    // Event Wiring
    // ---------------------------------------------------------
    document.querySelectorAll('.nav-btn').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
    $('btn-goto-settings').addEventListener('click', () => {
      switchTab('settings');
      setSettingsCardExpanded('card-keys', true);
      setTimeout(() => $('api-key-input').focus(), 200);
    });
    document.querySelectorAll('.sample-chip').forEach((chip) => chip.addEventListener('click', () => {
      promptInput.value = chip.dataset.prompt; autoResizePrompt(); setBuildMode('new'); startLiveBuild();
    }));

    $('mode-new').addEventListener('click', () => setBuildMode('new'));
    $('mode-refine').addEventListener('click', () => setBuildMode('refine'));
    $('quality-fast')?.addEventListener('click', () => {
      setBuildQualityMode('fast');
      toast('Fast One-Shot mode active (all 3 modes)', 'info', 1800);
    });
    $('quality-precision')?.addEventListener('click', () => {
      setBuildQualityMode('precision');
      toast('Precision iterative mode active (all 3 modes)', 'ok', 2200);
    });

    promptInput.addEventListener('input', autoResizePrompt);
    promptInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !isMobile) { e.preventDefault(); startLiveBuild(); } });
    promptInput.addEventListener('paste', (e) => {
      for (const it of (e.clipboardData?.items || [])) {
        if (it.type.startsWith('image/')) { const f = it.getAsFile(); if (f) processReferenceImage(f); break; }
      }
    });

    $('btn-send').addEventListener('click', () => startLiveBuild());
    hudResumeBtn.addEventListener('click', resumeIncompleteBuild);
    btnResumeCode.addEventListener('click', () => { switchTab('builder'); resumeIncompleteBuild(); });
    $('btn-upload-img').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => { if (e.target.files?.[0]) processReferenceImage(e.target.files[0]); });
    $('btn-remove-img').addEventListener('click', clearReferenceImage);

    const builderTab = $('tab-builder'), dropOverlay = $('drop-overlay');
    let dragDepth = 0;
    builderTab.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); dragDepth++; dropOverlay.classList.add('show'); } });
    builderTab.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
    builderTab.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) dropOverlay.classList.remove('show'); });
    builderTab.addEventListener('drop', (e) => {
      e.preventDefault(); dragDepth = 0; dropOverlay.classList.remove('show');
      if (e.dataTransfer?.files?.[0]) processReferenceImage(e.dataTransfer.files[0]);
    });

    $('btn-reset-cam').addEventListener('click', () => { resetOrbitPointers(); userMovedCamera = false; frameObject(buildRoot, false); });
    $('btn-autorotate').addEventListener('click', (e) => {
      controls.autoRotate = !controls.autoRotate; controls.autoRotateSpeed = 1.6;
      e.currentTarget.classList.toggle('active', controls.autoRotate);
    });
    $('btn-export-top').addEventListener('click', exportGLB);
    $('btn-export-glb').addEventListener('click', exportGLB);
    $('btn-wireframe').addEventListener('click', (e) => {
      wireframeEnabled = !wireframeEnabled;
      e.currentTarget.classList.toggle('active', wireframeEnabled);
      applyWireframeToScene(wireframeEnabled);
      toast(wireframeEnabled ? 'Wireframe mesh ON' : 'Wireframe mesh OFF', 'info', 1600);
    });
    $('btn-grid').addEventListener('click', (e) => {
      gridVisible = !gridVisible; gridHelper.visible = gridVisible;
      e.currentTarget.classList.toggle('active', gridVisible);
      toast(gridVisible ? 'Floor grid ON' : 'Floor grid OFF', 'info', 1600);
    });
    $('btn-toggle-stream').addEventListener('click', (e) => {
      e.currentTarget.classList.toggle('active', miniStream.classList.toggle('show'));
    });
    $('btn-replay-rail').addEventListener('click', () => replayStepsLive());
    $('btn-replay-code').addEventListener('click', () => replayStepsLive());
    $('btn-export-replay')?.addEventListener('click', () => replayStepsLive(null, { record: true }));
    $('btn-clear-scene').addEventListener('click', () => { clearAllBuild(); window.__vynaraVault?.clearActiveBuilderPointer?.(); setBuildMode('new'); toast('Scene cleared', 'info', 1800); });
    $('btn-copy-code').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(executedSteps.map((s) => `// @step: ${s.title}\n${s.code}\n// @end`).join('\n\n') || rawStreamText); toast('Copied!', 'ok', 2000); }
      catch { toast('Copy blocked by browser.', 'warn'); }
    });
    $('btn-run-editor').addEventListener('click', runEditorCode);
    btnAutofix.addEventListener('click', () => { switchTab('builder'); resumeIncompleteBuild(); });

    $('btn-toggle-key-vis').addEventListener('click', () => {
      const inp = $('api-key-input');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });
    $('btn-add-key').addEventListener('click', () => {
      const raw = $('api-key-input').value.trim(), labelBase = $('api-key-label').value.trim();
      if (!raw) { toast('Enter an API key first.', 'warn'); return; }
      const tokens = raw.split(/[\s,;]+/).map((t) => t.trim()).filter((t) => t.length >= 16);
      if (tokens.length === 0) { toast('Invalid API key format.', 'warn'); return; }
      let added = 0;
      for (const tok of tokens) {
        if (settings.keys.some((k) => k.key === tok)) continue;
        settings.keys.push({
          id: `k_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          key: tok,
          label: labelBase ? (tokens.length > 1 ? `${labelBase} ${added + 1}` : labelBase) : `Key ${settings.keys.length + 1}`,
          status: 'ok', uses: 0, lastError: ''
        });
        added++;
      }
      $('api-key-input').value = ''; $('api-key-label').value = '';
      saveSettings(); renderKeyList();
      if (added > 0) {
        addLog('SYS', `Added ${added} API key(s) (total ${settings.keys.length}).`);
        toast(`Added ${added} API key${added > 1 ? 's' : ''}!`, 'ok');
        if (settings.models.length === 0) fetchLiveModels(true);
      } else {
        toast('Key already exists in your pool.', 'info');
      }
    });
    $('btn-cycle-key').addEventListener('click', () => {
      if (settings.keys.length < 2) { toast('Add at least 2 keys to circle between them.', 'warn'); return; }
      settings.activeKeyIndex = (settings.activeKeyIndex + 1) % settings.keys.length;
      saveSettings(); renderKeyList();
      addLog('SYS', `Manually cycled to Key #${settings.activeKeyIndex + 1}.`);
      toast(`Cycled to Key #${settings.activeKeyIndex + 1}`, 'ok', 1800);
    });
    document.querySelectorAll('#rotation-mode button').forEach((btn) => btn.addEventListener('click', () => {
      settings.rotationMode = btn.dataset.rot; saveSettings(); renderSettingsControls();
      addLog('SYS', `Key rotation mode: ${settings.rotationMode}.`);
    }));

    $('btn-fetch-models').addEventListener('click', () => fetchLiveModels(false));
    $('model-select').addEventListener('change', (e) => {
      settings.selectedModel = e.target.value; telemetry.model = getActiveModelId();
      saveSettings(); updateTelemetryUI(); addLog('SYS', `Primary model: ${settings.selectedModel}`);
      toast(`Primary: ${e.target.value}`, 'info', 1800);
    });
    $('fallback-model-select').addEventListener('change', (e) => {
      settings.fallbackModel = e.target.value; saveSettings();
      addLog('SYS', `Fallback model: ${settings.fallbackModel}`);
      toast(`Fallback: ${e.target.value}`, 'info', 1800);
    });
    $('custom-model-input').addEventListener('input', (e) => {
      settings.customModel = e.target.value.trim(); telemetry.model = getActiveModelId();
      saveSettings(); updateTelemetryUI();
    });

    // Thinking Level dropdown
    $('sel-thinking').addEventListener('change', (e) => {
      settings.thinkingLevel = e.target.value;
      telemetry.thinking = settings.thinkingLevel;
      saveSettings(); updateTelemetryUI();
      addLog('SYS', `Thinking level set to: ${settings.thinkingLevel}`);
      toast(`Thinking: ${e.target.options[e.target.selectedIndex].text}`, 'info', 1800);
    });

    // Output Length numeric input + presets
    $('inp-max-tokens').addEventListener('change', (e) => {
      const clamped = clampMaxTokens(e.target.value);
      e.target.value = clamped;
      settings.maxOutputTokens = clamped;
      telemetry.maxTok = clamped;
      saveSettings(); updateTokenPresetHighlight(); updateTelemetryUI();
      addLog('SYS', `Output length (maxOutputTokens) set to ${clamped.toLocaleString()}`);
    });
    $('inp-max-tokens').addEventListener('input', (e) => {
      const raw = Number(e.target.value);
      if (raw >= 1024 && raw <= 1048576) {
        settings.maxOutputTokens = Math.round(raw);
        telemetry.maxTok = settings.maxOutputTokens;
        saveSettings(); updateTokenPresetHighlight(); updateTelemetryUI();
      }
    });
    $('token-presets').addEventListener('click', (e) => {
      const chip = e.target.closest('button[data-tok]'); if (!chip) return;
      const val = clampMaxTokens(chip.dataset.tok);
      settings.maxOutputTokens = val;
      $('inp-max-tokens').value = val;
      telemetry.maxTok = val;
      saveSettings(); updateTokenPresetHighlight(); updateTelemetryUI();
      addLog('SYS', `Output length preset: ${val.toLocaleString()}`);
      toast(`Output length: ${val.toLocaleString()} tokens`, 'info', 1600);
    });

    $('chk-all-models').addEventListener('change', (e) => { settings.showAllModels = e.target.checked; saveSettings(); renderModelSelect(); });
    $('rng-retries').addEventListener('input', (e) => { settings.maxRetryRounds = Number(e.target.value); $('lbl-retries').textContent = settings.maxRetryRounds; saveSettings(); });
    $('rng-cont').addEventListener('input', (e) => { settings.maxContinuations = Number(e.target.value); $('lbl-cont').textContent = settings.maxContinuations; saveSettings(); });
    $('rng-pacing').addEventListener('input', (e) => { settings.pacingMs = Number(e.target.value); $('lbl-pacing').textContent = `${settings.pacingMs} ms`; saveSettings(); });
    $('rng-timeout').addEventListener('input', (e) => { settings.reqTimeoutSec = Number(e.target.value); $('lbl-timeout').textContent = `${settings.reqTimeoutSec} s`; saveSettings(); });
    $('rng-temp').addEventListener('input', (e) => { settings.temperature = Number(e.target.value); $('lbl-temp').textContent = settings.temperature.toFixed(2); saveSettings(); });
    $('sel-anim').addEventListener('change', (e) => { settings.animStyle = e.target.value; saveSettings(); });
    $('sel-env').addEventListener('change', (e) => { settings.envPreset = e.target.value; applyEnvironmentPreset(settings.envPreset); saveSettings(); });
    $('sel-img-res').addEventListener('change', (e) => { settings.imgMaxSize = Number(e.target.value); saveSettings(); });
    $('chk-autofix').addEventListener('change', (e) => { settings.autoFix = e.target.checked; saveSettings(); });
    $('chk-autocont').addEventListener('change', (e) => { settings.autoContinue = e.target.checked; saveSettings(); });
    $('sel-build-quality')?.addEventListener('change', (e) => {
      setBuildQualityMode(e.target.value);
      toast(e.target.value === 'precision' ? 'Precision iterative mode active' : 'Fast One-Shot mode active', 'info', 1800);
    });
    $('rng-precision-rounds')?.addEventListener('input', (e) => {
      settings.precisionMaxRounds = Math.max(1, Math.min(3, Number(e.target.value) || 2));
      if ($('lbl-precision-rounds')) $('lbl-precision-rounds').textContent = settings.precisionMaxRounds;
      saveSettings();
    });

    $('btn-reset-all').addEventListener('click', () => {
      if (!confirm('Clear all saved API keys, cached models, and settings from this browser?')) return;
      localStorage.removeItem(STORAGE_KEY);
      settings = defaultSettings();
      applyEnvironmentPreset(settings.envPreset);
      renderSettingsControls();
      clearAllBuild();
      toast('All saved data cleared.', 'info');
    });


    $('chk-low-gpu').addEventListener('change', (e) => {
      settings.lowEndGpu = e.target.checked;
      saveSettings();
      applyGpuMode(settings.lowEndGpu);
      addLog('SYS', `Low-End GPU Mode: ${settings.lowEndGpu ? 'ON (1.5x, shadows off)' : 'OFF (full quality)'}`);
      toast(settings.lowEndGpu ? 'Low-End GPU Mode enabled' : 'Full GPU quality restored', 'info', 2000);
    });

    $('btn-nav-help')?.addEventListener('click', () => {
      if (window.VynaraNative && typeof window.VynaraNative.openHelp === 'function') {
        window.VynaraNative.openHelp();
      } else {
        toast('Open Vynara Pro on Android for Help Guide & Contact Us.', 'info', 2600);
      }
    });

    // Mode 2 & Mode 3 shared bridge called by Kotlin BuildStepQueue (does not touch Mode 1 API logic)
    let bridgeRunning = false;
    let bridgeDomainCached = '';
    let bridgePreClientIdCached = '';
    let bridgePreRedirectUriCached = '';

    function captureMultiAngleSheet(maxSheetSize = 768) {
      try {
        // Ensure no newly-spawned meshes are hidden at scale=0.001 / visible=false.
        snapAllAnimations();
        if (typeof renderer === 'undefined' || typeof scene === 'undefined' || typeof camera === 'undefined') {
          return { ok: false, error: 'Renderer not ready' };
        }
        const glCanvas = viewportEl.querySelector('canvas');
        if (!glCanvas || glCanvas.width === 0 || glCanvas.height === 0) {
          return { ok: false, error: 'Canvas not ready' };
        }

        const box = computeBaseBoundingBox();
        if (box.isEmpty()) {
          renderer.render(scene, camera);
          const single = glCanvas.toDataURL('image/jpeg', 0.8).replace(/^data:image\/jpeg;base64,/, '');
          return { ok: true, data: single };
        }

        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);
        const maxDim = Math.max(size.x, size.y, size.z, 1.2);
        const dist = THREE.MathUtils.clamp(
          (maxDim / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2))) * 1.55,
          2.2,
          85
        );

        const prevPos = camera.position.clone();
        const prevTarget = controls.target.clone();
        const prevLerp = camLerpGoal;
        camLerpGoal = null;

        const sheetSize = Math.max(512, Math.min(1024, Number(maxSheetSize) || 768));
        const half = Math.floor(sheetSize / 2);
        const outCanvas = document.createElement('canvas');
        outCanvas.width = sheetSize;
        outCanvas.height = sheetSize;
        const ctx = outCanvas.getContext('2d');
        ctx.fillStyle = '#0b1020';
        ctx.fillRect(0, 0, sheetSize, sheetSize);

        const views = [
          { label: 'FRONT +Z', dir: new THREE.Vector3(0, 0.28, 1), x: 0, y: 0 },
          { label: 'RIGHT +X', dir: new THREE.Vector3(1, 0.28, 0), x: half, y: 0 },
          { label: 'BACK -Z', dir: new THREE.Vector3(0, 0.28, -1), x: 0, y: half },
          { label: 'HERO 3/4', dir: new THREE.Vector3(0.72, 0.52, 0.82), x: half, y: half }
        ];

        const srcW = glCanvas.width;
        const srcH = glCanvas.height;
        const crop = Math.min(srcW, srcH);
        const sx = Math.floor((srcW - crop) / 2);
        const sy = Math.floor((srcH - crop) / 2);

        try {
          for (const v of views) {
            const d = v.dir.clone().normalize();
            camera.position.copy(center).addScaledVector(d, dist);
            camera.position.y = Math.max(camera.position.y, center.y + maxDim * 0.14, 0.6);
            controls.target.copy(center);
            camera.lookAt(center);
            camera.updateMatrixWorld(true);
            renderer.render(scene, camera);

            ctx.drawImage(glCanvas, sx, sy, crop, crop, v.x, v.y, half, half);

            // Crisp corner label
            ctx.fillStyle = 'rgba(7, 11, 20, 0.72)';
            ctx.fillRect(v.x + 8, v.y + 8, 96, 22);
            ctx.fillStyle = '#e2e8f0';
            ctx.font = 'bold 12px monospace';
            ctx.fillText(v.label, v.x + 14, v.y + 23);
          }

          // Grid divider lines
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(half, 0); ctx.lineTo(half, sheetSize);
          ctx.moveTo(0, half); ctx.lineTo(sheetSize, half);
          ctx.stroke();
        } finally {
          if (isFiniteVec3(prevPos) && isFiniteVec3(prevTarget)) {
            camera.position.copy(prevPos);
            controls.target.copy(prevTarget);
            controls.update();
          }
          camLerpGoal = prevLerp;
          renderer.render(scene, camera);
        }

        const base64Data = outCanvas.toDataURL('image/jpeg', 0.82).replace(/^data:image\/jpeg;base64,/, '');
        return { ok: true, data: base64Data };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    window.__vynaraMcpBridge = {
      getContract() {
        const mode = settings.buildQualityMode === 'precision' ? 'precision' : 'fast';
        return {
          buildQualityMode: mode,
          contract: mode === 'precision' ? PRECISION_SYSTEM_INSTRUCTION : SYSTEM_INSTRUCTION,
          objectByObjectRule: 'For multi-object scenes (city, street, story, diorama), run one dedicated step per object/asset type instead of combining buildings, trees, cars, and streetlights into one step. Always read state.dim.* with safe fallbacks and avoid clearScene unless starting over.',
          stateSummary: inspectStateSummary(procState),
          bounds: getSceneBoxSummary(),
          stepCount: executedSteps.length
        };
      },
      clearScene() {
        clearAllBuild();
        return { ok: true, stepCount: 0, meshes: 0 };
      },
      async runStep(title, code) {
        const cleanTitle = String(title || '').trim() || `Step ${executedSteps.length + 1}`;
        const cleanCode = sanitizeStepCode(String(code || ''));
        const stepObj = {
          id: `mcp_${Date.now()}_${executedSteps.length}`,
          title: cleanTitle,
          code: cleanCode,
          status: 'running',
          error: '',
          meshesAdded: 0,
          ms: 0
        };
        executedSteps.push(stepObj);
        const ok = await executeProceduralStep(stepObj, Math.min(Number(settings.pacingMs) || 250, 400), true, true);
        if (ok) {
          codeEditorEl.value = executedSteps.map((s) => `// @step: ${s.title}\n${s.code}\n// @end`).join('\n\n');
        }
        return {
          ok,
          meshesAdded: stepObj.meshesAdded || 0,
          bounds: getSceneBoxSummary(),
          stateSummary: inspectStateSummary(procState),
          error: stepObj.error || ''
        };
      },
      finishBuild() {
        snapAllAnimations();
        if (buildRoot.children.length > 0) {
          userMovedCamera = false;
          frameObject(buildRoot, false);
          if (Array.isArray(procState?.animations) && procState.animations.length > 0) {
            attachRigAndClips(buildRoot, procState.animations, 'Procedural Rig');
          }
        }
        const st = computeSceneStats();
        resetOrbitPointers();
        setStatus('Build Complete', 'ok');
        updateEmptyState();
        updateSceneMetrics();
        return { ok: true, steps: executedSteps.length, meshes: st.meshes, tris: st.tris };
      },
      captureSnapshot() {
        if (isVideoStudioActive && cinemaEngine) {
          try {
            cinemaEngine.tickAndRender(0);
            const c = viewportEl.querySelector('canvas');
            if (!c) return { ok: false, error: 'Canvas not ready' };
            return { ok: true, data: c.toDataURL('image/jpeg', 0.82).replace(/^data:image\/jpeg;base64,/, '') };
          } catch (e) { return { ok: false, error: e.message }; }
        }
        return captureMultiAngleSheet(768);
      },
      async autoRigLocal(rigType = 'auto') {
        try {
          snapAllAnimations();
          const out = autoRigObject(buildRoot, rigType, addLog);
          procState.animations = out.clips;
          attachRigAndClips(out.rigGroup, out.clips, `Local Auto-Rig (${out.rigType})`);
          updateSceneMetrics();
          return { ok: true, bones: out.bones.length, clips: out.clips.length, rigType: out.rigType };
        } catch (e) {
          addLog('ERR', `Local Auto-Rig failed: ${e.message}`, e.stack || '');
          return { ok: false, bones: 0, clips: 0, error: e.message };
        }
      },
      async exportGlbBase64() {
        return new Promise((resolve) => {
          try {
            snapAllAnimations();
            buildRoot.updateMatrixWorld(true);
            const stats = computeSceneStats();
            if (stats.meshes === 0) { resolve({ ok: false, error: 'Scene is empty.' }); return; }
            new GLTFExporter().parse(
              buildRoot,
              (arrBuf) => {
                if (!(arrBuf instanceof ArrayBuffer)) { resolve({ ok: false, error: 'Non-binary GLB output' }); return; }
                const bytes = new Uint8Array(arrBuf);
                let bin = '';
                for (let i = 0; i < bytes.length; i += 8192) {
                  bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
                }
                resolve({ ok: true, data: btoa(bin), bytes: bytes.length });
              },
              (err) => resolve({ ok: false, error: String(err?.message || err) }),
              { binary: true, onlyVisible: true, animations: collectExportAnimations() }
            );
          } catch (e) {
            resolve({ ok: false, error: e.message });
          }
        });
      },
      async loadRiggedGlb(base64Data, sourceLabel = 'Colab Rig') {
        try {
          const bin = atob(base64Data);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const loader = new GLTFLoader();
          const gltf = await new Promise((res, rej) => loader.parse(bytes.buffer, '', res, rej));
          clearSceneRoot();
          buildRoot.add(gltf.scene);
          procState.animations = gltf.animations || [];
          attachRigAndClips(gltf.scene, gltf.animations || [], sourceLabel);
          frameObject(buildRoot, false);
          updateSceneMetrics();
          updateEmptyState();
          let boneCount = 0;
          gltf.scene.traverse((o) => { if (o.isBone) boneCount++; });
          addLog('PROC', `Reloaded rigged GLB from ${sourceLabel}: ${boneCount} bones, ${(gltf.animations || []).length} clips`);
          return { ok: true, bones: boneCount, clips: (gltf.animations || []).length };
        } catch (e) {
          addLog('ERR', `Failed to load rigged GLB: ${e.message}`, e.stack || '');
          return { ok: false, bones: 0, clips: 0, error: e.message };
        }
      },
      getVideoContract() {
        const mode = settings.buildQualityMode === 'precision' ? 'precision' : 'fast';
        return {
          videoQualityMode: mode,
          contract: mode === 'precision' ? VIDEO_PRECISION_SYSTEM_INSTRUCTION : VIDEO_FAST_SYSTEM_INSTRUCTION,
          objectByObjectRule: 'For multi-object animated scenes/stories, run separate dedicated steps for terrain/roads, each building/landmark, foliage, hero object body, hero fine details/wheels/lights, props, atmosphere, and camera animation. Always read state.dim.* with safe fallbacks.',
          stateSummary: inspectStateSummary(cinemaEngine.state),
          stepCount: cinemaEngine.executedSteps.length
        };
      },
      clearVideoScene() {
        switchTab('video');
        cinemaEngine.clearScene();
        return { ok: true };
      },
      async runVideoStep(title, code) {
        switchTab('video');
        const cleanTitle = String(title || '').trim() || `Layer ${cinemaEngine.executedSteps.length + 1}`;
        const cleanCode = sanitizeStepCode(String(code || ''));
        const t0 = performance.now();
        const prevCount = cinemaEngine.computeStats().meshes;
        try {
          const fn = new AsyncFunction('THREE', 'scene', 'root', 'camera', 'renderer', 'state', 'helpers', cleanCode);
          await fn(THREE, cinemaEngine.scene, cinemaEngine.root, cinemaEngine.camera, renderer, cinemaEngine.state, cinemaEngine.makeHelpers());
          cinemaEngine.sanitizeScene();
          const newCount = cinemaEngine.computeStats().meshes;
          const added = Math.max(0, newCount - prevCount);
          cinemaEngine.addStepRecord({ title: cleanTitle, code: cleanCode, status: 'done', ms: Math.round(performance.now() - t0) });
          addLog('PROC', `Video Step OK: "${cleanTitle}" (+${added} meshes, ${Math.round(performance.now() - t0)}ms)`);
          return { ok: true, meshesAdded: added, stateSummary: inspectStateSummary(cinemaEngine.state) };
        } catch (err) {
          addLog('ERR', `Video Step FAILED: "${cleanTitle}" — ${err.name}: ${err.message}`, err.stack || '');
          return { ok: false, meshesAdded: 0, error: `${err.name}: ${err.message}`, stateSummary: inspectStateSummary(cinemaEngine.state) };
        }
      },
      finishVideoBuild() {
        switchTab('video');
        cinemaEngine.playing = true;
        if (ttsMixer.hasAudio) ttsMixer.playFrom(0);
        const st = cinemaEngine.computeStats();
        addLog('PROC', `Video build finished (${st.steps} steps, ${st.meshes} meshes, ${st.tris} tris${ttsMixer.hasAudio ? `, ${ttsMixer.tracks.length} TTS track(s)` : ''}).`);
        return { ok: true, steps: st.steps, meshes: st.meshes, tris: st.tris };
      },
      async addVideoTts(cues) {
        switchTab('video');
        return await synthesizeAndLoadVideoTts(cues);
      },
      switchTab(tabName) {
        if (tabName === 'builder' || tabName === 'video' || tabName === 'code' || tabName === 'settings') {
          switchTab(tabName);
        }
      },
      resetControls() {
        resetOrbitPointers();
        return true;
      },
      closeOverlayIfOpen() {
        if (window.__vynaraAssetPipeline?.isOverlayOpen?.()) {
          window.__vynaraAssetPipeline.closeOverlay();
          return true;
        }
        if (typeof logOverlayOpen !== 'undefined' && logOverlayOpen) {
          minimizeLogOverlay();
          return true;
        }
        return false;
      }
    };

    window.__vynaraOnBridgeStatus = function (st) {
      if (!st) return;
      bridgeRunning = !!st.running;
      if (st.lastLog && st.lastLog !== window.__vynaraLastBridgeLog) {
        window.__vynaraLastBridgeLog = st.lastLog;
        addLog(/error|failed|warn|stopped/i.test((st.phase || '') + ' ' + st.lastLog) ? 'WARN' : 'NET', `Mode 2 [${st.phase || 'Bridge'}]: ${st.lastLog}`);
      }
      const statusLine = $('mcp-status-line');
      const statusPill = $('mcp-status-pill');
      const lastLogEl = $('mcp-last-log');
      const toggleBtn = $('btn-mcp-toggle');
      if (statusLine) statusLine.textContent = `Status: ${st.phase || (st.running ? 'Running' : 'Stopped')}${st.pendingCount > 0 ? ` · ${st.pendingCount} queued` : ''}`;
      if (statusPill) {
        statusPill.textContent = st.running ? 'Active' : 'Offline';
        statusPill.className = `key-status ${st.running ? '' : 'limited'}`;
      }
      if (lastLogEl) lastLogEl.textContent = st.lastLog || 'Idle';
      if (toggleBtn) {
        toggleBtn.textContent = st.running ? 'Stop Tasks Bridge' : 'Start Tasks Bridge';
        toggleBtn.className = st.running ? 'btn btn-danger' : 'btn btn-primary';
      }

      const appfnText = $('appfn-status-text');
      const appfnChk = $('chk-appfn-enabled');
      if (appfnText && appfnChk) {
        if (st.appFunctionsSupported) {
          appfnText.textContent = st.appFunctionsEnabled ? 'Active on Android 16+' : 'Disabled by user (Android 16+)';
          appfnChk.disabled = false;
          appfnChk.checked = !!st.appFunctionsEnabled;
        } else {
          appfnText.textContent = 'Requires Android 16+ (API 36+) — use Mode 1 or Mode 2';
          appfnChk.disabled = true;
          appfnChk.checked = false;
        }
      }
    };

    function refreshNativeBridgeConfig() {
      if (!window.VynaraNative?.getBridgePublicConfig) {
        const appfnText = $('appfn-status-text');
        if (appfnText) appfnText.textContent = 'Open in Vynara Pro Android app';
        return;
      }
      try {
        const cfg = JSON.parse(window.VynaraNative.getBridgePublicConfig() || '{}');
        bridgeDomainCached = cfg.domain || '';
        bridgePreClientIdCached = cfg.preClientId || '';
        bridgePreRedirectUriCached = cfg.preRedirectUri || '';
        $('mcp-ngrok-domain').value = cfg.domain || '';
        $('mcp-client-id').value = cfg.preClientId || '';
        $('mcp-redirect-uri').value = cfg.preRedirectUri || '';
        $('mcp-ngrok-token').placeholder = cfg.hasToken ? 'Token saved (leave blank to keep)' : 'Enter your ngrok authtoken';
        $('mcp-pin').placeholder = cfg.hasPin ? 'PIN saved (leave blank to keep)' : 'Create 4+ digit approval PIN';
        $('mcp-client-secret').placeholder = cfg.hasPreClientSecret ? 'Secret saved (leave blank to keep)' : 'Optional client secret';
        if (window.VynaraNative.getDeviceBridgeStatus) {
          window.__vynaraOnBridgeStatus(JSON.parse(window.VynaraNative.getDeviceBridgeStatus() || '{}'));
        }
      } catch (e) {
        addLog('WARN', `Bridge config read warning: ${e.message}`);
      }
    }

    function saveBridgeConfigFromInputs(silent = false) {
      if (!window.VynaraNative?.saveBridgeConfig) {
        if (!silent) toast('Available inside Vynara Pro Android app.', 'warn');
        return false;
      }
      const payload = {
        ngrokToken: $('mcp-ngrok-token').value.trim(),
        domain: $('mcp-ngrok-domain').value.trim(),
        pin: $('mcp-pin').value.trim(),
        preClientId: $('mcp-client-id').value.trim(),
        preClientSecret: $('mcp-client-secret').value.trim(),
        preRedirectUri: $('mcp-redirect-uri').value.trim()
      };
      const res = JSON.parse(window.VynaraNative.saveBridgeConfig(JSON.stringify(payload)) || '{}');
      if (res.ok) {
        $('mcp-ngrok-token').value = '';
        $('mcp-pin').value = '';
        $('mcp-client-secret').value = '';
        refreshNativeBridgeConfig();
        if (!silent) toast(res.message || 'Saved securely.', 'ok', 2500);
        return true;
      }
      toast(res.message || 'Invalid configuration.', 'err', 3500);
      return false;
    }

    $('btn-mcp-save')?.addEventListener('click', () => {
      saveBridgeConfigFromInputs(false);
    });

    $('btn-mcp-toggle')?.addEventListener('click', () => {
      if (!window.VynaraNative) { toast('Available inside Vynara Pro Android app.', 'warn'); return; }
      if (bridgeRunning) {
        window.VynaraNative.stopBridge();
      } else {
        const hasUnsaved =
          $('mcp-ngrok-token').value.trim().length > 0 ||
          $('mcp-pin').value.trim().length > 0 ||
          $('mcp-client-secret').value.trim().length > 0 ||
          $('mcp-ngrok-domain').value.trim() !== bridgeDomainCached ||
          $('mcp-client-id').value.trim() !== bridgePreClientIdCached ||
          $('mcp-redirect-uri').value.trim() !== bridgePreRedirectUriCached;
        if (hasUnsaved && !saveBridgeConfigFromInputs(true)) return;
        window.VynaraNative.startBridge();
      }
    });

    $('btn-mcp-copy-url')?.addEventListener('click', async () => {
      const dom = ($('mcp-ngrok-domain').value.trim() || bridgeDomainCached).replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
      if (!dom) { toast('Enter and save your static ngrok domain first.', 'warn'); return; }
      const url = `https://${dom}/mcp`;
      try { await navigator.clipboard.writeText(url); toast(`Copied ${url}`, 'ok', 2400); }
      catch { toast(url, 'info', 4000); }
    });

    $('btn-mcp-battery')?.addEventListener('click', () => {
      if (window.VynaraNative?.requestIgnoreBatteryOptimizations) {
        window.VynaraNative.requestIgnoreBatteryOptimizations();
      } else {
        toast('Available on Android devices.', 'info');
      }
    });

    $('btn-mcp-clear')?.addEventListener('click', () => {
      if (!window.VynaraNative?.clearBridgeSecrets) return;
      if (!confirm('Clear stored ngrok token, PIN, and OAuth secrets from encrypted storage?')) return;
      const res = JSON.parse(window.VynaraNative.clearBridgeSecrets() || '{}');
      refreshNativeBridgeConfig();
      toast(res.message || 'Cleared.', 'info', 2200);
    });

    $('chk-appfn-enabled')?.addEventListener('change', (e) => {
      if (window.VynaraNative?.setAppFunctionsEnabled) {
        window.VynaraNative.setAppFunctionsEnabled(!!e.target.checked);
      }
    });

    // ---------------------------------------------------------
    // Rigging UI, Colab Level 3 Client & Video Studio Wiring
    // ---------------------------------------------------------
    function syncAutoRigUI() {
      const on = !!settings.autoRigEnabled;
      $('btn-toggle-autorig')?.classList.toggle('active', on);
    }

    $('btn-toggle-autorig')?.addEventListener('click', () => {
      settings.autoRigEnabled = !settings.autoRigEnabled;
      saveSettings();
      syncAutoRigUI();
      if (window.VynaraNative?.setAutoRigEnabled) {
        try { window.VynaraNative.setAutoRigEnabled(settings.autoRigEnabled); } catch {}
      }
      addLog('SYS', `Auto-Rig prompt mode: ${settings.autoRigEnabled ? 'ON (joints/weights/clips)' : 'OFF'}`);
      toast(`Auto-Rig ${settings.autoRigEnabled ? 'enabled' : 'disabled'} (all 3 modes)`, 'info', 2000);
    });

    $('btn-bones')?.addEventListener('click', toggleBonesOverlay);
    $('btn-rig-bones-toggle')?.addEventListener('click', toggleBonesOverlay);

    $('btn-anim-play')?.addEventListener('click', () => {
      rigAnimPlaying = !rigAnimPlaying;
      $('btn-anim-play').textContent = rigAnimPlaying ? 'Pause' : 'Play';
    });
    $('sel-anim-clip')?.addEventListener('change', (e) => {
      const idx = Number(e.target.value) || 0;
      const clip = activeRigClips[idx];
      if (activeRigMixer && clip) {
        activeRigAction?.stop();
        activeRigAction = activeRigMixer.clipAction(clip);
        activeRigAction.reset().play();
        rigAnimPlaying = true;
        $('btn-anim-play').textContent = 'Pause';
        addLog('SYS', `Playing clip "${clip.name}"`);
      }
    });
    $('sel-anim-speed')?.addEventListener('change', (e) => {
      rigAnimSpeed = Number(e.target.value) || 1.0;
      if (activeRigMixer) activeRigMixer.timeScale = rigAnimSpeed;
    });

    $('btn-autorig-local')?.addEventListener('click', async () => {
      const rigType = $('sel-rig-type')?.value || 'auto';
      addLog('SYS', `Starting Local Auto-Rig (L1/L2, type=${rigType})…`);
      setStatus('Auto-Rigging…', 'busy');
      const res = await window.__vynaraMcpBridge.autoRigLocal(rigType);
      if (res.ok) {
        setStatus('Rig Ready', 'ok');
        toast(`Rigged locally: ${res.bones} bones, ${res.clips} clips!`, 'ok', 2800);
        switchTab('builder');
      } else {
        setStatus('Rig Error', 'err');
        toast(`Auto-Rig failed: ${res.error}`, 'err', 3600);
      }
    });

    $('btn-autorig-cloud')?.addEventListener('click', async () => {
      const rigType = $('sel-rig-type')?.value || 'auto';
      addLog('SYS', `Starting Level 3 Cloud Auto-Rig (Colab/Blender, type=${rigType})…`);
      setStatus('Exporting GLB…', 'busy');
      const exp = await window.__vynaraMcpBridge.exportGlbBase64();
      if (!exp.ok) {
        addLog('ERR', `Cloud Auto-Rig export failed: ${exp.error}`);
        toast(`Export failed: ${exp.error}`, 'err', 3500);
        setStatus('Rig Error', 'err');
        return;
      }
      addLog('NET', `Uploading ${Math.round((exp.bytes || 0) / 1024)} KB GLB to Level 3 rig server…`);
      setStatus('Rigging in Cloud…', 'busy');
      try {
        const res = await callNativeAsync('autoRigCloud', exp.data, rigType);
        if (!res.ok) {
          addLog('ERR', `Cloud Auto-Rig failed: ${res.error}`);
          toast(`Colab rig failed: ${res.error}`, 'err', 4200);
          setStatus('Rig Error', 'err');
          return;
        }
        const loaded = await window.__vynaraMcpBridge.loadRiggedGlb(res.glbBase64, `Colab ${res.engine || 'Blender'}`);
        if (loaded.ok) {
          setStatus('Cloud Rig Ready', 'ok');
          toast(`Colab rig loaded: ${loaded.bones} bones, ${loaded.clips} clips!`, 'ok', 3400);
          switchTab('builder');
        } else {
          setStatus('Reload Error', 'err');
          toast(`GLB reload failed: ${loaded.error}`, 'err', 4000);
        }
      } catch (e) {
        addLog('ERR', `Cloud Auto-Rig exception: ${e.message}`);
        toast(e.message, 'err', 3600);
        setStatus('Rig Error', 'err');
      }
    });

    function refreshRigServerUI(cfg) {
      if (!cfg) return;
      if ($('inp-rig-url') && cfg.rigServerUrl !== undefined) $('inp-rig-url').value = cfg.rigServerUrl || '';
      if ($('sel-rig-tunnel') && cfg.rigTunnelMode) $('sel-rig-tunnel').value = cfg.rigTunnelMode;
      const pill = $('rig-server-pill');
      if (pill) {
        const set = !!(cfg.rigServerUrl || '').trim();
        pill.textContent = set ? (cfg.rigTunnelMode === 'ngrok' ? 'ngrok' : 'Cloudflare') : 'Not Set';
        pill.className = `key-status ${set ? '' : 'limited'}`;
      }
      if ($('lbl-rig-token-state')) {
        $('lbl-rig-token-state').textContent = cfg.hasRigServerToken ? 'Bearer token saved in encrypted storage.' : 'No token saved.';
      }
    }

    $('btn-rig-save')?.addEventListener('click', () => {
      if (!window.VynaraNative?.saveRigServerConfig) { toast('Available inside Vynara Pro Android app.', 'warn'); return; }
      const payload = {
        url: $('inp-rig-url')?.value?.trim() || '',
        tunnelMode: $('sel-rig-tunnel')?.value || 'cloudflare',
        token: $('inp-rig-token')?.value?.trim() || ''
      };
      const res = JSON.parse(window.VynaraNative.saveRigServerConfig(JSON.stringify(payload)) || '{}');
      if ($('inp-rig-token')) $('inp-rig-token').value = '';
      if ($('rig-server-log')) $('rig-server-log').textContent = res.message || '';
      addLog(res.ok ? 'SYS' : 'ERR', `Level 3 Rig Server save: ${res.message}`);
      toast(res.message || 'Saved.', res.ok ? 'ok' : 'err', 2600);
      try { refreshRigServerUI(JSON.parse(window.VynaraNative.getBridgePublicConfig() || '{}')); } catch {}
    });

    $('btn-rig-test')?.addEventListener('click', async () => {
      if ($('rig-server-log')) $('rig-server-log').textContent = 'Testing GET /health…';
      addLog('NET', 'Testing Level 3 rig server GET /health…');
      try {
        const res = await callNativeAsync('testRigServerHealth');
        if ($('rig-server-log')) $('rig-server-log').textContent = res.message;
        addLog(res.ok ? 'NET' : 'ERR', `Level 3 /health: ${res.message}`);
        toast(res.message, res.ok ? 'ok' : 'err', 3200);
      } catch (e) {
        if ($('rig-server-log')) $('rig-server-log').textContent = e.message;
        addLog('ERR', `Level 3 /health error: ${e.message}`);
        toast(e.message, 'err', 3200);
      }
    });

    $('btn-rig-copy-cmd')?.addEventListener('click', () => {
      const mode = $('sel-rig-tunnel')?.value || 'cloudflare';
      const cmd = mode === 'ngrok'
        ? `!VYNARA_TUNNEL_MODE=ngrok NGROK_AUTHTOKEN="YOUR_TOKEN" VYNARA_RIG_TOKEN="YOUR_PIN" python vynara_autorig_colab.py`
        : `!VYNARA_TUNNEL_MODE=cloudflare VYNARA_RIG_TOKEN="YOUR_PIN" python vynara_autorig_colab.py`;
      navigator.clipboard?.writeText(cmd).then(() => {
        toast(`Copied ${mode} Colab command!`, 'ok', 2400);
        addLog('SYS', `Copied Colab command (${mode}): upload colab/vynara_autorig_colab.py to Colab T4 GPU first.`);
      }).catch(() => toast(cmd, 'info', 5000));
    });

    $('btn-rig-clear')?.addEventListener('click', () => {
      if (!window.VynaraNative?.clearRigServerSecrets) return;
      if (!confirm('Clear Level 3 rig server URL and Bearer token?')) return;
      const res = JSON.parse(window.VynaraNative.clearRigServerSecrets() || '{}');
      try { refreshRigServerUI(JSON.parse(window.VynaraNative.getBridgePublicConfig() || '{}')); } catch {}
      if ($('rig-server-log')) $('rig-server-log').textContent = res.message || 'Cleared';
      toast(res.message || 'Cleared', 'info', 2200);
    });

    // ---------------------------------------------------------
    // Separate Hunyuan3D 2.1 (User's Kaggle GPU T4 x2) Controls
    // ---------------------------------------------------------
    let hunyuanRefImageB64 = '';
    function refreshHunyuanUI(cfg) {
      if (!cfg) return;
      if ($('inp-hunyuan-url') && cfg.hunyuanServerUrl !== undefined) $('inp-hunyuan-url').value = cfg.hunyuanServerUrl || '';
      if ($('sel-hunyuan-tunnel') && cfg.hunyuanTunnelMode) $('sel-hunyuan-tunnel').value = cfg.hunyuanTunnelMode;
      const pill = $('hunyuan-pill');
      if (pill) {
        const set = !!(cfg.hunyuanServerUrl || '').trim();
        pill.textContent = set ? (cfg.hunyuanTunnelMode === 'ngrok' ? 'ngrok' : 'Kaggle CF') : 'Not Set';
        pill.className = `key-status ${set ? '' : 'limited'}`;
      }
      if ($('lbl-hunyuan-token-state')) {
        $('lbl-hunyuan-token-state').textContent = cfg.hasHunyuanToken ? 'Bearer token saved in encrypted storage.' : 'No token saved.';
      }
    }

    $('inp-hunyuan-image')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) { hunyuanRefImageB64 = ''; return; }
      const reader = new FileReader();
      reader.onload = () => {
        hunyuanRefImageB64 = String(reader.result || '');
        if ($('lbl-hunyuan-img-state')) $('lbl-hunyuan-img-state').textContent = `Attached: ${file.name} (${Math.round(file.size / 1024)} KB)`;
      };
      reader.readAsDataURL(file);
    });

    $('btn-hunyuan-save')?.addEventListener('click', () => {
      if (!window.VynaraNative?.saveHunyuanConfig) { toast('Available inside Vynara Pro Android app.', 'warn'); return; }
      const payload = {
        url: $('inp-hunyuan-url')?.value?.trim() || '',
        tunnelMode: $('sel-hunyuan-tunnel')?.value || 'cloudflare',
        token: $('inp-hunyuan-token')?.value?.trim() || ''
      };
      const res = JSON.parse(window.VynaraNative.saveHunyuanConfig(JSON.stringify(payload)) || '{}');
      if ($('inp-hunyuan-token')) $('inp-hunyuan-token').value = '';
      if ($('hunyuan-log')) $('hunyuan-log').textContent = res.message || '';
      toast(res.message || 'Saved.', res.ok ? 'ok' : 'err', 2600);
      try { refreshHunyuanUI(JSON.parse(window.VynaraNative.getBridgePublicConfig() || '{}')); } catch {}
    });

    $('btn-hunyuan-test')?.addEventListener('click', async () => {
      if (!window.VynaraNative?.testHunyuanHealth) { toast('Available inside Vynara Pro Android app.', 'warn'); return; }
      if ($('hunyuan-log')) $('hunyuan-log').textContent = 'Testing Kaggle GET /health…';
      try {
        const res = await callNativeAsync('testHunyuanHealth');
        if ($('hunyuan-log')) $('hunyuan-log').textContent = res.message || '';
        addLog(res.ok ? 'NET' : 'ERR', `Hunyuan3D /health: ${res.message}`);
        toast(res.message || 'Done', res.ok ? 'ok' : 'err', 3200);
      } catch (e) {
        if ($('hunyuan-log')) $('hunyuan-log').textContent = e.message;
        toast(e.message, 'err', 3200);
      }
    });

    $('btn-hunyuan-gen')?.addEventListener('click', async () => {
      if (!window.VynaraNative?.generateHunyuanAsset) { toast('Available inside Vynara Pro Android app.', 'warn'); return; }
      const prompt = $('inp-hunyuan-prompt')?.value?.trim() || '';
      const generateTexture = !!$('chk-hunyuan-texture')?.checked;
      if (!hunyuanRefImageB64 && !prompt) {
        toast('Attach a reference image and enter an asset name.', 'warn', 3000);
        return;
      }
      if ($('hunyuan-log')) $('hunyuan-log').textContent = 'Submitting async job to Kaggle T4 x2 (may take 1–3 min)…';
      toast('Generating on your Kaggle GPU…', 'info', 3000);
      try {
        const res = await callNativeAsync('generateHunyuanAsset', JSON.stringify({
          prompt,
          imageBase64: hunyuanRefImageB64,
          generateTexture
        }));
        if (res.ok && res.status === 'done' && res.glbBase64) {
          const imp = await assetPipeline.importGlbAsset({
            name: prompt || `Hunyuan ${res.jobId}`,
            role: 'hero',
            prompt,
            glbBase64: res.glbBase64,
            textured: !!res.textured
          });
          const msg = imp.ok ? `Imported ${imp.codeId} (${Math.round((res.outputBytes || 0) / 1024)} KB) into Asset Studio!` : imp.error;
          if ($('hunyuan-log')) $('hunyuan-log').textContent = msg;
          toast(msg, imp.ok ? 'ok' : 'err', 4000);
        } else {
          const msg = res.error || res.progress || `Status: ${res.status}`;
          if ($('hunyuan-log')) $('hunyuan-log').textContent = msg;
          toast(msg, res.ok ? 'info' : 'err', 4200);
        }
      } catch (e) {
        if ($('hunyuan-log')) $('hunyuan-log').textContent = e.message;
        toast(e.message, 'err', 3600);
      }
    });

    $('btn-hunyuan-copy-cmd')?.addEventListener('click', () => {
      const mode = $('sel-hunyuan-tunnel')?.value || 'cloudflare';
      const cmd = mode === 'ngrok'
        ? `!VYNARA_TUNNEL_MODE=ngrok NGROK_AUTHTOKEN="YOUR_TOKEN" VYNARA_HUNYUAN_TOKEN="YOUR_PIN" python vynara_hunyuan3d_kaggle.py`
        : `!VYNARA_TUNNEL_MODE=cloudflare VYNARA_HUNYUAN_TOKEN="YOUR_PIN" python vynara_hunyuan3d_kaggle.py`;
      navigator.clipboard?.writeText(cmd).then(() => {
        toast(`Copied ${mode} Kaggle command!`, 'ok', 2600);
      }).catch(() => toast(cmd, 'info', 5000));
    });

    $('btn-hunyuan-clear')?.addEventListener('click', () => {
      if (!window.VynaraNative?.clearHunyuanSecrets) return;
      if (!confirm('Clear Kaggle Hunyuan3D server URL and Bearer token?')) return;
      const res = JSON.parse(window.VynaraNative.clearHunyuanSecrets() || '{}');
      try { refreshHunyuanUI(JSON.parse(window.VynaraNative.getBridgePublicConfig() || '{}')); } catch {}
      if ($('hunyuan-log')) $('hunyuan-log').textContent = res.message || 'Cleared';
      toast(res.message || 'Cleared', 'info', 2200);
    });

    // ---------------------------------------------------------
    // Gemini Dedicated TTS Settings, Voice Library & Video Mixer
    // ---------------------------------------------------------
    function getTtsKeyCycleHooks() {
      return {
        getKeys: () => settings.keys || [],
        getNextKeyIndex: () => {
          const len = (settings.keys || []).length;
          if (len === 0) return 0;
          const idx = ttsKeyCursor % len;
          ttsKeyCursor = (ttsKeyCursor + 1) % len;
          return idx;
        },
        onKeyOutcome: (idx, status, errMsg) => {
          if (typeof markKeyResult === 'function') markKeyResult(idx, status, errMsg || '');
        },
        addLog
      };
    }

    function updateVideoTtsBarUI() {
      const bar = $('vid-tts-bar');
      const lbl = $('lbl-vid-tts-status');
      const muteBtn = $('btn-vid-tts-mute');
      if (!bar || !lbl) return;
      if (!ttsMixer.hasAudio) {
        bar.classList.remove('show');
        return;
      }
      const uniqueVoices = [...new Set(ttsMixer.tracks.map((t) => t.voice))];
      const dur = ttsMixer.getTotalDuration().toFixed(1);
      lbl.textContent = `TTS: ${ttsMixer.tracks.length}t · ${uniqueVoices.length}v · ${dur}s`;
      if (muteBtn) muteBtn.textContent = ttsMixer.muted ? 'Unmute' : 'Mute';
      bar.classList.add('show');
    }

    function parseTtsBlockFromOutput(buf) {
      const m = String(buf || '').match(/\/\/\s*@tts\s*([\s\S]*?)\/\/\s*@end-tts/i);
      if (!m) return null;
      let raw = m[1].trim().replace(/^```[a-zA-Z]*\s*/, '').replace(/\s*```$/, '').trim();
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch (e) {
        addLog('WARN', `Could not parse // @tts JSON block: ${e.message}`, raw.slice(0, 400));
      }
      return null;
    }

    async function synthesizeAndLoadVideoTts(rawCues) {
      if (!Array.isArray(rawCues) || rawCues.length === 0) {
        return { ok: false, tracks: 0, error: 'Empty TTS cues list.' };
      }
      if ((settings.keys || []).length === 0) {
        const msg = 'Add at least one Gemini API key in Settings to generate TTS audio.';
        addLog('ERR', msg);
        return { ok: false, tracks: 0, error: msg };
      }

      addLog('SYS', `Synthesizing ${rawCues.length} TTS voice cue(s) using ${settings.ttsModel || 'gemini-3.8-flash-tts'}…`);
      setStatus(`Synthesizing ${rawCues.length} TTS…`, 'busy');
      const keyHooks = getTtsKeyCycleHooks();
      const results = [];

      for (let i = 0; i < rawCues.length; i++) {
        const cue = rawCues[i] || {};
        const text = String(cue.text || '').trim();
        if (!text) continue;
        const speaker = String(cue.speaker || `Speaker ${i + 1}`).trim();
        const voice = String(cue.voice || '').trim() || settings.ttsDefaultVoice || 'Kore';
        const style = String(cue.style || '').trim() || settings.ttsDefaultStyle || '';
        try {
          const out = await synthesizeTtsCue({
            text,
            voice,
            style,
            speaker,
            modelId: settings.ttsModel || 'gemini-3.8-flash-tts',
            languageCode: settings.ttsLanguageCode || '',
            audioEncoding: settings.ttsAudioEncoding || 'LINEAR16',
            temperature: settings.ttsTemperature ?? 1.0,
            sendTemperature: !!settings.ttsSendTemperature,
            ...keyHooks
          });
          results.push({
            ...out,
            startSec: typeof cue.startSec === 'number' && isFinite(cue.startSec) ? cue.startSec : undefined,
            overlap: !!cue.overlap,
            volume: typeof cue.volume === 'number' ? cue.volume : 1.0
          });
        } catch (err) {
          addLog('ERR', `TTS cue #${i + 1} (${speaker}/${voice}) failed: ${err.message}`);
        }
      }

      if (results.length === 0) {
        updateVideoTtsBarUI();
        return { ok: false, tracks: 0, error: 'All TTS cues failed to synthesize. Check LOG.' };
      }

      const loaded = await ttsMixer.loadTracksFromCues(results);
      if (loaded.length > 0) {
        lastVideoTtsCues = cues.slice(0, 20).map((c) => ({
          speaker: String(c.speaker || ''),
          voice: String(c.voice || ''),
          style: String(c.style || ''),
          text: String(c.text || '').slice(0, 400),
          startSec: typeof c.startSec === 'number' ? c.startSec : undefined,
          overlap: !!c.overlap,
          volume: typeof c.volume === 'number' ? c.volume : 1.0
        }));
      }
      updateVideoTtsBarUI();
      if (loaded.length > 0 && isVideoStudioActive && cinemaEngine.playing) {
        ttsMixer.playFrom(0);
        cinemaEngine.resetTime();
      }
      return { ok: loaded.length > 0, tracks: loaded.length };
    }

    function renderTtsSettingsUI() {
      const mSel = $('sel-tts-model');
      if (mSel) {
        const curModel = settings.ttsModel || 'gemini-3.8-flash-tts';
        mSel.innerHTML = ttsModelsLive.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.id)}${m.displayName && m.displayName !== m.id ? ` (${escapeHtml(m.displayName)})` : ''}</option>`).join('');
        if (!ttsModelsLive.some((m) => m.id === curModel)) {
          mSel.insertAdjacentHTML('afterbegin', `<option value="${escapeHtml(curModel)}">${escapeHtml(curModel)}</option>`);
        }
        mSel.value = curModel;
      }
      if ($('tts-model-count-pill')) $('tts-model-count-pill').textContent = `${ttsModelsLive.length} TTS`;
      if ($('tts-model-meta')) {
        const legacy = isLegacyTtsModel(settings.ttsModel);
        $('tts-model-meta').textContent = legacy
          ? 'Schema: Legacy prebuiltVoiceConfig · Supports optional temperature toggle.'
          : 'Schema: Gemini Dedicated TTS (voice) · Multi-character & simultaneous mixing enabled.';
      }

      const vSel = $('sel-tts-default-voice');
      const curVoice = settings.ttsDefaultVoice || 'Kore';
      if (vSel) {
        vSel.innerHTML = ttsVoicesLive.map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.name)} (${v.type === 'CUSTOM' ? 'Custom' : 'Studio'})</option>`).join('');
        if (!ttsVoicesLive.some((v) => v.id === curVoice)) {
          vSel.insertAdjacentHTML('afterbegin', `<option value="${escapeHtml(curVoice)}">${escapeHtml(curVoice)}</option>`);
        }
        vSel.value = curVoice;
      }

      if ($('tts-voice-count-pill')) $('tts-voice-count-pill').textContent = `${ttsVoicesLive.length} voices`;
      if ($('tts-default-voice-pill')) $('tts-default-voice-pill').textContent = curVoice;
      if ($('tts-voice-summary')) $('tts-voice-summary').textContent = `Default: ${curVoice} · ${ttsVoicesLive.length} voices`;
      if ($('tts-config-summary')) {
        const langLbl = settings.ttsLanguageCode || 'Auto language';
        const styleLbl = settings.ttsDefaultStyle ? ` · "${settings.ttsDefaultStyle.slice(0, 20)}"` : '';
        $('tts-config-summary').textContent = `${curVoice} · ${langLbl} · ${settings.ttsAudioEncoding || 'LINEAR16'}${styleLbl}`;
      }
      if ($('inp-tts-default-style')) $('inp-tts-default-style').value = settings.ttsDefaultStyle || '';
      if ($('sel-tts-lang')) $('sel-tts-lang').value = settings.ttsLanguageCode || '';
      if ($('sel-tts-encoding')) $('sel-tts-encoding').value = settings.ttsAudioEncoding || 'LINEAR16';
      if ($('rng-tts-temp')) $('rng-tts-temp').value = String(settings.ttsTemperature ?? 1.0);
      if ($('lbl-tts-temp')) $('lbl-tts-temp').textContent = Number(settings.ttsTemperature ?? 1.0).toFixed(1);
      if ($('chk-tts-send-temp')) $('chk-tts-send-temp').checked = !!settings.ttsSendTemperature;

      const chipWrap = $('tts-style-chips');
      if (chipWrap && chipWrap.childElementCount === 0) {
        chipWrap.innerHTML = TTS_EXPRESSION_TAGS.map((t) => `<button type="button" class="tts-tag-chip" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('');
      }
      renderTtsVoiceList();
    }

    function renderTtsVoiceList() {
      const listEl = $('tts-voice-list');
      if (!listEl) return;
      const q = ($('inp-tts-voice-search')?.value || '').trim().toLowerCase();
      const filtered = ttsVoicesLive.filter((v) => {
        if (ttsVoiceFilter !== 'ALL' && v.type !== ttsVoiceFilter) return false;
        if (q && !`${v.name} ${v.id} ${v.desc}`.toLowerCase().includes(q)) return false;
        return true;
      });
      if (filtered.length === 0) {
        listEl.innerHTML = `<div style="text-align:center;color:var(--text-dim);padding:14px;font-size:12px;">No matching voices.</div>`;
        return;
      }
      const defVoice = settings.ttsDefaultVoice || 'Kore';
      listEl.innerHTML = filtered.slice(0, 180).map((v) => `
        <div class="tts-voice-item ${v.id === defVoice ? 'selected' : ''}" data-vid="${escapeHtml(v.id)}">
          <div class="tts-voice-meta">
            <div class="tts-voice-name">
              <span>${escapeHtml(v.name)}</span>
              <span class="tts-badge ${v.type === 'CUSTOM' ? 'custom' : ''}">${v.type === 'CUSTOM' ? 'Custom' : 'Prebuilt'}</span>
              ${v.id === defVoice ? '<span class="tts-badge custom">Default</span>' : ''}
            </div>
            <div class="tts-voice-desc">${escapeHtml(v.desc || '')}</div>
          </div>
          <div class="tts-voice-actions">
            <button type="button" class="tts-mini-btn" data-vact="copy" title="Copy ID">ID</button>
            <button type="button" class="tts-mini-btn" data-vact="preview" title="Preview voice">▶</button>
            ${v.type === 'CUSTOM' && v.id.startsWith('voice_') ? `<button type="button" class="tts-mini-btn danger" data-vact="delete" title="Delete custom voice">🗑</button>` : ''}
            <button type="button" class="tts-mini-btn primary" data-vact="use">Use</button>
          </div>
        </div>
      `).join('');
    }

    $('btn-tts-fetch-models')?.addEventListener('click', async () => {
      const btn = $('btn-tts-fetch-models');
      btn?.classList.add('spin');
      try {
        const models = await fetchLiveTtsModels(getTtsKeyCycleHooks());
        ttsModelsLive = models;
        settings.ttsModels = models;
        if (!models.some((m) => m.id === settings.ttsModel)) settings.ttsModel = models[0].id;
        saveSettings();
        renderTtsSettingsUI();
        toast(`Synced ${models.length} TTS models!`, 'ok', 2200);
      } catch (e) {
        addLog('ERR', `TTS models fetch failed: ${e.message}`);
        toast(`TTS models error: ${e.message}`, 'err', 3500);
      } finally {
        btn?.classList.remove('spin');
      }
    });

    $('btn-tts-fetch-voices')?.addEventListener('click', async () => {
      const btn = $('btn-tts-fetch-voices');
      btn?.classList.add('spin');
      try {
        const out = await fetchLiveTtsVoices(getTtsKeyCycleHooks());
        ttsVoicesLive = out.voices;
        settings.ttsVoices = out.voices;
        saveSettings();
        if ($('tts-voice-status')) $('tts-voice-status').textContent = `Synced ${out.liveCount} live voices (${out.voices.length} total).`;
        renderTtsSettingsUI();
        toast(`Synced ${out.liveCount} live voices!`, 'ok', 2200);
      } catch (e) {
        addLog('ERR', `TTS voices fetch failed: ${e.message}`);
        toast(`Voices sync error: ${e.message}`, 'err', 3500);
      } finally {
        btn?.classList.remove('spin');
      }
    });

    $('sel-tts-model')?.addEventListener('change', (e) => {
      settings.ttsModel = e.target.value;
      saveSettings();
      renderTtsSettingsUI();
      addLog('SYS', `TTS model set to: ${settings.ttsModel}`);
    });
    $('sel-tts-default-voice')?.addEventListener('change', (e) => {
      settings.ttsDefaultVoice = e.target.value;
      saveSettings();
      renderTtsSettingsUI();
      addLog('SYS', `Default TTS voice: ${settings.ttsDefaultVoice}`);
    });
    $('inp-tts-default-style')?.addEventListener('input', (e) => {
      settings.ttsDefaultStyle = e.target.value;
      saveSettings();
      renderTtsSettingsUI();
    });
    $('sel-tts-lang')?.addEventListener('change', (e) => {
      settings.ttsLanguageCode = e.target.value;
      saveSettings();
      renderTtsSettingsUI();
    });
    $('sel-tts-encoding')?.addEventListener('change', (e) => {
      settings.ttsAudioEncoding = e.target.value;
      saveSettings();
      renderTtsSettingsUI();
    });
    $('rng-tts-temp')?.addEventListener('input', (e) => {
      settings.ttsTemperature = parseFloat(e.target.value) || 1.0;
      if ($('lbl-tts-temp')) $('lbl-tts-temp').textContent = settings.ttsTemperature.toFixed(1);
      saveSettings();
    });
    $('chk-tts-send-temp')?.addEventListener('change', (e) => {
      settings.ttsSendTemperature = !!e.target.checked;
      saveSettings();
    });
    $('inp-tts-voice-search')?.addEventListener('input', renderTtsVoiceList);
    $('tts-voice-filter-group')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-vflt]');
      if (!btn) return;
      ttsVoiceFilter = btn.dataset.vflt;
      document.querySelectorAll('#tts-voice-filter-group button').forEach((b) => b.classList.toggle('active', b === btn));
      renderTtsVoiceList();
    });
    $('tts-style-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('.tts-tag-chip');
      if (!chip) return;
      const inp = $('inp-tts-default-style');
      if (!inp) return;
      const tag = chip.dataset.tag || '';
      inp.value = inp.value.trim() ? `${inp.value.trim()} ${tag}` : tag;
      settings.ttsDefaultStyle = inp.value;
      saveSettings();
      toast(`Added ${tag}`, 'info', 1400);
    });
    $('tts-voice-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-vact]');
      if (!btn) return;
      const row = btn.closest('.tts-voice-item');
      const vid = row?.dataset?.vid;
      if (!vid) return;
      const act = btn.dataset.vact;
      if (act === 'use') {
        settings.ttsDefaultVoice = vid;
        saveSettings();
        renderTtsSettingsUI();
        toast(`Default voice set to ${vid}`, 'ok', 1800);
      } else if (act === 'copy') {
        try { await navigator.clipboard.writeText(vid); toast(`Copied ${vid}`, 'ok', 1600); } catch { toast(vid, 'info', 2500); }
      } else if (act === 'preview') {
        toast(`Previewing ${vid}…`, 'info', 1800);
        try {
          const out = await synthesizeTtsCue({
            text: `Hi! I am ${vid}. Ready to narrate your video.`,
            voice: vid,
            style: settings.ttsDefaultStyle || '',
            speaker: vid,
            modelId: settings.ttsModel || 'gemini-3.8-flash-tts',
            languageCode: settings.ttsLanguageCode || '',
            audioEncoding: settings.ttsAudioEncoding || 'LINEAR16',
            temperature: settings.ttsTemperature ?? 1.0,
            sendTemperature: !!settings.ttsSendTemperature,
            ...getTtsKeyCycleHooks()
          });
          ttsMixer.playPreviewBlob(out.blob);
        } catch (err) {
          addLog('ERR', `Voice preview failed (${vid}): ${err.message}`);
          toast(`Preview error: ${err.message}`, 'err', 3200);
        }
      } else if (act === 'delete') {
        if (!confirm(`Delete custom voice "${vid}" from your project?`)) return;
        try {
          await deleteCustomTtsVoice({ voiceId: vid, ...getTtsKeyCycleHooks() });
          ttsVoicesLive = ttsVoicesLive.filter((v) => v.id !== vid);
          settings.ttsVoices = ttsVoicesLive;
          saveSettings();
          renderTtsSettingsUI();
          toast(`Deleted ${vid}`, 'ok', 1800);
        } catch (err) {
          toast(`Delete failed: ${err.message}`, 'err', 3200);
        }
      }
    });

    // Video Studio Controls & Mode 1 Cinema Generation
    function syncVideoQualityUI(mode) {
      videoQualityMode = mode === 'precision' ? 'precision' : 'fast';
      $('vid-quality-fast')?.classList.toggle('active', videoQualityMode === 'fast');
      $('vid-quality-precision')?.classList.toggle('active', videoQualityMode === 'precision');
    }
    $('vid-quality-fast')?.addEventListener('click', () => syncVideoQualityUI('fast'));
    $('vid-quality-precision')?.addEventListener('click', () => syncVideoQualityUI('precision'));
    $('vid-prompt-input')?.addEventListener('input', autoResizeVideoPrompt);

    $('btn-vid-play')?.addEventListener('click', () => {
      cinemaEngine.playing = !cinemaEngine.playing;
      $('btn-vid-play').textContent = cinemaEngine.playing ? 'Pause' : 'Play';
      if (cinemaEngine.playing) {
        if (ttsMixer.hasAudio) ttsMixer.playFrom(cinemaEngine.elapsed);
      } else {
        ttsMixer.stop();
        document.querySelectorAll('audio').forEach((el) => { try { el.pause(); } catch {} });
      }
    });
    $('btn-vid-reset-t')?.addEventListener('click', () => {
      cinemaEngine.resetTime();
      $('lbl-vid-time').textContent = '0.0s';
      if (ttsMixer.hasAudio && cinemaEngine.playing) ttsMixer.playFrom(0);
      else ttsMixer.stop();
    });
    $('btn-vid-clear')?.addEventListener('click', () => {
      cinemaEngine.clearScene();
      ttsMixer.clear();
      lastVideoTtsCues = [];
      window.__vynaraVault?.clearActiveVideoPointer?.();
      updateVideoTtsBarUI();
    });
    $('btn-vid-tts-mute')?.addEventListener('click', () => {
      ttsMixer.setMuted(!ttsMixer.muted);
      updateVideoTtsBarUI();
    });
    $('btn-vid-tts-clear')?.addEventListener('click', () => {
      ttsMixer.clear();
      lastVideoTtsCues = [];
      updateVideoTtsBarUI();
    });
    $('btn-vid-tts-wav')?.addEventListener('click', async () => {
      try {
        const wavBlob = await ttsMixer.renderMixedWavBlob();
        const arrBuf = await wavBlob.arrayBuffer();
        const fname = `vynara-tts-${Date.now()}.wav`;
        saveBytesSmart(fname, 'audio/wav', arrBuf);
      } catch (e) {
        addLog('ERR', `WAV export failed: ${e.message}`);
        toast(e.message, 'err', 3000);
      }
    });

    let recElapsedTimer = null;
    function clearRecTimerUI() {
      if (recElapsedTimer) { clearInterval(recElapsedTimer); recElapsedTimer = null; }
      $('btn-vid-record')?.classList.remove('recording');
      if ($('lbl-vid-rec')) $('lbl-vid-rec').textContent = 'REC';
    }

    $('btn-vid-record')?.addEventListener('click', () => {
      const recBtn = $('btn-vid-record');
      const recLbl = $('lbl-vid-rec');
      if (cinemaEngine.recording) {
        cinemaEngine.stopRecording();
        ttsMixer.stop();
        clearRecTimerUI();
        return;
      }
      const rawDur = $('sel-vid-duration')?.value;
      const dur = (rawDur === '' || rawDur == null) ? 0 : Math.max(0, Number(rawDur) || 0);
      const audioTracks = ttsMixer.hasAudio ? ttsMixer.getAudioStreamTracks() : [];
      const startRes = cinemaEngine.startRecording(
        dur,
        (out) => {
          ttsMixer.stop();
          clearRecTimerUI();
          const fname = `vynara-cinema-${Date.now()}.${out.ext}`;
          const handled = saveBytesSmart(fname, out.mimeType, out.arrayBuffer);
          if (!handled) toast(`Saved ${fname} (${fmtBytes(out.byteLength)})`, 'ok', 3500);
          setStatus('Video Saved', 'ok');
        },
        (errMsg) => {
          ttsMixer.stop();
          clearRecTimerUI();
          toast(errMsg, 'err', 4000);
          setStatus('Rec Error', 'err');
        },
        {
          audioTracks,
          onStart: () => {
            if (ttsMixer.hasAudio) ttsMixer.playFrom(0);
          }
        }
      );
      if (startRes.ok) {
        const recStartMs = Date.now();
        recBtn.classList.add('recording');
        recLbl.textContent = 'STOP 0s';
        if (recElapsedTimer) clearInterval(recElapsedTimer);
        recElapsedTimer = setInterval(() => {
          if (!cinemaEngine.recording) { clearRecTimerUI(); return; }
          const sec = Math.floor((Date.now() - recStartMs) / 1000);
          recLbl.textContent = `STOP ${sec}s`;
        }, 500);
        const durLabel = dur === 0 ? '∞' : (dur >= 60 ? `${Math.round(dur / 60)}m` : `${dur}s`);
        setStatus(`REC ${durLabel}${startRes.hasAudio ? '+TTS' : ''}`, 'busy');
      } else {
        toast(startRes.error, 'err', 3500);
      }
    });

    $('btn-vid-upload')?.addEventListener('click', () => $('vid-file-input')?.click());
    $('vid-file-input')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        toast('Extracting reference video keyframes…', 'info', 2000);
        refVideoData = await extractVideoKeyframes(file, 5, 512, addLog);
        const thumbs = $('vid-ref-thumbs');
        if (thumbs) thumbs.innerHTML = refVideoData.frames.slice(0, 4).map((f) => `<img src="${f.dataUrl}" alt="Frame ${f.timeSec}s" />`).join('');
        if ($('vid-ref-meta')) $('vid-ref-meta').textContent = `${refVideoData.frames.length}f · ${refVideoData.duration.toFixed(1)}s`;
        $('vid-ref-chip')?.classList.add('show');
        toast(`Loaded ${refVideoData.frames.length} reference frames`, 'ok', 2200);
      } catch (err) {
        addLog('ERR', `Reference video extraction failed: ${err.message}`);
        toast(err.message, 'err', 3800);
      }
    });
    $('btn-vid-remove-ref')?.addEventListener('click', () => {
      refVideoData = null;
      $('vid-ref-chip')?.classList.remove('show');
      if ($('vid-ref-thumbs')) $('vid-ref-thumbs').innerHTML = '';
    });

    async function startVideoGeneration() {
      if (isVideoBuilding) {
        videoAbortCtrl?.abort();
        return;
      }
      if (settings.keys.length === 0) {
        toast('Add a Gemini API key in Settings first.', 'warn');
        switchTab('settings');
        return;
      }
      const rawPrompt = $('vid-prompt-input')?.value?.trim() || '';
      if (!rawPrompt && !refVideoData) {
        toast('Describe a 3D video scene or attach a reference video.', 'warn');
        return;
      }
      isVideoBuilding = true;
      videoAbortCtrl = new AbortController();
      $('vid-send-icon').style.display = 'none';
      $('vid-stop-icon').style.display = 'block';
      setStatus(`Building Video (${videoQualityMode})…`, 'busy');
      cinemaEngine.clearScene();
      ttsMixer.stop();
      lastVideoTtsCues = [];
      window.__vynaraVault?.startNewVideoSession?.(rawPrompt);
      addLog('SYS', `=== Video Studio Build [${videoQualityMode.toUpperCase()}]${window.__vynaraVault?.getActiveVideoId?.() ? ` · ${window.__vynaraVault.getActiveVideoId()}` : ''} ===`);

      try {
        const parts = [{
          text: rawPrompt
            ? `Build an animated real-time 3D video scene in Three.js r170: ${rawPrompt}${refVideoData ? `\nStudy the ${refVideoData.frames.length} attached reference video keyframes carefully (motion, lighting, camera angle, atmosphere, and color grading).` : ''}`
            : `Study these ${refVideoData.frames.length} sequential keyframes from a reference video (${refVideoData.duration.toFixed(1)}s) and recreate the scene, lighting, camera motion, and atmosphere as an animated Three.js r170 3D video.`
        }];
        if (refVideoData) {
          for (const f of refVideoData.frames) {
            parts.push({ inlineData: { mimeType: f.mimeType, data: f.data } });
          }
        }

        const sysPrompt = videoQualityMode === 'precision' ? VIDEO_PRECISION_SYSTEM_INSTRUCTION : VIDEO_FAST_SYSTEM_INSTRUCTION;
        let buf = '';
        let cursor = 0;
        const q = [];
        let ended = false;

        const execPromise = (async () => {
          while (!ended || q.length > 0) {
            if (videoAbortCtrl.signal.aborted) break;
            if (q.length === 0) { await new Promise((r) => setTimeout(r, 40)); continue; }
            const next = q.shift();
            await window.__vynaraMcpBridge.runVideoStep(next.title, next.code);
          }
        })();

        try {
          await callGeminiStreamResilient(
            [{ role: 'user', parts }],
            videoAbortCtrl.signal,
            1,
            (delta) => {
              buf += delta;
              rawStreamText += delta;
              syncStreamUI();
              const parsed = parseCompleteStepsFromBuffer(buf, cursor);
              if (parsed.steps.length > 0) {
                cursor = parsed.newCursor;
                for (const s of parsed.steps) q.push(s);
              }
            },
            sysPrompt
          );
        } finally {
          ended = true;
        }
        await execPromise;

        const norm = buf.replace(/\r\n/g, '\n');
        const tail = parseTrailingFallbackStep(norm, cursor);
        if (tail) await window.__vynaraMcpBridge.runVideoStep(tail.title, tail.code);

        const ttsCues = parseTtsBlockFromOutput(norm);
        if (ttsCues && ttsCues.length > 0) {
          const ttsRes = await synthesizeAndLoadVideoTts(ttsCues);
          if (ttsRes.ok) {
            toast(`Video + ${ttsRes.tracks} TTS voice track(s) ready!`, 'ok', 3400);
          } else {
            toast(`Video ready (TTS note: ${ttsRes.error})`, 'warn', 3800);
          }
        } else {
          toast(`Video scene ready! Tap REC to export.`, 'ok', 3200);
        }

        cinemaEngine.playing = true;
        $('btn-vid-play').textContent = 'Pause';
        window.__vynaraVault?.persistVideoNow?.({ captureThumb: true });
        const st = cinemaEngine.computeStats();
        const vidId = window.__vynaraVault?.getActiveVideoId?.() || '';
        addLog('PROC', `Video Studio ready${vidId ? ` [${vidId}]` : ''}: ${st.steps} layer(s), ${st.meshes} meshes, ${st.tris} tris${ttsMixer.hasAudio ? `, ${ttsMixer.tracks.length} TTS track(s)` : ''}.`);
        setStatus('Video Ready', 'ok');
      } catch (err) {
        if (err.name === 'AbortError') {
          addLog('WARN', 'Video build cancelled.');
          setStatus('Cancelled', 'warn');
        } else {
          addLog('ERR', `Video build failed: ${err.message}`, err.stack || '');
          toast(`Video error: ${err.message}`, 'err', 4200);
          setStatus('Video Error', 'err');
        }
      } finally {
        isVideoBuilding = false;
        videoAbortCtrl = null;
        $('vid-send-icon').style.display = 'block';
        $('vid-stop-icon').style.display = 'none';
      }
    }

    $('btn-vid-send')?.addEventListener('click', startVideoGeneration);

    // Init
    window.addEventListener('resize', () => { autoResizePrompt(); autoResizeVideoPrompt(); });
    applyGpuMode(!!settings.lowEndGpu);
    refreshNativeBridgeConfig();
    try {
      if (window.VynaraNative?.getBridgePublicConfig) {
        const pubCfg = JSON.parse(window.VynaraNative.getBridgePublicConfig() || '{}');
        refreshRigServerUI(pubCfg);
        refreshHunyuanUI(pubCfg);
      }
    } catch {}
    if (window.VynaraNative?.setBuildQualityMode) {
      try { window.VynaraNative.setBuildQualityMode(settings.buildQualityMode === 'precision' ? 'precision' : 'fast'); } catch {}
    }
    if (window.VynaraNative?.setAutoRigEnabled) {
      try { window.VynaraNative.setAutoRigEnabled(!!settings.autoRigEnabled); } catch {}
    }
    syncAutoRigUI();
    renderSettingsControls();
    renderTtsSettingsUI();
    updateVideoTtsBarUI();
    updateEmptyState();
    updateSceneMetrics();
    telemetry.model = getActiveModelId();
    updateTelemetryUI();
    autoResizePrompt();
    autoResizeVideoPrompt();
    requestAnimationFrame(() => { autoResizePrompt(); autoResizeVideoPrompt(); });
    setTimeout(() => { autoResizePrompt(); autoResizeVideoPrompt(); }, 120);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => { autoResizePrompt(); autoResizeVideoPrompt(); }).catch(() => {});
    }

    // Preserve unwrapped raw bridge methods so Vault restore never triggers recursive saves
    const rawBridge = {
      clearScene: window.__vynaraMcpBridge.clearScene,
      runStep: window.__vynaraMcpBridge.runStep,
      finishBuild: window.__vynaraMcpBridge.finishBuild,
      clearVideoScene: window.__vynaraMcpBridge.clearVideoScene,
      runVideoStep: window.__vynaraMcpBridge.runVideoStep,
      finishVideoBuild: window.__vynaraMcpBridge.finishVideoBuild
    };
    let lastVideoTtsCues = [];
    let vault = null;

    // Separate opt-in Asset-First & Hybrid Video Studio (strictly additive)
    const assetPipeline = createAssetPipeline({
      THREE,
      GLTFLoader,
      AsyncFunction,
      renderer,
      scene,
      camera,
      viewportEl,
      buildRoot,
      getSettings: () => settings,
      getVideoQualityMode: () => videoQualityMode,
      getExecutedSteps: () => executedSteps,
      getProcState: () => procState,
      setCodeEditorValue: (v) => { if (codeEditorEl) codeEditorEl.value = v; },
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
      getSingleObjectInstruction: (quality) => quality === 'precision' ? PRECISION_SYSTEM_INSTRUCTION : SYSTEM_INSTRUCTION,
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
      getIsBusy: () => isBuilding || isVideoBuilding,
      runVideoStep: (title, code) => window.__vynaraMcpBridge.runVideoStep(title, code),
      finishVideoBuild: () => window.__vynaraMcpBridge.finishVideoBuild(),
      onVaultTabOpen: () => vault?.render?.(),
      runBaseVideoFromPrompt: async (promptText) => {
        switchTab('video');
        const inp = $('vid-prompt-input');
        if (inp) { inp.value = promptText; autoResizeVideoPrompt(); }
        await startVideoGeneration();
      },
      onHunyuanQuickCommand: (promptText) => {
        switchTab('settings');
        const card = $('card-hunyuan-kaggle');
        if (card) {
          card.classList.remove('collapsed');
          card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        if (promptText && $('inp-hunyuan-prompt')) $('inp-hunyuan-prompt').value = promptText;
        toast('Hunyuan3D 2.1 (Kaggle): attach an image & tap Generate .GLB Asset!', 'ok', 3600);
      }
    });
    initSlashCommandMenu(['prompt-input', 'vid-prompt-input']);
    window.__vynaraAssetPipeline = assetPipeline;
    Object.assign(window.__vynaraMcpBridge, assetPipeline.mcpMethods);

    // Persistent Local Vault with Lookup IDs (VID-XXXXXX / AST-XXXXXX / BLD-XXXXXX)
    vault = createVaultManager({
      renderer,
      scene,
      camera,
      viewportEl,
      cinemaEngine,
      getDiagLogs: () => diagLogs,
      getExecutedSteps: () => executedSteps,
      getVideoQualityMode: () => videoQualityMode,
      getTtsCuesSnapshot: () => lastVideoTtsCues,
      getAssetPipeline: () => assetPipeline,
      runVideoStepRaw: rawBridge.runVideoStep,
      finishVideoBuildRaw: () => {
        const out = rawBridge.finishVideoBuild();
        if ($('btn-vid-play')) $('btn-vid-play').textContent = 'Pause';
        return out;
      },
      loadBuilderStepsRaw: async (steps) => {
        clearSceneRoot();
        executedSteps.length = 0;
        for (let i = 0; i < steps.length; i++) {
          const s = steps[i];
          const stepObj = {
            id: `vlt_${Date.now()}_${i}`,
            title: s.title || `Step ${i + 1}`,
            code: sanitizeStepCode(String(s.code || '')),
            status: 'running',
            error: '',
            meshesAdded: 0,
            ms: 0
          };
          executedSteps.push(stepObj);
          await executeProceduralStep(stepObj, 0, false, true);
        }
        snapAllAnimations();
        if (buildRoot.children.length > 0) frameObject(buildRoot, true);
        if (codeEditorEl) codeEditorEl.value = executedSteps.map((s) => `// @step: ${s.title}\n${s.code}\n// @end`).join('\n\n');
        updateSceneMetrics();
        updateEmptyState();
        resetOrbitPointers();
        return true;
      },
      switchTab,
      toast,
      addLog,
      getIsVideoActive: () => isVideoStudioActive
    });
    window.__vynaraVault = vault;

    // Non-intrusive auto-save wrappers around existing MCP bridge actions
    window.__vynaraMcpBridge.clearScene = () => {
      const res = rawBridge.clearScene();
      vault.clearActiveBuilderPointer();
      return res;
    };
    window.__vynaraMcpBridge.runStep = async (title, code) => {
      const res = await rawBridge.runStep(title, code);
      if (res?.ok) vault.schedulePersistBuilder({ captureThumb: false });
      return res;
    };
    window.__vynaraMcpBridge.finishBuild = () => {
      const res = rawBridge.finishBuild();
      vault.persistBuilderNow({ captureThumb: true }).catch(() => {});
      return { ...res, lookupId: vault.getActiveBuilderId() || '' };
    };
    window.__vynaraMcpBridge.clearVideoScene = () => {
      const res = rawBridge.clearVideoScene();
      ttsMixer.stop();
      lastVideoTtsCues = [];
      vault.startNewVideoSession('');
      return { ...res, lookupId: vault.getActiveVideoId() || '' };
    };
    window.__vynaraMcpBridge.runVideoStep = async (title, code) => {
      const res = await rawBridge.runVideoStep(title, code);
      if (res?.ok) vault.schedulePersistVideo({ captureThumb: false });
      return { ...res, lookupId: vault.getActiveVideoId() || '' };
    };
    window.__vynaraMcpBridge.finishVideoBuild = () => {
      const res = rawBridge.finishVideoBuild();
      if ($('btn-vid-play')) $('btn-vid-play').textContent = 'Pause';
      vault.persistVideoNow({ captureThumb: true }).catch(() => {});
      return { ...res, lookupId: vault.getActiveVideoId() || '' };
    };
    Object.assign(window.__vynaraMcpBridge, vault.mcpMethods);

