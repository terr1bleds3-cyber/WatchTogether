from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from pathlib import Path
from typing import Dict
import secrets
import time

BASE = Path(__file__).resolve().parent
app = FastAPI(title="WatchTogether")

@app.middleware("http")
async def youtube_referrer_policy(request, call_next):
    response = await call_next(request)
    # YouTube embedded playback requires a non-empty HTTP Referer.
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response

app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")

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

@app.get("/api/rooms/{code}")
async def room_info(code: str):
    code = code.upper()
    if code not in rooms:
        raise HTTPException(404, "Комната не найдена")
    r = rooms[code]
    return {"code": code, "media": r["media"], "playing": r["playing"],
            "time": r["time"], "members": r["members"], "chat": r["chat"][-40:]}

async def broadcast(code: str, payload: dict):
    dead = []
    for ws in connections.get(code, []):
        try:
            await ws.send_json(payload)
        except Exception:
            dead.append(ws)
    for ws in dead:
        if ws in connections.get(code, []):
            connections[code].remove(ws)

@app.websocket("/ws/{code}")
async def websocket_endpoint(ws: WebSocket, code: str):
    code = code.upper()
    if code not in rooms:
        await ws.close(code=4404)
        return
    await ws.accept()
    nickname = (ws.query_params.get("name") or "Гость")[:24]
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
                await broadcast(code, {"type": "sync", "playing": r["playing"], "time": r["time"]})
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
