import * as THREE from 'three';

/**
 * Vynara Pro — Real On-Device Level 1 & Level 2 Auto-Rigging Engine
 * Zero human clicks required:
 *   - Level 1: autoSkinMesh() capsule-weighted skinning + createClip() AnimationClip builder
 *   - Level 2: autoDetectJoints() + autoRigObject() bounding-volume landmark skeleton fitting
 *              + procedural Idle / Walk / Wave clips + GLB-exportable SkinnedMesh hierarchy
 */

function distPointToSegmentSq(p, a, b) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const apx = p.x - a.x;
  const apy = p.y - a.y;
  const apz = p.z - a.z;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  let t = abLenSq > 1e-8 ? (apx * abx + apy * aby + apz * abz) / abLenSq : 0;
  t = Math.max(0, Math.min(1, t));
  const dx = p.x - (a.x + abx * t);
  const dy = p.y - (a.y + aby * t);
  const dz = p.z - (a.z + abz * t);
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Computes normalized skinIndex / skinWeight attributes on a BufferGeometry using smooth
 * inverse-distance capsule weighting against a list of THREE.Bone segments.
 */
export function autoSkinMesh(geometry, bones, opts = {}) {
  if (!geometry || !geometry.attributes?.position) {
    throw new Error('autoSkinMesh: BufferGeometry missing position attribute.');
  }
  if (!Array.isArray(bones) || bones.length === 0) {
    throw new Error('autoSkinMesh: bones array is empty.');
  }

  const maxInfluences = Math.max(1, Math.min(4, opts.maxInfluences || 4));
  const falloffPower = opts.falloffPower || 2.8;
  const epsilon = opts.epsilon || 0.0025;

  // Ensure bone world matrices reflect current rest pose
  bones[0].updateWorldMatrix(true, true);

  const segments = bones.map((b, idx) => {
    const start = new THREE.Vector3();
    b.getWorldPosition(start);
    let end = start.clone();
    const childBone = b.children.find((c) => c.isBone);
    if (childBone) {
      childBone.getWorldPosition(end);
    } else if (b.parent && b.parent.isBone) {
      const parentPos = new THREE.Vector3();
      b.parent.getWorldPosition(parentPos);
      end.addVectors(start, start.clone().sub(parentPos).multiplyScalar(0.55));
    } else {
      end.y += 0.2;
    }
    return { idx, start, end, radius: Math.max(0.02, opts.radius || 0.12) };
  });

  const posAttr = geometry.attributes.position;
  const vertCount = posAttr.count;
  const skinIndices = new Uint16Array(vertCount * 4);
  const skinWeights = new Float32Array(vertCount * 4);

  const vWorld = new THREE.Vector3();
  const invMeshWorld = opts.meshMatrixWorld
    ? opts.meshMatrixWorld.clone()
    : new THREE.Matrix4();

  const scores = new Array(segments.length);

  for (let i = 0; i < vertCount; i++) {
    vWorld.fromBufferAttribute(posAttr, i).applyMatrix4(invMeshWorld);

    for (let s = 0; s < segments.length; s++) {
      const seg = segments[s];
      const dSq = distPointToSegmentSq(vWorld, seg.start, seg.end);
      const d = Math.sqrt(dSq) + epsilon;
      scores[s] = { idx: seg.idx, w: 1.0 / Math.pow(d, falloffPower) };
    }

    scores.sort((a, b) => b.w - a.w);
    let sum = 0;
    for (let k = 0; k < maxInfluences; k++) {
      sum += scores[k].w;
    }
    const base = i * 4;
    if (sum <= 1e-12) {
      skinIndices[base] = 0;
      skinWeights[base] = 1;
    } else {
      for (let k = 0; k < maxInfluences; k++) {
        skinIndices[base + k] = scores[k].idx;
        skinWeights[base + k] = scores[k].w / sum;
      }
    }
  }

  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  const material = opts.material || new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.65, metalness: 0.1 });
  const skinned = new THREE.SkinnedMesh(geometry, material);
  skinned.castShadow = true;
  skinned.receiveShadow = true;
  skinned.name = opts.name || 'SkinnedMesh';

  const skeleton = new THREE.Skeleton(bones);
  if (!opts.skipAttachRootBone) {
    skinned.add(bones[0]);
  }
  skinned.bind(skeleton);
  return { skinnedMesh: skinned, skeleton, bones };
}

