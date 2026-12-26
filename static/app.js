const $ = id => document.getElementById(id);
let roomCode = new URLSearchParams(location.search).get("room");
let socket = null, ytPlayer = null, videoEl = null, currentMedia = null, directPlayback = null;
let ytFrameReady = false;
let ytApiPromise = null, ytGeneration = 0, ytExpected = null, ytSeekTimer = null;
let isApplyingSync = false, nickname = "Гость", ytInitTimer = null, outgoingQueue = [];
const clientId = (globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2));
let nextCommand = 0, roomActive = false, roomMissing = false, lastRevision = -1;
let sendingQueue = false, queueRetry = null, pollTimer = null, polling = false, wsReady = false, httpReady = false;
const seenMessages = new Set();

function connectionStatus() {
  const el = $("connectionStatus");
  if (!el) return;
  let text = roomMissing ? "Комната закрыта" : wsReady ? "В сети" : httpReady ? "В сети (резерв)" : "Переподключение…";
  if (outgoingQueue.length) text += " · в очереди: " + outgoingQueue.length;
  el.textContent = text;
  el.className = roomMissing || (!wsReady && !httpReady) ? "connection-wait" : "";
  if (roomMissing) {
    $("connectionNotice").textContent = "Сервер перезапустился или комната удалена. Создайте новую комнату и отправьте друзьям новую ссылку. Неотправленные сообщения: " + outgoingQueue.length + ".";
    $("connectionNotice").classList.remove("hidden");
    $("newRoomLink").classList.remove("hidden");
  } else {
    $("connectionNotice").classList.add("hidden");
    $("newRoomLink").classList.add("hidden");
  }
}
function messageProblem() {
  $("connectionNotice").textContent = roomMissing ? "Комната больше не существует. Создайте новую." : "Очередь сообщений заполнена. Дождитесь восстановления связи.";
  $("connectionNotice").classList.remove("hidden");
}
async function requestRoom(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try { return await fetch(url, {...options, cache:"no-store", signal:controller.signal}); }
  finally { clearTimeout(timer); }
}
function markRoomMissing() {
  roomMissing = true;
  wsReady = httpReady = false;
  clearTimeout(pollTimer); clearTimeout(queueRetry); clearTimeout(reconnectTimer);
  if (socket) { const old = socket; socket = null; try { old.close(); } catch {} }
  clearInterval(heartbeatTimer);
  connectionStatus();
}
function applyRoomState(state, skipControl = false) {
  const revision = Number(state.revision ?? 0);
  const differentMedia = (state.media?.url || "") !== (currentMedia?.url || "") || (state.media?.kind || "") !== (currentMedia?.kind || "");
  if (revision > lastRevision || (revision === lastRevision && differentMedia)) {
    renderMedia(state.media);
    lastRevision = revision;
    if (!skipControl) applySync({time:state.time, playing:state.playing});
  }
  renderMembers(state.members || []);
  (state.chat || []).forEach(addMessage);
}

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
  if (!send({type:"media", url:parsed.url, kind:parsed.kind, title:$("mediaTitle").value.trim() || "Видео"})) messageProblem();
};
$("chatForm").onsubmit = event => {
  event.preventDefault(); const text = $("chatInput").value.trim();
  if (text) { const accepted = send({type:"chat", text}); if (accepted) $("chatInput").value = ""; else messageProblem(); }
};

