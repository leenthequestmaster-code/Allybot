#!/usr/bin/env python3
"""Sidecar pemahaman media (chat multimodal) lewat sesi web Gemini.

Keputusan Vallen 2026-12-11: jalur cookies jadi utama untuk memahami
gambar/video/file audio (BUKAN voice note)/dokumen; Flash-Lite turun
jadi fallback gambar. Bukti tes terisolasi 2026-12-11 (4 media lolos,
3-8 kredit/request, init 3,5 dtk, TANPA SurfacePatch image).

Kenapa file saudara, bukan memperluas gemini_image_sidecar.py:
- Cookie jar per-domain, budget init 30 dtk, klasifikasi error, dan
  normalisasi cache diimpor apa adanya dari sidecar image — satu sumber
  kebenaran, persis pola yang terverifikasi produksi.
- Sidecar image yang sudah terbukti (generation + unduhan) tidak diubah
  sama sekali: nol risiko regresi generation.
- Mode chat TIDAK memakai SurfacePatch /image (patch itu khusus mode
  generation; tes multimodal lolos tanpa patch).

Kontrak proses:
- stdin: satu JSON {prompt, mediaPaths[], cookiesPath, timeoutSeconds}.
- stdout: SATU baris JSON {ok: true, text, model} atau
  {ok: false, errorKind, message} dengan errorKind salah satu dari
  auth/limit/timeout/refusal/dependency/invalid-media/unknown.
  Nilai cookies dan prompt tidak pernah dicetak.
- Exit code 0 untuk semua hasil terstruktur.

Format: library gemini-webapi 2.1.1 tidak punya whitelist ekstensi —
upload_file menebak mime dari NAMA file (mimetypes.guess_type, fallback
application/octet-stream). Karena itu ekstensi file temp dari sisi
TypeScript wajib benar, dan sidecar ini menolak ekstensi di luar
allowlist yang mime-nya jelas + realistis dari WhatsApp. Yang terbukti
live 2026-12-11: gambar, audio ogg, video mp4, PDF.
"""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import json
import os
import sys
from pathlib import Path

# Jangan tinggalkan __pycache__ di checkout produksi saat mengimpor
# sidecar saudara (produksi harus tetap bersih).
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from gemini_image_sidecar import (  # noqa: E402
    COOKIE_CACHE_DIRNAME,
    classify_exception,
    cookie_value,
    init_timeout_budget,
    install_cookies,
    load_cookie_entries,
    looks_like_signed_out_text,
    normalize_cookie_cache,
    prepare_client,
)

ERROR_KINDS = (
    "auth",
    "limit",
    "timeout",
    "refusal",
    "dependency",
    "invalid-media",
    "unknown",
)

MAX_MEDIA_FILES = 4
MAX_MEDIA_BYTES_EACH = 20 * 1024 * 1024
MAX_MEDIA_BYTES_TOTAL = 32 * 1024 * 1024
MAX_PROMPT_CHARS = 8_000
MAX_TEXT_CHARS = 12_000

# Ekstensi yang mime-nya ditebak benar oleh mimetypes library dan
# realistis datang dari WhatsApp. Di luar ini: tolak jujur di sini,
# jangan upload sebagai octet-stream yang dibalas error generik server.
ALLOWED_EXTENSIONS = {
    # gambar
    ".png", ".jpg", ".jpeg", ".webp", ".gif",
    # video
    ".mp4", ".mov", ".webm", ".3gp",
    # file audio (bukan voice note)
    ".mp3", ".m4a", ".ogg", ".opus", ".wav", ".aac",
    # dokumen
    ".pdf", ".txt",
}


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def fail(kind: str, message: str) -> dict:
    if kind not in ERROR_KINDS:
        kind = "unknown"
    return {"ok": False, "errorKind": kind, "message": message[:300]}


def validate_media_paths(raw_paths) -> tuple[list[str], dict | None]:
    """Validasi daftar file media; kembalikan (paths, error_or_None)."""
    if not isinstance(raw_paths, list) or not raw_paths:
        return [], fail("invalid-media", "No media file provided.")
    if len(raw_paths) > MAX_MEDIA_FILES:
        return [], fail("invalid-media", "Too many media files.")
    paths: list[str] = []
    total = 0
    for raw in raw_paths:
        path = Path(str(raw))
        if path.suffix.lower() not in ALLOWED_EXTENSIONS:
            return [], fail("invalid-media", "Unsupported media format.")
        if not path.is_file():
            return [], fail("invalid-media", "Media file is missing.")
        size = path.stat().st_size
        if size <= 0:
            return [], fail("invalid-media", "Media file is empty.")
        if size > MAX_MEDIA_BYTES_EACH:
            return [], fail("invalid-media", "Media file is too large.")
        total += size
        if total > MAX_MEDIA_BYTES_TOTAL:
            return [], fail("invalid-media", "Media files are too large in total.")
        paths.append(str(path))
    return paths, None


