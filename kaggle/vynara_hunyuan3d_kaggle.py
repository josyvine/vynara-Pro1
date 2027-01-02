"""
Vynara Pro — Separate Hunyuan3D 2.1 Server for Kaggle (GPU T4 x2, ~30 GB RAM)
=============================================================================

Every user runs this script on their OWN free Kaggle account (no credit card;
phone verification required). Animation & video rendering stay on the phone in
Vynara Pro — Kaggle ONLY generates textured .glb 3D hero assets!

KAGGLE SETUP:
1. New Kaggle Notebook → Settings → Accelerator: "GPU T4 x2", Internet: "ON".
2. Paste or upload this file as `vynara_hunyuan3d_kaggle.py`.
3. Run in a cell:
     !VYNARA_TUNNEL_MODE=cloudflare VYNARA_HUNYUAN_TOKEN="MY_SECRET_PIN" python vynara_hunyuan3d_kaggle.py
   (Or for ngrok static domain:
     !VYNARA_TUNNEL_MODE=ngrok NGROK_AUTHTOKEN="YOUR_TOKEN" VYNARA_HUNYUAN_TOKEN="MY_SECRET_PIN" python vynara_hunyuan3d_kaggle.py)
4. Copy the printed HTTPS URL + Bearer token into Vynara Pro:
     Settings → Hunyuan3D 2.1 Server (Your Kaggle GPU) → Save → Test /health.

ASYNC JOB QUEUE (prevents MCP / HTTP timeouts on 1-3 min generations):
  GET  /health            -> server + GPU status
  POST /generate          -> queues a job, immediately returns { ok, jobId, status: "queued" }
  GET  /status/{job_id}   -> returns queued / running / done / error + progress text
  GET  /result/{job_id}   -> streams the generated .glb binary
"""

import base64
import io
import os
import secrets
import shutil
import subprocess
import sys
import threading
import time
import traceback
import uuid
from pathlib import Path
from typing import Dict, Optional

PORT = int(os.environ.get("PORT", "8088"))
TUNNEL_MODE = os.environ.get("VYNARA_TUNNEL_MODE", "cloudflare").strip().lower()
AUTH_TOKEN = os.environ.get("VYNARA_HUNYUAN_TOKEN", "").strip() or secrets.token_urlsafe(12)
NGROK_AUTHTOKEN = os.environ.get("NGROK_AUTHTOKEN", "").strip()
REPO_DIR = Path(os.environ.get("HUNYUAN_REPO_DIR", "/kaggle/working/Hunyuan3D-2.1"))
OUT_DIR = Path("/kaggle/working/vynara_hunyuan_out")
OUT_DIR.mkdir(parents=True, exist_ok=True)


def run_cmd(cmd: list, check: bool = True):
    print(f"[setup] $ {' '.join(cmd)}", flush=True)
    return subprocess.run(cmd, check=check)


def ensure_deps():
    # Minimal API stack
    try:
        import fastapi  # noqa: F401
        import uvicorn  # noqa: F401
        import PIL  # noqa: F401
    except ImportError:
        run_cmd([sys.executable, "-m", "pip", "install", "-q", "fastapi", "uvicorn", "pillow", "pydantic", "trimesh", "pyngrok"])

    if not REPO_DIR.exists():
        print("[setup] Cloning Tencent-Hunyuan/Hunyuan3D-2.1 ...", flush=True)
        run_cmd(["git", "clone", "--depth", "1", "https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1.git", str(REPO_DIR)])
        req = REPO_DIR / "requirements.txt"
        if req.exists():
            run_cmd([sys.executable, "-m", "pip", "install", "-q", "-r", str(req)], check=False)

    # Install repo sub-packages if present (hy3dshape / hy3dpaint)
    for sub in ("hy3dshape", "hy3dpaint"):
        if (REPO_DIR / sub).exists() and str(REPO_DIR / sub) not in sys.path:
            sys.path.insert(0, str(REPO_DIR / sub))
    if str(REPO_DIR) not in sys.path:
        sys.path.insert(0, str(REPO_DIR))


ensure_deps()

import torch  # noqa: E402
from fastapi import Depends, FastAPI, Header, HTTPException  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse  # noqa: E402
from pydantic import BaseModel  # noqa: E402
from PIL import Image  # noqa: E402

app = FastAPI(title="Vynara Pro — Hunyuan3D 2.1 Kaggle Server")

SHAPE_DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"
# On Kaggle Dual T4 (2 x 15 GB), put PBR Paint on cuda:1 so neither card OOMs!
PAINT_DEVICE = "cuda:1" if torch.cuda.device_count() >= 2 else SHAPE_DEVICE

_shape_pipe = None
_paint_pipe = None
_model_lock = threading.Lock()
_jobs: Dict[str, dict] = {}
_jobs_lock = threading.Lock()