/**
 * Helper to create a real THREE.AnimationClip from compact track definitions.
 * Each track: { name: 'BoneName.quaternion' | 'Part.rotation[x]', type: 'vector'|'quaternion'|'number', times: [...], values: [...] }
 */
export function createClip(name, duration = 2.0, trackDefs = []) {
  const tracks = [];
  for (const def of trackDefs) {
    if (!def || !def.name || !Array.isArray(def.times) || !Array.isArray(def.values)) continue;
    const type = (def.type || '').toLowerCase();
    if (type === 'quaternion' || def.name.endsWith('.quaternion')) {
      tracks.push(new THREE.QuaternionKeyframeTrack(def.name, def.times, def.values));
    } else if (type === 'number' || def.name.endsWith('.opacity')) {
      tracks.push(new THREE.NumberKeyframeTrack(def.name, def.times, def.values));
    } else {
      tracks.push(new THREE.VectorKeyframeTrack(def.name, def.times, def.values));
    }
  }
  return new THREE.AnimationClip(String(name || 'Action'), Number(duration) || 2.0, tracks);
}

function quatEulerTrack(boneName, times, eulerFn) {
  const q = new THREE.Quaternion();
  const e = new THREE.Euler(0, 0, 0, 'XYZ');
  const values = [];
  for (const t of times) {
    const [rx, ry, rz] = eulerFn(t);
    e.set(rx, ry, rz, 'XYZ');
    q.setFromEuler(e);
    values.push(q.x, q.y, q.z, q.w);
  }
  return new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, times, values);
}

/**
 * Builds a humanoid or quadruped bone hierarchy fitted automatically to a world-space Box3.
 */
export function autoDetectJoints(box, rigType = 'auto') {
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const w = Math.max(size.x, 0.2);
  const h = Math.max(size.y, 0.2);
  const d = Math.max(size.z, 0.2);

  let resolved = (rigType || 'auto').toLowerCase();
  if (resolved !== 'humanoid' && resolved !== 'quadruped') {
    resolved = d > h * 1.15 ? 'quadruped' : 'humanoid';
  }

  const bones = [];
  const makeBone = (name, x, y, z, parent = null) => {
    const b = new THREE.Bone();
    b.name = name;
    if (parent) {
      const pWorld = new THREE.Vector3();
      parent.updateWorldMatrix(true, false);
      parent.getWorldPosition(pWorld);
      b.position.set(x - pWorld.x, y - pWorld.y, z - pWorld.z);
      parent.add(b);
    } else {
      b.position.set(x, y, z);
    }
    b.updateMatrixWorld(true);
    bones.push(b);
    return b;
  };

  const cx = center.x;
  const cz = center.z;
  const y0 = box.min.y;

  if (resolved === 'quadruped') {
    const hipY = y0 + h * 0.56;
    const zBack = box.min.z + d * 0.24;
    const zFront = box.min.z + d * 0.72;
    const legX = w * 0.27;

    const hips = makeBone('Hips', cx, hipY, zBack);
    const spine = makeBone('Spine', cx, hipY + h * 0.03, (zBack + zFront) * 0.5, hips);
    const chest = makeBone('Chest', cx, hipY + h * 0.06, zFront, spine);
    const neck = makeBone('Neck', cx, y0 + h * 0.80, box.min.z + d * 0.85, chest);
    makeBone('Head', cx, y0 + h * 0.92, box.min.z + d * 0.96, neck);
    makeBone('Tail', cx, hipY - h * 0.04, box.min.z + d * 0.05, hips);

    for (const [side, sgn] of [['L', 1], ['R', -1]]) {
      const fu = makeBone(`FrontLegUpper_${side}`, cx + sgn * legX, hipY, zFront, chest);
      makeBone(`FrontLegLower_${side}`, cx + sgn * legX, y0 + h * 0.26, zFront, fu);
      const bu = makeBone(`BackLegUpper_${side}`, cx + sgn * legX, hipY, zBack, hips);
      makeBone(`BackLegLower_${side}`, cx + sgn * legX, y0 + h * 0.26, zBack, bu);
    }
  } else {
    const hips = makeBone('Hips', cx, y0 + h * 0.50, cz);
    const spine = makeBone('Spine', cx, y0 + h * 0.63, cz, hips);
    const chest = makeBone('Chest', cx, y0 + h * 0.77, cz, spine);
    const neck = makeBone('Neck', cx, y0 + h * 0.85, cz, chest);
    makeBone('Head', cx, y0 + h * 0.96, cz, neck);

    const shX = w * 0.16;
    const elX = w * 0.31;
    const wrX = w * 0.44;
    const armY = y0 + h * 0.77;
    const legX = Math.max(w * 0.095, h * 0.065);

    for (const [side, sgn] of [['L', 1], ['R', -1]]) {
      const sh = makeBone(`Shoulder_${side}`, cx + sgn * w * 0.06, armY, cz, chest);
      const ua = makeBone(`UpperArm_${side}`, cx + sgn * shX, armY, cz, sh);
      const fa = makeBone(`ForeArm_${side}`, cx + sgn * elX, armY - h * 0.04, cz, ua);
      makeBone(`Hand_${side}`, cx + sgn * wrX, armY - h * 0.08, cz, fa);

      const th = makeBone(`Thigh_${side}`, cx + sgn * legX, y0 + h * 0.48, cz, hips);
      const cf = makeBone(`Shin_${side}`, cx + sgn * legX, y0 + h * 0.26, cz, th);
      makeBone(`Foot_${side}`, cx + sgn * legX, y0 + h * 0.04, cz + d * 0.12, cf);
    }
  }

  bones[0].updateWorldMatrix(true, true);
  return { rigType: resolved, bones, rootBone: bones[0] };
}