def classify_response_text(text: str) -> dict:
    """Teks model adalah produknya; kosong/signed-out yang jadi error.

    Penolakan konten yang ditulis model sebagai teks diteruskan apa
    adanya sebagai jawaban jujur (bukan error) — sama seperti chat.
    """
    cleaned = str(text or "").strip()
    if looks_like_signed_out_text(cleaned):
        return fail("auth", "Gemini session is signed out.")
    if not cleaned:
        return fail("refusal", "No answer was returned for this media.")
    return {"ok": True, "text": cleaned[:MAX_TEXT_CHARS]}


async def run(request: dict) -> dict:
    prompt = request.get("prompt")
    cookies_path_raw = request.get("cookiesPath")
    if not isinstance(prompt, str) or not prompt.strip():
        return fail("unknown", "Prompt is empty.")
    if len(prompt) > MAX_PROMPT_CHARS:
        return fail("unknown", "Prompt is too long.")
    if not isinstance(cookies_path_raw, str) or not cookies_path_raw:
        return fail("auth", "Cookies path is missing.")

    media_paths, media_error = validate_media_paths(request.get("mediaPaths"))
    if media_error is not None:
        return media_error

    cookies_path = Path(cookies_path_raw)
    if not cookies_path.is_file():
        return fail("auth", "Cookies file not found.")
    try:
        cookie_entries = load_cookie_entries(cookies_path)
    except (OSError, ValueError):
        return fail("auth", "Cookies file could not be parsed.")

    psid = cookie_value(cookie_entries, "__Secure-1PSID")
    psidts = cookie_value(cookie_entries, "__Secure-1PSIDTS")
    if not psid:
        return fail("auth", "Cookies file is missing the session cookie.")

    # Cache refresh cookie di direktori privat samping cookies file,
    # sama persis dengan sidecar image (jar + cache yang sama).
    cache_dir = cookies_path.resolve().parent / COOKIE_CACHE_DIRNAME
    try:
        cache_dir.mkdir(mode=0o700, exist_ok=True)
        os.chmod(cache_dir, 0o700)
    except OSError:
        pass
    normalize_cookie_cache(cache_dir)
    os.environ["GEMINI_COOKIE_PATH"] = str(cache_dir)

    timeout_seconds = request.get("timeoutSeconds") or 115
    try:
        timeout_seconds = float(timeout_seconds)
    except (TypeError, ValueError):
        timeout_seconds = 115.0
    timeout_seconds = max(5.0, min(timeout_seconds, 300.0))
    deadline = asyncio.get_running_loop().time() + timeout_seconds

    def remaining() -> float:
        return max(1.0, deadline - asyncio.get_running_loop().time())

    try:
        from gemini_webapi import GeminiClient
    except ImportError:
        return fail("dependency", "gemini-webapi dependency is not installed.")

    client = None
    try:
        # TANPA SurfacePatch: mode chat biasa, persis tes 2026-12-11.
        client = GeminiClient(psid, psidts)
        install_cookies(client, cookie_entries)
        # Init dibatasi budget pendek (30 dtk pola existing); sisa
        # timeout total tetap untuk upload + jawaban.
        model, init_error = await prepare_client(
            client, init_timeout_budget(remaining())
        )
        if init_error is not None:
            # prepare_client memakai kosakata sidecar image; petakan
            # kind di luar kontrak multimodal ke unknown.
            kind = init_error.get("errorKind")
            return fail(kind if kind in ERROR_KINDS else "unknown",
                        str(init_error.get("message") or "Session failed."))
        response = await asyncio.wait_for(
            client.generate_content(prompt, model=model, files=media_paths),
            timeout=remaining(),
        )
        result = classify_response_text(getattr(response, "text", "") or "")
        if result.get("ok") is True:
            name = getattr(model, "name", None) if model is not None else None
            result["model"] = name if isinstance(name, str) and name else None
        return result
    except Exception as exc:  # hasil terstruktur, bukan crash
        classified = classify_exception(exc)
        kind = classified.get("errorKind")
        return fail(kind if kind in ERROR_KINDS else "unknown",
                    str(classified.get("message") or "Request failed."))
    finally:
        if client is not None:
            close = getattr(client, "close", None)
            if callable(close):
                try:
                    result = close()
                    if inspect.isawaitable(result):
                        await result
                except Exception:
                    pass


def main() -> int:
    try:
        request = json.loads(sys.stdin.read())
    except ValueError:
        emit(fail("unknown", "Invalid JSON input."))
        return 0
    if not isinstance(request, dict):
        emit(fail("unknown", "Input must be a JSON object."))
        return 0
    # Library tidak boleh mengotori stdout: satu baris JSON saja di stdout.
    with contextlib.redirect_stdout(sys.stderr):
        result = asyncio.run(run(request))
    emit(result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
