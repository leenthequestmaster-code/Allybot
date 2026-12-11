#!/usr/bin/env python3
"""Sidecar generation gambar lewat permukaan web gemini.google.com/image.

Ditulis sendiri untuk Allybot (bukan vendor skrip pihak ketiga). Protokol
request mengikuti audit koordinator 2026-12-11 atas references/web-protocol.md
skill pihak ketiga (build web 2026-12-08, terverifikasi live pembuat skill
2026-12-09):

- POST StreamGenerate yang sama dengan chat, dengan inner[49]=14
  (FEATURE_MODE_IMAGE_GENERATION), inner[55]=[[aspect_option, 65]],
  inner[0][9][6][1]=[null, aspect, 2, 1], header Referer
  https://gemini.google.com/image, dan sesi dibuka dari /image.
- Aspect option id: 9:16=59, 3:4=60, 1:1=61, 4:3=62, 16:9=63.
  Format image=65 / enum 2 (GIF=64/1 tidak dipakai).
- Nilai ``aspect`` pada inner[0][9][6][1] adalah STRING rasio
  (mis. "16:9"), bukan aspect option id numerik; option id hanya di
  inner[55]. Tanpa aspect pun format image tetap ditulis
  (inner[55]=[[65]], inner[0][9][6][1]=[null, null, 2, 1]).
- Cookie jar menghormati domain tiap entri file Cookie-Editor
  (.google.com vs host-only gemini.google.com, termasuk nama duplikat
  antar-domain seperti COMPASS) dengan secure=True, meniru cara skrip
  referensi terverifikasi memasang cookies. Meratakan semua cookie ke
  domain "google.com" terbukti membuat unduhan gambar hasil 403
  (retest 2026-12-11) walau generation sukses.
- Unduhan gambar lewat AsyncSession live yang sama dengan generation
  (client.client diteruskan eksplisit ke image.save), bukan sesi baru.

Kontrak proses:
- stdin: satu JSON {prompt, aspectRatio?, transparent?, referencePaths[],
  outputPath, cookiesPath, timeoutSeconds}.
- stdout: SATU baris JSON {ok: true, model} atau
  {ok: false, errorKind, message}. Nilai cookies dan prompt tidak pernah
  dicetak; pesan refusal boleh memuat cuplikan teks model maks 200 char.
- Exit code 0 untuk semua hasil terstruktur; non-zero hanya crash tak
  terduga di luar penanganan.

Cookies file adalah kata sandi akun Google: file ini hanya membacanya,
tidak pernah mencetak nilainya, dan cache refresh cookie diarahkan ke
direktori privat di samping cookies file.
"""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import json
import os
import re
import sys
from pathlib import Path

# --- Konstanta protokol /image (build web 2026-12-08) -----------------------
IMAGE_SURFACE_URL = "https://gemini.google.com/image"
APP_SURFACE_URL = "https://gemini.google.com/app"
FEATURE_MODE_IMAGE_GENERATION = 14
IMAGE_FORMAT_OPTION = 65  # GIF = 64, tidak dipakai
IMAGE_FORMAT_ENUM = 2  # GIF = 1, tidak dipakai
ASPECT_OPTION_IDS = {
    "9:16": 59,
    "3:4": 60,
    "1:1": 61,
    "4:3": 62,
    "16:9": 63,
}
COOKIE_CACHE_DIRNAME = ".gemini-image-cookie-cache"
SIGN_IN_BUILD_MARKER = "identityfrontend"
# Teks model saat sesi signed-out (temuan tes terisolasi 2026-12-11):
# respons tanpa gambar berisi ajakan sign in, bukan penolakan konten.
SIGNED_OUT_TEXT_RE = re.compile(
    r"signed[-\s]?out|sign[-\s]?in|unauthenticated", re.IGNORECASE
)

# Budget init sesi jauh lebih pendek dari timeout generation: cookies yang
# tidak diterima membuat client.init() hang (temuan retest 2026-12-11),
# dan fallback ke Flow tidak boleh menunggu timeout request penuh.
INIT_TIMEOUT_SECONDS = 30.0

