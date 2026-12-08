'use strict';

const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {Worker}=require('node:worker_threads');
const express=require('express');
const {fail}=require('./store');

function password(dir) {
  if(process.env.TANK_ADMIN_PASSWORD) return process.env.TANK_ADMIN_PASSWORD;
  const file=path.join(dir,'admin-password');
  try {fs.writeFileSync(file,crypto.randomBytes(24).toString('base64url')+'\n',{mode:0o600,flag:'wx'});}
  catch(e) {if(e.code!=='EEXIST') throw e;}
  return fs.readFileSync(file,'utf8').trim();
}
function trial(revision) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(path.join(__dirname,'trial.js'),{workerData:revision,resourceLimits:{maxOldGenerationSizeMb:64}});
    const timer=setTimeout(()=>{resolve({ok:false,error:'试跑超过 10 秒，已停止'});worker.terminate();},10000);
    worker.once('message',r=>{clearTimeout(timer);resolve(r);worker.terminate();});
    worker.once('error',e=>{clearTimeout(timer);reject(e);});
    worker.once('exit',()=>{clearTimeout(timer);reject(Error('试跑线程已退出'));});
  });
}
function adminApi(store,dir,onCatalog) {
  const api=express.Router(), sessions=new Map(), failures=new Map();
  const digest=s=>crypto.createHash('sha256').update(s).digest();
  const secret=password(dir);
  if(secret.length<12) throw Error('管理密码至少需要 12 个字符');
  const expected=digest(secret);
  let testing=false;
  const prune=setInterval(()=>{
    const now=Date.now();
    for(const [key,expiry] of sessions) if(expiry<=now) sessions.delete(key);
    for(const [key,f] of failures) if(f.expiry<=now) failures.delete(key);
  },60000);prune.unref();
  api.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(req.method!=='GET' && (req.get('X-Arena-Admin')!=='1' || !req.is('application/json'))) return res.status(403).json({error:'仅接受来自管理页面的操作'});
    next();
  },express.json({limit:'384kb'}));
  const session=req=>/(?:^|;\s*)arena_admin=([\w-]+)/.exec(req.headers.cookie||'')?.[1];
  api.post('/login',(req,res)=>{
    const ip=req.socket.remoteAddress, now=Date.now(), prior=failures.get(ip);
    if(prior?.expiry>now && prior.count>=8) fail(429,'尝试过多，请在十分钟后重试');
    if(typeof req.body?.password!=='string' || !crypto.timingSafeEqual(expected,digest(req.body.password))) {
      failures.set(ip,{count:(prior?.expiry>now?prior.count:0)+1,expiry:prior?.expiry>now?prior.expiry:now+600000});
      fail(401,'密码不正确');
    }
    failures.delete(ip);sessions.delete(session(req));
    const token=crypto.randomBytes(32).toString('base64url');
    sessions.set(token,now+8*3600000);
    res.cookie('arena_admin',token,{path:'/api/admin',sameSite:'strict',httpOnly:true,secure:req.secure || req.get('origin')?.startsWith('https://'),maxAge:8*3600000});
    res.json({ok:true});
  });
  api.use((req,res,next)=>{if((sessions.get(session(req))||0)<=Date.now()) return res.status(401).json({error:'请先登录'});next();});
  api.post('/logout',(req,res)=>{sessions.delete(session(req));res.clearCookie('arena_admin',{path:'/api/admin'});res.json({ok:true});});
  api.get('/ais',(req,res)=>res.json(store.summaries()));
  api.post('/ais',(req,res)=>res.status(201).json(store.create(req.body.copy)));
  api.get('/ais/:id',(req,res)=>res.json(store.detail(req.params.id)));
  api.put('/ais/:id',(req,res)=>res.json(store.save(req.params.id,req.body.stamp,req.body.draft)));
  api.post('/ais/:id/test',async(req,res,next)=>{
    if(testing) return res.status(429).json({error:'已有试跑进行中，请稍后重试'});
    testing=true;
    try {
      const row=store.check(req.params.id,req.body.stamp);
      const report=await trial(row.draft);
      res.json(store.tested(row.id,row.stamp,report));
    } catch(e) {next(e);} finally {testing=false;}
  });
  for(const action of ['publish','rollback','hide','delete']){
    api.post('/ais/:id/'+action,(req,res)=>{
      const {id}=req.params,{stamp,version}=req.body;
      if(action==='rollback' && !Number.isSafeInteger(version)) fail(400,'请选择历史版本');
      if(action==='publish'||action==='rollback') store.release(id,stamp,action==='rollback'?version:undefined);
      else store.remove(id,stamp,action==='delete');
      onCatalog();
      res.json(action==='delete'?{ok:true}:store.detail(id));
    });
  }
  api.use((error,req,res,next)=>{
    const status=error.status||500;
    if(status>=500) console.error('Admin request failed',error.message);
    res.status(status).json({error:status>=500?'管理服务错误':error.message});
  });
  return api;
}
module.exports={adminApi};
