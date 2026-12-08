'use strict';

function createQwenController() {
  let patrol=0, nextTurn=0, previous=null, stalled=0;
  return function decide(state,profile) {
    const {me,enemies,nodes,cellSize}=state;
    if(!enemies.length) return {move:0,turn:0,fire:false};
    const distance=p=>Math.hypot(p.x-me.x,p.y-me.y);
    const enemy=enemies.reduce((a,b)=>distance(a)<distance(b)?a:b);
    const range=distance(enemy);
    const bearing=Math.atan2(enemy.y-me.y,enemy.x-me.x);
    const error=a=>Math.atan2(Math.sin(a-me.angle),Math.cos(a-me.angle));
    const trace=state.traceRay(me.x,me.y,bearing,range,0);
    const clear=distance(trace[1])>=range-0.15;
    let target=enemy;
    if(nodes.length && (range<(profile.flankRange??6) || stalled>0.5)) {
      if(state.time>=nextTurn) {
        patrol=(patrol+1)%nodes.length;nextTurn=state.time+1.6;
        if(stalled>0.5) stalled=0;
      }
      const node=nodes[(me.slot+patrol)%nodes.length];
      target={x:node.cx*cellSize,y:node.cy*cellSize};
    }
    const waypoint=state.nextWaypoint(me.x,me.y,target.x,target.y);
    const shot=clear && Math.abs(error(bearing))<0.3 && me.bulletsLeft>0 && me.cooldown<=0;
    const angle=shot?bearing:Math.atan2(waypoint.y-me.y,waypoint.x-me.x);
    const delta=error(angle),reverse=Math.abs(delta)>2.15 && !shot;
    const steering=reverse?error(angle+Math.PI):delta;
    const move=Math.abs(steering)<0.8?(reverse?-1:1):0.13;
    if(previous) {
      const dt=Math.min(0.1,state.time-previous.time);
      stalled=Math.hypot(me.x-previous.x,me.y-previous.y)<dt*0.12?stalled+dt:0;
    }
    previous={x:me.x,y:me.y,time:state.time};
    return {move,turn:Math.max(-1,Math.min(1,steering*4)),fire:shot && Math.abs(delta)<0.12};
  };
}
module.exports={createQwenController};
