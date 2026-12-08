'use strict';

const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { migrateIndependent } = require('./migrate-independent');
const { seeds, template } = require('../ai/scripts');

function fail(status, message) {
  throw Object.assign(new Error(message), {status});
}
function checkJsonValue(value, depth = 0) {
  if (depth > 6) fail(400, '参数嵌套层级过深');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(400, '参数中的数值必须为有限数字');
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) checkJsonValue(item, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') fail(400, '参数包含非法键名');
      checkJsonValue(v, depth + 1);
    }
    return;
  }
  fail(400, '参数包含不支持的数据类型');
}
function content(value) {
  const {name, description = '', source: input, params = {}} = value || {};
  const source = Array.isArray(input) && input.every(line=>typeof line==='string') ? input.join('\n') : input;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) fail(400, '名称需要 1–40 个字符');
  if (typeof description !== 'string' || description.length > 500) fail(400, '简介最多 500 个字符');
  if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source) > 192 * 1024) fail(400, '脚本不能为空，最大 192 KB');
  if (!params || Array.isArray(params) || typeof params !== 'object' || JSON.stringify(params).length > 4096) fail(400, '参数须为不超过 4 KB 的 JSON 对象');
  checkJsonValue(params, 0);
  return {name:name.trim(), description, source, params};
}
class Store {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS ai(
        id TEXT PRIMARY KEY, draft TEXT NOT NULL, stamp INTEGER NOT NULL DEFAULT 1,
        tested INTEGER, report TEXT, active INTEGER, visible INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS versions(
        id TEXT REFERENCES ai(id) ON DELETE CASCADE, v INTEGER, body TEXT NOT NULL,
        created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(id,v)
      );
      CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY);
    `);
    this.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM settings WHERE k='seeded'").get()) return;
      for (const seed of seeds()) {
        const body = JSON.stringify(content(seed));
        this.db.prepare('INSERT INTO ai(id,draft,active,visible) VALUES(?,?,1,1)').run(seed.id,body);
        this.db.prepare('INSERT INTO versions(id,v,body) VALUES(?,1,?)').run(seed.id,body);
      }
      this.db.prepare("INSERT INTO settings VALUES('seeded')").run();
    });
    this.transaction(()=>migrateIndependent(this.db,seeds()));
    this.reload();
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  reload() {
    this.active = new Map(this.db.prepare('SELECT ai.id,active AS version,body FROM ai JOIN versions ON ai.id=versions.id AND active=v WHERE visible=1 ORDER BY ai.rowid').all().map(r=>[r.id,{...JSON.parse(r.body),id:r.id,version:r.version}]));
  }
  list() { return [...this.active.values()].map(({id,name,description,version})=>({id,name,description,version})); }
  get(id) { return this.active.get(id); }
  summaries() {
    return this.db.prepare("SELECT id,json_extract(draft,'$.name') AS name,active,visible,stamp FROM ai ORDER BY rowid").all();
  }
  detail(id) {
    const row = this.db.prepare('SELECT * FROM ai WHERE id=?').get(id);
    if (!row) fail(404,'AI 已删除或不存在');
    const history = this.db.prepare("SELECT v,created,json_extract(body,'$.name') AS name FROM versions WHERE id=? ORDER BY v DESC").all(id);
    return {...row,draft:JSON.parse(row.draft),report:JSON.parse(row.report),history};
  }
  create(copy) {
    const draft = copy ? this.detail(copy).draft : {name:'新建 AI',description:'',params:{},source:template};
    if (copy) draft.name = draft.name.slice(0,35)+' 副本';
    const id = randomUUID();
    this.db.prepare('INSERT INTO ai(id,draft) VALUES(?,?)').run(id, JSON.stringify(draft));
    return this.detail(id);
  }
  check(id,stamp) {
    const row=this.detail(id);
    if (row.stamp !== stamp) fail(409,'草稿已在其他页面更新，请重新载入后再编辑');
    return row;
  }
  save(id,stamp,draft) {
    this.check(id,stamp);
    this.db.prepare('UPDATE ai SET draft=?, stamp=stamp+1,tested=NULL,report=NULL WHERE id=?').run(JSON.stringify(content(draft)),id);
    return this.detail(id);
  }
  tested(id,stamp,report) {
    this.check(id,stamp);
    this.db.prepare('UPDATE ai SET tested=?,report=? WHERE id=?').run(report.ok ? stamp : null,JSON.stringify(report),id);
    return this.detail(id);
  }
  release(id,stamp,rollback) {
    this.transaction(()=>{
      const row=this.check(id,stamp);
      let draft=JSON.stringify(row.draft);
      if (rollback !== undefined) {
        const prior=this.db.prepare('SELECT body FROM versions WHERE id=? AND v=?').get(id,rollback);
        if (!prior) fail(404,'找不到该历史版本');
        draft=prior.body;
      } else if (row.tested !== stamp) fail(409,'请先试跑当前草稿');
      const v=(row.history[0]?.v || 0)+1;
      this.db.prepare('INSERT INTO versions(id,v,body) VALUES(?,?,?)').run(id,v,draft);
      this.db.prepare('UPDATE ai SET active=?,draft=?,visible=1,stamp=stamp+1,tested=NULL,report=NULL WHERE id=?').run(v,draft,id);
    });
    this.reload(); return this.detail(id);
  }
  remove(id,stamp,permanent) {
    this.transaction(()=>{
      this.check(id,stamp);
      this.db.prepare(permanent?'DELETE FROM ai WHERE id=?':'UPDATE ai SET visible=0,stamp=stamp+1,tested=NULL WHERE id=?').run(id);
    });
    this.reload();
  }
}
module.exports={Store,fail};
