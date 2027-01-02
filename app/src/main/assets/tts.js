/**
 * Vynara Pro — Gemini Dedicated TTS Engine & Multi-Character Timeline Mixer
 * Adapted from user's Gemini Dedicated TTS REST specification (no Studio UI):
 *   - Segregated TTS models (/v1beta/models filtered for 'tts' / 'generateSpeech')
 *   - Live voice catalog (/v1beta/voices paginated + 41 built-in studio fallback voices)
 *   - Cycles through all configured settings.keys on every request with failover
 *   - Supports 1, 2, 3+ simultaneous/overlapping characters with emotion/style & expression tags
 *   - Real Web Audio mixer + MediaStreamDestination for muxing audio into MediaRecorder video export
 *   - Real OfflineAudioContext mixdown for downloading the combined multi-track WAV
 */

export const TTS_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

export const TTS_EXPRESSION_TAGS = [
  '<gasp>',
  '<laugh>',
  '<chuckle>',
  '<sigh>',
  '<cough>',
  '<breath>',
  '<throat-clearing>',
  '<yawn>',
  '<sniff>',
  '<short pause>',
  '<long pause>'
];

export const TTS_DEFAULT_MODELS = [
  { id: 'gemini-3.8-flash-tts', displayName: 'Gemini 3.8 Flash TTS' },
  { id: 'gemini-3.8-flash-lite-tts', displayName: 'Gemini 3.8 Flash-Lite TTS' },
  { id: 'gemini-3.1-flash-tts-preview', displayName: 'Gemini 3.1 Flash TTS Preview' },
  { id: 'gemini-2.5-flash-preview-tts', displayName: 'Gemini 2.5 Flash Preview TTS' },
  { id: 'gemini-2.5-pro-preview-tts', displayName: 'Gemini 2.5 Pro Preview TTS' }
];

