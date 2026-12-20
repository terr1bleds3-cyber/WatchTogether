const $ = id => document.getElementById(id);

let roomCode = new URLSearchParams(location.search).get("room");
let socket = null;
let ytPlayer = null;
let videoEl = null;
let currentMedia = null;
let isApplyingSync = false;
let nickname = "Гость";
let ytInitTimer = null;
let outgoingQueue = [];

let ytApiPromise = null;
let mediaRenderToken = 0;

function loadYouTubeAPI() {
  if (window.YT && typeof window.YT.Player === "function") {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => finish(new Error("YouTube IFrame API не загрузился за 15 секунд.")), 15000);
    const previousCallback = window.onYouTubeIframeAPIReady;

    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(poll);
      if (error) reject(error);
      else resolve(window.YT);
    }

    window.onYouTubeIframeAPIReady = () => {
      try {
        if (typeof previousCallback === "function") previousCallback();
      } catch (error) {
        console.warn("Предыдущий обработчик YouTube API завершился с ошибкой:", error);
      }
      if (window.YT && typeof window.YT.Player === "function") finish();
    };

    // Проверяем API и на случай, если скрипт уже был загружен до установки callback.
    const poll = setInterval(() => {
      if (window.YT && typeof window.YT.Player === "function") finish();
    }, 100);

    let script = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!script) {
      script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.onerror = () => finish(new Error("Не удалось загрузить YouTube IFrame API. Проверьте подключение или блокировщик рекламы."));
      document.head.appendChild(script);
    }
  }).catch(error => {
    // Разрешаем повторную попытку после временной сетевой ошибки.
    ytApiPromise = null;
    throw error;
  });

  return ytApiPromise;
}

function showError(text) {
  $("lobbyError").textContent = text;
}

function getName() {
  return ($("nickname").value.trim() || "Гость").slice(0, 24);
}

$("createBtn").onclick = async () => {
  try {
    nickname = getName();
    const res = await fetch("/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nickname })
    });
    if (!res.ok) throw new Error("Не удалось создать комнату");
    const data = await res.json();
    location.href = data.url;
  } catch (error) {
    showError(error.message || "Ошибка создания комнаты");
  }
};

$("joinBtn").onclick = () => {
  const code = $("roomCode").value.trim().toUpperCase();
  if (code) location.href = "/?room=" + encodeURIComponent(code);
};

$("copyBtn").onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    $("copyBtn").textContent = "✓ Ссылка скопирована";
    setTimeout(() => $("copyBtn").textContent = "↗ Пригласить друзей", 1800);
  } catch {
    alert("Не удалось скопировать ссылку. Скопируйте адрес из браузера.");
  }
};

$("loadBtn").onclick = () => {
  const url = $("mediaUrl").value.trim();
  if (!url) return alert("Вставьте ссылку на видео.");

  const parsed = parseMedia(url);
  if (!parsed) {
    return alert("Поддерживаются ссылки YouTube и прямые ссылки на MP4, WebM или OGG.");
  }

  send({
    type: "media",
    url: parsed.url,
    kind: parsed.kind,
    title: $("mediaTitle").value.trim() || "Видео"
  });
};

$("chatForm").onsubmit = event => {
  event.preventDefault();
  const text = $("chatInput").value.trim();
  if (text) {
    const accepted = send({ type: "chat", text });
    if (accepted) {
      $("chatInput").value = "";
    } else {
      alert("Нет соединения с комнатой. Подождите подключения и попробуйте ещё раз.");
    }
  }
};

function parseMedia(raw) {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();

    if (host === "youtu.be" || host === "www.youtube.com" ||
        host === "youtube.com" || host === "m.youtube.com") {
      let id = host === "youtu.be"
        ? url.pathname.slice(1).split("/")[0]
        : (url.searchParams.get("v") || url.pathname.split("/").filter(Boolean).pop());

      if (!/^[\w-]{11}$/.test(id)) return null;
      return { kind: "youtube", url: id };
    }

    const extension = url.pathname.split(".").pop().toLowerCase();
    if (["mp4", "webm", "ogg", "ogv"].includes(extension)) {
      return { kind: "direct", url: raw };
    }
  } catch (error) {
    // Invalid URL
  }
  return null;
}

