'use strict';

function createClaudeController() {
  // Compare positions one short step ahead before leaving cover.
  function clearance(state, drive) {
    const {me, params} = state;
    const speed = drive * (drive >= 0 ? params.fwdSpeed : params.revSpeed);
    let closest = Infinity;
    for (const bullet of state.bullets) {
      if (bullet.isMine && !bullet.armedSelf) continue;
      for (const dt of [0.12, 0.24, 0.36]) {
        if (dt > bullet.life) continue;
        const dx = me.x + Math.cos(me.angle) * speed * dt - bullet.x - bullet.vx * dt;
        const dy = me.y + Math.sin(me.angle) * speed * dt - bullet.y - bullet.vy * dt;
        closest = Math.min(closest, Math.hypot(dx, dy));
      }
    }
    return closest;
  }

  return function decide(state, profile) {
    const {me, enemies, params} = state;
    if (!enemies.length) return {move:0, turn:0, fire:false};
    const distance = e => Math.hypot(e.x - me.x, e.y - me.y);
    const enemy = enemies.reduce((a,b) => distance(a) < distance(b) ? a : b);
    const range = distance(enemy);
    const direct = Math.atan2(enemy.y-me.y, enemy.x-me.x);
    const path = state.traceRay(me.x, me.y, direct, range, 0);
    const visible = Math.hypot(path[1].x-me.x,path[1].y-me.y) >= range-0.15;
    const point = visible ? enemy : state.nextWaypoint(me.x,me.y,enemy.x,enemy.y);
    const aim = Math.atan2(point.y-me.y, point.x-me.x);
    const turn = Math.atan2(Math.sin(aim-me.angle), Math.cos(aim-me.angle));
    let move = Math.abs(turn) < 0.65 ? 1 : 0;
    if (visible && range < (profile.holdRange ?? 5)) move = range < 2.5 ? -0.8 : 0;
    if (clearance(state,move) < params.tankRadius + params.bulletRadius + 0.35) {
      move = [0,1,-1].reduce((a,b)=>clearance(state,a) > clearance(state,b) ? a : b);
    }
    return {move, turn:Math.max(-1,Math.min(1,turn*4)), fire:visible && Math.abs(turn)<0.1 && me.bulletsLeft>0};
  };
}
module.exports = {createClaudeController};
