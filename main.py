from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, UploadFile, File
from fastapi.responses import HTMLResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from pathlib import Path
import uuid
import re
import os
from typing import Dict
import secrets
import time
import asyncio
import json
import urllib.parse
import urllib.request

BASE = Path(__file__).resolve().parent
app = FastAPI(title="WatchTogether")

@app.middleware("http")
async def youtube_referrer_policy(request, call_next):
    response = await call_next(request)
    # YouTube embedded playback requires a non-empty HTTP Referer.
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response

app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")

UPLOAD_DIR = Path(os.environ.get("UPLOAD_DIR", str(BASE / "uploads"))).resolve()
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
MAX_UPLOAD_SIZE = 500 * 1024 * 1024  # 500 MB
ALLOWED_VIDEO_TYPES = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".ogv": "video/ogg",
    ".ogg": "video/ogg",
    ".mov": "video/quicktime",
    ".m4v": "video/mp4",
}

rooms: Dict[str, dict] = {}
connections: Dict[str, list[WebSocket]] = {}
STICKERS = {"cats-together", "heart-bear", "close-kitten", "sleepy-cat"}

class CreateRoom(BaseModel):
    nickname: str = "Гость"

def new_room():
    code = secrets.token_urlsafe(5).replace("-", "").replace("_", "")[:7].upper()
    rooms[code] = {
        "media": {"url": "", "kind": "empty", "title": ""},
        "playing": False, "time": 0.0, "updated": time.time(),
        "host": "", "members": [], "chat": []
    }
    connections[code] = []
    return code

@app.get("/", response_class=HTMLResponse)
async def home():
    return (BASE / "static" / "index.html").read_text(encoding="utf-8")

@app.post("/api/rooms")
async def create_room(data: CreateRoom):
    nickname = (data.nickname or "Гость").strip()[:24] or "Гость"
    code = new_room()
    rooms[code]["host"] = nickname
    return {"code": code, "url": f"/?room={code}"}

@app.post("/api/upload")
async def upload_video(file: UploadFile = File(...)):
    original_name = Path(file.filename or "video").name
    extension = Path(original_name).suffix.lower()
    if extension not in ALLOWED_VIDEO_TYPES:
        raise HTTPException(400, "Поддерживаются MP4, WebM, OGG, MOV и M4V.")

    stored_name = f"{uuid.uuid4().hex}{extension}"
    destination = UPLOAD_DIR / stored_name
    total_size = 0
    try:
        with destination.open("wb") as output:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total_size += len(chunk)
                if total_size > MAX_UPLOAD_SIZE:
                    raise HTTPException(413, "Файл больше 500 МБ. Выберите видео меньшего размера.")
                output.write(chunk)
    except Exception:
        destination.unlink(missing_ok=True)
        raise
    finally:
        await file.close()

    if total_size == 0:
        destination.unlink(missing_ok=True)
        raise HTTPException(400, "Файл пустой.")

    return {
        "url": f"/uploads/{stored_name}",
        "title": original_name,
        "size": total_size,
        "content_type": ALLOWED_VIDEO_TYPES[extension],
    }


@app.api_route("/uploads/{filename}", methods=["GET", "HEAD"])
async def get_uploaded_video(filename: str):
    # Only generated UUID filenames are served; never accept arbitrary filesystem paths.
    if not re.fullmatch(r"[a-f0-9]{32}\.(mp4|webm|ogv|ogg|mov|m4v)", filename, re.IGNORECASE):
        raise HTTPException(404, "Файл не найден")
    path = UPLOAD_DIR / filename
    if not path.is_file():
        raise HTTPException(404, "Видео больше недоступно на сервере")
    media_type = ALLOWED_VIDEO_TYPES.get(path.suffix.lower(), "application/octet-stream")
    return FileResponse(
        path,
        media_type=media_type,
        filename=filename,
        content_disposition_type="inline",
        headers={"Accept-Ranges": "bytes", "Cache-Control": "public, max-age=3600"},
    )


@app.get("/api/rooms/{code}")
async def room_info(code: str):
    code = code.upper()
    if code not in rooms:
        raise HTTPException(404, "Комната не найдена")
    r = rooms[code]
    return {"code": code, "media": r["media"], "playing": r["playing"],
            "time": r["time"], "members": r["members"], "chat": r["chat"][-40:]}

async def broadcast(code: str, payload: dict, exclude: WebSocket | None = None):
    dead = []
    for ws in list(connections.get(code, [])):
        if ws is exclude:
            continue
        try:
            await ws.send_json(payload)
        except Exception:
            dead.append(ws)
    for ws in dead:
        if ws in connections.get(code, []):
            connections[code].remove(ws)



def _archive_json(url: str):
    request = urllib.request.Request(url, headers={"User-Agent": "WatchTogether/1.0 (film catalogue)"})
    with urllib.request.urlopen(request, timeout=12) as response:
        return json.loads(response.read().decode("utf-8"))


