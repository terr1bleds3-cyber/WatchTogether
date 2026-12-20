const $ = id => document.getElementById(id);
let roomCode = new URLSearchParams(location.search).get("room");
let socket = null, ytPlayer = null, videoEl = null, currentMedia = null;
let isApplyingSync = false, nickname = "Гость", ytInitTimer = null, outgoingQueue = [];
const stickerItems = [
  {id:"cats-together", file:"cats-together.webp", alt:"Котята вместе"},
  {id:"heart-bear", file:"heart-bear.webp", alt:"Мишка с сердцем"},
  {id:"close-kitten", file:"close-kitten.webp", alt:"Любопытный котёнок"},
  {id:"sleepy-cat", file:"sleepy-cat.webp", alt:"Сонный кот"}
];
function showError(text) { $("lobbyError").textContent = text; }
function getName() { return ($("nickname").value.trim() || "Гость").slice(0, 24); }

$("createBtn").onclick = async () => {
  const button = $("createBtn");
  const originalText = button.textContent;
  try {
    nickname = getName();
    button.disabled = true;
    button.textContent = "Создаём комнату…";
    showError("");
    const res = await fetch("/api/rooms", {
      method: "POST",
      headers: {"Content-Type":"application/json"},
      body: JSON.stringify({nickname})
    });
    const raw = await res.text();
    let data;
    try { data = JSON.parse(raw); } catch { throw new Error("Сервер вернул некорректный ответ. Проверьте Render Logs."); }
    if (!res.ok) throw new Error(data.detail || `Ошибка сервера: ${res.status}`);
    if (!data.url) throw new Error("Сервер создал комнату, но не вернул ссылку.");
    location.assign(new URL(data.url, location.origin).href);
  } catch (error) {
    showError(error.message || "Не удалось создать комнату. Проверьте соединение.");
    console.error("Create room failed:", error);
    button.disabled = false;
    button.textContent = originalText;
  }
};
$("joinBtn").onclick = () => { const code = $("roomCode").value.trim().toUpperCase(); if (code) location.href = "/?room=" + encodeURIComponent(code); };
$("copyBtn").onclick = async () => {
  try { await navigator.clipboard.writeText(location.href); $("copyBtn").textContent = "✓ Ссылка скопирована"; setTimeout(() => $("copyBtn").textContent = "↗ Пригласить друзей", 1800); }
  catch { alert("Не удалось скопировать ссылку. Скопируйте адрес из браузера."); }
};
$("loadBtn").onclick = () => {
  const url = $("mediaUrl").value.trim(); if (!url) return alert("Вставьте ссылку на видео.");
  const parsed = parseMedia(url); if (!parsed) return alert("Поддерживаются ссылки YouTube и прямые ссылки на MP4, WebM или OGG.");
  send({type:"media", url:parsed.url, kind:parsed.kind, title:$("mediaTitle").value.trim() || "Видео"});
};
$("chatForm").onsubmit = event => {
  event.preventDefault(); const text = $("chatInput").value.trim();
  if (text) { const accepted = send({type:"chat", text}); if (accepted) $("chatInput").value = ""; else alert("Нет соединения с комнатой. Подождите подключения и попробуйте ещё раз."); }
};

function buildStickerPicker() {
  const picker = $("stickerPicker");
  stickerItems.forEach(sticker => {
    const button = document.createElement("button"); button.type = "button"; button.className = "sticker-option";
    button.title = sticker.alt; button.setAttribute("aria-label", "Отправить: " + sticker.alt);
    const img = document.createElement("img"); img.src = "/static/stickers/" + sticker.file; img.alt = sticker.alt;
    button.append(img); button.onclick = () => {
      if (send({type:"sticker", sticker:sticker.id})) picker.classList.add("hidden");
      else alert("Нет соединения с комнатой. Попробуйте ещё раз.");
    };
    picker.append(button);
  });
}
$("stickerToggle").onclick = () => $("stickerPicker").classList.toggle("hidden");
document.addEventListener("click", event => {
  if (!event.target.closest("#stickerPicker") && !event.target.closest("#stickerToggle")) $("stickerPicker").classList.add("hidden");
});

