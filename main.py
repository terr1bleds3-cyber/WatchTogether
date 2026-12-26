from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, UploadFile, File
from fastapi.responses import HTMLResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from pathlib import Path
import uuid
import re
import os
import math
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
        "host": "", "members": [], "chat": [], "revision": 0,
        "http_clients": {}, "processed": {}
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
        headers={"Accept-Ranges": "bytes", "Cache-Control": "private, no-cache"},
    )


def clean_name(name):
    return str(name or "").strip()[:24] or "Гость"


def room_members(code):
    r = rooms[code]
    now = time.time()
    clients = r["http_clients"]
    for key in list(clients):
        if now - clients[key][1] > 45:
            del clients[key]
    names = [clean_name(ws.query_params.get("name")) for ws in connections.get(code, [])]
    names += [value[0] for value in clients.values()]
    return list(dict.fromkeys(names))


def touch_client(code, client_id, nickname):
    if client_id and len(client_id) <= 80:
        clients = rooms[code]["http_clients"]
        if len(clients) < 500 or client_id in clients:
            clients[client_id] = (clean_name(nickname), time.time())


def room_state(code):
    r = rooms[code]
    return {"code": code, "media": r["media"], "playing": r["playing"],
            "time": r["time"] + (max(0, time.time() - r["updated"]) if r["playing"] else 0),
            "members": room_members(code), "chat": r["chat"][-100:],
            "revision": r["revision"]}


@app.get("/api/rooms/{code}")
async def room_info(code: str, client_id: str = "", name: str = ""):
    code = code.upper()
    if code not in rooms:
        raise HTTPException(404, "Комната не найдена")
    before = room_members(code)
    touch_client(code, client_id, name)
    state = room_state(code)
    if state["members"] != before:
        await broadcast(code, {"type": "members", "members": state["members"]})
    return state


async def broadcast(code: str, payload: dict, exclude: WebSocket | None = None, exclude_client: str = ""):
    async def deliver(ws):
        if ws is exclude or (exclude_client and ws.query_params.get("client_id") == exclude_client):
            return
        try:
            await asyncio.wait_for(ws.send_json(payload), timeout=3)
        except Exception:
            if ws in connections.get(code, []):
                connections[code].remove(ws)
    await asyncio.gather(*(deliver(ws) for ws in list(connections.get(code, []))))


async def handle_command(code, msg, nickname, ws=None, client_id=""):
    r = rooms[code]
    kind = msg.get("type")
    command_id = msg.get("id")
    key = (client_id, command_id) if client_id and isinstance(command_id, str) and len(command_id) <= 100 else None
    if key and key in r["processed"]:
        return
    if kind == "media":
        url = str(msg.get("url", "")).strip()
        title = str(msg.get("title", "Видео"))[:100]
        media_kind = str(msg.get("kind", "direct"))
        if not url or len(url) > 2000 or media_kind not in ("youtube", "direct"):
            raise HTTPException(400, "Некорректное видео")
        r["media"] = {"url": url, "kind": media_kind, "title": title}
        r["time"], r["playing"], r["updated"] = 0.0, False, time.time()
        r["revision"] += 1
        events = [({"type": "media", "media": r["media"], "revision": r["revision"]}, False),
                  ({"type": "sync", "playing": False, "time": 0, "revision": r["revision"]}, False)]
    elif kind == "control":
        try:
            position = float(msg.get("time", 0))
            if not math.isfinite(position):
                raise ValueError()
        except (ValueError, TypeError):
            raise HTTPException(400, "Некорректное время")
        r["time"], r["playing"], r["updated"] = max(0.0, position), bool(msg.get("playing", False)), time.time()
        r["revision"] += 1
        events = [({"type": "sync", "playing": r["playing"], "time": r["time"], "revision": r["revision"]}, True)]
    elif kind in ("chat", "sticker"):
        text = str(msg.get("text", "")).strip()[:500]
        sticker = str(msg.get("sticker", ""))
        if (kind == "chat" and not text) or (kind == "sticker" and sticker not in STICKERS):
            raise HTTPException(400, "Некорректное сообщение")
        item = {"id": uuid.uuid4().hex, "kind": "text" if kind == "chat" else "sticker", "name": nickname, "at": time.strftime("%H:%M")}
        item["text" if kind == "chat" else "sticker"] = text if kind == "chat" else sticker
        r["chat"].append(item)
        r["chat"] = r["chat"][-100:]
        events = [({"type": "chat", "item": item}, False)]
    else:
        raise HTTPException(400, "Неизвестная команда")
    if key:
        r["processed"][key] = True
        if len(r["processed"]) > 2000:
            del r["processed"][next(iter(r["processed"]))]
    for event, skip_sender in events:
        await broadcast(code, event, exclude=ws if skip_sender else None,
                        exclude_client=client_id if skip_sender else "")


class RoomCommand(BaseModel):
    client_id: str
    name: str = "Гость"
    command: dict


@app.post("/api/rooms/{code}/commands")
async def room_command(code: str, data: RoomCommand):
    code = code.upper()
    if code not in rooms:
        raise HTTPException(404, "Комната больше не существует")
    if not data.client_id or len(data.client_id) > 80:
        raise HTTPException(400, "Некорректный идентификатор клиента")
    before = room_members(code)
    touch_client(code, data.client_id, data.name)
    await handle_command(code, data.command, clean_name(data.name), client_id=data.client_id)
    state = room_state(code)
    if state["members"] != before:
        await broadcast(code, {"type": "members", "members": state["members"]})
    return {"ok": True, "state": state}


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
    await ws.accept()
    if code not in rooms:
        await ws.close(code=4404)
        return
    nickname = clean_name(ws.query_params.get("name"))
    client_id = ws.query_params.get("client_id", "")
    connections[code].append(ws)
    try:
        await ws.send_json({"type": "state", "state": room_state(code)})
        await broadcast(code, {"type": "members", "members": room_members(code)})
        while True:
            msg = await ws.receive_json()
            if not isinstance(msg, dict):
                continue
            if msg.get("type") == "ping":
                await ws.send_json({"type": "pong", "at": time.time()})
                continue
            try:
                await handle_command(code, msg, nickname, ws=ws, client_id=client_id)
            except HTTPException as error:
                await ws.send_json({"type": "error", "detail": error.detail})
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        if ws in connections.get(code, []):
            connections[code].remove(ws)
        await broadcast(code, {"type": "members", "members": room_members(code)})