function buildProceduralClips(rigType) {
  const times = [0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
  const walkTracks = [];
  const idleTracks = [];

  if (rigType === 'quadruped') {
    walkTracks.push(
      quatEulerTrack('FrontLegUpper_L', times, (t) => [Math.sin(t * Math.PI) * 0.38, 0, 0]),
      quatEulerTrack('BackLegUpper_R', times, (t) => [Math.sin(t * Math.PI) * 0.38, 0, 0]),
      quatEulerTrack('FrontLegUpper_R', times, (t) => [-Math.sin(t * Math.PI) * 0.38, 0, 0]),
      quatEulerTrack('BackLegUpper_L', times, (t) => [-Math.sin(t * Math.PI) * 0.38, 0, 0]),
      quatEulerTrack('Tail', times, (t) => [0, Math.sin(t * Math.PI * 2) * 0.28, 0]),
      quatEulerTrack('Head', times, (t) => [Math.cos(t * Math.PI * 2) * 0.08, 0, 0])
    );
    idleTracks.push(
      quatEulerTrack('Spine', times, (t) => [Math.sin(t * Math.PI) * 0.03, 0, 0]),
      quatEulerTrack('Tail', times, (t) => [0, Math.sin(t * Math.PI) * 0.22, 0]),
      quatEulerTrack('Head', times, (t) => [0, Math.sin(t * Math.PI) * 0.10, 0])
    );
  } else {
    walkTracks.push(
      quatEulerTrack('Thigh_L', times, (t) => [Math.sin(t * Math.PI) * 0.45, 0, 0]),
      quatEulerTrack('Thigh_R', times, (t) => [-Math.sin(t * Math.PI) * 0.45, 0, 0]),
      quatEulerTrack('Shin_L', times, (t) => [Math.max(0, -Math.sin(t * Math.PI)) * 0.42, 0, 0]),
      quatEulerTrack('Shin_R', times, (t) => [Math.max(0, Math.sin(t * Math.PI)) * 0.42, 0, 0]),
      quatEulerTrack('UpperArm_L', times, (t) => [0, 0, -0.08 + Math.sin(t * Math.PI) * 0.25]),
      quatEulerTrack('UpperArm_R', times, (t) => [0, 0, 0.08 - Math.sin(t * Math.PI) * 0.25]),
      quatEulerTrack('Spine', times, (t) => [0, Math.sin(t * Math.PI) * 0.08, 0]),
      quatEulerTrack('Head', times, (t) => [Math.cos(t * Math.PI * 2) * 0.04, 0, 0])
    );
    idleTracks.push(
      quatEulerTrack('Spine', times, (t) => [Math.sin(t * Math.PI) * 0.03, 0, 0]),
      quatEulerTrack('Chest', times, (t) => [Math.sin(t * Math.PI) * 0.035, 0, 0]),
      quatEulerTrack('Head', times, (t) => [Math.sin(t * Math.PI) * 0.04, Math.sin(t * Math.PI * 0.5) * 0.08, 0]),
      quatEulerTrack('UpperArm_L', times, (t) => [0, 0, -0.05 + Math.sin(t * Math.PI) * 0.04]),
      quatEulerTrack('UpperArm_R', times, (t) => [0, 0, 0.05 - Math.sin(t * Math.PI) * 0.04])
    );
  }

  const clips = [
    new THREE.AnimationClip('Walk', 2.0, walkTracks),
    new THREE.AnimationClip('Idle', 2.0, idleTracks)
  ];

  if (rigType === 'humanoid') {
    const waveTracks = [
      quatEulerTrack('UpperArm_R', times, (t) => [0, 0, 2.25 + Math.sin(t * Math.PI * 2) * 0.28]),
      quatEulerTrack('ForeArm_R', times, (t) => [0, 0, Math.sin(t * Math.PI * 2) * 0.42]),
      quatEulerTrack('Head', times, (t) => [0, Math.sin(t * Math.PI) * 0.14, 0])
    ];
    clips.push(new THREE.AnimationClip('Wave', 2.0, waveTracks));
  }

  return clips;
}

/**
 * Zero-click end-to-end Level 2 Auto-Rigging:
 * Converts all non-skinned meshes inside targetRoot into smooth-weighted SkinnedMeshes
 * sharing a single fitted Skeleton, and generates Idle / Walk / Wave AnimationClips.
 */
export function autoRigObject(targetRoot, rigType = 'auto', log = () => {}) {
  targetRoot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(targetRoot);
  if (box.isEmpty()) {
    throw new Error('Scene is empty — build a 3D model before running Auto-Rig.');
  }

  const staticMeshes = [];
  targetRoot.traverse((obj) => {
    if (obj.isMesh && !obj.isSkinnedMesh && !obj.isInstancedMesh && obj.geometry?.attributes?.position) {
      staticMeshes.push(obj);
    }
  });

  if (staticMeshes.length === 0) {
    throw new Error('No riggable static meshes found (model may already be skinned).');
  }

  const { rigType: resolvedType, bones, rootBone } = autoDetectJoints(box, rigType);
  log('PROC', `Auto-Rig [${resolvedType}]: fitted ${bones.length} bones across bounds ${box.min.y.toFixed(2)}..${box.max.y.toFixed(2)}y`);

  const skeleton = new THREE.Skeleton(bones);
  const rigGroup = new THREE.Group();
  rigGroup.name = `VynaraAutoRig_${resolvedType}`;
  rigGroup.add(rootBone);

  let skinnedCount = 0;
  for (const m of staticMeshes) {
    const geom = m.geometry.clone();
    const worldMat = m.matrixWorld.clone();
    // Bake vertex positions cleanly into world/rig space so skin weights match rest bones accurately.
    geom.applyMatrix4(worldMat);
    const mat = Array.isArray(m.material) ? m.material.map((x) => x.clone()) : m.material;

    const { skinnedMesh } = autoSkinMesh(geom, bones, {
      material: mat,
      name: m.name || `Part_${skinnedCount}`,
      meshMatrixWorld: new THREE.Matrix4(),
      skipAttachRootBone: true,
      maxInfluences: 4,
      falloffPower: 2.9
    });
    skinnedMesh.bind(skeleton);
    rigGroup.add(skinnedMesh);
    skinnedCount++;
  }

  // Replace static children cleanly
  while (targetRoot.children.length > 0) {
    const ch = targetRoot.children[0];
    targetRoot.remove(ch);
  }
  targetRoot.add(rigGroup);
  targetRoot.updateMatrixWorld(true);

  const clips = buildProceduralClips(resolvedType);
  log('PROC', `Auto-Rig complete: ${skinnedCount} mesh(es) skinned, ${bones.length} bones, ${clips.length} clips (${clips.map((c) => c.name).join(', ')})`);

  return {
    rigGroup,
    bones,
    skeleton,
    rigType: resolvedType,
    clips,
    skinnedCount
  };
}
