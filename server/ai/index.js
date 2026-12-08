'use strict';

const {seeds,nativeController} = require('./scripts');
const definitions = seeds();
function createAiController(aiId) {
  const definition = definitions.find(item=>item.id===aiId);
  if (!definition) throw new Error('找不到内置 AI：'+aiId);
  return nativeController(definition);
}
module.exports = { createAiController };