ERROR_KINDS = ("auth", "limit", "timeout", "refusal", "dependency", "unknown", "invalid-reference")


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def fail(kind: str, message: str) -> dict:
    if kind not in ERROR_KINDS:
        kind = "unknown"
    return {"ok": False, "errorKind": kind, "message": message[:300]}


def load_cookie_entries(cookies_path: Path) -> list[dict]:
    """Muat entri cookies tanpa mencetak nilai apa pun.

    Domain dan path tiap entri dipertahankan apa adanya: file gabungan
    google.com + gemini.google.com memuat cookie host-only
    (gemini.google.com) di samping domain cookie (.google.com), dan nama
    yang sama bisa muncul di dua domain dengan nilai berbeda. Meratakan
    ke dict nama->nilai membuang duplikat itu dan memasang semua cookie
    di satu domain, yang terbukti memicu 403 saat unduhan gambar.

    Format yang diterima:
    - Cookie-Editor JSON list: [{"name": ..., "value": ..., "domain": ...}]
    - dict nama -> nilai, mis. {"__Secure-1PSID": ..., "__Secure-1PSIDTS": ...}
      (tanpa domain: dipasang di .google.com seperti default library)
    - dict {"cookies": [...list Cookie-Editor...]}
    """
    raw = json.loads(cookies_path.read_text(encoding="utf-8"))
    entries: list[dict] = []
    raw_entries = raw.get("cookies") if isinstance(raw, dict) else raw
    if isinstance(raw_entries, list):
        for entry in raw_entries:
            if not isinstance(entry, dict):
                continue
            name = entry.get("name")
            value = entry.get("value")
            if not (isinstance(name, str) and isinstance(value, str) and value):
                continue
            domain = entry.get("domain")
            path = entry.get("path")
            entries.append(
                {
                    "name": name,
                    "value": value,
                    "domain": domain if isinstance(domain, str) and domain else ".google.com",
                    "path": path if isinstance(path, str) and path else "/",
                }
            )
    elif isinstance(raw, dict):
        for name, value in raw.items():
            if isinstance(name, str) and isinstance(value, str) and value:
                entries.append(
                    {"name": name, "value": value, "domain": ".google.com", "path": "/"}
                )
    return entries


def load_cookies(cookies_path: Path) -> dict:
    """Dict nama -> nilai (entri terakhir menang); hanya untuk lookup PSID."""
    return {e["name"]: e["value"] for e in load_cookie_entries(cookies_path)}


def cookie_value(entries: list[dict], name: str) -> str | None:
    for entry in entries:
        if entry["name"] == name:
            return entry["value"]
    return None


def normalize_cookie_cache(cache_dir: Path) -> None:
    """Perbaiki cache refresh cookie warisan jar lama, tanpa mencetak nilai.

    Sidecar lama memasang semua cookie di domain "google.com", dan
    library menyimpan domain itu apa adanya ke cache. Cache dicoba
    library SEBELUM cookies file dan dilapis di atas jar dasar, jadi
    entri "google.com" warisan akan jadi duplikat nama yang sama di
    domain berbeda (mis. dua __Secure-1PSIDTS) di sesi live. Samakan
    domain warisan itu ke ".google.com" supaya entri cache (yang bisa
    memuat PSIDTS hasil rotasi terbaru) menimpa entri file secara
    bersih, lalu dedupe per (nama, domain, path), entri terakhir menang.
    """
    try:
        cache_files = list(cache_dir.glob(".cached_cookies_*.json"))
    except OSError:
        return
    for cache_file in cache_files:
        try:
            data = json.loads(cache_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, list):
            continue
        deduped: dict[tuple, dict] = {}
        for entry in data:
            if not isinstance(entry, dict):
                continue
            name = entry.get("name")
            value = entry.get("value")
            if not (isinstance(name, str) and isinstance(value, str) and value):
                continue
            domain = entry.get("domain")
            if domain == "google.com":
                domain = ".google.com"
            if not (isinstance(domain, str) and domain):
                domain = ".google.com"
            path = entry.get("path")
            if not (isinstance(path, str) and path):
                path = "/"
            normalized = dict(entry)
            normalized["domain"] = domain
            normalized["path"] = path
            deduped[(name, domain, path)] = normalized
        try:
            cache_file.write_text(json.dumps(list(deduped.values())), encoding="utf-8")
            os.chmod(cache_file, 0o600)
        except OSError:
            continue


