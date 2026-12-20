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

let ytApiPromise = null; // API не используется: плеер управляется через postMessage.
let mediaRenderToken = 0;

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
    const iframe = document.createElement("iframe");
    iframe.id = "youtube-player";
    iframe.title = "YouTube video player";
    iframe.width = "100%";
    iframe.height = "100%";
    iframe.style.width = "100%";
    iframe.style.height = "100%";
    iframe.style.border = "0";
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    iframe.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    iframe.allowFullscreen = true;
    iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(media.url)}?enablejsapi=1&origin=${encodeURIComponent(location.origin)}&playsinline=1&rel=0`;
    $("player").append(iframe);
    ytPlayer = iframe;
    iframe.addEventListener("load", () => {
      if (renderToken !== mediaRenderToken || !iframe.isConnected) return;
      iframe.contentWindow.postMessage(JSON.stringify({
        event: "listening",
        id: "youtube-player",
        channel: "watchtogether"
      }), "https://www.youtube-nocookie.com");
    });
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

function sendYouTubeCommand(func, args = []) {
  if (!ytPlayer || !ytPlayer.contentWindow) return;
  ytPlayer.contentWindow.postMessage(JSON.stringify({
    event: "command",
    func,
    args
  }), "https://www.youtube-nocookie.com");
}

window.addEventListener("message", event => {
  if (event.origin !== "https://www.youtube-nocookie.com") return;
  if (!ytPlayer || event.source !== ytPlayer.contentWindow) return;

  let data = event.data;
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch { return; }
  }
  if (!data || data.event !== "onStateChange" || isApplyingSync) return;

  const state = Number(data.info);
  if (state === 1 || state === 2) {
    send({
      type: "control",
      playing: state === 1,
      time: Number(data.currentTime) || 0
    });
  }
});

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
  } else if (ytPlayer && ytPlayer.contentWindow) {
    const targetTime = Number(state.time) || 0;
    sendYouTubeCommand("seekTo", [targetTime, true]);
    sendYouTubeCommand(state.playing ? "playVideo" : "pauseVideo");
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