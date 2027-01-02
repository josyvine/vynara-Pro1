import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { autoSkinMesh, createClip, autoRigObject } from './rigging.js';

/**
 * Vynara Pro — Video Studio (Cinema Runtime)
 * Supports custom GLSL ShaderMaterial, Reflector planar reflections, UnrealBloomPass bloom,
 * volumetric fog, particles/rain, animated camera paths, real-time onFrame(dt, elapsed),
 * MediaRecorder video export, and HTML5 reference-video keyframe extraction.
 */

export function createCinemaEngine(renderer, viewportEl, addLog) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b1220);
  scene.fog = new THREE.FogExp2(0x0b1220, 0.015);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 400);
  camera.position.set(0, 3.2, 8.5);

  const root = new THREE.Group();
  root.name = 'CinemaRoot';
  scene.add(root);

  // Default studio lights (steps may add/replace lights on scene directly)
  const defaultHemi = new THREE.HemisphereLight(0xcfe4ff, 0x1a2230, 0.9);
  defaultHemi.name = '_defaultHemi';
  const defaultKey = new THREE.DirectionalLight(0xfff1dc, 1.5);
  defaultKey.position.set(8, 12, 9);
  defaultKey.castShadow = true;
  defaultKey.shadow.mapSize.set(1024, 1024);
  defaultKey.name = '_defaultKey';
  scene.add(defaultHemi, defaultKey);

  // Post-processing composer (lazily initialized, safely falls back to direct render on Mali errors)
  let composer = null;
  let bloomPass = null;
  let bloomEnabled = false;
  let bloomFailed = false;

  const state = {
    animations: [],
    mixers: [],
    parts: {},
    mats: {}
  };

  let onFrameFn = null;
  let extraOnFrameFns = [];
  let onFrameErrored = false;
  let elapsed = 0;
  let playing = true;
  let executedSteps = [];
  let mediaRecorder = null;
  let recordedChunks = [];
  let recordingActive = false;
  let recordStopTimer = null;

  function ensureComposer() {
    if (composer || bloomFailed) return composer;
    try {
      const size = new THREE.Vector2();
      renderer.getSize(size);
      const w = Math.max(1, size.x);
      const h = Math.max(1, size.y);
      composer = new EffectComposer(renderer);
      const renderPass = new RenderPass(scene, camera);
      bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.45, 0.4, 0.78);
      const outputPass = new OutputPass();
      composer.addPass(renderPass);
      composer.addPass(bloomPass);
      composer.addPass(outputPass);
      addLog('SYS', `Cinema EffectComposer initialized (${w}x${h}, UnrealBloomPass + OutputPass).`);
    } catch (e) {
      bloomFailed = true;
      composer = null;
      bloomPass = null;
      addLog('WARN', `Post-processing unavailable on this GPU; falling back to direct render: ${e.message}`);
    }
    return composer;
  }

  function resize(w, h) {
    if (w <= 0 || h <= 0) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (composer) {
      composer.setSize(w, h);
      if (bloomPass) bloomPass.resolution.set(w, h);
    }
  }

  function clearScene() {
    onFrameFn = null;
    extraOnFrameFns = [];
    onFrameErrored = false;
    elapsed = 0;
    playing = true;
    executedSteps = [];
    bloomEnabled = false;

    const disposedGeo = new Set();
    const disposedMat = new Set();
    const disposedTex = new Set();
    const disposeNode = (obj) => {
      try {
        if (typeof obj.dispose === 'function' && obj !== root && obj !== defaultHemi && obj !== defaultKey) {
          obj.dispose(); // frees Reflector internal render target & resources
        }
      } catch {}
      if (obj.geometry && !disposedGeo.has(obj.geometry) && typeof obj.geometry.dispose === 'function') {
        disposedGeo.add(obj.geometry);
        obj.geometry.dispose();
      }
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!m || disposedMat.has(m)) continue;
          disposedMat.add(m);
          for (const k of Object.keys(m)) {
            if (m[k]?.isTexture && !disposedTex.has(m[k]) && typeof m[k].dispose === 'function') {
              disposedTex.add(m[k]);
              m[k].dispose();
            }
          }
          if (typeof m.dispose === 'function') m.dispose();
        }
      }
    };

    root.traverse(disposeNode);
    while (root.children.length > 0) root.remove(root.children[0]);

    // Remove any non-default lights/objects added directly to scene
    const toRemove = scene.children.filter((c) => c !== root && c !== defaultHemi && c !== defaultKey);
    for (const c of toRemove) {
      c.traverse(disposeNode);
      scene.remove(c);
    }

    defaultHemi.visible = true;
    defaultKey.visible = true;
    scene.overrideMaterial = null;
    scene.environment = null;
    scene.background = new THREE.Color(0x0b1220);
    scene.fog = new THREE.FogExp2(0x0b1220, 0.015);
    camera.fov = 50;
    camera.near = 0.1;
    camera.far = 400;
    camera.up.set(0, 1, 0);
    camera.rotation.set(0, 0, 0);
    camera.position.set(0, 3.2, 8.5);
    camera.lookAt(0, 1.0, 0);
    camera.updateProjectionMatrix();

    try {
      renderer.setRenderTarget(null);
      renderer.setScissorTest(false);
      renderer.autoClear = true;
      renderer.toneMappingExposure = 1.05;
      const size = new THREE.Vector2();
      renderer.getSize(size);
      if (size.x > 0 && size.y > 0) {
        renderer.setViewport(0, 0, size.x, size.y);
      }
      if (bloomPass) {
        bloomPass.strength = 0.45;
        bloomPass.radius = 0.4;
        bloomPass.threshold = 0.78;
      }
      if (composer) {
        renderer.setRenderTarget(composer.renderTarget1);
        renderer.clear();
        renderer.setRenderTarget(composer.renderTarget2);
        renderer.clear();
        renderer.setRenderTarget(null);
      }
    } catch {}

    for (const k of Object.keys(state)) delete state[k];
    state.animations = [];
    state.mixers = [];
    state.parts = {};
    state.mats = {};
    addLog('SYS', 'Video Studio Cinema scene cleared.');
  }

  function sanitizeScene() {
    let fixedVerts = 0;
    let fixedNormals = 0;
    let fixedAttrs = 0;
    let fixedObjs = 0;
    const seenGeo = new Set();

    scene.traverse((obj) => {
      if (!Number.isFinite(obj.position.x) || !Number.isFinite(obj.position.y) || !Number.isFinite(obj.position.z)) {
        obj.position.set(0, 0, 0);
        fixedObjs++;
      }
      if (!Number.isFinite(obj.scale.x) || !Number.isFinite(obj.scale.y) || !Number.isFinite(obj.scale.z)) {
        obj.scale.set(1, 1, 1);
        fixedObjs++;
      }
      if (!Number.isFinite(obj.rotation.x) || !Number.isFinite(obj.rotation.y) || !Number.isFinite(obj.rotation.z)) {
        obj.rotation.set(0, 0, 0);
        fixedObjs++;
      }

      if (obj.isInstancedMesh && obj.instanceMatrix?.array) {
        const arr = obj.instanceMatrix.array;
        let touched = false;
        for (let i = 0; i < arr.length; i += 16) {
          let bad = false;
          for (let j = 0; j < 16; j++) {
            if (!Number.isFinite(arr[i + j])) { bad = true; break; }
          }
          if (bad) {
            arr.fill(0, i, i + 16);
            arr[i + 15] = 1;
            touched = true;
            fixedObjs++;
          }
        }
        if (touched) obj.instanceMatrix.needsUpdate = true;
      }

      const geo = obj.geometry;
      if (geo && !seenGeo.has(geo) && geo.attributes) {
        seenGeo.add(geo);
        let geoTouched = false;

        const pos = geo.attributes.position;
        if (pos?.array) {
          const arr = pos.array;
          let posBad = false;
          for (let i = 0; i < arr.length; i++) {
            if (!Number.isFinite(arr[i])) {
              arr[i] = 0;
              posBad = true;
              fixedVerts++;
            }
          }
          if (posBad) {
            pos.needsUpdate = true;
            geoTouched = true;
          }
        }

        const norm = geo.attributes.normal;
        if (norm?.array) {
          const arr = norm.array;
          const itemSize = norm.itemSize || 3;
          let normBad = false;
          for (let i = 0; i < arr.length; i += itemSize) {
            const x = arr[i], y = itemSize > 1 ? arr[i + 1] : 0, z = itemSize > 2 ? arr[i + 2] : 0;
            const lenSq = x * x + y * y + z * z;
            if (!Number.isFinite(lenSq) || lenSq < 1e-10) {
              arr[i] = 0;
              if (itemSize > 1) arr[i + 1] = 1;
              if (itemSize > 2) arr[i + 2] = 0;
              normBad = true;
              fixedNormals++;
            }
          }
          if (normBad) norm.needsUpdate = true;
        }

        for (const attrName of ['uv', 'uv1', 'uv2', 'color']) {
          const attr = geo.attributes[attrName];
          if (!attr?.array) continue;
          const arr = attr.array;
          let bad = false;
          for (let i = 0; i < arr.length; i++) {
            if (!Number.isFinite(arr[i])) {
              arr[i] = 0;
              bad = true;
              fixedAttrs++;
            }
          }
          if (bad) attr.needsUpdate = true;
        }

        if (geoTouched) {
          try { geo.computeBoundingBox(); } catch {}
          try { geo.computeBoundingSphere(); } catch {}
        }
      }

      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!m) continue;
          if ('emissiveIntensity' in m && !Number.isFinite(m.emissiveIntensity)) m.emissiveIntensity = 0;
          if ('roughness' in m && !Number.isFinite(m.roughness)) m.roughness = 0.5;
          if ('metalness' in m && !Number.isFinite(m.metalness)) m.metalness = 0;
          if ('opacity' in m && !Number.isFinite(m.opacity)) m.opacity = 1;
        }
      }
    });

    if (fixedVerts || fixedNormals || fixedAttrs || fixedObjs) {
      addLog('WARN', `Sanitized non-finite scene data (verts=${fixedVerts}, normals=${fixedNormals}, attrs=${fixedAttrs}, objs=${fixedObjs}) to prevent black bloom frames.`);
    }
    return { fixedVerts, fixedNormals, fixedAttrs, fixedObjs };
  }

  function makeHelpers() {
    return {
      RoundedBoxGeometry,
      Reflector,
      add(obj, parent = root) {
        if (obj && obj.isObject3D && parent && typeof parent.add === 'function') parent.add(obj);
        return obj;
      },
      place(obj, parent = root) {
        return this.add(obj, parent);
      },
      makeTexture(w, h, drawFn, opts = {}) {
        const width = Math.min(Math.max(16, Math.round(w || 256)), 1024);
        const height = Math.min(Math.max(16, Math.round(h || 256)), 1024);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (typeof drawFn === 'function') drawFn(ctx, width, height);
        const tex = new THREE.CanvasTexture(canvas);
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        const rep = opts.repeat || [1, 1];
        tex.repeat.set(rep[0], rep[1]);
        if (opts.isColor !== false) tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        tex.needsUpdate = true;
        return tex;
      },
      setBloom(cfg = {}) {
        bloomEnabled = cfg.enabled !== false;
        if (bloomEnabled) {
          ensureComposer();
          if (bloomPass) {
            if (typeof cfg.strength === 'number') bloomPass.strength = THREE.MathUtils.clamp(cfg.strength, 0, 2.5);
            if (typeof cfg.radius === 'number') bloomPass.radius = THREE.MathUtils.clamp(cfg.radius, 0, 1.5);
            if (typeof cfg.threshold === 'number') bloomPass.threshold = THREE.MathUtils.clamp(cfg.threshold, 0, 1.5);
          }
          addLog('PROC', `Bloom ${bloomEnabled ? 'ON' : 'OFF'} (str=${bloomPass?.strength?.toFixed(2) ?? '-'}, rad=${bloomPass?.radius?.toFixed(2) ?? '-'}, thr=${bloomPass?.threshold?.toFixed(2) ?? '-'})`);
        }
      },
      setFog(cfg = {}) {
        const col = cfg.color !== undefined ? cfg.color : 0x0b1220;
        if (typeof cfg.near === 'number' && typeof cfg.far === 'number') {
          scene.fog = new THREE.Fog(col, cfg.near, cfg.far);
        } else {
          scene.fog = new THREE.FogExp2(col, typeof cfg.density === 'number' ? cfg.density : 0.025);
        }
        scene.background = new THREE.Color(col);
      },
      setExposure(val = 1.05) {
        renderer.toneMappingExposure = THREE.MathUtils.clamp(Number(val) || 1.05, 0.3, 2.5);
      },
      setOnFrame(fn) {
        if (typeof fn === 'function') {
          onFrameFn = fn;
          onFrameErrored = false;
          addLog('PROC', 'Cinema onFrame(dt, elapsed) animation hook registered.');
        } else {
          onFrameFn = null;
        }
      },
      addOnFrame(fn) {
        if (typeof fn === 'function') {
          extraOnFrameFns.push(fn);
          addLog('PROC', `Cinema additive onFrame hook #${extraOnFrameFns.length} registered (existing animation preserved).`);
        }
      },
      createClip,
      autoSkinMesh,
      autoRigObject: (obj, type) => autoRigObject(obj, type, addLog)
    };
  }

  function tickAndRender(dt) {
    if (playing) {
      elapsed += dt;
      if (Array.isArray(state.mixers)) {
        for (const mx of state.mixers) {
          if (mx && typeof mx.update === 'function') mx.update(dt);
        }
      }
      if (onFrameFn && !onFrameErrored) {
        try {
          onFrameFn(dt, elapsed);
        } catch (err) {
          onFrameErrored = true;
          playing = false;
          addLog('ERR', `Cinema onFrame error (paused to stop log spam): ${err.name}: ${err.message}`, err.stack || '');
        }
      }
      if (extraOnFrameFns.length > 0) {
        for (let i = extraOnFrameFns.length - 1; i >= 0; i--) {
          try {
            extraOnFrameFns[i](dt, elapsed);
          } catch (err) {
            addLog('ERR', `Additive onFrame hook removed after error: ${err.name}: ${err.message}`, err.stack || '');
            extraOnFrameFns.splice(i, 1);
          }
        }
      }
    }

    if (!Number.isFinite(camera.position.x) || !Number.isFinite(camera.position.y) || !Number.isFinite(camera.position.z)) {
      camera.position.set(0, 3.2, 8.5);
      camera.lookAt(0, 1.0, 0);
    }

    if (bloomEnabled && composer && !bloomFailed) {
      try {
        composer.render();
      } catch (err) {
        bloomFailed = true;
        bloomEnabled = false;
        addLog('WARN', `Bloom composer error; switched to direct render: ${err.message}`);
        renderer.setRenderTarget(null);
        renderer.render(scene, camera);
      }
    } else {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    }
  }

  function computeStats() {
    let meshes = 0;
    let tris = 0;
    scene.traverse((o) => {
      if (o.isMesh || o.isInstancedMesh) {
        meshes++;
        const g = o.geometry;
        if (g) {
          const count = g.index ? g.index.count : (g.attributes?.position?.count || 0);
          tris += Math.floor(count / 3) * (o.isInstancedMesh ? o.count : 1);
        }
      }
    });
    return { meshes, tris, steps: executedSteps.length, elapsed };
  }

  function startRecording(durationSec, onDone, onError, opts = {}) {
    if (recordingActive) return { ok: false, error: 'Already recording.' };
    const glCanvas = viewportEl.querySelector('canvas');
    if (!glCanvas || typeof glCanvas.captureStream !== 'function') {
      const msg = 'Canvas captureStream() is not supported in this WebView.';
      addLog('ERR', msg);
      return { ok: false, error: msg };
    }
    if (typeof MediaRecorder === 'undefined') {
      const msg = 'MediaRecorder is not supported in this WebView.';
      addLog('ERR', msg);
      return { ok: false, error: msg };
    }

    const extraAudioTracks = Array.isArray(opts.audioTracks) ? opts.audioTracks.filter((t) => t && t.readyState === 'live') : [];
    const mimeCandidates = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm'
    ];
    let mimeType = '';
    for (const c of mimeCandidates) {
      try {
        if (MediaRecorder.isTypeSupported(c)) {
          mimeType = c;
          break;
        }
      } catch {}
    }

    try {
      const canvasStream = glCanvas.captureStream(30);
      const combined = new MediaStream();
      for (const vt of canvasStream.getVideoTracks()) combined.addTrack(vt);
      for (const at of extraAudioTracks) combined.addTrack(at);

      recordedChunks = [];
      mediaRecorder = mimeType
        ? new MediaRecorder(combined, { mimeType, videoBitsPerSecond: 3_000_000 })
        : new MediaRecorder(combined);

      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
      };
      mediaRecorder.onerror = (ev) => {
        const msg = `MediaRecorder error: ${ev.error?.message || ev.error || 'unknown'}`;
        addLog('ERR', msg);
        recordingActive = false;
        if (recordStopTimer) { clearTimeout(recordStopTimer); recordStopTimer = null; }
        onError?.(msg);
      };
      mediaRecorder.onstop = async () => {
        recordingActive = false;
        if (recordStopTimer) { clearTimeout(recordStopTimer); recordStopTimer = null; }
        const finalType = mediaRecorder.mimeType || mimeType || 'video/webm';
        const ext = finalType.includes('mp4') ? 'mp4' : 'webm';
        const blob = new Blob(recordedChunks, { type: finalType });
        addLog('PROC', `Video recorded: ${(blob.size / 1024).toFixed(1)} KB (${finalType}, ${extraAudioTracks.length > 0 ? 'with TTS audio' : 'video only'}, ${recordedChunks.length} chunks)`);
        const arrBuf = await blob.arrayBuffer();
        onDone?.({ arrayBuffer: arrBuf, mimeType: finalType, ext, byteLength: blob.size, hasAudio: extraAudioTracks.length > 0 });
      };

      sanitizeScene();
      elapsed = 0;
      playing = true;
      opts.onStart?.();
      mediaRecorder.start(250);
      recordingActive = true;
      addLog('PROC', `Recording started (${durationSec}s, mime=${mimeType || 'default'}, audio=${extraAudioTracks.length} track(s), 30fps)…`);

      if (durationSec > 0) {
        recordStopTimer = setTimeout(() => stopRecording(), durationSec * 1000);
      }
      return { ok: true, mimeType: mimeType || 'default', hasAudio: extraAudioTracks.length > 0 };
    } catch (e) {
      const msg = `Failed to start recording: ${e.message}`;
      addLog('ERR', msg, e);
      return { ok: false, error: msg };
    }
  }

  function stopRecording() {
    if (recordStopTimer) { clearTimeout(recordStopTimer); recordStopTimer = null; }
    if (mediaRecorder && recordingActive && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }
  }

  return {
    scene,
    camera,
    root,
    state,
    get executedSteps() { return executedSteps; },
    get playing() { return playing; },
    set playing(v) { playing = !!v; },
    get recording() { return recordingActive; },
    get elapsed() { return elapsed; },
    resetTime() { elapsed = 0; },
    resize,
    clearScene,
    sanitizeScene,
    makeHelpers,
    tickAndRender,
    computeStats,
    startRecording,
    stopRecording,
    addStepRecord(s) { executedSteps.push(s); }
  };
}