export const TTS_FALLBACK_VOICES = [
  { id: 'Kore', name: 'Kore', type: 'PREBUILT', desc: 'Firm & clear · Medium pitch' },
  { id: 'Puck', name: 'Puck', type: 'PREBUILT', desc: 'Upbeat & lively · Medium-high pitch' },
  { id: 'Charon', name: 'Charon', type: 'PREBUILT', desc: 'Informative & deep · Low pitch' },
  { id: 'Aoede', name: 'Aoede', type: 'PREBUILT', desc: 'Breezy & warm · Medium pitch' },
  { id: 'Fenrir', name: 'Fenrir', type: 'PREBUILT', desc: 'Excitable & bold · Low-medium pitch' },
  { id: 'Leda', name: 'Leda', type: 'PREBUILT', desc: 'Youthful & bright · Medium-high pitch' },
  { id: 'Orus', name: 'Orus', type: 'PREBUILT', desc: 'Firm & steady · Low pitch' },
  { id: 'Zephyr', name: 'Zephyr', type: 'PREBUILT', desc: 'Bright & friendly · Medium pitch' },
  { id: 'Fola', name: 'Fola', type: 'PREBUILT', desc: 'Expressive & natural · Medium pitch' },
  { id: 'Sola', name: 'Sola', type: 'PREBUILT', desc: 'Gentle & relaxed · Very high pitch' },
  { id: 'Lumi', name: 'Lumi', type: 'PREBUILT', desc: 'Warm & approachable · Low pitch' },
  { id: 'Koda', name: 'Koda', type: 'PREBUILT', desc: 'Direct & helpful · Medium-low pitch' },
  { id: 'Nika', name: 'Nika', type: 'PREBUILT', desc: 'Warm & approachable · Medium pitch' },
  { id: 'Tavi', name: 'Tavi', type: 'PREBUILT', desc: 'Quiet & intimate · Medium-high pitch' },
  { id: 'Kira', name: 'Kira', type: 'PREBUILT', desc: 'Cool & confident · Medium pitch' },
  { id: 'Ludo', name: 'Ludo', type: 'PREBUILT', desc: 'Confident & clear · Low pitch' },
  { id: 'Mako', name: 'Mako', type: 'PREBUILT', desc: 'Energetic & colorful · Low pitch' },
  { id: 'Brio', name: 'Brio', type: 'PREBUILT', desc: 'Quiet & intimate · Medium-low pitch' },
  { id: 'Bodi', name: 'Bodi', type: 'PREBUILT', desc: 'Quiet & intimate · Low pitch' },
  { id: 'Callirrhoe', name: 'Callirrhoe', type: 'PREBUILT', desc: 'Easy-going · Medium pitch' },
  { id: 'Autonoe', name: 'Autonoe', type: 'PREBUILT', desc: 'Bright · Medium pitch' },
  { id: 'Enceladus', name: 'Enceladus', type: 'PREBUILT', desc: 'Breathy · Low pitch' },
  { id: 'Iapetus', name: 'Iapetus', type: 'PREBUILT', desc: 'Clear · Low-medium pitch' },
  { id: 'Umbriel', name: 'Umbriel', type: 'PREBUILT', desc: 'Easy-going · Low pitch' },
  { id: 'Algieba', name: 'Algieba', type: 'PREBUILT', desc: 'Smooth · Low pitch' },
  { id: 'Despina', name: 'Despina', type: 'PREBUILT', desc: 'Smooth · Medium pitch' },
  { id: 'Erinome', name: 'Erinome', type: 'PREBUILT', desc: 'Clear · Medium pitch' },
  { id: 'Algenib', name: 'Algenib', type: 'PREBUILT', desc: 'Gravelly · Low pitch' },
  { id: 'Rasalgethi', name: 'Rasalgethi', type: 'PREBUILT', desc: 'Informative · Medium pitch' },
  { id: 'Laomedeia', name: 'Laomedeia', type: 'PREBUILT', desc: 'Upbeat · Medium-high pitch' },
  { id: 'Achernar', name: 'Achernar', type: 'PREBUILT', desc: 'Soft · High pitch' },
  { id: 'Alnilam', name: 'Alnilam', type: 'PREBUILT', desc: 'Firm · Low-medium pitch' },
  { id: 'Schedar', name: 'Schedar', type: 'PREBUILT', desc: 'Even · Low-medium pitch' },
  { id: 'Gacrux', name: 'Gacrux', type: 'PREBUILT', desc: 'Mature · Medium pitch' },
  { id: 'Pulcherrima', name: 'Pulcherrima', type: 'PREBUILT', desc: 'Forward · Medium-high pitch' },
  { id: 'Achird', name: 'Achird', type: 'PREBUILT', desc: 'Friendly · Medium pitch' },
  { id: 'Zubenelgenubi', name: 'Zubenelgenubi', type: 'PREBUILT', desc: 'Casual · Low-medium pitch' },
  { id: 'Vindemiatrix', name: 'Vindemiatrix', type: 'PREBUILT', desc: 'Gentle · Medium pitch' },
  { id: 'Sadachbia', name: 'Sadachbia', type: 'PREBUILT', desc: 'Lively · Low pitch' },
  { id: 'Sadaltager', name: 'Sadaltager', type: 'PREBUILT', desc: 'Knowledgeable · Medium pitch' },
  { id: 'Sulafat', name: 'Sulafat', type: 'PREBUILT', desc: 'Warm · Medium pitch' }
];

export function isLegacyTtsModel(modelId) {
  return /gemini-2\.5|gemini-3\.1/i.test(modelId || '');
}

export function buildTtsVoiceConfig(voiceId, modelId) {
  const safeId = String(voiceId || 'Kore').trim() || 'Kore';
  const isCustom = safeId.startsWith('voice_') || safeId.startsWith('voicekey_');
  if (!isLegacyTtsModel(modelId) || isCustom) {
    return { voice: safeId };
  }
  return { prebuiltVoiceConfig: { voiceName: safeId } };
}

function decodeMulawSample(u) {
  u = (~u) & 0xff;
  const sign = u & 0x80;
  const exp = (u >> 4) & 0x07;
  const mant = u & 0x0f;
  let sample = ((mant << 3) + 0x84) << exp;
  sample -= 0x84;
  return sign ? -sample : sample;
}

function decodeAlawSample(a) {
  a ^= 0x55;
  const sign = a & 0x80;
  const exp = (a >> 4) & 0x07;
  const mant = a & 0x0f;
  const sample = exp === 0
    ? (mant << 4) + 8
    : ((mant << 4) + 0x108) << (exp - 1);
  return sign ? sample : -sample;
}

export function wrapPcmBytesAsWav(pcmBytes, sampleRate = 24000, numChannels = 1) {
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const wavBuffer = new ArrayBuffer(44 + pcmBytes.length);
  const view = new DataView(wavBuffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcmBytes.length, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, pcmBytes.length, true);
  new Uint8Array(wavBuffer, 44).set(pcmBytes);
  return new Blob([wavBuffer], { type: 'audio/wav' });
}

