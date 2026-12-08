const test = require('node:test');
const assert = require('node:assert/strict');
const { GameRoom } = require('../server/GameRoom');
const { nativeController } = require('../server/ai/scripts');
const { source } = require('../server/ai/gptOnline');
const { CELL_W } = require('../shared/constants');

test('GPT takes first-tick contact hits even with a wall behind the target', () => {
  const rev = { id:'gpt', name:'GPT', source, params:{} };
  const library = { list:()=>[rev], get:()=>rev, controller:nativeController };
  const io = { to:()=>({emit(){}}) };
  for (let i = 0; i < 100; i++) {
    const room = new GameRoom('TEST', io, ()=>{}, library);
    room.addPlayer({id:'socket',join(){}}, 'driver', 'target');
    room.updateSettings('driver', {mapKey:'D',presetKey:'classic3',mode:'ffa'});
    room.updateSlot('driver', 1, {type:'AI'});
    room.startGame('driver');
    room.stopLoop();
    room.sim.readyTicks = 0;
    const [target, bot] = room.sim.tanks;
    const x = (i%10+0.5)*CELL_W;
    const y = (Math.floor(i/10)+0.5)*CELL_W;
    Object.assign(target,{x:x+0.45,y,angle:Math.PI,invuln:0});
    Object.assign(bot,{x:x-0.45,y,angle:0,cooldown:0});
    room.tick();
    assert.equal(bot.kills,1,'cell '+i);
    if (!room.sim.finished) room.disposeControllers();
  }
});
