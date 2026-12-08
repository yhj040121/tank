'use strict';

const {isDeepStrictEqual} = require('node:util');
const {decideBuiltInAI} = require('../ai/tacticalAIs');

// Fingerprint the previous factory defaults. Copied and user-edited algorithms
// have their own identity and must not be silently replaced during the upgrade.
const previousSource = decideBuiltInAI.toString().replace('function decideBuiltInAI(', 'function decide(')+'\n';
const oldParams = {claude:[.55,.96],deepseek:[.45,.82],gemini:[.72,.88],qwen:[.64,.86]};
function migrateIndependent(db,definitions) {
  if (db.prepare("SELECT 1 FROM settings WHERE k='independent-ai-v1'").get()) return;
  for(const next of definitions) {
    const pair=oldParams[next.id];
    if (!pair) continue;
    const row=db.prepare('SELECT * FROM ai WHERE id=?').get(next.id);
    if (!row) continue;
    function replacement(raw) {
      if (!raw) return null;
      const previous=JSON.parse(raw);
      if(previous.source!==previousSource || !isDeepStrictEqual(previous.params,{aggro:pair[0],ricochetPref:pair[1]})) return null;
      return JSON.stringify({...previous,source:next.source,params:next.params,description:previous.description || next.description});
    }
    const draft=replacement(row.draft);
    const published=replacement(db.prepare('SELECT body FROM versions WHERE id=? AND v=?').get(next.id,row.active)?.body);
    let active=row.active;
    if(published) {
      active=db.prepare('SELECT MAX(v)+1 AS v FROM versions WHERE id=?').get(next.id).v;
      db.prepare('INSERT INTO versions(id,v,body) VALUES(?,?,?)').run(next.id,active,published);
    }
    if(draft || published) db.prepare('UPDATE ai SET draft=?,active=?,stamp=stamp+1,tested=NULL,report=NULL WHERE id=?').run(draft||row.draft,active,next.id);
  }
  db.prepare("INSERT INTO settings VALUES('independent-ai-v1')").run();
}
module.exports={migrateIndependent};