@app.get("/api/catalog/archive")
async def archive_catalog(q: str = "", page: int = 1):
    query = " ".join((q or "").split())[:80]
    if len(query) < 2:
        raise HTTPException(400, "Введите название фильма (минимум 2 символа).")
    page = max(1, min(int(page or 1), 5))
    # Restrict the built-in catalogue to records explicitly tagged as public domain.
    terms = f'mediatype:movies AND licenseurl:*publicdomain* AND title:({query})'
    params = urllib.parse.urlencode({
        "q": terms, "fl[]": ["identifier", "title", "year", "licenseurl"],
        "rows": 12, "page": page, "output": "json", "sort[]": "downloads desc"
    }, doseq=True)
    try:
        search_data = await asyncio.to_thread(_archive_json, "https://archive.org/advancedsearch.php?" + params)
        docs = search_data.get("response", {}).get("docs", [])
        async def make_item(doc):
            identifier = str(doc.get("identifier", ""))
            if not identifier:
                return None
            try:
                meta = await asyncio.to_thread(_archive_json, "https://archive.org/metadata/" + urllib.parse.quote(identifier, safe=""))
                files = meta.get("files", [])
                candidates = []
                for file in files:
                    name = str(file.get("name", ""))
                    if name.lower().endswith(".mp4") and not file.get("private"):
                        size = int(file.get("size", 0) or 0)
                        source = str(file.get("source", ""))
                        candidates.append((0 if source == "derivative" else 1, 0 if "512kb" not in name.lower() else 1, size, name))
                if not candidates:
                    return None
                candidates.sort()
                filename = candidates[0][3]
                media_url = "https://archive.org/download/" + urllib.parse.quote(identifier, safe="") + "/" + urllib.parse.quote(filename, safe="")
                license_url = str(doc.get("licenseurl", ""))
                return {"id": identifier, "title": str(doc.get("title", identifier)), "year": str(doc.get("year", "")), "url": media_url, "page": "https://archive.org/details/" + urllib.parse.quote(identifier, safe=""), "license": license_url}
            except Exception:
                return None
        items = await asyncio.gather(*(make_item(doc) for doc in docs))
        return {"items": [item for item in items if item], "page": page}
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(502, "Не удалось получить каталог Internet Archive. Попробуйте позже.") from error


@app.websocket("/ws/{code}")
async def websocket_endpoint(ws: WebSocket, code: str):
    code = code.upper()
    if code not in rooms:
        await ws.close(code=4404)
        return
    await ws.accept()
    nickname = (ws.query_params.get("name") or "").strip()[:24] or "Гость"
    connections[code].append(ws)
    r = rooms[code]
    if nickname not in r["members"]:
        r["members"].append(nickname)
    await ws.send_json({"type": "state", "state": {
        "media": r["media"], "playing": r["playing"],
        "time": r["time"] + (time.time() - r["updated"] if r["playing"] else 0),
        "members": r["members"], "chat": r["chat"][-40:]
    }})
    await broadcast(code, {"type": "members", "members": r["members"]})
    try:
        while True:
            msg = await ws.receive_json()
            kind = msg.get("type")
            if kind == "ping":
                await ws.send_json({"type": "pong", "at": time.time()})
                continue
            if kind == "media":
                url = str(msg.get("url", "")).strip()
                title = str(msg.get("title", "Видео"))[:100]
                media_kind = str(msg.get("kind", "direct"))
                if not url or len(url) > 2000:
                    continue
                r["media"] = {"url": url, "kind": media_kind, "title": title}
                r["time"], r["playing"], r["updated"] = 0.0, False, time.time()
                await broadcast(code, {"type": "media", "media": r["media"]})
                await broadcast(code, {"type": "sync", "playing": False, "time": 0})
            elif kind == "control":
                r["time"] = max(0.0, float(msg.get("time", 0)))
                r["playing"] = bool(msg.get("playing", False))
                r["updated"] = time.time()
                await broadcast(code, {"type": "sync", "playing": r["playing"], "time": r["time"]}, exclude=ws)
            elif kind == "chat":
                text = str(msg.get("text", "")).strip()[:500]
                if text:
                    item = {"kind": "text", "name": nickname, "text": text, "at": time.strftime("%H:%M")}
                    r["chat"].append(item)
                    r["chat"] = r["chat"][-100:]
                    await broadcast(code, {"type": "chat", "item": item})
            elif kind == "sticker":
                sticker = str(msg.get("sticker", ""))
                if sticker in STICKERS:
                    item = {"kind": "sticker", "name": nickname, "sticker": sticker, "at": time.strftime("%H:%M")}
                    r["chat"].append(item)
                    r["chat"] = r["chat"][-100:]
                    await broadcast(code, {"type": "chat", "item": item})
    except WebSocketDisconnect:
        pass
    finally:
        if ws in connections.get(code, []):
            connections[code].remove(ws)
        if nickname in r["members"]:
            r["members"].remove(nickname)
        await broadcast(code, {"type": "members", "members": r["members"]})
