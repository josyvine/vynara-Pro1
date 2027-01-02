"""
Vynara Pro — Level 3 Cloud Auto-Rigging Server (Google Colab Free T4 GPU / Local PC)
Supports BOTH Cloudflare Quick Tunnel (no account, won't conflict with your phone's ngrok MCP)
AND ngrok (for users with a second ngrok domain or authtoken).

Run in a Google Colab cell (Runtime -> Change runtime type -> T4 GPU):
  1. Paste this file into Colab (or upload it and run: !python vynara_autorig_colab.py)
  2. Set TUNNEL_MODE = "cloudflare" (recommended) or "ngrok" (and set NGROK_AUTHTOKEN / NGROK_DOMAIN)
  3. Set RIG_BEARER_TOKEN to a strong secret PIN/password (matches Vynara Pro Settings)
  4. Copy the printed HTTPS URL + token into Vynara Pro -> Settings -> Level 3 Auto-Rig Server
"""

import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

TUNNEL_MODE = os.environ.get("VYNARA_TUNNEL_MODE", "cloudflare").strip().lower()  # "cloudflare" | "ngrok"
NGROK_AUTHTOKEN = os.environ.get("NGROK_AUTHTOKEN", "").strip()
NGROK_DOMAIN = os.environ.get("NGROK_DOMAIN", "").strip()
RIG_BEARER_TOKEN = os.environ.get("VYNARA_RIG_TOKEN", "").strip() or secrets.token_urlsafe(18)
PORT = int(os.environ.get("PORT", "8000"))

BLENDER_VERSION = "4.2.3"
BLENDER_URL = f"https://download.blender.org/release/Blender4.2/blender-{BLENDER_VERSION}-linux-x64.tar.xz"
BLENDER_DIR = Path(f"/content/blender-{BLENDER_VERSION}-linux-x64") if Path("/content").exists() else Path.home() / f"blender-{BLENDER_VERSION}-linux-x64"


def sh(cmd: str, check: bool = True):
    print(f"$ {cmd}", flush=True)
    return subprocess.run(cmd, shell=True, check=check)


def ensure_dependencies():
    for pkg in ("fastapi", "uvicorn", "python-multipart", "pyngrok"):
        try:
            __import__(pkg.replace("-", "_"))
        except ImportError:
            sh(f"{sys.executable} -m pip install -q {pkg}")

    blender_bin = shutil.which("blender") or str(BLENDER_DIR / "blender")
    if not Path(blender_bin).exists():
        print(f"[Vynara] Installing headless Blender {BLENDER_VERSION}...", flush=True)
        sh("apt-get update -qq && apt-get install -y -qq libegl1 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 libgl1 xz-utils curl")
        tar_path = BLENDER_DIR.parent / "blender.tar.xz"
        sh(f"curl -fsSL '{BLENDER_URL}' -o '{tar_path}' && tar -xf '{tar_path}' -C '{BLENDER_DIR.parent}' && rm -f '{tar_path}'")
        blender_bin = str(BLENDER_DIR / "blender")

    if TUNNEL_MODE == "cloudflare" and not shutil.which("cloudflared"):
        print("[Vynara] Installing cloudflared...", flush=True)
        sh("curl -fsSL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o /usr/local/bin/cloudflared && chmod +x /usr/local/bin/cloudflared")

    return blender_bin


