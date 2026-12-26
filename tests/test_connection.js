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
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let mode="lost-response", calls=[], messages=[], ids=new Set();
const state=()=>({revision:0,media:{kind:"empty",url:""},time:0,playing:false,members:["Alice","Bob"],chat:messages.slice()});
ctx.fetch=async (url,options)=>{
  if (mode==="missing") return {status:404,ok:false};
  if (options.method==="POST") {
    const {command}=JSON.parse(options.body);
    calls.push(command);
    if (!ids.has(command.id)) {
      ids.add(command.id);
      messages.push({id:command.id,name:"Alice",kind:"text",text:command.text,at:"12:00"});
    }
    if (mode==="lost-response") {mode="online";throw new Error("Network lost after delivery");}
    return {status:200,ok:true,json:async()=>({ok:true,state:state()})};
  }
  return {status:200,ok:true,json:async()=>state()};
};
(async()=>{
  run('roomCode="TEST123";roomActive=true;nickname="Alice"');
  assert.equal(run('send({type:"chat",text:"hello"})'),true);
  await delay(50);
  assert.equal(run("outgoingQueue.length"),1);
  assert.equal(run("socket"),null);
  assert.match(get("connectionStatus").textContent,/очереди: 1/);
  run("flushQueue()");
  await delay(50);
  assert.equal(run("outgoingQueue.length"),0);
  assert.equal(calls.length,2);
  assert.equal(calls[0].id,calls[1].id);
  assert.equal(messages.length,1);
  assert.equal(get("messages").children.length,1);
  run("pollRoom()");
  await delay(50);
  assert.equal(get("messages").children.length,1);
  assert.match(get("connectionStatus").textContent,/резерв/);
  mode="missing";
  run("send({type:'chat',text:'not delivered'})");
  await delay(50);
  assert.equal(run("roomMissing"),true);
  assert.equal(run("outgoingQueue.length"),1);
  assert.match(get("connectionNotice").textContent,/Создайте новую комнату/);
  assert.equal(run("send({type:'chat',text:'more'})"),false);
  console.log("HTTP fallback without WebSocket, lost response retry, no duplication, room 404: OK");
  process.exit(0);
})().catch(err=>{console.error(err);process.exit(1)});
