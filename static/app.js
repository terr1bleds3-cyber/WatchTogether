const $ = id => document.getElementById(id);
let roomCode = new URLSearchParams(location.search).get("room");
let socket = null, ytPlayer = null, videoEl = null, currentMedia = null;
let isApplyingSync = false, lastSync = 0, nickname = "Гость";

function showError(text){ $("lobbyError").textContent = text; }
function getName(){ return ($("nickname").value.trim() || "Гость").slice(0,24); }

$("createBtn").onclick = async () => {
  nickname = getName();
  const res = await fetch("/api/rooms",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({nickname})});
  const data = await res.json();
  location.href = data.url;
};
$("joinBtn").onclick = () => {
  const code = $("roomCode").value.trim().toUpperCase();
  if(code) location.href = "/?room=" + encodeURIComponent(code);
};
$("copyBtn").onclick = async () => {
  await navigator.clipboard.writeText(location.href);
  $("copyBtn").textContent = "✓ Ссылка скопирована";
  setTimeout(()=>$("copyBtn").textContent="↗ Пригласить друзей",1800);
};
$("loadBtn").onclick = () => {
  const url = $("mediaUrl").value.trim();
  if(!url) return alert("Вставьте ссылку на видео.");
  const parsed = parseMedia(url);
  if(!parsed) return alert("Поддерживаются ссылки YouTube и прямые ссылки на MP4, WebM или OGG.");
  send({type:"media",url:parsed.url,kind:parsed.kind,title:$("mediaTitle").value.trim()||"Видео"});
};
$("chatForm").onsubmit = e => {
  e.preventDefault(); const text = $("chatInput").value.trim();
  if(text){send({type:"chat",text});$("chatInput").value="";}
};

function parseMedia(raw){
  try{
    const u = new URL(raw);
    if(u.hostname === "youtu.be" || u.hostname.endsWith("youtube.com")){
      let id = u.hostname === "youtu.be" ? u.pathname.slice(1) : (u.searchParams.get("v") || u.pathname.split("/").filter(Boolean).pop());
      if(!/^[\w-]{11}$/.test(id)) return null;
      return {kind:"youtube",url:id};
    }
    if(["mp4","webm","ogg","ogv"].includes(u.pathname.split(".").pop().toLowerCase())) return {kind:"direct",url:raw};
  }catch(e){}
  return null;
}
function send(data){if(socket && socket.readyState===WebSocket.OPEN) socket.send(JSON.stringify(data));}
function addMessage(item){
  const box=document.createElement("div");box.className="message";
  const head=document.createElement("div");head.className="message-head";
  const name=document.createElement("b");name.textContent=item.name;
  const time=document.createElement("time");time.textContent=item.at;
  const body=document.createElement("p");body.textContent=item.text;
  head.append(name,time);box.append(head,body);$("messages").append(box);$("messages").scrollTop=$("messages").scrollHeight;
}
function renderMembers(names){
  $("members").replaceChildren();
  names.forEach(n=>{const el=document.createElement("span");el.className="member";el.textContent="● "+n;$("members").append(el);});
}
function destroyPlayer(){
  if(ytPlayer && ytPlayer.destroy){try{ytPlayer.destroy()}catch(e){}}
  ytPlayer=null;
  if(videoEl){videoEl.pause();videoEl.remove();videoEl=null;}
  $("player").replaceChildren();
  $("emptyPlayer").classList.remove("hidden");
}
function renderMedia(media){
  currentMedia=media;destroyPlayer();
  if(!media || !media.url) return;
  $("emptyPlayer").classList.add("hidden");
  if(media.kind==="youtube"){
    const iframe=document.createElement("iframe");
    iframe.id="yt-frame";iframe.allow="autoplay; encrypted-media; picture-in-picture";
    iframe.allowFullscreen=true;
    iframe.src=`https://www.youtube.com/embed/${encodeURIComponent(media.url)}?enablejsapi=1&origin=${location.origin}`;
    $("player").append(iframe);
    // The embedded player remains viewable; sync controls are applied when the YouTube API is ready.
    waitForYT();
  }else{
    videoEl=document.createElement("video");videoEl.controls=true;videoEl.playsInline=true;videoEl.src=media.url;
    $("player").append(videoEl);
    videoEl.addEventListener("play",()=>{if(!isApplyingSync)send({type:"control",playing:true,time:videoEl.currentTime})});
    videoEl.addEventListener("pause",()=>{if(!isApplyingSync)send({type:"control",playing:false,time:videoEl.currentTime})});
    videoEl.addEventListener("seeked",()=>{if(!isApplyingSync)send({type:"control",playing:!videoEl.paused,time:videoEl.currentTime})});
  }
}
function waitForYT(){
  const started=Date.now();
  const timer=setInterval(()=>{
    if(window.YT && YT.Player && $("yt-frame")){
      clearInterval(timer);
      ytPlayer=new YT.Player("yt-frame",{events:{
        onReady:()=>{if(window.pendingSync)applySync(window.pendingSync);}
      }});
    }else if(Date.now()-started>15000)clearInterval(timer);
  },250);
}
function applySync(state){
  window.pendingSync=state;isApplyingSync=true;
  if(videoEl){
    try{videoEl.currentTime=state.time||0;if(state.playing)videoEl.play().catch(()=>{});else videoEl.pause();}catch(e){}
  }else if(ytPlayer && ytPlayer.seekTo){
    try{ytPlayer.seekTo(state.time||0,true);if(state.playing)ytPlayer.playVideo();else ytPlayer.pauseVideo();}catch(e){}
  }
  setTimeout(()=>isApplyingSync=false,700);
}
async function enterRoom(code){
  nickname=getName();
  const info=await fetch("/api/rooms/"+encodeURIComponent(code));
  if(!info.ok){showError("Комната не найдена. Проверьте код или создайте новую.");return;}
  const data=await info.json();
  $("lobby").classList.add("hidden");$("watch").classList.remove("hidden");
  $("roomLabel").textContent="Код: "+code+" · "+(data.members.length||0)+" участников";
  renderMedia(data.media);renderMembers(data.members);data.chat.forEach(addMessage);
  const proto=location.protocol==="https:"?"wss":"ws";
  socket=new WebSocket(`${proto}://${location.host}/ws/${code}?name=${encodeURIComponent(nickname)}`);
  socket.onmessage=e=>{
    const msg=JSON.parse(e.data);
    if(msg.type==="state"){
      renderMedia(msg.state.media);renderMembers(msg.state.members);
      if(msg.state.chat.length){$("messages").replaceChildren();msg.state.chat.forEach(addMessage);}
      applySync({time:msg.state.time,playing:msg.state.playing});
    }
    if(msg.type==="media")renderMedia(msg.media);
    if(msg.type==="sync")applySync(msg);
    if(msg.type==="chat")addMessage(msg.item);
    if(msg.type==="members")renderMembers(msg.members);
  };
  socket.onclose=()=>{if(!$("watch").classList.contains("hidden"))console.log("Соединение с комнатой закрыто");};
}
if(roomCode) enterRoom(roomCode.toUpperCase());
iframe.allow = "autoplay; encrypted-media; picture-in-picture";
iframe.referrerPolicy = "strict-origin-when-cross-origin";
