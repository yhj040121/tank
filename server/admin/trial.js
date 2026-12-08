'use strict';

const {parentPort,workerData} = require('node:worker_threads');
const {GameRoom} = require('../GameRoom');
const {nativeController} = require('../ai/scripts');
const {engine,sandbox,diagnostic} = require('../ai/sandbox');

async function run(draft) {
  let seed=1937, distance=0, shots=0, failure;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const rev={...draft,id:'trial',version:1};
  const Q=await engine();
  const library={
    list:()=>[rev], get:()=>rev,
    controller:()=>{
      const native=nativeController(rev);
      const guest=native ? null : sandbox(Q,rev,'A');
      const decide=state=>{
        try {return native ? native(state) : guest.decide(state);}
        catch(e) {failure=diagnostic(e);throw e;}
      };
      decide.dispose=()=>guest?.dispose();
      return decide;
    }
  };
  const io={to:()=>({emit:(name,data)=>{
    if(name==='game:snapshot') shots+=data.events.filter(e=>e[0]==='f' && e[1]===1).length;
  }})};
  const room=new GameRoom('TRIAL',io,()=>{},library,random);
  room.addPlayer({id:'test',join(){}},'driver','陪练');
  room.updateSettings('driver',{mapKey:'A',presetKey:'classic3'});
  room.updateSlot('driver',1,{type:'AI'});
  room.startGame('driver');room.stopLoop();room.sim.readyTicks=0;
  const me=room.sim.tanks[1];
  try {
    for(let i=0;i<360 && !room.sim.finished;i++) {
      const {x,y}=me;
      room.tick();
      if (failure) throw Error(failure);
      distance+=Math.hypot(me.x-x,me.y-y);
    }
    return {ok:true,seconds:+room.sim.time.toFixed(2),distance:+distance.toFixed(2),shots};
  } finally {if(!room.sim.finished) room.disposeControllers();}
}
run(workerData).then(result=>parentPort.postMessage(result)).catch(e=>parentPort.postMessage({ok:false,error:diagnostic(e)}));
