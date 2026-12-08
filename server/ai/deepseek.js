'use strict';

function createDeepSeekController() {
  let nextScan = 0, scan = 0, shot = null;
  function segmentDistance(p,a,b) {
    const dx=b.x-a.x, dy=b.y-a.y;
    const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1)));
    return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);
  }
  return function decide(state,profile) {
    const {me,enemies,params}=state;
    if (!enemies.length) return {move:0,turn:0,fire:false};
    const dist=e=>Math.hypot(e.x-me.x,e.y-me.y);
    const target=enemies.reduce((a,b)=>dist(a)<dist(b)?a:b);
    const direct=Math.atan2(target.y-me.y,target.x-me.x);
    if (state.time>=nextScan) {
      nextScan=state.time+0.1;
      const candidates=[direct,me.angle];
      if (shot!==null) candidates.push(shot);
      for(let i=0;i<12;i++) candidates.push(direct+(i+(scan%3)/3)*Math.PI/6);
      scan++; shot=null;
      let best=Infinity;
      for(const a of candidates) {
        const x=me.x+Math.cos(a)*params.muzzleLen,y=me.y+Math.sin(a)*params.muzzleLen;
        const pts=state.traceRay(x,y,a,Math.min(22,profile.scanRange??16),2);
        let length=0;
        for(let i=1;i<pts.length;i++) {
          const start=pts[i-1],end=pts[i];
          if(i>1 && segmentDistance(me,start,end)<params.tankRadius+params.bulletRadius) break;
          const hits=enemies.filter(e=>segmentDistance(e,start,end)<params.tankRadius);
          for(const e of hits) {
            const cost=length+Math.hypot(e.x-start.x,e.y-start.y)+i*0.5+Math.abs(Math.atan2(Math.sin(a-me.angle),Math.cos(a-me.angle)));
            if(cost<best){best=cost;shot=a;}
          }
          length+=Math.hypot(end.x-start.x,end.y-start.y);
        }
      }
    }
    const wp=state.nextWaypoint(me.x,me.y,target.x,target.y);
    const aim=shot??Math.atan2(wp.y-me.y,wp.x-me.x);
    const error=Math.atan2(Math.sin(aim-me.angle),Math.cos(aim-me.angle));
    return {move:shot===null && Math.abs(error)<0.7 ? 1 : 0,turn:Math.max(-1,Math.min(1,error*6)),fire:shot!==null && Math.abs(error)<0.07 && me.cooldown<=0 && me.bulletsLeft>0};
  };
}
module.exports={createDeepSeekController};