def _ensure_list_slot(container: list, index: int) -> list:
    """Pastikan container[index] adalah list (perpanjang dengan None)."""
    while len(container) <= index:
        container.append(None)
    if not isinstance(container[index], list):
        container[index] = []
    return container[index]


def patch_inner_payload(inner: list, aspect_ratio: str | None) -> list:
    """Bentuk inner payload StreamGenerate menjadi request mode /image.

    inner[55] memuat composer option id ([[aspect_option, 65]], atau
    [[65]] tanpa aspect); inner[0][9][6][1] memuat
    [null, aspect_string_atau_null, format_enum, count].
    """
    while len(inner) <= 55:
        inner.append(None)
    inner[49] = FEATURE_MODE_IMAGE_GENERATION
    options = [IMAGE_FORMAT_OPTION]
    if aspect_ratio is not None:
        options.insert(0, ASPECT_OPTION_IDS[aspect_ratio])
    inner[55] = [options]
    head = _ensure_list_slot(inner, 0)
    slot9 = _ensure_list_slot(head, 9)
    while len(slot9) <= 6:
        slot9.append(None)
    slot9[6] = [None, [None, aspect_ratio, IMAGE_FORMAT_ENUM, 1]]
    return inner


def patch_request_data(data, aspect_ratio: str | None):
    """Patch field f.req pada body request (dict form atau string urlencoded).

    Mengembalikan data baru; data yang tidak dikenali dikembalikan apa adanya
    supaya request non-StreamGenerate tidak rusak.
    """
    if isinstance(data, dict) and isinstance(data.get("f.req"), str):
        patched = _patch_freq(data["f.req"], aspect_ratio)
        if patched is None:
            return data
        new_data = dict(data)
        new_data["f.req"] = patched
        return new_data
    if isinstance(data, str) and "f.req=" in data:
        from urllib.parse import parse_qsl, urlencode

        pairs = parse_qsl(data, keep_blank_values=True)
        changed = False
        new_pairs = []
        for key, value in pairs:
            if key == "f.req":
                patched = _patch_freq(value, aspect_ratio)
                if patched is not None:
                    value = patched
                    changed = True
            new_pairs.append((key, value))
        return urlencode(new_pairs) if changed else data
    return data


def _patch_freq(freq: str, aspect_ratio: str | None) -> str | None:
    try:
        outer = json.loads(freq)
    except (ValueError, TypeError):
        return None
    if not isinstance(outer, list) or len(outer) < 2:
        return None
    inner_raw = outer[1]
    if isinstance(inner_raw, str):
        try:
            inner = json.loads(inner_raw)
        except ValueError:
            return None
        if not isinstance(inner, list):
            return None
        outer[1] = json.dumps(patch_inner_payload(inner, aspect_ratio))
    elif isinstance(inner_raw, list):
        outer[1] = patch_inner_payload(inner_raw, aspect_ratio)
    else:
        return None
    return json.dumps(outer)