function buildStickerPicker() {
  const picker = $("stickerPicker");
  stickerItems.forEach(sticker => {
    const button = document.createElement("button"); button.type = "button"; button.className = "sticker-option";
    button.title = sticker.alt; button.setAttribute("aria-label", "Отправить: " + sticker.alt);
    const img = document.createElement("img"); img.src = "/static/stickers/" + sticker.file; img.alt = sticker.alt;
    button.append(img); button.onclick = () => {
      if (send({type:"sticker", sticker:sticker.id})) picker.classList.add("hidden");
      else messageProblem();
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
          messageProblem();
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
      status.textContent = "Видео загружено. Ссылка отправляется в комнату.";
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
  if (!roomActive || roomMissing) return false;
  if (outgoingQueue.length >= 100) return false;
  const command = {...data, id:clientId + ":" + (++nextCommand)};
  // Only keep the newest unsent playback command; chat and stickers are never discarded.
  if (data.type === "control" && outgoingQueue.length > (sendingQueue ? 1 : 0) && outgoingQueue.at(-1)?.type === "control") {
    outgoingQueue[outgoingQueue.length - 1] = command;
  } else outgoingQueue.push(command);
  connectionStatus();
  flushQueue();
  return true;
}
async function flushQueue() {
  if (sendingQueue || !roomActive || roomMissing || !outgoingQueue.length) return;
  clearTimeout(queueRetry);
  sendingQueue = true;
  try {
    while (outgoingQueue.length && !roomMissing) {
      const command = outgoingQueue[0];
      const response = await requestRoom("/api/rooms/" + encodeURIComponent(roomCode) + "/commands", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({client_id:clientId, name:nickname, command})
      });
      if (response.status === 404) { markRoomMissing(); return; }
      if (response.status === 400 || response.status === 422) {
        outgoingQueue.shift();
        $("connectionNotice").textContent = "Сервер отклонил команду. Проверьте содержимое сообщения или ссылку.";
        $("connectionNotice").classList.remove("hidden");
        continue;
      }
      if (!response.ok) throw new Error("HTTP " + response.status);
      const result = await response.json();
      if (!result.ok || !result.state) throw new Error("Некорректный ответ");
      outgoingQueue.shift();
      httpReady = true;
      applyRoomState(result.state, command.type === "control" && result.state.revision === lastRevision + 1);
      connectionStatus();
    }
  } catch (error) {
    httpReady = false;
    connectionStatus();
    queueRetry = setTimeout(flushQueue, 2000);
  } finally { sendingQueue = false; }
}
function addMessage(item) {
  if (item.id && seenMessages.has(item.id)) return;
  if (item.id) {
    seenMessages.add(item.id);
    if (seenMessages.size > 500) seenMessages.delete(seenMessages.values().next().value);
  }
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
  $("messages").append(box); if ($("messages").children.length > 200) $("messages").firstElementChild.remove(); $("messages").scrollTop = $("messages").scrollHeight;
}
function renderMembers(names) {
  if (roomCode) $("roomLabel").textContent = "Код: " + roomCode + " · " + names.length + " участников";
  $("members").replaceChildren(); names.forEach(memberName => { const element = document.createElement("span"); element.className = "member"; element.textContent = "● " + memberName; $("members").append(element); });
}
function destroyPlayer() {
  ytFrameReady = false;
  ytGeneration++;
  ytExpected = null;
  clearInterval(ytSeekTimer);
  if (ytPlayer) { try { ytPlayer.destroy(); } catch {} ytPlayer = null; }
  if (directPlayback) { directPlayback.dispose(); directPlayback = null; }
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
    mountDirectVideo(media);
  }
}
function showPlayerError(message, retry = null) {
  $("player").querySelector(".player-error")?.remove();
  const note = document.createElement("div");
  note.className = "player-error";
  note.textContent = message;
  if (retry) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary retry-video";
    button.textContent = "Повторить";
    button.onclick = retry;
    note.append(button);
  }
  $("player").append(note);
}
function mountDirectVideo(media) {
  const video = document.createElement("video");
  videoEl = video;
  video.controls = true;
  video.playsInline = true;
  video.preload = "metadata";
  let disposed = false, recovering = false, intendedPlaying = false, lastPosition = 0;
  let retryCount = 0, retryTimer = null, stallTimer = null, stableTimer = null, releaseTimer = null;
  let restore = null, resumeBlocked = false;
  const active = () => !disposed && videoEl === video;
  const clearNotice = () => $("player").querySelector(".player-error")?.remove();
  const localUpload = (() => {
    try {
      const url = new URL(media.url, location.origin);
      return url.origin === location.origin && /^\/uploads\//.test(url.pathname);
    } catch { return false; }
  })();
  function resumeUrl() {
    if (!localUpload) return media.url;
    const url = new URL(media.url, location.origin);
    url.searchParams.set("_retry", Date.now().toString() + "-" + retryCount);
    return url.href;
  }
  function stopTimers() {
    [retryTimer, stallTimer, stableTimer, releaseTimer].forEach(clearTimeout);
    retryTimer = stallTimer = stableTimer = releaseTimer = null;
  }
  function snapshot() {
    const position = Number(video.currentTime);
    if (!recovering && !video.error && Number.isFinite(position) && position >= 0) lastPosition = position;
    return {time:lastPosition, playing:intendedPlaying};
  }
  function showFinal(message) {
    showPlayerError(message, () => {
      if (!active()) return;
      retryCount = 0;
      recover(true);
    });
  }
  async function recover(immediate = false) {
    if (!active() || (recovering && retryTimer && !immediate)) return;
    if (!recovering) restore = snapshot();
    recovering = true;
    resumeBlocked = false;
    stopTimers();
    if (retryCount >= 3 && !immediate) {
      showFinal("Соединение с видео не восстановилось. Можно повторить с сохранённой позиции.");
      return;
    }
    retryCount++;
    showPlayerError("Восстановление видео… Попытка " + retryCount + " из 3.");
    retryTimer = setTimeout(async () => {
      retryTimer = null;
      if (!active()) return;
      if (localUpload) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 9000);
          let check;
          try { check = await fetch(resumeUrl(), {method:"HEAD", cache:"no-store", signal:controller.signal}); }
          finally { clearTimeout(timer); }
          if (!active()) return;
          if (check.status === 404 || check.status === 410) {
            showFinal("Видео больше нет на сервере. Загрузите файл заново в общую комнату.");
            return;
          }
          if (!check.ok) throw new Error("HTTP " + check.status);
        } catch {
          if (active()) recover();
          return;
        }
      }
      if (!active()) return;
      video.src = resumeUrl();
      video.load();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (active() && recovering) recover();
      }, 20000);
    }, immediate ? 0 : 1000 * retryCount);
  }
  directPlayback = {
    dispose() { disposed = true; stopTimers(); },
    update(state) {
      intendedPlaying = !!state.playing;
      if (!recovering) return false;
      restore = {time:Number(state.time) || 0, playing:intendedPlaying};
      lastPosition = restore.time;
      return true;
    }
  };
  function control() {
    if (!active() || recovering || video.error) return;
    intendedPlaying = !video.paused;
    snapshot();
    if (!isApplyingSync) send({type:"control", playing:intendedPlaying, time:lastPosition});
  }
  video.addEventListener("play", control);
  video.addEventListener("pause", control);
  video.addEventListener("seeked", control);
  video.addEventListener("timeupdate", () => { if (!recovering && !video.error) snapshot(); });
  video.addEventListener("loadedmetadata", () => {
    if (!active()) return;
    if (recovering && restore) {
      clearTimeout(retryTimer); retryTimer = null;
      const saved = restore;
      lastPosition = saved.time;
      intendedPlaying = saved.playing;
      try {
        const duration = Number(video.duration);
        video.currentTime = Number.isFinite(duration) ? Math.min(saved.time, Math.max(0,duration - 0.1)) : saved.time;
      } catch {}
      if (saved.playing) video.play().catch(() => {
        if (active()) { resumeBlocked = true; showPlayerError("Нажмите Play для продолжения с сохранённой позиции."); }
      });
      else video.pause();
      clearTimeout(releaseTimer);
      releaseTimer = setTimeout(() => {
        if (!active()) return;
        recovering = false;
        restore = null;
        if (!video.error && !resumeBlocked) clearNotice();
      }, 900);
      return;
    }
    if (window.pendingSync) applySync(window.pendingSync);
  });
  const healthy = () => {
    clearTimeout(stallTimer); stallTimer = null;
    if (!recovering) clearNotice();
    clearTimeout(stableTimer);
    stableTimer = setTimeout(() => { if (active() && !video.error) retryCount = 0; }, 15000);
  };
  video.addEventListener("playing", healthy);
  video.addEventListener("canplay", healthy);
  function watchStall() {
    if (!active() || recovering || !intendedPlaying || stallTimer) return;
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (active() && intendedPlaying && !video.seeking && video.readyState < 3) recover();
    }, 18000);
  }
  video.addEventListener("waiting", watchStall);
  video.addEventListener("stalled", watchStall);
  video.addEventListener("error", () => {
    if (!active()) return;
    clearTimeout(retryTimer); retryTimer = null;
    const code = video.error?.code;
    if (code === 2 || code === 1 || (code === 3 && lastPosition > 0) || (code === 4 && localUpload)) {
      recover();
    } else {
      showFinal("Видео не удалось открыть. Возможно, браузер не поддерживает кодек. Попробуйте MP4 (H.264/AAC) или WebM.");
    }
  });
  video.src = media.url;
  $("player").append(video);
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
  if (directPlayback?.update(state)) return;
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
let heartbeatTimer = null, reconnectTimer = null;
let reconnectAttempts = 0;