def verify_auth(authorization: Optional[str] = Header(default=None)):
    if not AUTH_TOKEN:
        return
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer token")
    supplied = authorization.removeprefix("Bearer ").strip()
    if not secrets.compare_digest(supplied, AUTH_TOKEN):
        raise HTTPException(status_code=403, detail="Invalid Bearer token")


def load_shape_pipeline():
    global _shape_pipe
    if _shape_pipe is not None:
        return _shape_pipe
    print(f"[model] Loading Hunyuan3D-2.1 shape pipeline on {SHAPE_DEVICE} ...", flush=True)
    from hy3dshape.pipelines import Hunyuan3DDiTFlowMatchingPipeline

    _shape_pipe = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(
        "tencent/Hunyuan3D-2.1",
        torch_dtype=torch.float16 if "cuda" in SHAPE_DEVICE else torch.float32,
    )
    _shape_pipe.to(SHAPE_DEVICE)
    print("[model] Shape pipeline ready.", flush=True)
    return _shape_pipe


def load_paint_pipeline():
    global _paint_pipe
    if _paint_pipe is not None:
        return _paint_pipe
    print(f"[model] Loading Hunyuan3D-2.1 PBR paint pipeline on {PAINT_DEVICE} ...", flush=True)
    try:
        from hy3dpaint.textureGenPipeline import Hunyuan3DPaintPipeline, Hunyuan3DPaintConfig

        cfg = Hunyuan3DPaintConfig(max_num_view=6, resolution=512)
        _paint_pipe = Hunyuan3DPaintPipeline(cfg)
        if hasattr(_paint_pipe, "to"):
            _paint_pipe.to(PAINT_DEVICE)
        print("[model] Paint pipeline ready.", flush=True)
        return _paint_pipe
    except Exception as e:
        print(f"[model] PBR paint pipeline unavailable ({e}); will export shape-only GLB.", flush=True)
        return None


def make_placeholder_image(prompt: str) -> Image.Image:
    """Fallback text->image note if the caller sends text without a reference image."""
    raise RuntimeError(
        "Hunyuan3D 2.1 shape model requires a reference image (imageBase64). "
        "Capture a snapshot or attach an image in Vynara Pro, or add a text-to-image step."
    )


def update_job(job_id: str, **kwargs):
    with _jobs_lock:
        if job_id in _jobs:
            _jobs[job_id].update(kwargs)
            _jobs[job_id]["updatedAt"] = time.time()


def run_generation_job(job_id: str, req: dict):
    t0 = time.time()
    try:
        update_job(job_id, status="running", progress="Preparing input image…")
        image_b64 = (req.get("imageBase64") or "").strip()
        prompt = (req.get("prompt") or "").strip()
        generate_texture = bool(req.get("generateTexture", True))
        octree_res = int(req.get("octreeResolution", 256))
        steps = int(req.get("steps", 30))

        if image_b64:
            if "," in image_b64:
                image_b64 = image_b64.split(",", 1)[1]
            img = Image.open(io.BytesIO(base64.b64decode(image_b64))).convert("RGBA")
        else:
            img = make_placeholder_image(prompt)

        with _model_lock:
            update_job(job_id, progress=f"Generating 3D shape on {SHAPE_DEVICE}…")
            shape_pipe = load_shape_pipeline()
            mesh = shape_pipe(
                image=img,
                num_inference_steps=max(10, min(steps, 60)),
                octree_resolution=max(128, min(octree_res, 384)),
            )[0]

            raw_glb = OUT_DIR / f"{job_id}_shape.glb"
            final_glb = OUT_DIR / f"{job_id}.glb"
            mesh.export(str(raw_glb))

            textured = False
            if generate_texture:
                update_job(job_id, progress=f"Synthesizing PBR textures on {PAINT_DEVICE}…")
                paint_pipe = load_paint_pipeline()
                if paint_pipe is not None:
                    try:
                        # Free cached blocks on shape GPU if sharing 1 card
                        if SHAPE_DEVICE == PAINT_DEVICE and torch.cuda.is_available():
                            torch.cuda.empty_cache()
                        out_path = paint_pipe(str(raw_glb), image_path=img, output_mesh_path=str(final_glb))
                        if out_path and Path(out_path).exists():
                            final_glb = Path(out_path)
                            textured = True
                    except Exception as paint_err:
                        print(f"[job {job_id}] Paint fallback to shape-only: {paint_err}", flush=True)

            if not final_glb.exists():
                shutil.copyfile(raw_glb, final_glb)

        size_bytes = final_glb.stat().st_size
        elapsed = round(time.time() - t0, 1)
        update_job(
            job_id,
            status="done",
            progress=f"Ready ({'PBR textured' if textured else 'shape-only'}, {size_bytes // 1024} KB in {elapsed}s)",
            textured=textured,
            outputBytes=size_bytes,
            outputPath=str(final_glb),
            elapsedSec=elapsed,
        )
    except Exception as e:
        traceback.print_exc()
        update_job(job_id, status="error", progress="Generation failed", error=str(e))


