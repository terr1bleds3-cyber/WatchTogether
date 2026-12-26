const $ = id => document.getElementById(id);
let roomCode = new URLSearchParams(location.search).get("room");
let socket = null, ytPlayer = null, videoEl = null, currentMedia = null;
let ytFrameReady = false;
let ytApiPromise = null, ytGeneration = 0, ytExpected = null, ytSeekTimer = null;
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
  const invite = new URL("/", location.origin);
  invite.searchParams.set("room", roomCode);
  try { await navigator.clipboard.writeText(invite.href); $("copyBtn").textContent = "✓ Ссылка скопирована"; setTimeout(() => $("copyBtn").textContent = "↗ Пригласить друзей", 1800); }
  catch { prompt("Скопируйте ссылку на комнату:", invite.href); }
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

    if (typeof result.url !== "string" || !/^\/uploads\/[a-f0-9]{32}\.(mp4|webm|ogv|ogg|mov|m4v)$/i.test(result.url)) {
      status.textContent = "Сервер не вернул корректную ссылку на файл.";
      button.disabled = false;
      button.textContent = "Загрузить и смотреть";
      return;
    }
    const title = file.name.replace(/\.[^.]+$/, "") || "Видео с компьютера";
    $("mediaUrl").value = new URL(result.url, location.origin).href;
    $("mediaTitle").value = title;
    const sharedUrl = result.url;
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
    if (["mp4","webm","ogg","ogv","mov","m4v"].includes(extension)) return {kind:"direct", url:raw};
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
  ytGeneration++;
  ytExpected = null;
  clearInterval(ytSeekTimer);
  if (ytPlayer) { try { ytPlayer.destroy(); } catch {} ytPlayer = null; }
  if (videoEl) { const old = videoEl; videoEl = null; old.pause(); old.removeAttribute("src"); old.load(); old.remove(); }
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
  window.pendingSync = null;
  currentMedia = media;
  if (!media || !media.url) return;
  $("emptyPlayer").classList.add("hidden");
  if (media.kind === "youtube") {
    mountYouTube(media.url, ytGeneration);
    return;
  }
  if (media.kind === "direct") {
    const video = document.createElement("video");
    videoEl = video;
    video.controls = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.src = media.url;
    $("player").append(video);
    const emitControl = () => {
      if (videoEl === video && !isApplyingSync) send({type:"control", playing:!video.paused, time:video.currentTime});
    };
    video.addEventListener("play", emitControl);
    video.addEventListener("pause", emitControl);
    video.addEventListener("seeked", emitControl);
    video.addEventListener("loadedmetadata", () => {
      if (videoEl === video && window.pendingSync) applySync(window.pendingSync);
    });
    video.addEventListener("error", () => {
      if (videoEl !== video) return;
      const code = video.error?.code;
      if (code === 3 || code === 4) {
        showPlayerError("Видео не удалось открыть. Возможно, браузер не поддерживает кодек или файл недоступен. Попробуйте MP4 (H.264/AAC) или WebM.");
      } else {
        showPlayerError("Не удалось загрузить видео. Проверьте соединение и доступность файла на сервере.");
      }
    });
  }
}
function showPlayerError(message) {
  $("player").querySelector(".player-error")?.remove();
  const note = document.createElement("div"); note.className = "player-error"; note.textContent = message; $("player").append(note);
}
function loadYouTubeApi() {
  if (window.YT && typeof window.YT.Player === "function") return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    const timeout = setTimeout(() => fail(), 15000);
    function fail() {
      clearTimeout(timeout);
      script.remove();
      reject(new Error("YouTube IFrame API недоступен"));
    }
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout);
      resolve();
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch(error => { ytApiPromise = null; throw error; });
  return ytApiPromise;
}
function mountYouTube(id, generation) {
  if (!/^[\w-]{11}$/.test(id)) {
    showPlayerError("Некорректная ссылка YouTube.");
    return;
  }
  const iframe = document.createElement("iframe");
  iframe.title = "YouTube video player";
  iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
  iframe.allowFullscreen = true;
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  const params = new URLSearchParams({enablejsapi:"1", origin:location.origin, playsinline:"1", rel:"0", controls:"1", autoplay:"0"});
  iframe.src = "https://www.youtube.com/embed/" + id + "?" + params;
  $("player").append(iframe);
  const stillCurrent = () => generation === ytGeneration;
  loadYouTubeApi().then(() => {
    if (!stillCurrent()) return;
    let lastTime = null, lastTick = 0;
    ytPlayer = new YT.Player(iframe, {
      events: {
        onReady(event) {
          if (!stillCurrent()) return;
          ytFrameReady = true;
          if (window.pendingSync) applySync(window.pendingSync);
          ytSeekTimer = setInterval(() => {
            if (!stillCurrent() || !ytFrameReady) return;
            try {
              const t = ytPlayer.getCurrentTime(), now = Date.now();
              const playing = ytPlayer.getPlayerState() === YT.PlayerState.PLAYING;
              if (lastTime !== null && !isApplyingSync && (!ytExpected || now > ytExpected.until) && Math.abs(t - lastTime - (playing ? (now - lastTick) / 1000 : 0)) > 2.5) {
                send({type:"control", playing, time:t});
              }
              lastTime = t; lastTick = now;
            } catch {}
          }, 600);
        },
        onStateChange(event) {
          if (!stillCurrent() || !ytFrameReady) return;
          const state = event.data;
          if (state !== YT.PlayerState.PLAYING && state !== YT.PlayerState.PAUSED && state !== YT.PlayerState.ENDED) return;
          const playing = state === YT.PlayerState.PLAYING;
          if (ytExpected && Date.now() < ytExpected.until && ytExpected.playing === playing) {
            ytExpected = null;
            return;
          }
          if (!isApplyingSync) send({type:"control", playing, time:event.target.getCurrentTime() || 0});
        },
        onError(event) {
          if (!stillCurrent()) return;
          const code = Number(event.data);
          const reasons = {
            2:"Некорректный идентификатор видео.",
            5:"YouTube не смог воспроизвести видео в HTML5.",
            100:"Видео удалено или недоступно.",
            101:"Автор запретил встраивание этого видео.",
            150:"Автор запретил встраивание этого видео.",
            153:"YouTube не получил данные о сайте. Проверьте HTTPS и настройки Referrer-Policy."
          };
          showPlayerError((reasons[code] || "Ошибка YouTube") + " (код " + code + ").");
        },
        onAutoplayBlocked() {
          if (stillCurrent()) showPlayerError("Браузер заблокировал автозапуск. Нажмите Play в плеере.");
        }
      }
    });
    setTimeout(() => {
      if (stillCurrent() && !ytFrameReady) showPlayerError("YouTube не подтвердил готовность. Проверьте доступность YouTube и попробуйте другое видео.");
    }, 15000);
  }).catch(() => {
    if (stillCurrent()) showPlayerError("Не удалось подключить управление YouTube. Если видео открывается, его можно запустить вручную, но синхронизация пока недоступна.");
  });
}
let syncReleaseTimer = null;
function applySync(state) {
  window.pendingSync = state;
  if (videoEl && videoEl.readyState === 0) return;
  if (currentMedia?.kind === "youtube" && !ytFrameReady) return;
  isApplyingSync = true;
  clearTimeout(syncReleaseTimer);
  if (videoEl) {
    try { const targetTime = Number(state.time) || 0; if (Math.abs(videoEl.currentTime - targetTime) > 1.5) videoEl.currentTime = targetTime; if (state.playing) videoEl.play().catch(() => {}); else videoEl.pause(); } catch (error) { console.warn(error); }
  } else if (ytPlayer && ytFrameReady) {
    try {
      const targetTime = Number(state.time) || 0;
      ytExpected = {playing:!!state.playing, until:Date.now()+3500};
      if (Math.abs(ytPlayer.getCurrentTime() - targetTime) > 1.5) ytPlayer.seekTo(targetTime, true);
      const playerState = ytPlayer.getPlayerState();
      if (state.playing && playerState !== YT.PlayerState.PLAYING) ytPlayer.playVideo();
      else if (!state.playing && playerState === YT.PlayerState.PLAYING) ytPlayer.pauseVideo();
    } catch (error) { console.warn("Не удалось синхронизировать YouTube:", error); }
  }
  syncReleaseTimer = setTimeout(() => { isApplyingSync = false; }, 400);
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
  let lastResponse = Date.now();
  ws.onopen = () => {
    if (socket !== ws) return;
    lastResponse = Date.now();
    reconnectAttempts = 0;
    while (outgoingQueue.length && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(outgoingQueue.shift()));
    }
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastResponse > 60000) { ws.close(); return; }
      ws.send(JSON.stringify({type:"ping"}));
    }, 20000);
    console.log("Соединение с комнатой установлено");
  };
  ws.onmessage = event => {
    if (socket !== ws) return;
    lastResponse = Date.now();
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === "pong") return;
    if (message.type === "state") {
      renderMedia(message.state.media);
      renderMembers(message.state.members);
      $("messages").replaceChildren();
      message.state.chat.forEach(addMessage);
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
if (roomCode) {
  roomCode = roomCode.toUpperCase();
  if (new URLSearchParams(location.search).has("name")) enterRoom(roomCode);
  else { $("roomCode").value = roomCode; $("nickname").focus(); }
}