class SurfacePatch:
    """Patch AsyncSession curl_cffi selama satu request generation.

    - Request StreamGenerate: body dibentuk jadi mode /image + Referer /image.
    - Fetch permukaan /app saat init sesi dialihkan ke /image supaya sesi
      dibuka dari permukaan gambar.
    Patch bersifat idempoten dan selalu dipulihkan saat keluar konteks.
    """

    def __init__(self, aspect_ratio: str | None):
        self.aspect_ratio = aspect_ratio
        self._originals: dict = {}

    def _prepare(self, url, kwargs: dict):
        url_str = str(url)
        headers = dict(kwargs.get("headers") or {})
        # HANYA StreamGenerate yang dibentuk ulang, persis skrip referensi
        # terverifikasi. RPC BardChatUi lain (batchexecute: sync activity
        # sebelum upload referensi, kuota, unduhan) harus lewat apa adanya
        # dengan Referer bawaan library; mem-patch-nya ikut mengubah
        # konteks sesi di luar request generation.
        if "StreamGenerate" in url_str:
            headers["Referer"] = IMAGE_SURFACE_URL
            kwargs["headers"] = headers
            if "data" in kwargs:
                kwargs["data"] = patch_request_data(kwargs["data"], self.aspect_ratio)
            return url, kwargs
        if url_str.rstrip("/") == APP_SURFACE_URL:
            headers.setdefault("Referer", IMAGE_SURFACE_URL)
            kwargs["headers"] = headers
            return IMAGE_SURFACE_URL, kwargs
        return url, kwargs

    def __enter__(self):
        from curl_cffi.requests import AsyncSession

        patch = self

        if hasattr(AsyncSession, "stream"):
            original_stream = AsyncSession.stream
            self._originals["stream"] = original_stream

            def patched_stream(session, method, url, *args, **kwargs):
                url, kwargs = patch._prepare(url, kwargs)
                return original_stream(session, method, url, *args, **kwargs)

            AsyncSession.stream = patched_stream

        if hasattr(AsyncSession, "request"):
            original_request = AsyncSession.request
            self._originals["request"] = original_request

            async def patched_request(session, method, url, *args, **kwargs):
                url, kwargs = patch._prepare(url, kwargs)
                return await original_request(session, method, url, *args, **kwargs)

            AsyncSession.request = patched_request

        return self

    def __exit__(self, *exc):
        from curl_cffi.requests import AsyncSession

        for name, original in self._originals.items():
            setattr(AsyncSession, name, original)
        self._originals.clear()
        return False


def _model_name(model) -> str:
    for attr in ("name", "model_name", "id"):
        value = getattr(model, attr, None)
        if isinstance(value, str) and value:
            return value
    return str(model)


async def select_model(client):
    """Pilih model yang namanya mengandung 'hydrogen' bila tersedia."""
    candidates = None
    list_models = getattr(client, "list_models", None)
    if callable(list_models):
        try:
            result = list_models()
            if inspect.isawaitable(result):
                result = await result
            candidates = result
        except Exception:
            candidates = None
    if candidates is None:
        candidates = getattr(client, "models", None)
    if isinstance(candidates, dict):
        candidates = list(candidates.values())
    if not candidates:
        return None
    for model in candidates:
        if getattr(model, "is_available", True) is False:
            continue
        if "hydrogen" in _model_name(model).lower():
            return model
    return None


def looks_like_signed_out_text(text: str) -> bool:
    return bool(SIGNED_OUT_TEXT_RE.search(text or ""))


def looks_like_image_file(path: Path) -> bool:
    """Magic bytes PNG/JPEG/WebP/GIF; ekstensi saja tidak cukup karena
    library menebak mime upload dari nama file — file .bin/.jpg berisi
    bukan gambar ter-upload sebagai octet-stream dan server membalas
    error generik ("I encountered an error...") alih-alih mengedit."""
    try:
        head = path.read_bytes()[:16]
    except OSError:
        return False
    return (
        head.startswith(b"\x89PNG\r\n\x1a\n")
        or head.startswith(b"\xff\xd8\xff")
        or head.startswith((b"GIF87a", b"GIF89a"))
        or (head[:4] == b"RIFF" and head[8:12] == b"WEBP")
    )


def classify_no_image_text(text: str) -> dict:
    """Klasifikasikan respons tanpa gambar: signed-out = auth, bukan refusal."""
    snippet = " ".join(str(text or "").split())[:200]
    if looks_like_signed_out_text(snippet):
        return fail("auth", "Gemini session is signed out.")
    if snippet:
        return fail("refusal", f"No image returned. Model said: {snippet}")
    return fail("unknown", "No image returned.")


def looks_like_sign_in_page(client) -> bool:
    for attr in ("build_label", "_build_label", "buildLabel"):
        value = getattr(client, attr, None)
        if isinstance(value, str) and SIGN_IN_BUILD_MARKER in value:
            return True
    return False