function schedulePoll(delay = 0) {
  clearTimeout(pollTimer);
  if (!roomMissing && roomActive) pollTimer = setTimeout(pollRoom, delay);
}
async function pollRoom() {
  if (polling || roomMissing || !roomActive) return;
  polling = true;
  try {
    const params = new URLSearchParams({client_id:clientId, name:nickname});
    const response = await requestRoom("/api/rooms/" + encodeURIComponent(roomCode) + "?" + params);
    if (response.status === 404) { markRoomMissing(); return; }
    if (!response.ok) throw new Error("HTTP " + response.status);
    const data = await response.json();
    if (roomMissing) return;
    applyRoomState(data);
    httpReady = true;
    flushQueue();
  } catch {
    httpReady = false;
  } finally {
    polling = false;
    connectionStatus();
    schedulePoll(wsReady ? 12000 : 1500);
  }
}
function connectRoomSocket(code) {
  if (roomMissing || !roomActive) return;
  clearTimeout(reconnectTimer);
  clearInterval(heartbeatTimer);
  const old = socket;
  socket = null;
  if (old) { try { old.close(); } catch {} }
  wsReady = false;
  connectionStatus();
  const protocol = location.protocol === "https:" ? "wss" : "ws";
  let ws;
  const retry = () => {
    reconnectAttempts += 1;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => connectRoomSocket(code), Math.min(15000, 1000 * 2 ** Math.min(reconnectAttempts, 4)));
    schedulePoll();
  };
  try { ws = new WebSocket(protocol + "://" + location.host + "/ws/" + encodeURIComponent(code) + "?" + new URLSearchParams({name:nickname,client_id:clientId})); }
  catch { retry(); return; }
  socket = ws;
  let lastResponse = Date.now();
  const timeout = setTimeout(() => {
    if (socket === ws && !wsReady) {
      socket = null;
      try { ws.close(); } catch {}
      retry();
    }
  }, 8000);
  ws.onopen = () => {
    if (socket !== ws) return;
    lastResponse = Date.now();
    heartbeatTimer = setInterval(() => {
      if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastResponse > 45000) {
        socket = null; wsReady = false;
        clearInterval(heartbeatTimer);
        try { ws.close(); } catch {}
        connectionStatus(); retry(); return;
      }
      try { ws.send(JSON.stringify({type:"ping"})); } catch {}
    }, 15000);
  };
  ws.onmessage = event => {
    if (socket !== ws || roomMissing) return;
    lastResponse = Date.now();
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === "pong") return;
    if (message.type === "state") {
      clearTimeout(timeout);
      wsReady = true;
      reconnectAttempts = 0;
      applyRoomState(message.state);
      connectionStatus();
      flushQueue();
    }
    const rev = Number(message.revision ?? 0);
    if (message.type === "media" && rev >= lastRevision) renderMedia(message.media);
    if (message.type === "sync" && rev > lastRevision) {
      lastRevision = rev;
      applySync(message);
    }
    if (message.type === "chat") addMessage(message.item);
    if (message.type === "members") renderMembers(message.members || []);
  };
  ws.onclose = () => {
    clearTimeout(timeout);
    if (socket !== ws) return;
    socket = null;
    wsReady = false;
    clearInterval(heartbeatTimer);
    connectionStatus();
    retry();
  };
  ws.onerror = () => {
    if (socket !== ws) return;
    wsReady = false;
    connectionStatus();
    schedulePoll();
  };
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && roomActive && !roomMissing) {
    schedulePoll();
    flushQueue();
    if (!socket || socket.readyState > WebSocket.OPEN) connectRoomSocket(roomCode);
  }
});
if (typeof window.addEventListener === "function") window.addEventListener("online", () => {
  if (roomActive && !roomMissing) { schedulePoll(); flushQueue(); if (!wsReady) connectRoomSocket(roomCode); }
});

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
    const info = await requestRoom("/api/rooms/" + encodeURIComponent(code)); if (!info.ok) { showError("Комната не найдена. Проверьте код или создайте новую."); return; }
    const data = await info.json(); $("lobby").classList.add("hidden"); $("watch").classList.remove("hidden");
    $("roomLabel").textContent = "Код: " + code + " · " + (data.members.length || 0) + " участников";
    roomActive = true; httpReady = true;
    applyRoomState(data);
    connectionStatus();
    schedulePoll();
    connectRoomSocket(code);
  } catch (error) { showError("Не удалось подключиться к комнате. Обновите страницу."); console.error(error); }
}
buildStickerPicker();
if (roomCode) {
  roomCode = roomCode.toUpperCase();
  if (new URLSearchParams(location.search).has("name")) enterRoom(roomCode);
  else { $("roomCode").value = roomCode; $("nickname").focus(); }
}