export function base64ToPlayableWavBlob(base64, mimeType = 'audio/wav') {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  const hasRiff = bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  if (hasRiff || /wav/i.test(mimeType)) {
    return new Blob([bytes], { type: 'audio/wav' });
  }

  const rateMatch = String(mimeType || '').match(/rate=(\d+)/i);
  if (/mulaw/i.test(mimeType)) {
    const pcm16 = new Int16Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) pcm16[i] = decodeMulawSample(bytes[i]);
    return wrapPcmBytesAsWav(new Uint8Array(pcm16.buffer), rateMatch ? parseInt(rateMatch[1], 10) : 8000);
  }
  if (/alaw/i.test(mimeType)) {
    const pcm16 = new Int16Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) pcm16[i] = decodeAlawSample(bytes[i]);
    return wrapPcmBytesAsWav(new Uint8Array(pcm16.buffer), rateMatch ? parseInt(rateMatch[1], 10) : 8000);
  }
  return wrapPcmBytesAsWav(bytes, rateMatch ? parseInt(rateMatch[1], 10) : 24000);
}

function audioBufferToWavBlob(buffer) {
  const numChannels = Math.min(2, Math.max(1, buffer.numberOfChannels || 1));
  const sampleRate = buffer.sampleRate || 24000;
  const len = buffer.length;
  const interleaved = new Int16Array(len * numChannels);
  const channels = [];
  for (let c = 0; c < numChannels; c++) channels.push(buffer.getChannelData(c));
  let offset = 0;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < numChannels; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i] || 0));
      interleaved[offset++] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
  }
  return wrapPcmBytesAsWav(new Uint8Array(interleaved.buffer), sampleRate, numChannels);
}

/**
 * Helper to cycle across all configured API keys (auto-cycle rotation).
 */
async function runWithKeyCycle({ getKeys, getNextKeyIndex, onKeyOutcome, addLog, label, fn }) {
  const keys = getKeys();
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new Error('No Gemini API keys configured. Add at least one key in Settings.');
  }
  const startIdx = Math.max(0, Number(getNextKeyIndex()) || 0) % keys.length;
  let lastErr = null;
  for (let attempt = 0; attempt < keys.length; attempt++) {
    const keyIdx = (startIdx + attempt) % keys.length;
    const keyObj = keys[keyIdx];
    const keyStr = String(keyObj?.key || '').trim();
    if (!keyStr) continue;
    try {
      const result = await fn(keyStr, keyIdx);
      onKeyOutcome?.(keyIdx, 'ok', '');
      return result;
    } catch (err) {
      lastErr = err;
      const status = err?.httpStatus || 0;
      const isQuota = status === 429 || /quota|rate|exhaust/i.test(err?.message || '');
      onKeyOutcome?.(keyIdx, isQuota ? 'limited' : 'bad', err?.message || 'error');
      addLog?.('WARN', `TTS [${label}] Key #${keyIdx + 1}/${keys.length} failed (${status || 'net'}): ${err.message}`);
      if (attempt < keys.length - 1) {
        addLog?.('NET', `TTS [${label}] rotating to next API key…`);
      }
    }
  }
  throw lastErr || new Error(`TTS [${label}] failed on all API keys.`);
}