function send(data) {
  if (!socket) return false;

  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(data));
    return true;
  }

  if (socket.readyState === WebSocket.CONNECTING) {
    outgoingQueue.push(data);
    return true;
  }

  return false;
}

function addMessage(item) {
  const box = document.createElement("div");
  box.className = "message";

  const head = document.createElement("div");
  head.className = "message-head";

  const name = document.createElement("b");
  name.textContent = item.name;

  const time = document.createElement("time");
  time.textContent = item.at;

  const body = document.createElement("p");
  body.textContent = item.text;

  head.append(name, time);
  box.append(head, body);
  $("messages").append(box);
  $("messages").scrollTop = $("messages").scrollHeight;
}

function renderMembers(names) {
  $("members").replaceChildren();
  names.forEach(memberName => {
    const element = document.createElement("span");
    element.className = "member";
    element.textContent = "● " + memberName;
    $("members").append(element);
  });
}

function destroyPlayer() {
  if (ytInitTimer) {
    clearInterval(ytInitTimer);
    ytInitTimer = null;
  }

  if (ytPlayer && typeof ytPlayer.destroy === "function") {
    try {
      ytPlayer.destroy();
    } catch (error) {
      // Player may already have been removed
    }
  }
  ytPlayer = null;

  if (videoEl) {
    videoEl.pause();
    videoEl.remove();
    videoEl = null;
  }

  $("player").replaceChildren();
  $("emptyPlayer").classList.remove("hidden");
}

function renderMedia(media) {
  currentMedia = media;
  const renderToken = ++mediaRenderToken;
  destroyPlayer();

  if (!media || !media.url) return;

  $("emptyPlayer").classList.add("hidden");

  if (media.kind === "youtube") {
    const container = document.createElement("div");
    container.id = "youtube-player";
    container.style.width = "100%";
    container.style.height = "100%";
    $("player").append(container);

    waitForYT(media.url, container, renderToken);
    return;
  }

  if (media.kind === "direct") {
    videoEl = document.createElement("video");
    videoEl.controls = true;
    videoEl.playsInline = true;
    videoEl.preload = "metadata";
    videoEl.src = media.url;
    $("player").append(videoEl);

    videoEl.addEventListener("play", () => {
      if (!isApplyingSync) {
        send({ type: "control", playing: true, time: videoEl.currentTime });
      }
    });

    videoEl.addEventListener("pause", () => {
      if (!isApplyingSync) {
        send({ type: "control", playing: false, time: videoEl.currentTime });
      }
    });

    videoEl.addEventListener("seeked", () => {
      if (!isApplyingSync) {
        send({
          type: "control",
          playing: !videoEl.paused,
          time: videoEl.currentTime
        });
      }
    });
  }
}

async function waitForYT(videoId, target, renderToken) {
  try {
    await loadYouTubeAPI();
    if (!target || !target.isConnected || renderToken !== mediaRenderToken) return;

    ytPlayer = new window.YT.Player(target, {
      width: "100%",
      height: "100%",
      videoId,
      playerVars: { playsinline: 1, origin: location.origin, rel: 0 },
      events: {
        onReady: event => {
          const iframe = event.target.getIframe && event.target.getIframe();
          if (iframe) {
            iframe.referrerPolicy = "strict-origin-when-cross-origin";
            iframe.title = "YouTube video player";
            iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
            iframe.allowFullscreen = true;
          }
          if (window.pendingSync) applySync(window.pendingSync);
        },
        onStateChange: event => {
          if (isApplyingSync || !ytPlayer) return;
          if (event.data === window.YT.PlayerState.PLAYING ||
              event.data === window.YT.PlayerState.PAUSED) {
            send({
              type: "control",
              playing: event.data === window.YT.PlayerState.PLAYING,
              time: ytPlayer.getCurrentTime()
            });
          }
        },
        onError: event => {
          console.error("YouTube player error code:", event.data);
          const note = document.createElement("div");
          note.className = "player-error";
          const messages = {
            2: "Некорректная ссылка на YouTube-видео.",
            5: "Видео не удалось воспроизвести в HTML5-плеере.",
            100: "Видео удалено или доступ к нему ограничен.",
            101: "Автор видео запретил встраивание на другие сайты.",
            150: "Автор видео запретил встраивание на другие сайты.",
            153: "YouTube не получил данные об источнике запроса. Отключите блокировщик/защиту от отслеживания для этого сайта и обновите страницу."
          };
          note.textContent = messages[event.data] || `YouTube не смог запустить видео (код ${event.data}). Попробуйте другое видео.`;
          $("player").append(note);
        }
      }
    });
  } catch (error) {
    console.error(error);
    const note = document.createElement("div");
    note.className = "player-error";
    note.textContent = error.message || "Не удалось загрузить YouTube-плеер.";
    $("player").append(note);
  }
}