def init_timeout_budget(remaining_seconds: float) -> float:
    """Budget init sesi: maks INIT_TIMEOUT_SECONDS, terikat sisa timeout total.

    Sisa waktu sesudah init tetap milik generation, jadi sesi yang tidak
    diterima gagal cepat ke fallback, bukan memakan seluruh timeout request.
    """
    return max(1.0, min(INIT_TIMEOUT_SECONDS, remaining_seconds))


async def prepare_client(client, budget_seconds: float):
    """Init sesi + cek signed-out + pilih model dalam satu budget pendek.

    Mengembalikan (model, None) bila sesi siap, atau (None, fail_dict).
    Timeout init dipetakan ke auth: cookies yang tidak diterima membuat
    init() hang, bukan error cepat, dan sesi seperti itu memang tidak bisa
    dipakai generation. Pesan bersih, snippet/cookies tidak diteruskan.
    """
    loop = asyncio.get_running_loop()
    deadline = loop.time() + budget_seconds

    def left() -> float:
        return max(0.01, deadline - loop.time())

    try:
        await asyncio.wait_for(
            client.init(timeout=left(), auto_refresh=True), timeout=left()
        )
    except (asyncio.TimeoutError, TimeoutError):
        return None, fail(
            "auth", "Gemini session could not be authenticated in time."
        )
    except Exception as exc:
        classified = classify_exception(exc)
        if classified["errorKind"] == "timeout":
            return None, fail(
                "auth", "Gemini session could not be authenticated in time."
            )
        return None, classified
    if looks_like_sign_in_page(client):
        return None, fail("auth", "Gemini session is signed out.")
    try:
        model = await asyncio.wait_for(select_model(client), timeout=left())
    except (asyncio.TimeoutError, TimeoutError):
        return None, fail(
            "auth", "Gemini session could not be authenticated in time."
        )
    return model, None


def install_cookies(client, entries: list[dict]) -> None:
    """Pasang cookie jar per-domain persis seperti file sumbernya.

    secure=True untuk semua entri (cara skrip referensi terverifikasi);
    cookie non-secure di file (APISID/HSID/SID dll.) tetap terkirim di
    HTTPS, dan tidak ada jalur HTTP polos di sidecar ini.
    """
    try:
        from curl_cffi import Cookies
    except ImportError:
        from curl_cffi.requests import Cookies

    jar = Cookies()
    for entry in entries:
        jar.set(
            entry["name"],
            entry["value"],
            domain=entry["domain"],
            path=entry["path"],
            secure=True,
        )
    client._cookies = jar


async def save_first_image(image, output_path: Path, session=None) -> bool:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    # Unduh lewat AsyncSession live yang sama dengan generation (cookie
    # jar + TLS fingerprint yang sama), diteruskan eksplisit supaya tidak
    # bergantung pada atribut client yang ditempel library ke objek gambar.
    if session is not None:
        result = image.save(str(output_path.parent), output_path.name, client=session)
    else:
        result = image.save(str(output_path.parent), output_path.name)
    if inspect.isawaitable(result):
        await result
    if output_path.exists() and output_path.stat().st_size > 0:
        return True
    # Beberapa versi library menambahkan ekstensi sendiri; ambil file
    # se-stem terbaru di direktori output lalu normalisasi namanya.
    siblings = [
        p
        for p in output_path.parent.glob(output_path.stem + ".*")
        if p.is_file() and p.stat().st_size > 0
    ]
    if not siblings:
        return False
    newest = max(siblings, key=lambda p: p.stat().st_mtime)
    if newest != output_path:
        newest.replace(output_path)
    return output_path.exists() and output_path.stat().st_size > 0


def classify_exception(exc: BaseException) -> dict:
    name = type(exc).__name__
    lowered = name.lower()
    if isinstance(exc, (asyncio.TimeoutError, TimeoutError)):
        return fail("timeout", "Gemini image request timed out.")
    if "usagelimit" in lowered or "ratelimit" in lowered or "quota" in lowered:
        return fail("limit", "Gemini usage limit reached.")
    if "auth" in lowered or "unauthorized" in lowered or "forbidden" in lowered:
        return fail("auth", "Gemini session authentication failed.")
    if looks_like_signed_out_text(str(exc)):
        return fail("auth", "Gemini session is signed out.")
    if isinstance(exc, ImportError):
        return fail("dependency", "gemini-webapi dependency is not installed.")
    # Pesan exception mentah tidak diteruskan: bisa memuat prompt/cookies.
    return fail("unknown", f"Gemini image request failed ({name}).")