export async function fetchLiveTtsModels({ baseUrl = TTS_DEFAULT_BASE_URL, getKeys, getNextKeyIndex, onKeyOutcome, addLog }) {
  const base = (baseUrl || TTS_DEFAULT_BASE_URL).replace(/\/+$/, '');
  return runWithKeyCycle({
    getKeys, getNextKeyIndex, onKeyOutcome, addLog, label: 'models',
    fn: async (apiKey, keyIdx) => {
      const t0 = performance.now();
      let all = [];
      let pageToken = '';
      do {
        const url = new URL(`${base}/models`);
        url.searchParams.set('pageSize', '200');
        if (pageToken) url.searchParams.set('pageToken', pageToken);
        const res = await fetch(url.toString(), { headers: { 'x-goog-api-key': apiKey } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const e = new Error(data.error?.message || `HTTP ${res.status}`);
          e.httpStatus = res.status;
          throw e;
        }
        all = all.concat(data.models || []);
        pageToken = data.nextPageToken || '';
      } while (pageToken);

      const tts = all
        .filter((m) => (m.name || '').toLowerCase().includes('tts') || (m.supportedGenerationMethods || []).includes('generateSpeech'))
        .map((m) => ({
          id: String(m.name || '').replace(/^models\//, ''),
          displayName: m.displayName || String(m.name || '').replace(/^models\//, '')
        }))
        .filter((m) => m.id);

      const finalModels = tts.length > 0 ? tts : TTS_DEFAULT_MODELS.slice();
      addLog?.('NET', `TTS Models synced: ${finalModels.length} model(s) via Key #${keyIdx + 1} (${Math.round(performance.now() - t0)}ms)`);
      return finalModels;
    }
  });
}

export async function fetchLiveTtsVoices({ baseUrl = TTS_DEFAULT_BASE_URL, getKeys, getNextKeyIndex, onKeyOutcome, addLog }) {
  const base = (baseUrl || TTS_DEFAULT_BASE_URL).replace(/\/+$/, '');
  return runWithKeyCycle({
    getKeys, getNextKeyIndex, onKeyOutcome, addLog, label: 'voices',
    fn: async (apiKey, keyIdx) => {
      const t0 = performance.now();
      let fetched = [];
      let pageToken = '';
      do {
        const url = new URL(`${base}/voices`);
        url.searchParams.set('pageSize', '100');
        if (pageToken) url.searchParams.set('pageToken', pageToken);
        const res = await fetch(url.toString(), { headers: { 'x-goog-api-key': apiKey } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const e = new Error(data.error?.message || `HTTP ${res.status}`);
          e.httpStatus = res.status;
          throw e;
        }
        const batch = (data.voices || []).map((v) => {
          const rawId = String(v.id || v.name || '').replace(/^voices\//, '');
          const vType = String(v.type || '').toLowerCase();
          const isCustom = rawId.startsWith('voice_') || rawId.startsWith('voicekey_') || vType.includes('prompted') || vType.includes('replicated');
          const metaParts = [v.description, v.style, v.pitch, v.gender, v.accent, v.region || v.language_code || v.languageCode].filter(Boolean);
          return {
            id: rawId,
            name: v.display_name || v.displayName || rawId,
            type: isCustom ? 'CUSTOM' : 'PREBUILT',
            desc: metaParts.length ? metaParts.join(' · ') : (isCustom ? 'Custom API Voice' : 'Prebuilt Studio Voice')
          };
        }).filter((v) => v.id);
        fetched = fetched.concat(batch);
        pageToken = data.nextPageToken || '';
      } while (pageToken);

      const map = new Map();
      fetched.forEach((v) => map.set(v.id, v));
      TTS_FALLBACK_VOICES.forEach((v) => { if (!map.has(v.id)) map.set(v.id, v); });
      const merged = Array.from(map.values()).sort((a, b) => {
        if (a.type !== b.type) return a.type === 'CUSTOM' ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      addLog?.('NET', `TTS Voices synced: ${fetched.length} live (${merged.length} total) via Key #${keyIdx + 1} (${Math.round(performance.now() - t0)}ms)`);
      return { voices: merged, liveCount: fetched.length };
    }
  });
}

export async function deleteCustomTtsVoice({ voiceId, baseUrl = TTS_DEFAULT_BASE_URL, getKeys, getNextKeyIndex, onKeyOutcome, addLog }) {
  const base = (baseUrl || TTS_DEFAULT_BASE_URL).replace(/\/+$/, '');
  return runWithKeyCycle({
    getKeys, getNextKeyIndex, onKeyOutcome, addLog, label: `delete:${voiceId}`,
    fn: async (apiKey, keyIdx) => {
      const res = await fetch(`${base}/voices/${encodeURIComponent(voiceId)}`, {
        method: 'DELETE',
        headers: { 'x-goog-api-key': apiKey }
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const e = new Error(data.error?.message || `HTTP ${res.status}`);
        e.httpStatus = res.status;
        throw e;
      }
      addLog?.('SYS', `Deleted custom voice ${voiceId} via Key #${keyIdx + 1}`);
      return true;
    }
  });
}

export async function synthesizeTtsCue({
  text,
  voice,
  style = '',
  speaker = 'Speaker 1',
  modelId = 'gemini-3.8-flash-tts',
  languageCode = '',
  audioEncoding = 'LINEAR16',
  temperature = 1.0,
  sendTemperature = false,
  baseUrl = TTS_DEFAULT_BASE_URL,
  getKeys,
  getNextKeyIndex,
  onKeyOutcome,
  addLog
}) {
  const cleanText = String(text || '').trim();
  if (!cleanText) throw new Error(`TTS cue for "${speaker}" has empty text.`);
  const base = (baseUrl || TTS_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const chosenModel = (modelId || 'gemini-3.8-flash-tts').replace(/^models\//, '');
  const chosenVoice = (voice || 'Kore').trim() || 'Kore';

  const part = { text: cleanText };
  if (style && style.trim()) part.speechMetadata = { style: style.trim() };

  const speechConfig = { voiceConfig: buildTtsVoiceConfig(chosenVoice, chosenModel) };
  if (languageCode) speechConfig.languageCode = languageCode;

  const generationConfig = {
    responseModalities: ['AUDIO'],
    speechConfig
  };
  if (sendTemperature) generationConfig.temperature = Number(temperature) || 1.0;
  if (audioEncoding === 'MULAW') generationConfig.responseMimeType = 'audio/mulaw';
  else if (audioEncoding === 'ALAW') generationConfig.responseMimeType = 'audio/alaw';

  const payload = { contents: [{ role: 'user', parts: [part] }], generationConfig };

  return runWithKeyCycle({
    getKeys, getNextKeyIndex, onKeyOutcome, addLog, label: `${speaker}/${chosenVoice}`,
    fn: async (apiKey, keyIdx) => {
      const t0 = performance.now();
      const res = await fetch(`${base}/models/${encodeURIComponent(chosenModel)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const e = new Error(data.error?.message || `HTTP ${res.status}`);
        e.httpStatus = res.status;
        throw e;
      }
      const audioPart = (data.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData?.data);
      if (!audioPart) {
        throw new Error(`No audio returned by "${chosenModel}" for "${speaker}".`);
      }
      const mimeType = audioPart.inlineData.mimeType || 'audio/wav';
      const blob = base64ToPlayableWavBlob(audioPart.inlineData.data, mimeType);
      const ms = Math.round(performance.now() - t0);
      addLog?.('PROC', `TTS OK: ${speaker} (${chosenVoice}) · ${cleanText.length}ch · ${(blob.size / 1024).toFixed(1)} KB in ${ms}ms [Key #${keyIdx + 1}, ${chosenModel}]`);
      return { blob, mimeType, voice: chosenVoice, speaker, style, text: cleanText, ms };
    }
  });
}

/**
 * Multi-character Web Audio Timeline Mixer
 * Plays 1, 2, 3+ voices simultaneously/overlapping at exact startSec timestamps,
 * routes mixed audio to BOTH speakers AND MediaStreamDestination for MediaRecorder muxing,
 * and exports a single mixed WAV blob via OfflineAudioContext.
 */
export function createTtsMixer(addLog = () => {}) {
  let audioCtx = null;
  let masterGain = null;
  let mediaStreamDest = null;
  let tracks = []; // { id, speaker, voice, style, text, startSec, volume, buffer, blob }
  let activeSources = [];
  let muted = false;
  let previewAudio = null;
  let previewUrl = null;
  let isPlaying = false;
  let playbackToken = 0;

  function ensureContext() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('Web Audio API is not supported in this WebView.');
      audioCtx = new AC();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = muted ? 0 : 1;
      masterGain.connect(audioCtx.destination);
      try {
        mediaStreamDest = audioCtx.createMediaStreamDestination();
        masterGain.connect(mediaStreamDest);
      } catch (e) {
        addLog('WARN', `TTS MediaStreamDestination unavailable: ${e.message}`);
      }
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function stop() {
    playbackToken++;
    for (const s of activeSources) {
      try { s.stop(); } catch {}
      try { s.disconnect(); } catch {}
    }
    activeSources = [];
    if (previewAudio) {
      try { previewAudio.pause(); previewAudio.currentTime = 0; } catch {}
    }
    if (audioCtx && audioCtx.state === 'running') {
      try { audioCtx.suspend().catch(() => {}); } catch {}
    }
    isPlaying = false;
  }

  function clear() {
    stop();
    tracks = [];
    addLog('SYS', 'TTS timeline tracks cleared.');
  }

  function setMuted(m) {
    muted = !!m;
    if (masterGain) masterGain.gain.value = muted ? 0 : 1;
  }

  async function loadTracksFromCues(cueResults) {
    stop();
    const ctx = ensureContext();
    const loaded = [];
    let autoCursorSec = 0;

    for (const item of cueResults) {
      try {
        const arrBuf = await item.blob.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arrBuf.slice(0));
        const hasExplicitStart = typeof item.startSec === 'number' && isFinite(item.startSec) && item.startSec >= 0;
        const startSec = hasExplicitStart ? item.startSec : autoCursorSec;
        const overlap = !!item.overlap;
        loaded.push({
          id: `tts_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          speaker: item.speaker || 'Speaker',
          voice: item.voice || 'Kore',
          style: item.style || '',
          text: item.text || '',
          startSec,
          volume: typeof item.volume === 'number' ? Math.max(0.05, Math.min(1.5, item.volume)) : 1.0,
          buffer: decoded,
          duration: decoded.duration
        });
        if (!overlap) {
          autoCursorSec = Math.max(autoCursorSec, startSec + decoded.duration + 0.12);
        }
      } catch (e) {
        addLog('ERR', `TTS decode failed for ${item.speaker} (${item.voice}): ${e.message}`);
      }
    }

    tracks = loaded;
    const totalDur = getTotalDuration();
    addLog('PROC', `TTS Mixer ready: ${tracks.length} voice track(s), total ${totalDur.toFixed(1)}s (${[...new Set(tracks.map((t) => t.voice))].join(', ')})`);
    return tracks;
  }

  function getTotalDuration() {
    let maxEnd = 0;
    for (const t of tracks) {
      const end = t.startSec + (t.duration || 0);
      if (end > maxEnd) maxEnd = end;
    }
    return maxEnd;
  }

  function playFrom(offsetSec = 0) {
    if (tracks.length === 0) return false;
    stop();
    const myToken = ++playbackToken;
    const ctx = ensureContext();
    const safeOffset = Math.max(0, Number(offsetSec) || 0);

    const scheduleAll = () => {
      if (myToken !== playbackToken) return;
      const now = ctx.currentTime + 0.03;
      let scheduled = 0;
      for (const t of tracks) {
        const clipEnd = t.startSec + (t.buffer?.duration || 0);
        if (clipEnd <= safeOffset) continue;
        const src = ctx.createBufferSource();
        src.buffer = t.buffer;
        const g = ctx.createGain();
        g.gain.value = t.volume;
        src.connect(g);
        g.connect(masterGain);

        if (t.startSec >= safeOffset) {
          src.start(now + (t.startSec - safeOffset));
        } else {
          src.start(now, safeOffset - t.startSec);
        }
        activeSources.push(src);
        scheduled++;
      }
      isPlaying = scheduled > 0;
    };

    if (ctx.state === 'suspended') {
      ctx.resume().then(scheduleAll).catch(() => {});
      isPlaying = true;
      return true;
    }
    scheduleAll();
    return isPlaying;
  }

  function getAudioStreamTracks() {
    if (tracks.length === 0) return [];
    ensureContext();
    return mediaStreamDest?.stream ? mediaStreamDest.stream.getAudioTracks() : [];
  }

  async function renderMixedWavBlob() {
    if (tracks.length === 0) throw new Error('No TTS audio tracks loaded.');
    const sampleRate = 24000;
    const totalDur = Math.max(0.5, getTotalDuration() + 0.15);
    const frameCount = Math.ceil(totalDur * sampleRate);
    const OfflineAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OfflineAC) throw new Error('OfflineAudioContext not available.');
    const offCtx = new OfflineAC(1, frameCount, sampleRate);

    for (const t of tracks) {
      const src = offCtx.createBufferSource();
      src.buffer = t.buffer;
      const g = offCtx.createGain();
      g.gain.value = t.volume;
      src.connect(g);
      g.connect(offCtx.destination);
      src.start(Math.max(0, t.startSec));
    }
    const rendered = await offCtx.startRendering();
    return audioBufferToWavBlob(rendered);
  }

  function playPreviewBlob(blob) {
    if (previewAudio) {
      previewAudio.pause();
      previewAudio = null;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(blob);
    previewAudio = new Audio(previewUrl);
    previewAudio.play().catch(() => {});
  }

  return {
    get tracks() { return tracks; },
    get hasAudio() { return tracks.length > 0; },
    get muted() { return muted; },
    get playing() { return isPlaying; },
    getTotalDuration,
    ensureContext,
    setMuted,
    clear,
    stop,
    loadTracksFromCues,
    playFrom,
    getAudioStreamTracks,
    renderMixedWavBlob,
    playPreviewBlob
  };
}
