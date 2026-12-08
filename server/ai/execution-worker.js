'use strict';

const {parentPort} = require('node:worker_threads');
const {engine,sandbox,diagnostic} = require('./sandbox');

engine().then(Q=>{
  const tanks=new Map();
  parentPort.on('message', ({id,op,revision,mapKey,state})=>{
    try {
      if (op==='open') { tanks.set(id,sandbox(Q,revision,mapKey)); parentPort.postMessage({id,ready:true}); }
      else if (op==='step') parentPort.postMessage({id,cmd:tanks.get(id).decide(state)});
      else { tanks.get(id)?.dispose(); tanks.delete(id); }
    } catch(e) {
      tanks.get(id)?.dispose();tanks.delete(id);
      parentPort.postMessage({id,error:diagnostic(e)});
    }
  });
});