# Headless Blender Python script executed inside Blender for real bone-heat auto-rigging.
BLENDER_RIG_SCRIPT = r"""
import bpy
import sys
import math
from mathutils import Vector

argv = sys.argv
argv = argv[argv.index("--") + 1:]
in_glb, out_glb, rig_type = argv[0], argv[1], (argv[2] if len(argv) > 2 else "auto").lower()

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=in_glb)

meshes = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
if not meshes:
    raise RuntimeError("No mesh objects found in uploaded GLB.")

# Join meshes safely if multiple static pieces exist (preserving materials)
bpy.ops.object.select_all(action='DESELECT')
for m in meshes:
    m.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
hero = bpy.context.view_layer.objects.active
hero.name = "VynaraRiggedMesh"

# Apply transforms cleanly
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)

# Compute world-space bounding box
bbox_world = [hero.matrix_world @ Vector(corner) for corner in hero.bound_box]
min_v = Vector((min(v.x for v in bbox_world), min(v.y for v in bbox_world), min(v.z for v in bbox_world)))
max_v = Vector((max(v.x for v in bbox_world), max(v.y for v in bbox_world), max(v.z for v in bbox_world)))
size = max_v - min_v
center = (min_v + max_v) * 0.5
h = max(size.z, 0.001)
w = max(size.x, 0.001)
d = max(size.y, 0.001)

# Infer rig type automatically when set to "auto" (Blender uses Z-up)
if rig_type == "auto":
    rig_type = "quadruped" if d > h * 1.15 else "humanoid"

print(f"[Blender] Bounds size=({w:.3f}, {d:.3f}, {h:.3f}) -> rig_type={rig_type}", flush=True)

arm_data = bpy.data.armatures.new("VynaraArmature")
arm_obj = bpy.data.objects.new("VynaraSkeleton", arm_data)
bpy.context.scene.collection.objects.link(arm_obj)
bpy.context.view_layer.objects.active = arm_obj
bpy.ops.object.mode_set(mode='EDIT')
eb = arm_data.edit_bones

def add_bone(name, head, tail, parent=None, connect=False):
    b = eb.new(name)
    b.head = Vector(head)
    b.tail = Vector(tail)
    if parent is not None:
        b.parent = parent
        b.use_connect = connect
    return b

cx, cy = center.x, center.y
z0 = min_v.z

if rig_type == "quadruped":
    hip_z = z0 + h * 0.56
    spine_y0 = min_v.y + d * 0.25
    spine_y1 = min_v.y + d * 0.72
    hips = add_bone("Hips", (cx, spine_y0, hip_z), (cx, (spine_y0 + spine_y1) * 0.5, hip_z))
    spine = add_bone("Spine", hips.tail, (cx, spine_y1, hip_z + h * 0.04), hips, True)
    neck = add_bone("Neck", spine.tail, (cx, min_v.y + d * 0.84, z0 + h * 0.80), spine, True)
    head = add_bone("Head", neck.tail, (cx, min_v.y + d * 0.96, z0 + h * 0.94), neck, True)
    tail = add_bone("Tail", hips.head, (cx, min_v.y + d * 0.05, hip_z - h * 0.04), hips)

    leg_x = w * 0.28
    for side, sgn in (("L", 1.0), ("R", -1.0)):
        fu = add_bone(f"FrontLegUpper_{side}", (cx + sgn * leg_x, spine_y1, hip_z), (cx + sgn * leg_x, spine_y1, z0 + h * 0.28), spine)
        fl = add_bone(f"FrontLegLower_{side}", fu.tail, (cx + sgn * leg_x, spine_y1, z0), fu, True)
        bu = add_bone(f"BackLegUpper_{side}", (cx + sgn * leg_x, spine_y0, hip_z), (cx + sgn * leg_x, spine_y0, z0 + h * 0.28), hips)
        bl = add_bone(f"BackLegLower_{side}", bu.tail, (cx + sgn * leg_x, spine_y0, z0), bu, True)
else:
    # Humanoid skeleton fitted automatically to mesh height (Blender Z-up)
    hips = add_bone("Hips", (cx, cy, z0 + h * 0.50), (cx, cy, z0 + h * 0.58))
    spine = add_bone("Spine", hips.tail, (cx, cy, z0 + h * 0.69), hips, True)
    chest = add_bone("Chest", spine.tail, (cx, cy, z0 + h * 0.80), spine, True)
    neck = add_bone("Neck", chest.tail, (cx, cy, z0 + h * 0.86), chest, True)
    head = add_bone("Head", neck.tail, (cx, cy, z0 + h * 0.99), neck, True)

    sh_x = w * 0.16
    el_x = w * 0.31
    wr_x = w * 0.45
    arm_z = z0 + h * 0.78
    leg_x = max(w * 0.09, h * 0.06)

    for side, sgn in (("L", 1.0), ("R", -1.0)):
        sh = add_bone(f"Shoulder_{side}", (cx + sgn * w * 0.05, cy, arm_z), (cx + sgn * sh_x, cy, arm_z), chest)
        ua = add_bone(f"UpperArm_{side}", sh.tail, (cx + sgn * el_x, cy, arm_z - h * 0.04), sh, True)
        fa = add_bone(f"ForeArm_{side}", ua.tail, (cx + sgn * wr_x, cy, arm_z - h * 0.08), ua, True)

        th = add_bone(f"Thigh_{side}", (cx + sgn * leg_x, cy, z0 + h * 0.49), (cx + sgn * leg_x, cy, z0 + h * 0.27), hips)
        cf = add_bone(f"Shin_{side}", th.tail, (cx + sgn * leg_x, cy, z0 + h * 0.06), th, True)
        ft = add_bone(f"Foot_{side}", cf.tail, (cx + sgn * leg_x, cy + d * 0.25, z0 + h * 0.02), cf, True)

bpy.ops.object.mode_set(mode='OBJECT')

# Parent mesh with real Blender Automatic Bone Heat Weights
bpy.ops.object.select_all(action='DESELECT')
hero.select_set(True)
arm_obj.select_set(True)
bpy.context.view_layer.objects.active = arm_obj
try:
    bpy.ops.object.parent_set(type='ARMATURE_AUTO')
    print("[Blender] Applied ARMATURE_AUTO bone-heat skinning.", flush=True)
except Exception as e:
    print(f"[Blender] ARMATURE_AUTO failed ({e}), falling back to ARMATURE_ENVELOPE.", flush=True)
    bpy.ops.object.parent_set(type='ARMATURE_ENVELOPE')

# Create a real procedural Idle + Walk cycle action so the returned GLB animates immediately
bpy.context.view_layer.objects.active = arm_obj
bpy.ops.object.mode_set(mode='POSE')
pb = arm_obj.pose.bones

action = bpy.data.actions.new(name="WalkCycle" if rig_type in ("humanoid", "quadruped") else "IdleCycle")
arm_obj.animation_data_create()
arm_obj.animation_data.action = action

def key_rot(bone_name, frame, rx=0.0, ry=0.0, rz=0.0):
    b = pb.get(bone_name)
    if not b:
        return
    b.rotation_mode = 'XYZ'
    b.rotation_euler = (rx, ry, rz)
    b.keyframe_insert(data_path="rotation_euler", frame=frame)

frames = [1, 16, 31, 46, 61]
for idx, f in enumerate(frames):
    swing = math.sin(idx * math.pi * 0.5)
    if rig_type == "quadruped":
        key_rot("FrontLegUpper_L", f, rx=0.35 * swing)
        key_rot("BackLegUpper_R", f, rx=0.35 * swing)
        key_rot("FrontLegUpper_R", f, rx=-0.35 * swing)
        key_rot("BackLegUpper_L", f, rx=-0.35 * swing)
        key_rot("Tail", f, rz=0.25 * swing)
        key_rot("Head", f, rx=0.08 * math.cos(idx * math.pi * 0.5))
    else:
        key_rot("Thigh_L", f, rx=0.45 * swing)
        key_rot("Thigh_R", f, rx=-0.45 * swing)
        key_rot("Shin_L", f, rx=max(0.0, -0.35 * swing))
        key_rot("Shin_R", f, rx=max(0.0, 0.35 * swing))
        key_rot("UpperArm_L", f, rx=-0.30 * swing)
        key_rot("UpperArm_R", f, rx=0.30 * swing)
        key_rot("Spine", f, rz=0.06 * swing)
        key_rot("Head", f, rx=0.05 * math.cos(idx * math.pi * 0.5))

bpy.ops.object.mode_set(mode='OBJECT')
bpy.context.scene.frame_start = 1
bpy.context.scene.frame_end = 61

bpy.ops.export_scene.gltf(
    filepath=out_glb,
    export_format='GLB',
    export_yup=True,
    export_skins=True,
    export_animations=True,
    export_def_bones=True
)
print(f"[Blender] Exported rigged GLB -> {out_glb}", flush=True)
"""