function applySync(state) {
  window.pendingSync = state;
  isApplyingSync = true;

  if (videoEl) {
    try {
      const targetTime = Number(state.time) || 0;
      if (Math.abs(videoEl.currentTime - targetTime) > 1.5) {
        videoEl.currentTime = targetTime;
      }
      if (state.playing) {
        videoEl.play().catch(() => {});
      } else {
        videoEl.pause();
      }
    } catch (error) {
      console.warn("Не удалось синхронизировать видео:", error);
    }
  } else if (ytPlayer && typeof ytPlayer.seekTo === "function") {
    try {
      const targetTime = Number(state.time) || 0;
      ytPlayer.seekTo(targetTime, true);
      if (state.playing) ytPlayer.playVideo();
      else ytPlayer.pauseVideo();
    } catch (error) {
      console.warn("Не удалось синхронизировать YouTube:", error);
    }
  }

  setTimeout(() => {
    isApplyingSync = false;
  }, 800);
}

async function enterRoom(code) {
  nickname = getName();

  try {
    const info = await fetch("/api/rooms/" + encodeURIComponent(code));
    if (!info.ok) {
      showError("Комната не найдена. Проверьте код или создайте новую.");
      return;
    }

    const data = await info.json();
    $("lobby").classList.add("hidden");
    $("watch").classList.remove("hidden");
    $("roomLabel").textContent =
      "Код: " + code + " · " + (data.members.length || 0) + " участников";

    renderMedia(data.media);
    renderMembers(data.members);
    data.chat.forEach(addMessage);

    const protocol = location.protocol === "https:" ? "wss" : "ws";
    socket = new WebSocket(
      `${protocol}://${location.host}/ws/${code}?name=${encodeURIComponent(nickname)}`
    );

    socket.onopen = () => {
      while (outgoingQueue.length && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(outgoingQueue.shift()));
      }
      console.log("Соединение с комнатой установлено");
    };

    socket.onmessage = event => {
      const message = JSON.parse(event.data);

      if (message.type === "state") {
        if (message.state.media && message.state.media.url) {
          renderMedia(message.state.media);
        }
        renderMembers(message.state.members);

        if (message.state.chat.length) {
          $("messages").replaceChildren();
          message.state.chat.forEach(addMessage);
        }

        applySync({
          time: message.state.time,
          playing: message.state.playing
        });
      }

      if (message.type === "media") renderMedia(message.media);
      if (message.type === "sync") applySync(message);
      if (message.type === "chat") addMessage(message.item);
      if (message.type === "members") renderMembers(message.members);
    };

    socket.onclose = () => {
      outgoingQueue = [];
      console.log("Соединение с комнатой закрыто");
    };

    socket.onerror = error => {
      console.error("Ошибка WebSocket:", error);
    };
  } catch (error) {
    showError("Не удалось подключиться к комнате. Обновите страницу.");
    console.error(error);
  }
}

if (roomCode) {
  enterRoom(roomCode.toUpperCase());
}
