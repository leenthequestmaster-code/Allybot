#!/usr/bin/env python3
"""Upscale anime images with Real-ESRGAN `animevideov3` via ONNX Runtime.

Local replacement for the retired Colab upscale service (PR feat/hd-onnx-local).
Spawned from Node (`src/services/upscaler.ts`) like `whisper-cli` is spawned
for STT: one image in, one PNG out, one JSON line on stdout.

Usage:
    upscale-onnx.py --input IN.png --output OUT.png --model MODEL.onnx
                    [--tile 128] [--pad 16] [--threads 4]

Rules (measured on Hyperion 2026-12-10, EPYC 7551P, onnxruntime 1.32.0):
- Input is capped to 1024 px longest side by the Node caller; this script
  runs whole-image when the longest side is <= 512 px, otherwise tiled
  (tile 128, pad 16, center-crop paste) to bound peak RAM.
- stdout carries exactly one JSON line:
  {"input_px": "WxH", "output_px": "WxH", "tiled": bool,
   "elapsed_ms": int, "model": "animevideov3"}
- Any failure prints to stderr and exits non-zero. Never print the model
  path or image contents to stdout (stdout is parsed as JSON).
"""

import argparse
import json
import sys
import time

import numpy as np
from PIL import Image


def eprint(msg: str) -> None:
    print(msg, file=sys.stderr)


def run_whole(sess, inp_name: str, arr: np.ndarray) -> np.ndarray:
    """arr: float32 NCHW in [0, 1]. Returns float32 NCHW in [0, 1]."""
    res = sess.run(None, {inp_name: arr})[0]
    return np.clip(res[0].transpose(1, 2, 0), 0, 1)


def run_tiled(sess, inp_name: str, arr_chw: np.ndarray, tile: int, pad: int) -> np.ndarray:
    """arr_chw: float32 CHW in [0, 1]. Returns float32 HWC in [0, 1]."""
    _, h, w = arr_chw.shape
    scale = 4
    out = np.zeros((h * scale, w * scale, 3), dtype=np.float32)
    for y0 in range(0, h, tile):
        for x0 in range(0, w, tile):
            x1 = min(x0 + tile, w)
            y1 = min(y0 + tile, h)
            px0 = max(x0 - pad, 0)
            py0 = max(y0 - pad, 0)
            px1 = min(x1 + pad, w)
            py1 = min(y1 + pad, h)
            tile_in = arr_chw[:, py0:py1, px0:px1][None, ...]
            res = sess.run(None, {inp_name: tile_in})[0][0]
            ox0 = (x0 - px0) * scale
            oy0 = (y0 - py0) * scale
            ox1 = ox0 + (x1 - x0) * scale
            oy1 = oy0 + (y1 - y0) * scale
            out[y0 * scale : y1 * scale, x0 * scale : x1 * scale, :] = (
                np.clip(res.transpose(1, 2, 0), 0, 1)[oy0:oy1, ox0:ox1, :]
            )
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="ONNX Real-ESRGAN animevideov3 upscaler")
    ap.add_argument("--input", required=True, help="input PNG path")
    ap.add_argument("--output", required=True, help="output PNG path")
    ap.add_argument("--model", required=True, help="model_fp16.onnx path")
    ap.add_argument("--tile", type=int, default=128, help="tile size for large inputs")
    ap.add_argument("--pad", type=int, default=16, help="tile overlap padding")
    ap.add_argument("--threads", type=int, default=4, help="intra-op threads")
    args = ap.parse_args()

    try:
        img = Image.open(args.input).convert("RGB")
    except Exception as exc:  # noqa: BLE001 - report and exit non-zero
        eprint(f"cannot read input image: {exc}")
        return 2
    width, height = img.size

    try:
        import onnxruntime as ort
    except ImportError:
        eprint("onnxruntime is not installed (pip install onnxruntime)")
        return 3

    so = ort.SessionOptions()
    so.intra_op_num_threads = args.threads
    so.inter_op_num_threads = 1
    try:
        sess = ort.InferenceSession(args.model, sess_options=so, providers=["CPUExecutionProvider"])
    except Exception as exc:  # noqa: BLE001 - report and exit non-zero
        eprint(f"cannot load model: {exc}")
        return 3
    inp_name = sess.get_inputs()[0].name

    arr = np.asarray(img).astype(np.float32) / 255.0
    tiled = max(width, height) > 512
    t0 = time.perf_counter()
    try:
        if tiled:
            chw = np.transpose(arr, (2, 0, 1))
            out = run_tiled(sess, inp_name, chw, args.tile, args.pad)
        else:
            nchw = np.transpose(arr, (2, 0, 1))[None, ...]
            out = run_whole(sess, inp_name, nchw)
    except Exception as exc:  # noqa: BLE001 - report and exit non-zero
        eprint(f"inference failed: {exc}")
        return 4
    elapsed_ms = int((time.perf_counter() - t0) * 1000)

    out_img = Image.fromarray((out * 255.0).astype(np.uint8))
    try:
        out_img.save(args.output, format="PNG")
    except Exception as exc:  # noqa: BLE001 - report and exit non-zero
        eprint(f"cannot write output image: {exc}")
        return 5

    ow, oh = out_img.size
    print(
        json.dumps(
            {
                "input_px": f"{width}x{height}",
                "output_px": f"{ow}x{oh}",
                "tiled": tiled,
                "elapsed_ms": elapsed_ms,
                "model": "animevideov3",
            }
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
