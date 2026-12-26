const $ = id => document.getElementById(id);
let roomCode = new URLSearchParams(location.search).get("room");
let socket = null, ytPlayer = null, videoEl = null, currentMedia = null;
let ytFrameReady = false;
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
    const roomUrl = new URL(data.url, location.origin);
    roomUrl.searchParams.set("name", nickname);
    location.assign(roomUrl.href);
  } catch (error) {
    showError(error.message || "Не удалось создать комнату. Проверьте соединение.");
    console.error("Create room failed:", error);
    button.disabled = false;
    button.textContent = originalText;
  }
};
$("joinBtn").onclick = () => {
  const code = $("roomCode").value.trim().toUpperCase();
  if (code) {
    const url = new URL("/", location.origin);
    url.searchParams.set("room", code);
    url.searchParams.set("name", getName());
    location.href = url.href;
  }
};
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

async function searchArchive() {
  const query = $("archiveSearch").value.trim();
  const results = $("archiveResults");
  if (query.length < 2) {
    results.textContent = "Введите минимум 2 символа.";
    return;
  }
  const button = $("archiveSearchBtn");
  button.disabled = true;
  button.textContent = "Ищем…";
  results.replaceChildren();
  const loading = document.createElement("span");
  loading.className = "catalog-empty";
  loading.textContent = "Ищем фильмы с доступным MP4…";
  results.append(loading);
  try {
    const response = await fetch("/api/catalog/archive?q=" + encodeURIComponent(query));
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "Не удалось выполнить поиск.");
    results.replaceChildren();
    if (!data.items || !data.items.length) {
      const empty = document.createElement("span");
      empty.className = "catalog-empty";
      empty.textContent = "Подходящих фильмов с MP4 не найдено. Попробуйте другое название.";
      results.append(empty);
      return;
    }
    data.items.forEach(film => {
      const card = document.createElement("article");
      card.className = "archive-film";
      const title = document.createElement("strong");
      title.textContent = film.title || "Без названия";
      const year = document.createElement("small");
      year.textContent = film.year ? "Год: " + film.year : "Год не указан";
      const play = document.createElement("button");
      play.type = "button";
      play.textContent = "▶ Смотреть вместе";
      play.onclick = () => {
        if (!send({type:"media", url:film.url, kind:"direct", title:film.title || "Фильм"})) {
          alert("Нет соединения с комнатой. Подождите подключения и попробуйте ещё раз.");
          return;
        }
        $("mediaTitle").value = film.title || "Фильм";
        $("mediaUrl").value = film.url;
      };
      const source = document.createElement("a");
      source.href = film.page;
      source.target = "_blank";
      source.rel = "noopener noreferrer";
      source.textContent = "Страница фильма и сведения о правах";
      card.append(title, year, play, source);
      results.append(card);
    });
  } catch (error) {
    results.replaceChildren();
    const message = document.createElement("span");
    message.className = "catalog-empty";
    message.textContent = error.message || "Ошибка поиска. Попробуйте позже.";
    results.append(message);
  } finally {
    button.disabled = false;
    button.textContent = "Найти";
  }
}

const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const ALLOWED_UPLOAD_EXTENSIONS = new Set(["mp4", "webm", "ogg", "ogv", "mov", "m4v"]);

$("uploadBtn").onclick = () => {
  const file = $("videoFile").files[0];
  if (!file) {
    $("uploadStatus").textContent = "Сначала выберите видеофайл.";
    return;
  }
  const extension = file.name.split(".").pop().toLowerCase();
  if (!ALLOWED_UPLOAD_EXTENSIONS.has(extension)) {
    $("uploadStatus").textContent = "Этот формат не поддерживается. Выберите MP4, WebM, OGG, MOV или M4V.";
    return;
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    $("uploadStatus").textContent = "Файл больше 500 МБ. Выберите видео меньшего размера.";
    return;
  }
  if (file.size === 0) {
    $("uploadStatus").textContent = "Выбранный файл пустой.";
    return;
  }

  const button = $("uploadBtn");
  const status = $("uploadStatus");
  const progress = $("uploadProgress");
  const progressBar = $("uploadProgressBar");
  const formData = new FormData();
  formData.append("file", file, file.name);
  button.disabled = true;
  button.textContent = "Загрузка…";
  progress.classList.remove("hidden");
  progressBar.style.width = "0%";
  status.textContent = "Загружаем видео на сервер…";

  const request = new XMLHttpRequest();
  request.open("POST", "/api/upload");
  request.upload.onprogress = event => {
    if (event.lengthComputable) {
      const percent = Math.round(event.loaded / event.total * 100);
      progressBar.style.width = percent + "%";
      status.textContent = `Загрузка: ${percent}%`;
    }
  };
  request.onload = () => {
    let result;
    try { result = JSON.parse(request.responseText); } catch { result = {}; }
    if (request.status < 200 || request.status >= 300) {
      status.textContent = result.detail || "Не удалось загрузить файл. Попробуйте ещё раз.";
      button.disabled = false;
      button.textContent = "Загрузить и смотреть";
      return;
    }

    const title = file.name.replace(/\.[^.]+$/, "") || "Видео с компьютера";
    $("mediaUrl").value = new URL(result.url, location.origin).href;
    $("mediaTitle").value = title;
    const sharedUrl = new URL(result.url, location.origin).href;
    const accepted = send({ type: "media", url: sharedUrl, kind: "direct", title });
    if (accepted) {
      status.textContent = "Видео загружено и отправлено в общую комнату. Участники могут нажать Play.";
      progressBar.style.width = "100%";
    } else {
      status.textContent = "Файл загружен, но нет соединения с комнатой. Обновите страницу и попробуйте снова.";
    }
    button.disabled = false;
    button.textContent = "Загрузить и смотреть";
  };
  request.onerror = () => {
    status.textContent = "Ошибка сети при загрузке. Проверьте соединение и попробуйте ещё раз.";
    button.disabled = false;
    button.textContent = "Загрузить и смотреть";
  };
  request.send(formData);
};