/**
 * Extracts evenly spaced JPEG keyframes from a user-selected reference video file
 * directly inside the WebView (no server upload needed).
 */
export function extractVideoKeyframes(file, maxFrames = 5, maxDim = 512, addLog = () => {}) {
  return new Promise((resolve, reject) => {
    if (!file) { reject(new Error('No video file selected.')); return; }
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const objUrl = URL.createObjectURL(file);
    video.src = objUrl;

    const cleanup = () => {
      URL.revokeObjectURL(objUrl);
      video.removeAttribute('src');
      video.load();
    };

    video.onerror = () => {
      cleanup();
      reject(new Error(`Could not decode reference video "${file.name}". Try MP4/WebM.`));
    };

    video.onloadedmetadata = async () => {
      try {
        const dur = Number(video.duration) || 0;
        if (!isFinite(dur) || dur <= 0) {
          throw new Error('Video duration is invalid.');
        }
        const vw = video.videoWidth || 640;
        const vh = video.videoHeight || 360;
        const scale = Math.min(1, maxDim / Math.max(vw, vh));
        const cw = Math.max(64, Math.round(vw * scale));
        const ch = Math.max(64, Math.round(vh * scale));

        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');

        const frames = [];
        const count = Math.max(2, Math.min(maxFrames, Math.ceil(dur)));
        for (let i = 0; i < count; i++) {
          const t = count === 1 ? 0 : (dur * i) / (count - 1) * 0.94 + dur * 0.02;
          await new Promise((resSeek, rejSeek) => {
            const onSeeked = () => { video.removeEventListener('seeked', onSeeked); resSeek(); };
            video.addEventListener('seeked', onSeeked, { once: true });
            try { video.currentTime = Math.min(Math.max(0, t), Math.max(0, dur - 0.05)); }
            catch (e) { rejSeek(e); }
          });
          ctx.drawImage(video, 0, 0, cw, ch);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
          frames.push({
            timeSec: Number(t.toFixed(2)),
            mimeType: 'image/jpeg',
            data: dataUrl.replace(/^data:image\/jpeg;base64,/, ''),
            dataUrl
          });
        }
        addLog('SYS', `Extracted ${frames.length} keyframes (${cw}x${ch}) from "${file.name}" (${dur.toFixed(1)}s)`);
        cleanup();
        resolve({ name: file.name, duration: dur, width: vw, height: vh, frames });
      } catch (err) {
        cleanup();
        reject(err);
      }
    };
  });
}
