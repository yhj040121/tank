'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {Store} = require('../server/admin/store');
const {sandbox,engine} = require('../server/ai/sandbox');
const {createController} = require('../server/ai/execution');
const {GameRoom} = require('../server/GameRoom');

function publish(store, row) {
  store.tested(row.id,row.stamp,{ok:true});
  return store.release(row.id,row.stamp);
}

test('history, independent drafts, stale revisions and deletion survive reopening SQLite', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tank-store-'));
  const file=path.join(dir,'test.sqlite');
  let store=new Store(file);
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  assert.equal(store.list().length,5);
  const first=store.create('claude');
  const changed=store.save(first.id,first.stamp,{...first.draft,name:'Variant',params:{holdRange:7}});
  assert.equal(store.get('claude').params.holdRange,5);
  assert.throws(()=>store.tested(first.id,first.stamp,{ok:true}),/更新/);
  assert.throws(()=>store.release(first.id,changed.stamp),/试跑/);
  const v1=publish(store,changed);
  const v2=publish(store,store.save(v1.id,v1.stamp,{...v1.draft,name:'Variant 2'}));
  const rolled=store.release(v2.id,v2.stamp,1);
  assert.equal(rolled.active,3);
  store.remove('gpt',store.detail('gpt').stamp,true);
  store.db.close();store=new Store(file);
  assert.equal(store.get(v1.id).name,'Variant');
  assert.equal(store.get('gpt'),undefined);
  store.remove(v1.id,rolled.stamp,false);
  assert.equal(store.get(v1.id),undefined);
  assert.equal(store.detail(v1.id).history.length,3);
});

test('sandbox enforces its budget and emits valid game commands from edited scripts',async()=>{
  const q=await engine();
  const make=source=>sandbox(q,{source,params:{}},'A');
  const broken=make('function decide(){while(true){}}');
  try {assert.throws(()=>broken.decide({}),/interrupt/i);} finally {broken.dispose();}
  const fine=make('function decide(){return {move:0.75,turn:0,fire:true}}');
  try {assert.deepEqual(fine.decide({}),{move:.75,turn:0,fire:true});} finally {fine.dispose();}
});

test('eight custom tanks move in an ongoing round after their published version is removed',async t=>{
  const store=new Store(':memory:');
  store.controller=createController;
  let row=store.create();
  row=publish(store,store.save(row.id,row.stamp,{...row.draft,source:'function decide(){return {move:1,turn:0,fire:false};}'}));
  const r=new GameRoom('WORKER',{to:()=>({emit(){}})},()=>{},store);
  t.after(()=>{r.stopLoop();r.disposeControllers();store.db.close();});
  r.addPlayer({id:'host',join(){}},'host','test');r.claimSeat('host',-1);
  for(let i=0;i<8;i++)r.updateSlot('host',i,{type:'AI',aiId:row.id});
  assert.ok(r.startGame('host').ok);r.stopLoop();r.sim.readyTicks=0;
  const start=r.sim.tanks.map(({x,y})=>({x,y}));
  assert.ok(r.sim.tanks.every(t=>t.aiVersion===1));
  store.remove(row.id,row.stamp,true);
  const until=performance.now()+4500;
  while(performance.now()<until) {
    r.tick();
    if(r.sim.tanks.every((t,i)=>Math.hypot(t.x-start[i].x,t.y-start[i].y)>.15)) break;
    await new Promise(resolve=>setTimeout(resolve,16));
  }
  assert.ok(r.sim.tanks.every((t,i)=>!t.aiError && Math.hypot(t.x-start[i].x,t.y-start[i].y)>.15));
  r.returnToLobby('host');
  assert.match(r.startGame('host').error,/下架/);
});

test('JSON line arrays run as independent scripts; factory upgrade preserves custom drafts and history',t=>{
  const {decideBuiltInAI}=require('../server/ai/tacticalAIs');
  const {migrateIndependent}=require('../server/admin/migrate-independent');
  const {seeds}=require('../server/ai/scripts');
  const store=new Store(':memory:');
  t.after(()=>store.db.close());
  assert.equal(new Set(seeds().map(d=>d.source)).size,5);
  const old={name:'Claude',description:'',source:decideBuiltInAI.toString().replace('function decideBuiltInAI(','function decide(')+'\n',params:{aggro:.55,ricochetPref:.96}};
  store.db.prepare('UPDATE versions SET body=? WHERE id=? AND v=1').run(JSON.stringify(old),'claude');
  const saved=store.save('claude',store.detail('claude').stamp,{...old,source:['function decide(){',' return {move:0,turn:0,fire:false};','}'],params:{patrol:[1,true]}});
  store.db.prepare("DELETE FROM settings WHERE k='independent-ai-v1'").run();
  for(let i=0;i<2;i++) store.transaction(()=>migrateIndependent(store.db,seeds()));
  store.reload();
  const result=store.detail('claude');
  assert.equal(result.active,2);
  assert.deepEqual(result.draft,saved.draft);
  assert.equal(result.draft.source,'function decide(){\n return {move:0,turn:0,fire:false};\n}');
  assert.equal(store.get('claude').source,seeds().find(x=>x.id==='claude').source);
  store.release('claude',result.stamp,1);
  assert.equal(store.get('claude').source,old.source);
});
