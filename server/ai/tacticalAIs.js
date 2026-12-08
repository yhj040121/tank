'use strict';

const { normalizeAngle, stepBullet, pointHitsWall, resolveCircleRects } = require('../../shared/physics');

function decideBuiltInAI(state, profile) {
  const { me: tank, params: cfg, rects, enemies } = state;
  const turnRad = cfg.turnSpeed;
  if (!enemies.length) return { move: 0, turn: 0, fire: false };

  const threatTracks = [];
  for (const b of state.bullets) {
    if (b.isMine && !b.armedSelf) continue;
    if (Math.hypot(b.x - tank.x, b.y - tank.y) > 7.5) continue;
    const sb = { x: b.x, y: b.y, vx: b.vx, vy: b.vy, bounces: b.bounces, armedSelf: b.armedSelf, life: b.life };
    const pts = [];
    for (let step = 1; step <= 14; step++) {
      stepBullet(rects, sb, 0.06);
      pts.push({ x: sb.x, y: sb.y });
    }
    threatTracks.push(pts);
  }

  function evalSafety(m, tr) {
    const g = { x: tank.x, y: tank.y, angle: tank.angle };
    let minC = 99;
    for (let step = 0; step < 14; step++) {
      g.angle = normalizeAngle(g.angle + tr * turnRad * 0.06);
      if (m !== 0) {
        const sp = m > 0 ? cfg.fwdSpeed * m : cfg.revSpeed * m;
        g.x += Math.cos(g.angle) * sp * 0.06;
        g.y += Math.sin(g.angle) * sp * 0.06;
        resolveCircleRects(rects, g, cfg.tankRadius, state.worldSize);
      }
      for (const track of threatTracks) {
        const p = track[step];
        const d = Math.hypot(p.x - g.x, p.y - g.y);
        if (d < minC) minC = d;
      }
    }
    return minC;
  }

  if (threatTracks.length > 0 && (evalSafety(0, 0) < 1.2 || evalSafety(1, 0) < 0.85)) {
    const cands = [
      { move: 0, turn: 0 }, { move: -1, turn: 0 },
      { move: 1, turn: 0 }, { move: -1, turn: 1 },
      { move: -1, turn: -1 }, { move: 1, turn: 1 },
      { move: 1, turn: -1 }
    ];
    let best = cands[0], bestSc = -1;
    for (const c of cands) {
      const sc = evalSafety(c.move, c.turn) + (c.move === 0 ? 0.06 : 0) + (c.move < 0 ? 0.04 : 0);
      if (sc > bestSc) { bestSc = sc; best = c; }
    }
    return { move: best.move, turn: best.turn, fire: false };
  }

  const activeCnt = tank.activeBullets;
  let bestAng = null, bestScore = -1;
  if (tank.cooldown <= 0 && activeCnt < cfg.maxBullets) {
    for (let i = 0; i < 20; i++) {
      const ang = tank.angle + (i / 20) * Math.PI * 2;
      const mx = tank.x + Math.cos(ang) * cfg.muzzleLen;
      const my = tank.y + Math.sin(ang) * cfg.muzzleLen;
      if (pointHitsWall(rects, mx, my, 0.14)) continue;
      const pts = state.traceRay(mx, my, ang, 14.5, 2);
      if (pts.length < 2 || Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) < 0.75) continue;

      let selfRisk = false, hitSc = -1, accD = 0;
      for (let p = 0; p < pts.length - 1; p++) {
        const ax = pts[p].x, ay = pts[p].y, bx = pts[p + 1].x, by = pts[p + 1].y;
        const len = Math.hypot(bx - ax, by - ay);
        if (len < 1e-4) continue;
        if (p >= 1) {
          const t = Math.max(0, Math.min(1, ((tank.x - ax) * (bx - ax) + (tank.y - ay) * (by - ay)) / (len * len)));
          if (Math.hypot(ax + t * (bx - ax) - tank.x, ay + t * (by - ay) - tank.y) < 0.90) { selfRisk = true; break; }
        }
        for (const e of enemies) {
          const t = Math.max(0, Math.min(1, ((e.x - ax) * (bx - ax) + (e.y - ay) * (by - ay)) / (len * len)));
          if (Math.hypot(ax + t * (bx - ax) - e.x, ay + t * (by - ay) - e.y) < 0.56) {
            const sc = (p === 0 ? 1.25 : 1.05 * profile.ricochetPref) - accD * 0.03 - Math.abs(normalizeAngle(ang - tank.angle)) * 0.35;
            if (sc > hitSc) hitSc = sc;
          }
        }
        accD += len;
      }
      if (!selfRisk && hitSc > bestScore) { bestScore = hitSc; bestAng = ang; }
    }
  }

  if (bestAng === null && cfg.maxBullets >= 5 && tank.cooldown <= 0 && activeCnt < cfg.maxBullets - 1 && Math.floor(state.time * 10) % Math.max(7, tank.slot + 1) === tank.slot) {
    const nearE = enemies[0];
    const aimA = Math.atan2(nearE.y - tank.y, nearE.x - tank.x);
    const mx = tank.x + Math.cos(tank.angle) * cfg.muzzleLen;
    const my = tank.y + Math.sin(tank.angle) * cfg.muzzleLen;
    if (!pointHitsWall(rects, mx, my, 0.16) && Math.abs(normalizeAngle(aimA - tank.angle)) < 0.65) {
      const pts = state.traceRay(mx, my, tank.angle, 3.0, 1);
      if (pts.length > 1 && Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) > 1.35) {
        return { move: 0.4, turn: 0, fire: true };
      }
    }
  }

  if (bestAng !== null) {
    const diff = normalizeAngle(bestAng - tank.angle);
    if (Math.abs(diff) < 0.10) { return { move: profile.aggro > 0.7 ? 0.3 : 0, turn: 0, fire: true }; }
    return { move: 0.2, turn: Math.sign(diff), fire: false };
  }

  let targetE = enemies[0], minD = 999;
  for (const e of enemies) {
    const d = Math.hypot(e.x - tank.x, e.y - tank.y);
    if (d < minD) { minD = d; targetE = e; }
  }
  let goal = { x: targetE.x, y: targetE.y };
  if (minD < 3.5 && profile.aggro < 0.65) {
    const nodes = state.nodes;
    const n = nodes[(tank.slot + Math.floor(state.time / 4)) % nodes.length];
    goal = { x: n.cx * state.cellSize, y: n.cy * state.cellSize };
  }

  const wp = state.nextWaypoint(tank.x, tank.y, goal.x, goal.y);
  const diff = normalizeAngle(Math.atan2(wp.y - tank.y, wp.x - tank.x) - tank.angle);
  if (Math.abs(diff) > 2.35) {
    return { move: -0.8, turn: Math.sign(normalizeAngle(Math.atan2(wp.y - tank.y, wp.x - tank.x) - (tank.angle + Math.PI))), fire: false };
  }
  return { move: Math.abs(diff) < 1.15 ? 1 : 0.25, turn: Math.abs(diff) > 0.08 ? Math.sign(diff) : 0, fire: false };
}

module.exports = { decideBuiltInAI };