def start_server_and_tunnel():
    blender_bin = ensure_dependencies()

    from fastapi import FastAPI, Header, HTTPException, Query, Request
    from fastapi.responses import JSONResponse, Response
    import uvicorn

    app = FastAPI(title="Vynara Pro Level 3 Auto-Rig Server")

    def verify_auth(authorization: str | None):
        if not RIG_BEARER_TOKEN:
            return
        expected = f"Bearer {RIG_BEARER_TOKEN}"
        if (authorization or "").strip() != expected:
            raise HTTPException(status_code=401, detail="Invalid or missing Bearer token.")

    @app.get("/health")
    def health():
        return {
            "ok": True,
            "engine": f"blender-{BLENDER_VERSION}",
            "tunnel": TUNNEL_MODE,
            "authRequired": bool(RIG_BEARER_TOKEN),
        }

    @app.post("/auto-rig")
    async def auto_rig(
        request: Request,
        rig_type: str = Query("auto"),
        authorization: str | None = Header(default=None),
    ):
        verify_auth(authorization)
        body = await request.body()
        if not body or len(body) < 16:
            raise HTTPException(status_code=400, detail="Empty or invalid GLB payload.")

        t0 = time.time()
        with tempfile.TemporaryDirectory(prefix="vynara_rig_") as tmpdir:
            in_glb = Path(tmpdir) / "input.glb"
            out_glb = Path(tmpdir) / "rigged.glb"
            script_py = Path(tmpdir) / "rig_worker.py"
            in_glb.write_bytes(body)
            script_py.write_text(BLENDER_RIG_SCRIPT, encoding="utf-8")

            proc = subprocess.run(
                [blender_bin, "--background", "--python", str(script_py), "--", str(in_glb), str(out_glb), rig_type],
                capture_output=True,
                text=True,
                timeout=180,
            )
            if proc.returncode != 0 or not out_glb.exists():
                tail = (proc.stdout + "\n" + proc.stderr)[-1200:]
                return JSONResponse(status_code=500, content={"ok": False, "error": f"Blender failed: {tail}"})

            rigged_bytes = out_glb.read_bytes()
            elapsed_ms = int((time.time() - t0) * 1000)
            print(f"[Vynara] Rigged {len(body)}B -> {len(rigged_bytes)}B in {elapsed_ms}ms ({rig_type})", flush=True)
            return Response(
                content=rigged_bytes,
                media_type="model/gltf-binary",
                headers={
                    "X-Vynara-Rig-Engine": f"blender-{BLENDER_VERSION}",
                    "X-Vynara-Rig-Ms": str(elapsed_ms),
                    "X-Vynara-Rig-Type": rig_type,
                },
            )

    def run_uvicorn():
        uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")

    threading.Thread(target=run_uvicorn, daemon=True).start()
    time.sleep(2.0)

    if TUNNEL_MODE == "ngrok":
        from pyngrok import ngrok
        if not NGROK_AUTHTOKEN:
            raise RuntimeError("NGROK_AUTHTOKEN is required when TUNNEL_MODE='ngrok'.")
        ngrok.set_auth_token(NGROK_AUTHTOKEN)
        kwargs = {"addr": PORT, "proto": "http"}
        if NGROK_DOMAIN:
            kwargs["domain"] = NGROK_DOMAIN.replace("https://", "").replace("http://", "").strip("/")
        public_url = ngrok.connect(**kwargs).public_url
        print("\n" + "=" * 64)
        print("VYNARA PRO LEVEL 3 AUTO-RIG SERVER LIVE (ngrok)")
        print(f"Server URL : {public_url}")
        print(f"Auth Token : {RIG_BEARER_TOKEN}")
        print("=" * 64 + "\n", flush=True)
        while True:
            time.sleep(60)
    else:
        print("\n[Vynara] Starting Cloudflare Quick Tunnel (copy the https://*.trycloudflare.com URL below)...", flush=True)
        print(f"[Vynara] Auth Token : {RIG_BEARER_TOKEN}\n", flush=True)
        sh(f"cloudflared tunnel --url http://127.0.0.1:{PORT}")


if __name__ == "__main__":
    start_server_and_tunnel()