function parseMedia(raw) {
  try {
    const url = new URL(raw), host = url.hostname.toLowerCase();
    if (["youtu.be","www.youtube.com","youtube.com","m.youtube.com"].includes(host)) {
      const id = host === "youtu.be" ? url.pathname.slice(1).split("/")[0] : (url.searchParams.get("v") || url.pathname.split("/").filter(Boolean).pop());
      if (!/^[\w-]{11}$/.test(id)) return null; return {kind:"youtube", url:id};
    }
    const extension = url.pathname.split(".").pop().toLowerCase();
    if (["mp4","webm","ogg","ogv"].includes(extension)) return {kind:"direct", url:raw};
  } catch {}
  return null;
}
function send(data) {
  if (!socket) return false;
  if (socket.readyState === WebSocket.OPEN) { socket.send(JSON.stringify(data)); return true; }
  if (socket.readyState === WebSocket.CONNECTING) { outgoingQueue.push(data); return true; }
  return false;
}
function addMessage(item) {
  const box = document.createElement("div"); box.className = "message";
  const head = document.createElement("div"); head.className = "message-head";
  const name = document.createElement("b"); name.textContent = item.name || "Гость";
  const time = document.createElement("time"); time.textContent = item.at || ""; head.append(name, time); box.append(head);
  if (item.kind === "sticker" && stickerItems.some(s => s.id === item.sticker)) {
    const sticker = stickerItems.find(s => s.id === item.sticker);
    const img = document.createElement("img"); img.className = "chat-sticker"; img.src = "/static/stickers/" + sticker.file; img.alt = sticker.alt; img.loading = "lazy"; box.append(img);
  } else {
    const body = document.createElement("p"); body.textContent = item.text || ""; box.append(body);
  }
  $("messages").append(box); $("messages").scrollTop = $("messages").scrollHeight;
}
function renderMembers(names) {
  $("members").replaceChildren(); names.forEach(memberName => { const element = document.createElement("span"); element.className = "member"; element.textContent = "● " + memberName; $("members").append(element); });
}
function destroyPlayer() {
  if (ytPlayer) { try { ytPlayer.src = "about:blank"; } catch {} ytPlayer.remove(); ytPlayer = null; }
  if (videoEl) { videoEl.pause(); videoEl.remove(); videoEl = null; }
  $("player").replaceChildren(); $("emptyPlayer").classList.remove("hidden");
}
function renderMedia(media) {
  currentMedia = media; destroyPlayer(); if (!media || !media.url) return;
  $("emptyPlayer").classList.add("hidden");
  if (media.kind === "youtube") {
    const iframe = document.createElement("iframe");
    iframe.title = "YouTube video player";
    iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(media.url)}?enablejsapi=1&origin=${encodeURIComponent(location.origin)}&playsinline=1&rel=0&controls=1&autoplay=0&widget_referrer=${encodeURIComponent(location.origin)}`;
    ytPlayer = iframe; $("player").append(iframe);
    iframe.addEventListener("load", () => {
      if (ytPlayer !== iframe || !iframe.contentWindow) return;
      iframe.contentWindow.postMessage(JSON.stringify({event:"listening", id:1, channel:"watchtogether"}), "https://www.youtube.com");
      iframe.contentWindow.postMessage(JSON.stringify({event:"command", func:"addEventListener", args:["onStateChange"]}), "https://www.youtube.com");
      iframe.contentWindow.postMessage(JSON.stringify({event:"command", func:"addEventListener", args:["onError"]}), "https://www.youtube.com");
      iframe.contentWindow.postMessage(JSON.stringify({event:"command", func:"getCurrentTime", args:[]}), "https://www.youtube.com");
    });
    setTimeout(() => {
      if (ytPlayer === iframe && !iframe.contentWindow) {
        showPlayerError("Не удалось создать YouTube-плеер. Обновите страницу.");
      }
    }, 12000);
    if (window.pendingSync) setTimeout(() => { if (ytPlayer === iframe) applySync(window.pendingSync); }, 1500);
    return;
  }
  if (media.kind === "direct") {
    videoEl = document.createElement("video"); videoEl.controls = true; videoEl.playsInline = true; videoEl.preload = "metadata"; videoEl.src = media.url; $("player").append(videoEl);
    videoEl.addEventListener("play", () => { if (!isApplyingSync) send({type:"control", playing:true, time:videoEl.currentTime}); });
    videoEl.addEventListener("pause", () => { if (!isApplyingSync) send({type:"control", playing:false, time:videoEl.currentTime}); });
    videoEl.addEventListener("seeked", () => { if (!isApplyingSync) send({type:"control", playing:!videoEl.paused, time:videoEl.currentTime}); });
    videoEl.addEventListener("error", () => showPlayerError("Не удалось загрузить видеофайл. Проверьте прямую ссылку на MP4."));
  }
}
function showPlayerError(message) {
  const note = document.createElement("div"); note.className = "player-error"; note.textContent = message; $("player").append(note);
}
function sendYouTubeCommand(func, args = []) {
  if (ytPlayer && ytPlayer.contentWindow) ytPlayer.contentWindow.postMessage(JSON.stringify({event:"command", func, args}), "https://www.youtube.com");
}
let lastYouTubeTime = 0;
window.addEventListener("message", event => {
  if (event.origin !== "https://www.youtube.com" || !ytPlayer || event.source !== ytPlayer.contentWindow) return;
  let data; try { data = typeof event.data === "string" ? JSON.parse(event.data) : event.data; } catch { return; }
  if (data?.event === "infoDelivery" && typeof data.info?.currentTime === "number") lastYouTubeTime = data.info.currentTime;
  if (data?.event === "onStateChange" && !isApplyingSync) {
    const state = Number(data.info);
    if (state === 1 || state === 2) send({type:"control", playing:state === 1, time:lastYouTubeTime});
  }
  if (data?.event === "onError") {
    const code = Number(data.info);
    const reason = code === 101 || code === 150
      ? "Автор запретил встраивание этого видео на другие сайты."
      : code === 100 ? "Видео удалено или недоступно." : "YouTube не смог воспроизвести это видео.";
    showPlayerError(reason + " Попробуйте другое видео.");
  }
});
function applySync(state) {
  window.pendingSync = state; isApplyingSync = true;
  if (videoEl) {
    try { const targetTime = Number(state.time) || 0; if (Math.abs(videoEl.currentTime - targetTime) > 1.5) videoEl.currentTime = targetTime; if (state.playing) videoEl.play().catch(() => {}); else videoEl.pause(); } catch (error) { console.warn(error); }
  } else if (ytPlayer && ytPlayer.contentWindow) {
    try { const targetTime = Number(state.time) || 0; sendYouTubeCommand("seekTo", [targetTime, true]); sendYouTubeCommand(state.playing ? "playVideo" : "pauseVideo"); } catch (error) { console.warn("Не удалось синхронизировать YouTube:", error); }
  }
  setTimeout(() => { isApplyingSync = false; }, 800);
}
async function enterRoom(code) {
  nickname = getName();
  try {
    const info = await fetch("/api/rooms/" + encodeURIComponent(code)); if (!info.ok) { showError("Комната не найдена. Проверьте код или создайте новую."); return; }
    const data = await info.json(); $("lobby").classList.add("hidden"); $("watch").classList.remove("hidden");
    $("roomLabel").textContent = "Код: " + code + " · " + (data.members.length || 0) + " участников";
    renderMedia(data.media); renderMembers(data.members); data.chat.forEach(addMessage);
    const protocol = location.protocol === "https:" ? "wss" : "ws";
    socket = new WebSocket(`${protocol}://${location.host}/ws/${code}?name=${encodeURIComponent(nickname)}`);
    socket.onopen = () => { while (outgoingQueue.length && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(outgoingQueue.shift())); console.log("Соединение с комнатой установлено"); };
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.type === "state") { renderMedia(message.state.media); renderMembers(message.state.members); if (message.state.chat.length) { $("messages").replaceChildren(); message.state.chat.forEach(addMessage); } applySync({time:message.state.time, playing:message.state.playing}); }
      if (message.type === "media") renderMedia(message.media);
      if (message.type === "sync") applySync(message);
      if (message.type === "chat") addMessage(message.item);
      if (message.type === "members") renderMembers(message.members);
    };
    socket.onclose = () => { outgoingQueue = []; console.log("Соединение с комнатой закрыто"); };
    socket.onerror = error => console.error("Ошибка WebSocket:", error);
  } catch (error) { showError("Не удалось подключиться к комнате. Обновите страницу."); console.error(error); }
}
buildStickerPicker();
if (roomCode) enterRoom(roomCode.toUpperCase());