$("archiveSearchBtn").onclick = searchArchive;
$("archiveSearch").addEventListener("keydown", event => {
  if (event.key === "Enter") searchArchive();
});
$("youtubeService").onclick = () => {
  $("youtubeService").classList.add("active");
  $("archiveService").classList.remove("active");
  $("mediaUrl").focus();
  $("archiveCatalog").classList.add("hidden");
};
$("archiveService").onclick = () => {
  $("archiveService").classList.add("active");
  $("youtubeService").classList.remove("active");
  $("archiveCatalog").classList.remove("hidden");
};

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
  ytFrameReady = false;
  if (ytPlayer) { try { ytPlayer.src = "about:blank"; } catch {} ytPlayer.remove(); ytPlayer = null; }
  if (videoEl) { videoEl.pause(); videoEl.remove(); videoEl = null; }
  $("player").replaceChildren(); $("emptyPlayer").classList.remove("hidden");
}
function renderMedia(media, forceReload = false) {
  const nextKey = media && media.url ? `${media.kind || "direct"}:${media.url}` : "";
  const currentKey = currentMedia && currentMedia.url ? `${currentMedia.kind || "direct"}:${currentMedia.url}` : "";
  const playerAlreadyMounted = $("player").children.length > 0;
  if (!forceReload && nextKey && nextKey === currentKey && playerAlreadyMounted) {
    return;
  }
  destroyPlayer();
  currentMedia = media;
  if (!media || !media.url) return;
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
      // Do not message the iframe while it still contains its initial same-origin document.
      if (ytPlayer !== iframe || !iframe.contentWindow) return;
      ytFrameReady = true;
      const target = iframe.contentWindow;
      const targetOrigin = "https://www.youtube.com";
      target.postMessage(JSON.stringify({event:"listening", id:1, channel:"watchtogether"}), targetOrigin);
      target.postMessage(JSON.stringify({event:"command", func:"addEventListener", args:["onStateChange"]}), targetOrigin);
      target.postMessage(JSON.stringify({event:"command", func:"addEventListener", args:["onError"]}), targetOrigin);
      target.postMessage(JSON.stringify({event:"command", func:"getCurrentTime", args:[]}), targetOrigin);
      if (window.pendingSync) applySync(window.pendingSync);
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
  // WebSocket sync messages can arrive before YouTube finishes navigating the iframe.
  // Sending then targets our own page's origin and causes the postMessage origin error.
  if (!ytFrameReady || !ytPlayer || !ytPlayer.contentWindow) return false;
  try {
    ytPlayer.contentWindow.postMessage(JSON.stringify({event:"command", func, args}), "https://www.youtube.com");
    return true;
  } catch (error) {
    console.warn("YouTube command was skipped until the player is ready:", error);
    return false;
  }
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
let heartbeatTimer = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let manuallyClosedSocket = false;

function connectRoomSocket(code) {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (socket && socket.readyState <= WebSocket.OPEN) {
    try { socket.close(); } catch {}
  }
  const protocol = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${protocol}://${location.host}/ws/${code}?name=${encodeURIComponent(nickname)}`);
  socket = ws;
  ws.onopen = () => {
    reconnectAttempts = 0;
    while (outgoingQueue.length && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(outgoingQueue.shift()));
    }
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:"ping"}));
    }, 20000);
    console.log("Соединение с комнатой установлено");
  };
  ws.onmessage = event => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === "pong") return;
    if (message.type === "state") {
      renderMedia(message.state.media);
      renderMembers(message.state.members);
      if (message.state.chat.length) {
        $("messages").replaceChildren();
        message.state.chat.forEach(addMessage);
      }
      applySync({time:message.state.time, playing:message.state.playing});
    }
    if (message.type === "media") renderMedia(message.media);
    if (message.type === "sync") applySync(message);
    if (message.type === "chat") addMessage(message.item);
    if (message.type === "members") renderMembers(message.members);
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (roomCode && !manuallyClosedSocket) {
      reconnectAttempts += 1;
      const delay = Math.min(15000, 1000 * Math.pow(2, Math.min(reconnectAttempts, 4)));
      reconnectTimer = setTimeout(() => connectRoomSocket(code), delay);
    }
    console.log("Соединение с комнатой закрыто; будет выполнено переподключение");
  };
  ws.onerror = error => console.error("Ошибка WebSocket:", error);
}

async function enterRoom(code) {
  const params = new URLSearchParams(location.search);
  const urlName = (params.get("name") || "").trim().slice(0,24);
  if (urlName) {
    nickname = urlName;
    $("nickname").value = urlName;
  } else {
    nickname = getName();
  }
  try {
    const info = await fetch("/api/rooms/" + encodeURIComponent(code)); if (!info.ok) { showError("Комната не найдена. Проверьте код или создайте новую."); return; }
    const data = await info.json(); $("lobby").classList.add("hidden"); $("watch").classList.remove("hidden");
    $("roomLabel").textContent = "Код: " + code + " · " + (data.members.length || 0) + " участников";
    renderMedia(data.media); renderMembers(data.members); data.chat.forEach(addMessage);
    connectRoomSocket(code);
  } catch (error) { showError("Не удалось подключиться к комнате. Обновите страницу."); console.error(error); }
}
buildStickerPicker();
if (roomCode) enterRoom(roomCode.toUpperCase());
