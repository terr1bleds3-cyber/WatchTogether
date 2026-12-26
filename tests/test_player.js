const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
class Element {
  constructor(tag = "div") {this.tagName=tag;this.children=[];this.listeners={};this.classList={add(){},remove(){},toggle(){}};this.style={};this.value="";}
  append(...els){this.children.push(...els);for(const el of els)el.parent=this;}
  replaceChildren(){this.children=[];}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);}
  setAttribute(){}
  removeAttribute(){}
  addEventListener(name,fn){this.listeners[name]=fn;}
  querySelector(sel){return this.children.find(x=>"."+x.className===sel);}
  focus(){}
  pause(){this.paused=true;}
  load(){}
  play(){this.paused=false;return Promise.resolve();}
}
const els=new Map();
const get=id=>{if(!els.has(id))els.set(id,new Element());return els.get(id);};
let players=0;
const document={getElementById:get,createElement:t=>new Element(t),addEventListener(){},head:new Element()};
const ctx={document,location:{search:"",origin:"https://example.test",protocol:"https:",host:"example.test"},URL,URLSearchParams,console,setTimeout,clearTimeout,setInterval,clearInterval,WebSocket:{OPEN:1,CONNECTING:0},Date};
ctx.window=ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname,"../static/app.js"),"utf8"),ctx);
ctx.YT={PlayerState:{PLAYING:1,PAUSED:2,ENDED:0},Player:class {
  constructor(frame,opts){players++;this.frame=frame;this.events=opts.events;this.t=0;this.state=2;ctx.mock=this;setTimeout(()=>this.events.onReady({target:this}),1);}
  getCurrentTime(){return this.t;}
  getPlayerState(){return this.state;}
  playVideo(){this.state=1;this.events.onStateChange({target:this,data:1});}
  pauseVideo(){this.state=2;this.events.onStateChange({target:this,data:2});}
  seekTo(t){this.t=t;}
  destroy(){this.frame.remove();}
}};
const sent=[];
ctx.sent=sent;
vm.runInContext("socket={readyState:1,send:(m)=>sent.push(JSON.parse(m))}",ctx);
const run=code=>vm.runInContext(code,ctx);
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  run('renderMedia({kind:"youtube",url:"sQZELu53kys"});applySync({playing:true,time:5})');
  await delay(50);
  assert.equal(players,1);
  assert.equal(ctx.mock.state,1);
  assert.equal(ctx.mock.t,5);
  assert.equal(sent.length,0);
  assert.equal(get("player").children.length,1);
  assert.match(get("player").children[0].src,/enablejsapi=1/);
  assert.equal(get("player").children[0].referrerPolicy,"strict-origin-when-cross-origin");
  run('renderMedia({kind:"youtube",url:"sQZELu53kys"})');
  assert.equal(players,1);
  await delay(500);
  ctx.mock.pauseVideo();
  assert.equal(sent.at(-1).playing,false);
  run('applySync({playing:true,time:8})');
  assert.equal(ctx.mock.t,8);
  assert.equal(ctx.mock.state,1);
  ctx.mock.events.onError({data:153});
  assert.match(get("player").querySelector(".player-error").textContent,/153/);
  run('renderMedia({kind:"direct",url:"/uploads/example.mp4"})');
  assert.equal(get("player").children[0].tagName,"video");
  run('destroyPlayer()');
  console.log("YouTube mocked lifecycle, control, duplicate prevention, error and switching: OK");
  process.exit(0);
})().catch(err=>{console.error(err);process.exit(1)});