class GenerateRequest(BaseModel):
    prompt: str = ""
    imageBase64: str = ""
    generateTexture: bool = True
    octreeResolution: int = 256
    steps: int = 30


@app.get("/health")
def health():
    return {
        "ok": True,
        "engine": "Hunyuan3D-2.1 (Kaggle)",
        "tunnel": TUNNEL_MODE,
        "gpuCount": torch.cuda.device_count() if torch.cuda.is_available() else 0,
        "shapeDevice": SHAPE_DEVICE,
        "paintDevice": PAINT_DEVICE,
        "authRequired": bool(AUTH_TOKEN),
        "activeJobs": sum(1 for j in _jobs.values() if j.get("status") in ("queued", "running")),
    }


@app.post("/generate", dependencies=[Depends(verify_auth)])
def generate(req: GenerateRequest):
    if not req.imageBase64.strip() and not req.prompt.strip():
        raise HTTPException(status_code=400, detail="Provide imageBase64 (recommended) or prompt.")
    job_id = uuid.uuid4().hex[:12]
    with _jobs_lock:
        _jobs[job_id] = {
            "jobId": job_id,
            "status": "queued",
            "progress": "Queued on Kaggle GPU…",
            "textured": False,
            "outputBytes": 0,
            "error": "",
            "createdAt": time.time(),
            "updatedAt": time.time(),
        }
    t = threading.Thread(target=run_generation_job, args=(job_id, req.dict()), daemon=True)
    t.start()
    return {"ok": True, "jobId": job_id, "status": "queued", "progress": "Queued on Kaggle GPU…"}


@app.get("/status/{job_id}", dependencies=[Depends(verify_auth)])
def status(job_id: str):
    with _jobs_lock:
        job = _jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail=f"Job not found: {job_id}")
        return {
            "ok": job["status"] != "error",
            "jobId": job["jobId"],
            "status": job["status"],
            "progress": job.get("progress", ""),
            "textured": bool(job.get("textured", False)),
            "outputBytes": int(job.get("outputBytes", 0)),
            "error": job.get("error", ""),
            "elapsedSec": job.get("elapsedSec", 0),
        }


@app.get("/result/{job_id}", dependencies=[Depends(verify_auth)])
def result(job_id: str):
    with _jobs_lock:
        job = _jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail=f"Job not found: {job_id}")
    if job["status"] != "done":
        return JSONResponse(status_code=202, content={"ok": False, "status": job["status"], "progress": job.get("progress", "")})
    path = Path(job.get("outputPath", ""))
    if not path.exists():
        raise HTTPException(status_code=404, detail="Output GLB missing on disk.")
    return FileResponse(path, media_type="model/gltf-binary", filename=f"hunyuan_{job_id}.glb")


def start_tunnel() -> str:
    if TUNNEL_MODE == "ngrok" and NGROK_AUTHTOKEN:
        from pyngrok import ngrok

        ngrok.set_auth_token(NGROK_AUTHTOKEN)
        tun = ngrok.connect(PORT, "http")
        return tun.public_url

    # Free Cloudflare Quick Tunnel (zero account required)
    cf = shutil.which("cloudflared")
    if not cf:
        cf = "/tmp/cloudflared"
        run_cmd(["curl", "-fsSL", "-o", cf, "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64"])
        os.chmod(cf, 0o755)
    proc = subprocess.Popen(
        [cf, "tunnel", "--url", f"http://127.0.0.1:{PORT}", "--no-autoupdate"],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    public_url = ""
    deadline = time.time() + 45
    while time.time() < deadline:
        line = proc.stdout.readline() if proc.stdout else ""
        if not line:
            time.sleep(0.2)
            continue
        if "trycloudflare.com" in line:
            for tok in line.split():
                if tok.startswith("https://") and "trycloudflare.com" in tok:
                    public_url = tok.strip()
                    break
            if public_url:
                break
    return public_url


if __name__ == "__main__":
    import uvicorn

    url = start_tunnel()
    print("\n" + "=" * 64)
    print("VYNARA PRO — HUNYUAN3D 2.1 KAGGLE SERVER READY")
    print(f"Tunnel Mode : {TUNNEL_MODE}")
    print(f"HTTPS URL   : {url or '(tunnel failed — check logs)'}")
    print(f"Bearer Token: {AUTH_TOKEN}")
    print(f"Devices     : shape={SHAPE_DEVICE}, paint={PAINT_DEVICE}, gpus={torch.cuda.device_count()}")
    print("Paste the URL & Token into Vynara Pro → Settings → Hunyuan3D 2.1")
    print("=" * 64 + "\n", flush=True)
    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="warning")
