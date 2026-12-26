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
const ctx={document,location:{search:"",origin:"https://example.test",protocol:"https:",host:"example.test"},URL,URLSearchParams,console,setTimeout,clearTimeout,setInterval,clearInterval,WebSocket:{OPEN:1,CONNECTING:0},Date,AbortController};
ctx.window=ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname,"../static/app.js"),"utf8"),ctx);

const run=code=>vm.runInContext(code,ctx);
const timers=new Map();let next=0;
ctx.setTimeout=(fn,ms)=>{timers.set(++next,{fn,ms});return next;};
ctx.clearTimeout=id=>timers.delete(id);
const runTimer=async ms=>{
  const entry=[...timers].find(([,t])=>t.ms===ms);
  assert.ok(entry,"timer "+ms+" not found");
  timers.delete(entry[0]);await entry[1].fn();await Promise.resolve();
};
const sent=[];ctx.sent=sent;
run("send=m=>{sent.push(m);return true}");
let headStatus=200, headUrl;
ctx.fetch=async (url,options)=>{headUrl=url;assert.equal(options.method,"HEAD");return {status:headStatus,ok:headStatus===200}};
(async()=>{
  run('renderMedia({kind:"direct",url:"/uploads/0123456789abcdef0123456789abcdef.mp4"})');
  const v=run("videoEl");
  v.duration=2700;v.currentTime=824;v.paused=false;v.readyState=4;
  v.listeners.play();v.listeners.timeupdate();
  assert.equal(sent.at(-1).time,824);
  const oldCount=sent.length;
  // Browser may reset its position to zero when the source becomes invalid.
  v.error={code:2};v.currentTime=0;v.paused=true;v.listeners.error();
  await runTimer(1000);
  assert.match(headUrl,/_retry=/);
  assert.match(v.src,/_retry=/);
  v.error=null;v.listeners.loadedmetadata();
  assert.equal(v.currentTime,824);
  assert.equal(v.paused,false);
  await runTimer(900);
  assert.equal(sent.length,oldCount);
  // A later failure caused by the server losing the uploaded file must be explicit.
  v.currentTime=830;v.listeners.timeupdate();v.error={code:2};headStatus=404;v.listeners.error();
  await runTimer(2000);
  assert.match(get("player").querySelector(".player-error").textContent,/больше нет на сервере/);
  run("destroyPlayer()");
  console.log("Mid-stream network retry, resume at 824 s, no false control, HTTP 404 notice: OK");
  process.exit(0);
})().catch(err=>{console.error(err);process.exit(1)});
