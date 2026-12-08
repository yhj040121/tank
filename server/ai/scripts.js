'use strict';

const { createGptController } = require('./gptMaster');
const gptOnline = require('./gptOnline');
const { createClaudeController } = require('./claude');
const { createDeepSeekController } = require('./deepseek');
const { createGeminiController } = require('./geminiMaster');
const { createQwenController } = require('./qwen');
const { isDeepStrictEqual } = require('node:util');

const defaults = [
  ['gpt','GPT',createGptController,{},'预测弹道与自伤规避'],
  ['claude','Claude',createClaudeController,{holdRange:5},'掩体推进与短时避弹'],
  ['deepseek','DeepSeek',createDeepSeekController,{scanRange:16},'路径评分与反弹射击'],
  ['gemini','Gemini',createGeminiController,{aggression:0.65,ricochetBias:1,denial:0.72,safetyMargin:1},'Aegis-Vector 机动控制器'],
  ['qwen','Qwen',createQwenController,{flankRange:6},'巡航侧移与脱困']
].map(([id,name,factory,params,description])=>({
  id,name,factory,params,description,source:factory.toString()+'\n\nconst decide = '+factory.name+'();\n'
}));
const template = `function decide(state, profile) {
  const enemy = state.enemies[0];
  if (!enemy) return { move: 0, turn: 0, fire: false };
  const angle = Math.atan2(enemy.y - state.me.y, enemy.x - state.me.x);
  const diff = normalizeAngle(angle - state.me.angle);
  return {
    move: Math.abs(diff) < 0.6 ? 1 : 0,
    turn: Math.max(-1, Math.min(1, diff * 3)),
    fire: Math.abs(diff) < 0.12
  };
}
`;

function seeds() {
  return defaults.map(({factory,...definition})=>structuredClone(definition));
}

// The native path is available only for an exact shipped algorithm and settings.
function nativeController(revision) {
  if (revision.source === gptOnline.source && isDeepStrictEqual(revision.params, {})) {
    return gptOnline.createController(false);
  }
  const entry=defaults.find(x=>x.source===revision.source && isDeepStrictEqual(x.params,revision.params));
  if (!entry) return null;
  const decide=entry.factory();
  return state=>decide(state,entry.params);
}
module.exports = { seeds, nativeController, template };