async def run(request: dict) -> dict:
    prompt = request.get("prompt")
    output_path_raw = request.get("outputPath")
    cookies_path_raw = request.get("cookiesPath")
    if not isinstance(prompt, str) or not prompt.strip():
        return fail("unknown", "Prompt is empty.")
    if not isinstance(output_path_raw, str) or not output_path_raw:
        return fail("unknown", "outputPath is missing.")
    if not isinstance(cookies_path_raw, str) or not cookies_path_raw:
        return fail("auth", "Cookies path is missing.")

    aspect_ratio = request.get("aspectRatio")
    if aspect_ratio is not None:
        aspect_ratio = str(aspect_ratio)
        if aspect_ratio not in ASPECT_OPTION_IDS:
            return fail("unknown", "Unsupported aspect ratio.")

    reference_paths = request.get("referencePaths") or []
    if not isinstance(reference_paths, list):
        return fail("unknown", "referencePaths must be a list.")
    references = [str(p) for p in reference_paths[:14]]
    for ref in references:
        if not Path(ref).is_file():
            return fail("invalid-reference", "Reference image file is missing.")
        if not looks_like_image_file(Path(ref)):
            return fail(
                "invalid-reference",
                "Reference file is not a supported image (PNG/JPEG/WebP/GIF).",
            )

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

    # Cache refresh cookie di direktori privat samping cookies file.
    cache_dir = cookies_path.resolve().parent / COOKIE_CACHE_DIRNAME
    try:
        cache_dir.mkdir(mode=0o700, exist_ok=True)
        os.chmod(cache_dir, 0o700)
    except OSError:
        pass
    normalize_cookie_cache(cache_dir)
    os.environ["GEMINI_COOKIE_PATH"] = str(cache_dir)

    timeout_seconds = request.get("timeoutSeconds") or 90
    try:
        timeout_seconds = float(timeout_seconds)
    except (TypeError, ValueError):
        timeout_seconds = 90.0
    timeout_seconds = max(5.0, min(timeout_seconds, 300.0))
    deadline = asyncio.get_running_loop().time() + timeout_seconds

    def remaining() -> float:
        return max(1.0, deadline - asyncio.get_running_loop().time())

    try:
        from gemini_webapi import GeminiClient
    except ImportError:
        return fail("dependency", "gemini-webapi dependency is not installed.")

    output_path = Path(output_path_raw)
    client = None
    try:
        with SurfacePatch(aspect_ratio):
            client = GeminiClient(psid, psidts)
            install_cookies(client, cookie_entries)
            # Init dibatasi budget pendek; sisa timeout total tetap untuk
            # generation di bawah, tidak ikut terpotong budget init.
            model, init_error = await prepare_client(
                client, init_timeout_budget(remaining())
            )
            if init_error is not None:
                return init_error
            generate_kwargs = {"model": model}
            if references:
                generate_kwargs["files"] = references
            response = await asyncio.wait_for(
                client.generate_content(prompt, **generate_kwargs),
                timeout=remaining(),
            )
            images = getattr(response, "images", None) or []
            # Gambar hasil generation didahulukan dari web image: hanya
            # GeneratedImage yang punya jalur unduhan full-size via RPC.
            images = sorted(
                images, key=lambda img: type(img).__name__ != "GeneratedImage"
            )
            if not images:
                text = getattr(response, "text", "") or ""
                return classify_no_image_text(str(text))
            saved = await asyncio.wait_for(
                save_first_image(
                    images[0], output_path, session=getattr(client, "client", None)
                ),
                timeout=remaining(),
            )
            if not saved:
                return fail("unknown", "Generated image could not be saved.")
            return {"ok": True, "model": _model_name(model) if model is not None else None}
    except Exception as exc:  # hasil terstruktur, bukan crash
        return classify_exception(exc)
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
