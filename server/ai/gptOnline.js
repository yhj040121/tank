'use strict';

const { pointHitsWall, resolveCircleRects, stepBullet } = require('../../shared/physics');

function createController(delayed = true) {
  const history = new Map();
  const routes = new Map();
  const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
  const wrap = a => Math.atan2(Math.sin(a),Math.cos(a));
  const clip = x => Math.max(-1,Math.min(1,x));
  let pending, cachedAim = null, scanAt = 0;
  let anchor, escapeGoal;
  const edges = new Map();

  // Cache maze distances per origin. Walls lie on cell boundaries.
  function routeDistances(s, origin) {
    if (routes.has(origin)) return routes.get(origin);
    const n = s.cells, steps = Array(n*n).fill(Infinity);
    const queue = [origin];
    steps[origin] = 0;
    for (const i of queue) {
      const x = i%n, y = Math.floor(i/n);
      if (!edges.has(i)) {
        edges.set(i,[i-1,i+1,i-n,i+n].filter(j=>{
          if (j<0 || j>=n*n || Math.abs(j%n-x)>1) return false;
          const mx = (x+j%n+1)*s.cellSize/2;
          const my = (y+Math.floor(j/n)+1)*s.cellSize/2;
          return !pointHitsWall(s.rects,mx,my,0.01);
        }));
      }
      for (const j of edges.get(i)) {
        if (steps[j] !== Infinity) continue;
        steps[j] = steps[i]+1;
        queue.push(j);
      }
    }
    routes.set(origin,steps);
    return steps;
  }

  // Timed line segments let both moving objects share the same clock.
  function segment(a,b,start,end) {
    return {x:a.x,y:a.y,start,end,vx:(b.x-a.x)/(end-start),vy:(b.y-a.y)/(end-start)};
  }

  function gap(a,b) {
    const start = Math.max(a.start,b.start), end = Math.min(a.end,b.end);
    if (end<start) return Infinity;
    const x = a.x+a.vx*(start-a.start)-b.x-b.vx*(start-b.start);
    const y = a.y+a.vy*(start-a.start)-b.y-b.vy*(start-b.start);
    const vx = a.vx-b.vx, vy = a.vy-b.vy;
    const dt = Math.max(0,Math.min(end-start,-(x*vx+y*vy)/(vx*vx+vy*vy+1e-12)));
    return Math.hypot(x+vx*dt,y+vy*dt);
  }

  return function decide(s) {
    const m = {...s.me}, p = s.params, dt = 1/60;
    const radius = p.tankRadius+p.bulletRadius;
    if (!s.enemies.length) return {move:0,turn:0,fire:false};
    // The online worker returns its command on the following physics tick.
    if (delayed && pending && Math.abs(s.time-pending.time-dt)<0.001) {
      m.angle += pending.turn*p.turnSpeed*dt;
      const advance = pending.move*(pending.move<0?p.revSpeed:p.fwdSpeed)*dt;
      m.x += advance*Math.cos(m.angle);
      m.y += advance*Math.sin(m.angle);
      resolveCircleRects(s.rects,m,p.tankRadius,s.worldSize);
      m.cooldown -= dt;
      for (const b of s.bullets) stepBullet(s.rects,b,dt);
    }
    const cell = q => Math.floor(q.x/s.cellSize)+s.cells*Math.floor(q.y/s.cellSize);
    const steps = routeDistances(s,cell(m));
    const targets = s.enemies.map(e => {
      const old = history.get(e.id);
      const elapsed = old ? s.time-old.time : 0;
      let vx = 0, vy = 0;
      if (elapsed>0 && elapsed<0.5 && distance(old,e)<2*p.fwdSpeed*elapsed) {
        vx = 0.7*(e.x-old.x)/elapsed+0.3*old.vx;
        vy = 0.7*(e.y-old.y)/elapsed+0.3*old.vy;
      }
      history.set(e.id,{...e,time:s.time,vx,vy});
      const projected = {x:e.x+vx*0.55,y:e.y+vy*0.55};
      resolveCircleRects(s.rects,projected,p.tankRadius,s.worldSize);
      const lead = Math.min(1,distance(m,e)/p.bulletSpeed/0.55);
      return {...e,cost:steps[cell(e)]*s.cellSize+distance(m,e)*0.5,
        angle:Math.atan2(e.y+(projected.y-e.y)*lead-m.y,e.x+(projected.x-e.x)*lead-m.x),
        path:[segment(e,projected,0,0.55),segment(projected,projected,0.55,Infinity)]};
    }).sort((a,b)=>a.cost-b.cost);
    const target = targets[0];
    const waypoint = s.nextWaypoint(m.x,m.y,target.x,target.y);
    // Measure actual displacement, including when commands push against a wall.
    if (!anchor || distance(anchor,s.me)>0.35) anchor = {...s.me,time:s.time};
    if (escapeGoal && distance(m,escapeGoal)<0.24) escapeGoal = null;
    if (s.time-anchor.time>0.85) {
      const center = i=>({x:(i%s.cells+0.5)*s.cellSize,
                          y:(Math.floor(i/s.cells)+0.5)*s.cellSize});
      const here = center(cell(m));
      const exits = edges.get(cell(m)).map(center)
        .sort((a,b)=>distance(a,waypoint)-distance(b,waypoint));
      const choices = distance(m,here)>0.35 ? [here,...exits] : exits;
      escapeGoal = choices.find(q=>!escapeGoal || distance(q,escapeGoal)>0.1) || choices[0];
      anchor = {...s.me,time:s.time};
    }
    const goal = escapeGoal || waypoint;
    const base = Math.atan2(goal.y-m.y,goal.x-m.x);

    function trace(origin,angle,speed,life) {
      const points = s.traceRay(origin.x,origin.y,angle,Math.min(25,speed*life),4);
      const path = [];
      let start = 0, prev = origin;
      for (const point of points) {
        const end = start+distance(point,prev)/speed;
        if (end>start+1e-7) path.push(segment(prev,point,start,end));
        start = end;
        prev = point;
      }
      return path;
    }

    const threats = [];
    const nearby = s.bullets.filter(b=>b.life>0 && distance(b,m)<(p.bulletSpeed+p.fwdSpeed)*0.72+radius)
      .sort((a,b)=>distance(a,m)-distance(b,m)).slice(0,20);
    for (const b of nearby) {
      const path = trace(b,Math.atan2(b.vy,b.vx),Math.hypot(b.vx,b.vy),Math.min(b.life,0.72));
      threats.push(...path.slice(b.isMine&&!b.armedSelf ? 1 : 0));
    }

    // Avoid driving into an opponent's immediate firing lane.
    for (const enemy of targets) {
      if (distance(m,enemy)>p.bulletSpeed*0.65+p.muzzleLen) continue;
      const nose = {x:enemy.x+p.muzzleLen*Math.cos(enemy.angle),
                    y:enemy.y+p.muzzleLen*Math.sin(enemy.angle)};
      if (pointHitsWall(s.rects,nose.x,nose.y,0.08)) continue;
      for (const leg of trace(nose,enemy.angle,p.bulletSpeed,0.65)) {
        threats.push({...leg,potential:true});
      }
    }

    function shot(position,angle,route) {
      const nose = {x:position.x+p.muzzleLen*Math.cos(angle),y:position.y+p.muzzleLen*Math.sin(angle)};
      if (pointHitsWall(s.rects,nose.x,nose.y,p.bulletRadius)) return -Infinity;
      // A first-tick collision consumes the bullet. Leave room for enemy
      // movement and small contact pushes, and verify both physics substeps.
      const travel = p.bulletSpeed*dt;
      const landing = {x:nose.x+travel*Math.cos(angle),y:nose.y+travel*Math.sin(angle)};
      const uncertainty = Math.max(p.fwdSpeed,p.revSpeed)*dt*(delayed?3:2)+0.08;
      if (targets.some(e=>distance(landing,e)<radius-uncertainty) &&
          !pointHitsWall(s.rects,landing.x,landing.y,p.bulletRadius) &&
          !pointHitsWall(s.rects,(nose.x+landing.x)/2,(nose.y+landing.y)/2,p.bulletRadius)) {
        return 5;
      }
      const path = trace(nose,angle,p.bulletSpeed,p.bulletLife);
      let value = -Infinity;
      for (let i=0;i<path.length;i++) {
        const leg = path[i];
        if (i && route.some(step=>gap(leg,step)<radius+0.19)) return -Infinity;
        for (const enemy of targets) {
          const miss = Math.min(gap(leg,enemy.path[0]),gap(leg,enemy.path[1]));
          if (i<=2 && miss<radius) value = Math.max(value,3-miss/radius-0.75*i-0.45*leg.start);
        }
      }
      return value;
    }

    let aim = null, bestAim = -Infinity;
    if (!escapeGoal && m.bulletsLeft>0) {
      const angles = [m.angle,...targets.map(e=>e.angle)];
      if (cachedAim!==null) angles.push(cachedAim);
      if (s.time>=scanAt) {
        for (let i=1;i<32;i++) angles.push(target.angle+i*Math.PI/16);
        scanAt = s.time+0.06;
      }
      const stationary = [segment(m,m,0,0.35)];
      for (const angle of angles) {
        const value = shot(m,angle,stationary)-Math.abs(wrap(angle-m.angle));
        if (value>bestAim) {
          bestAim = value;
          aim = angle;
        }
      }
    }

    cachedAim = aim;

    // Score the exact steering command, including the first post-turn muzzle position.
    const local = s.rects.filter(w=>w.x1<m.x+4 && w.x2>m.x-4 && w.y1<m.y+4 && w.y2>m.y-4);
    let best = -Infinity, command;
    for (const move of [1,-1,0]) {
      const speed = move*(move<0?p.revSpeed:p.fwdSpeed);
      const heading = base+(move<0?Math.PI:0);
      const turns = new Set([0,-1,1,clip(wrap(heading-m.angle)*3)]);
      if (aim!==null) turns.add(clip(wrap(aim-m.angle)/(p.turnSpeed*dt)));
      for (const turn of turns) {
        let prev = m, start = 0, danger = 0, first;
        const route = [];
        for (const end of [dt,0.12,0.24,0.4,0.56,0.72]) {
          const angle = m.angle+turn*p.turnSpeed*Math.min(0.24,end===dt?dt:(start+end)/2);
          const next = {x:prev.x+Math.cos(angle)*speed*(end-start),
                        y:prev.y+Math.sin(angle)*speed*(end-start)};
          if (move) resolveCircleRects(local,next,p.tankRadius,s.worldSize);
          if (!first) first = next;
          const step = segment(prev,next,start,end);
          for (const bullet of threats) {
            const margin = gap(bullet,step)/radius;
            danger = Math.max(danger,(Math.max(0,1.55-margin)+(margin<1.05?2:0))*(1-0.5*start)*(bullet.potential?0.045:1));
          }
          route.push(step);
          prev = next;
          start = end;
        }
        route.push(segment(prev,prev,start,Infinity));
        const angle = m.angle+turn*p.turnSpeed*dt;
        const hit = m.bulletsLeft>0 && m.cooldown<=dt ? shot(first,angle,route) : -Infinity;
        const fire = Number.isFinite(hit);
        const progress = ((prev.x-m.x)*Math.cos(base)+(prev.y-m.y)*Math.sin(base))/p.fwdSpeed;
        const desired = aim===null || escapeGoal ? heading : aim;
        const alignment = (Math.abs(wrap(desired-m.angle))-Math.abs(wrap(desired-angle)))/(p.turnSpeed*dt);
        const separation = Math.min(...targets.map(e=>distance(prev,e)));
        const recovery = escapeGoal
          ? 7*(distance(m,goal)-distance(first,goal))/(dt*p.fwdSpeed)+2*alignment
          : 0;
        // Forward and reverse have opposite steering goals. Compare their
        // remaining error as well as progress, especially near a waypoint.
        const steeringError = Math.abs(wrap(desired-angle));
        const switching = pending
          ? 0.42*Math.abs(move-pending.move)+0.26*Math.abs(turn-pending.turn)
          : 0;
        const score = recovery+progress-0.24*Math.max(0,4-separation)+0.95*distance(m,prev)/p.fwdSpeed+1.1*alignment
          -0.55*steeringError-switching
          -16*danger+(fire?2+0.6*hit:0);
        if (score>best) {
          best = score;
          command = {move,turn,fire};
        }
      }
    }
    pending = {...command,time:s.time};
    return command;
  };
}
const source = createController.toString() + '\nconst decide = createController();';
module.exports = { createController, source };
