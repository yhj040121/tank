'use strict';

const {Worker} = require('node:worker_threads');
const path = require('node:path');
const {nativeController} = require('./scripts');
const idle = Object.freeze({move:0,turn:0,fire:false});
const pools = new Map();
let serial=0;

// Copies of a published version share a worker, but each tank has its own VM.
// A hard timeout affects only that version. Physics never waits for a worker.
function pool(key) {
  if (pools.has(key)) return pools.get(key);
  const worker=new Worker(path.join(__dirname,'execution-worker.js'),{resourceLimits:{maxOldGenerationSizeMb:64}});
  const group={worker,clients:new Map()};
  pools.set(key,group);
  function fail(message) {
    if (pools.get(key)!==group) return;
    pools.delete(key);
    for (const c of group.clients.values()) { clearTimeout(c.timer);c.error=message; }
    worker.terminate();
  }
  group.send=(c,msg)=>{
    c.pending=true;
    c.timer=setTimeout(()=>fail('AI 工作线程超过执行时限'),3000);
    worker.postMessage(msg);
  };
  worker.on('message',m=>{
    const c=group.clients.get(m.id);
    if (!c) return;
    clearTimeout(c.timer);c.pending=false;
    if (m.error) c.error=m.error;
    if (m.cmd) {c.cmd=m.cmd;c.at=performance.now();}
  });
  worker.on('error',e=>fail(e.message));
  worker.on('exit',()=>fail('AI 工作线程已停止'));
  return group;
}

function createController(revision,mapKey) {
  const native=nativeController(revision);
  if (native) return native;
  const key=revision.id+'@'+revision.version, group=pool(key), id=++serial;
  const c={at:0,cmd:idle};
  group.clients.set(id,c);
  group.send(c,{id,op:'open',revision,mapKey});
  function decide(state) {
    if (c.error) throw Error(c.error);
    if (!c.pending) {
      const {traceRay,nextWaypoint,...data}=state;
      group.send(c,{id,op:'step',state:data});
    }
    return performance.now()-c.at<200 ? c.cmd : idle;
  }
  decide.dispose=()=>{
    if (!group.clients.delete(id)) return;
    clearTimeout(c.timer);
    if (pools.get(key)!==group) return;
    if (group.clients.size) group.worker.postMessage({id,op:'close'});
    else {pools.delete(key);group.worker.terminate();}
  };
  return decide;
}
module.exports={createController};
