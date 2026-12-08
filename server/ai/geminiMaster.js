'use strict';

// Gemini standalone tactical tank controller ("Aegis-Vector").
// Self-contained closure: works identically in Node native fast path and QuickJS sandbox.
// Optional JSON profile keys (all optional, works out of the box with {}):
//   aggression (0..1), ricochetBias (0..2), denial (0..1), safetyMargin (0.7..1.5)
function createGeminiController() {
  const PI = Math.PI;
  const TAU = PI * 2;
  const DT = 1 / 60;
  const EPS = 1e-6;

  // Per-tank persistent memory (resets automatically on new round / map change)
  const mem = {
    map: null,
    lastTime: -1,
    frame: 0,
    enemies: new Map(),
    targetId: null,
    targetLockUntil: 0,
    goal: null,
    goalUntil: 0,
    lastMove: 0,
    lastTurn: 0,
    lastShotTime: -10,
    lastDenialTime: -10,
    stuckTicks: 0,
    anchorX: 0,
    anchorY: 0,
    unstuckUntil: 0,
    unstuckDir: 1,
    unstuckGoal: null,
    plannedShot: null,
    plannedShotTime: -10,
    recentFireAngles: []
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function normAngle(a) {
    let r = (a + PI) % TAU;
    if (r < 0) r += TAU;
    return r - PI;
  }

  function segDistSq(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    if (l2 <= EPS) {
      const ex = px - ax;
      const ey = py - ay;
      return ex * ex + ey * ey;
    }
    const t = clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1);
    const ex = px - (ax + dx * t);
    const ey = py - (ay + dy * t);
    return ex * ex + ey * ey;
  }

  function buildMap(state) {
    const cells = state.cells || 8;
    const cellSize = state.cellSize || 2.6;
    const worldSize = state.worldSize || cells * cellSize;
    const total = cells * cells;

    let wallHalf = 0.09;
    let rects;
    if (Array.isArray(state.rects) && state.rects.length >= 4) {
      rects = state.rects;
      const r0 = rects[0];
      if (r0 && Number.isFinite(r0.x1) && r0.x1 < 0) {
        wallHalf = Math.abs(r0.x1);
      }
    } else {
      rects = [
        { x1: -wallHalf, y1: -wallHalf, x2: worldSize + wallHalf, y2: wallHalf },
        { x1: -wallHalf, y1: worldSize - wallHalf, x2: worldSize + wallHalf, y2: worldSize + wallHalf },
        { x1: -wallHalf, y1: -wallHalf, x2: wallHalf, y2: worldSize + wallHalf },
        { x1: worldSize - wallHalf, y1: -wallHalf, x2: worldSize + wallHalf, y2: worldSize + wallHalf }
      ];
      for (let i = 0; i < state.walls.length; i++) {
        const w = state.walls[i];
        const minX = Math.min(w.x1, w.x2);
        const maxX = Math.max(w.x1, w.x2);
        const minY = Math.min(w.y1, w.y2);
        const maxY = Math.max(w.y1, w.y2);
        if (Math.abs(w.y1 - w.y2) < 0.01) {
          if (w.y1 > 0.01 && w.y1 < worldSize - 0.01) {
            rects.push({ x1: minX - wallHalf, y1: w.y1 - wallHalf, x2: maxX + wallHalf, y2: w.y1 + wallHalf });
          }
        } else if (Math.abs(w.x1 - w.x2) < 0.01) {
          if (w.x1 > 0.01 && w.x1 < worldSize - 0.01) {
            rects.push({ x1: w.x1 - wallHalf, y1: minY - wallHalf, x2: w.x1 + wallHalf, y2: maxY + wallHalf });
          }
        }
      }
    }

    // Extract clean vertical and horizontal wall segments for mirror-image ricochet solving
    const vWalls = [];
    const hWalls = [];
    const vBlocked = new Uint8Array((cells + 1) * cells);
    const hBlocked = new Uint8Array((cells + 1) * cells);

    for (let i = 0; i < cells; i++) {
      vBlocked[i] = 1;
      vBlocked[cells * cells + i] = 1;
      hBlocked[i] = 1;
      hBlocked[cells * cells + i] = 1;
    }

    for (let i = 0; i < state.walls.length; i++) {
      const w = state.walls[i];
      if (Math.abs(w.x1 - w.x2) < 0.02) {
        const x = (w.x1 + w.x2) * 0.5;
        const y1 = Math.min(w.y1, w.y2);
        const y2 = Math.max(w.y1, w.y2);
        vWalls.push({ x, y1, y2 });
        const col = clamp(Math.round(x / cellSize), 0, cells);
        const a = clamp(Math.round(y1 / cellSize), 0, cells);
        const b = clamp(Math.round(y2 / cellSize), 0, cells);
        for (let r = a; r < b; r++) vBlocked[col * cells + r] = 1;
      } else if (Math.abs(w.y1 - w.y2) < 0.02) {
        const y = (w.y1 + w.y2) * 0.5;
        const x1 = Math.min(w.x1, w.x2);
        const x2 = Math.max(w.x1, w.x2);
        hWalls.push({ y, x1, x2 });
        const row = clamp(Math.round(y / cellSize), 0, cells);
        const a = clamp(Math.round(x1 / cellSize), 0, cells);
        const b = clamp(Math.round(x2 / cellSize), 0, cells);
        for (let c = a; c < b; c++) hBlocked[row * cells + c] = 1;
      }
    }

    // Per-cell spatial index for rects (padded by 0.72 > tankRadius + wallHalf + margin)
    const pad = 0.72;
    const cellRects = new Array(total);
    for (let cy = 0; cy < cells; cy++) {
      const cy0 = cy * cellSize - pad;
      const cy1 = (cy + 1) * cellSize + pad;
      for (let cx = 0; cx < cells; cx++) {
        const cx0 = cx * cellSize - pad;
        const cx1 = (cx + 1) * cellSize + pad;
        const list = [];
        for (let i = 0; i < rects.length; i++) {
          const r = rects[i];
          if (r.x2 >= cx0 && r.x1 <= cx1 && r.y2 >= cy0 && r.y1 <= cy1) {
            list.push(r);
          }
        }
        cellRects[cy * cells + cx] = list;
      }
    }

    // Cell graph + degree + all-pairs shortest path (O(1) lookup every frame)
    const adj = new Array(total);
    const deg = new Uint8Array(total);
    for (let cy = 0; cy < cells; cy++) {
      for (let cx = 0; cx < cells; cx++) {
        const id = cy * cells + cx;
        const nb = [];
        if (cx + 1 < cells && !vBlocked[(cx + 1) * cells + cy]) nb.push(id + 1);
        if (cx - 1 >= 0 && !vBlocked[cx * cells + cy]) nb.push(id - 1);
        if (cy + 1 < cells && !hBlocked[(cy + 1) * cells + cx]) nb.push(id + cells);
        if (cy - 1 >= 0 && !hBlocked[cy * cells + cx]) nb.push(id - cells);
        adj[id] = nb;
        deg[id] = nb.length;
      }
    }

    const dist = new Int16Array(total * total);
    const nextHop = new Int16Array(total * total);
    dist.fill(-1);
    nextHop.fill(-1);
    const queue = new Int16Array(total);

    for (let src = 0; src < total; src++) {
      const base = src * total;
      let head = 0;
      let tail = 0;
      queue[tail++] = src;
      dist[base + src] = 0;
      nextHop[base + src] = src;

      while (head < tail) {
        const cur = queue[head++];
        const d = dist[base + cur] + 1;
        const nb = adj[cur];
        for (let i = 0; i < nb.length; i++) {
          const nxt = nb[i];
          if (dist[base + nxt] !== -1) continue;
          dist[base + nxt] = d;
          nextHop[base + nxt] = cur === src ? nxt : nextHop[base + cur];
          queue[tail++] = nxt;
        }
      }
    }

    const centersX = new Float32Array(total);
    const centersY = new Float32Array(total);
    for (let cy = 0; cy < cells; cy++) {
      for (let cx = 0; cx < cells; cx++) {
        const id = cy * cells + cx;
        centersX[id] = (cx + 0.5) * cellSize;
        centersY[id] = (cy + 0.5) * cellSize;
      }
    }

    return {
      cells,
      cellSize,
      worldSize,
      total,
      wallHalf,
      rects,
      cellRects,
      vWalls,
      hWalls,
      adj,
      deg,
      dist,
      nextHop,
      centersX,
      centersY,
      wallCount: state.walls.length
    };
  }

  function cellOf(map, x, y) {
    const cx = clamp(Math.floor(x / map.cellSize), 0, map.cells - 1);
    const cy = clamp(Math.floor(y / map.cellSize), 0, map.cells - 1);
    return cy * map.cells + cx;
  }

  function resolveLocal(map, obj, radius) {
    const cid = cellOf(map, obj.x, obj.y);
    const list = map.cellRects[cid];
    const r2 = radius * radius;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < list.length; i++) {
        const r = list[i];
        const cx = obj.x < r.x1 ? r.x1 : (obj.x > r.x2 ? r.x2 : obj.x);
        const cy = obj.y < r.y1 ? r.y1 : (obj.y > r.y2 ? r.y2 : obj.y);
        const dx = obj.x - cx;
        const dy = obj.y - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 < r2) {
          const d = Math.sqrt(d2);
          if (d > 1e-6) {
            const ov = radius - d;
            obj.x += (dx / d) * ov;
            obj.y += (dy / d) * ov;
          } else {
            obj.x += 0.02;
          }
        }
      }
    }
    const pad = radius + map.wallHalf;
    obj.x = clamp(obj.x, pad, map.worldSize - pad);
    obj.y = clamp(obj.y, pad, map.worldSize - pad);
  }

  function pointBlockedLocal(map, x, y, pad) {
    if (x < map.wallHalf + pad || x > map.worldSize - map.wallHalf - pad ||
        y < map.wallHalf + pad || y > map.worldSize - map.wallHalf - pad) {
      return true;
    }
    const list = map.cellRects[cellOf(map, x, y)];
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (x >= r.x1 - pad && x <= r.x2 + pad && y >= r.y1 - pad && y <= r.y2 + pad) {
        return true;
      }
    }
    return false;
  }

  // Exact physics bullet step matching shared/physics.js stepBullet (using cell-indexed rects)
  function stepBulletLocal(map, b, dt, sub, rad) {
    const sdt = dt / sub;
    const rad2 = rad * rad;
    let bounced = false;
    for (let s = 0; s < sub; s++) {
      b.x += b.vx * sdt;
      b.y += b.vy * sdt;
      const list = map.cellRects[cellOf(map, b.x, b.y)];
      let bx = false;
      let by = false;
      for (let i = 0; i < list.length; i++) {
        const r = list[i];
        const cx = b.x < r.x1 ? r.x1 : (b.x > r.x2 ? r.x2 : b.x);
        const cy = b.y < r.y1 ? r.y1 : (b.y > r.y2 ? r.y2 : b.y);
        const dx = b.x - cx;
        const dy = b.y - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 < rad2) {
          const d = Math.sqrt(d2);
          if (d > 1e-6) {
            const nx = dx / d;
            const ny = dy / d;
            const ov = rad - d;
            b.x += nx * ov;
            b.y += ny * ov;
            if (Math.abs(nx) > 0.6 && Math.abs(ny) > 0.6) {
              bx = true;
              by = true;
            } else if (Math.abs(nx) >= Math.abs(ny)) {
              if (b.vx * nx < 0) bx = true;
            } else {
              if (b.vy * ny < 0) by = true;
            }
          } else {
            bx = true;
            by = true;
          }
        }
      }
      if (bx) b.vx = -b.vx;
      if (by) b.vy = -b.vy;
      if (bx || by) {
        b.bounces++;
        b.armedSelf = true;
        bounced = true;
      }
    }
    b.life -= dt;
    return bounced;
  }

  // Fast unobstructed straight-line check between two points (sampled along segment)
  function hasLineOfSight(map, ax, ay, bx, by, pad) {
    const dx = bx - ax;
    const dy = by - ay;
    const d = Math.hypot(dx, dy);
    if (d < 0.05) return true;
    const steps = Math.max(2, Math.ceil(d / 0.28));
    for (let i = 1; i < steps; i++) {
      const f = i / steps;
      if (pointBlockedLocal(map, ax + dx * f, ay + dy * f, pad)) return false;
    }
    return true;
  }

  function updateEnemies(state, map) {
    const now = state.time;
    const aliveIds = new Set();
    const list = [];

    for (let i = 0; i < state.enemies.length; i++) {
      const e = state.enemies[i];
      aliveIds.add(e.id);
      const prev = mem.enemies.get(e.id);
      let vx = 0, vy = 0, omega = 0, speed = 0, confidence = 0;

      if (prev) {
        const dt = now - prev.time;
        if (dt > 0.004 && dt < 0.35) {
          const rvx = (e.x - prev.x) / dt;
          const rvy = (e.y - prev.y) / dt;
          const rom = normAngle(e.angle - prev.angle) / dt;
          const maxSpd = state.params.fwdSpeed * 1.35;
          const rSpd = Math.hypot(rvx, rvy);
          const clampMul = rSpd > maxSpd ? maxSpd / rSpd : 1;
          const alpha = 0.45;
          vx = prev.vx * (1 - alpha) + rvx * clampMul * alpha;
          vy = prev.vy * (1 - alpha) + rvy * clampMul * alpha;
          omega = prev.omega * 0.55 + rom * 0.45;
          speed = Math.hypot(vx, vy);
          const dirConsist = speed > 0.25 && prev.speed > 0.25
            ? (vx * prev.vx + vy * prev.vy) / (speed * prev.speed + EPS)
            : 0.4;
          confidence = clamp(prev.confidence * 0.7 + (dirConsist > 0.7 ? 0.35 : 0.1), 0.15, 0.95);
        }
      }

      const rec = {
        id: e.id,
        x: e.x,
        y: e.y,
        angle: e.angle,
        vx,
        vy,
        omega,
        speed,
        confidence,
        time: now,
        cell: cellOf(map, e.x, e.y)
      };
      mem.enemies.set(e.id, rec);
      list.push(rec);
    }

    for (const id of mem.enemies.keys()) {
      if (!aliveIds.has(id)) mem.enemies.delete(id);
    }
    return list;
  }

  // Wall-aware enemy position predictor at future time t
  function predictEnemyPos(map, e, t, tankRadius, damping) {
    if (t <= 0.01 || e.speed < 0.08) return { x: e.x, y: e.y };
    const effT = Math.min(t, 1.4) * damping;
    const p = { x: e.x, y: e.y };
    const steps = effT > 0.35 ? 3 : 2;
    const stepT = effT / steps;
    let vx = e.vx;
    let vy = e.vy;
    const rot = clamp(e.omega, -2.5, 2.5) * stepT * 0.35;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    for (let i = 0; i < steps; i++) {
      p.x += vx * stepT;
      p.y += vy * stepT;
      resolveLocal(map, p, tankRadius);
      const nvx = vx * c - vy * s;
      const nvy = vx * s + vy * c;
      vx = nvx;
      vy = nvy;
    }
    return p;
  }

  // Build time-indexed bullet threat buffer using exact bullet physics
  const THREAT_STEPS = 28;
  const THREAT_DT = 0.05; // 1.40 seconds total lookahead
  const MAX_THREATS = 44;
  const threatX = new Float32Array(THREAT_STEPS * MAX_THREATS);
  const threatY = new Float32Array(THREAT_STEPS * MAX_THREATS);
  const threatW = new Float32Array(THREAT_STEPS * MAX_THREATS); // weight / lethality
  const threatCounts = new Int16Array(THREAT_STEPS);

  function buildThreatField(state, map, enemies) {
    const me = state.me;
    const cfg = state.params;
    const bRad = cfg.bulletRadius;
    const armDist = cfg.tankRadius + bRad + 0.16;
    const maxRange = (THREAT_STEPS * THREAT_DT) * (cfg.bulletSpeed + cfg.fwdSpeed) + 1.6;
    const maxRange2 = maxRange * maxRange;

    threatCounts.fill(0);

    // Filter and prioritize relevant bullets
    const candidates = [];
    for (let i = 0; i < state.bullets.length; i++) {
      const b = state.bullets[i];
      if (b.life <= 0.01) continue;
      const dx = b.x - me.x;
      const dy = b.y - me.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > maxRange2) continue;
      // Score proximity + approaching velocity so if > MAX_THREATS, keep most dangerous
      const closing = -(dx * b.vx + dy * b.vy) / (Math.sqrt(d2) + 0.3);
      candidates.push({ b, score: d2 - closing * 1.8 });
    }

    if (candidates.length > MAX_THREATS - 4) {
      candidates.sort((a, c) => a.score - c.score);
    }

    const limit = Math.min(candidates.length, MAX_THREATS - 4);
    for (let bi = 0; bi < limit; bi++) {
      const src = candidates[bi].b;
      const sb = {
        x: src.x,
        y: src.y,
        vx: src.vx,
        vy: src.vy,
        life: src.life,
        bounces: src.bounces,
        isMine: src.isMine,
        armedSelf: src.armedSelf
      };

      // Simulate bullet forward with 3 substeps per 0.05s (= 1/60s sub-resolution)
      for (let step = 0; step < THREAT_STEPS; step++) {
        stepBulletLocal(map, sb, THREAT_DT, 3, bRad);
        if (sb.life <= 0) break;
        if (sb.isMine && !sb.armedSelf) {
          if (Math.hypot(sb.x - me.x, sb.y - me.y) > armDist) {
            sb.armedSelf = true;
          }
        }
        if (sb.isMine && !sb.armedSelf) continue;

        const cnt = threatCounts[step];
        if (cnt < MAX_THREATS) {
          const idx = step * MAX_THREATS + cnt;
          threatX[idx] = sb.x;
          threatY[idx] = sb.y;
          // Real bullet has full lethality weight = 1.0
          threatW[idx] = 1.0;
          threatCounts[step] = cnt + 1;
        }
      }
    }

    // Add phantom threat shots from close enemies aiming nearly at us (proactive barrel dodge!)
    let phantomAdded = 0;
    for (let i = 0; i < enemies.length && phantomAdded < 3; i++) {
      const e = enemies[i];
      const dx = me.x - e.x;
      const dy = me.y - e.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 8.5) continue;
      const toMe = Math.atan2(dy, dx);
      const aimErr = Math.abs(normAngle(toMe - e.angle));
      if (aimErr > 0.34) continue;
      if (!hasLineOfSight(map, e.x, e.y, me.x, me.y, 0.08)) continue;

      const mx = e.x + Math.cos(e.angle) * cfg.muzzleLen;
      const my = e.y + Math.sin(e.angle) * cfg.muzzleLen;
      if (pointBlockedLocal(map, mx, my, 0.08)) continue;

      const pb = {
        x: mx,
        y: my,
        vx: Math.cos(e.angle) * cfg.bulletSpeed,
        vy: Math.sin(e.angle) * cfg.bulletSpeed,
        life: 1.0,
        bounces: 0,
        armedSelf: true
      };
      const weight = aimErr < 0.16 ? 0.55 : 0.32;
      for (let step = 0; step < 16; step++) {
        stepBulletLocal(map, pb, THREAT_DT, 2, bRad);
        if (pb.life <= 0 || pb.bounces > 1) break;
        const cnt = threatCounts[step];
        if (cnt < MAX_THREATS) {
          const idx = step * MAX_THREATS + cnt;
          threatX[idx] = pb.x;
          threatY[idx] = pb.y;
          threatW[idx] = weight;
          threatCounts[step] = cnt + 1;
        }
      }
      phantomAdded++;
    }
  }

  // Exact physics simulation of a candidate shot from a post-move pose (fx, fy, angle)
  // Checks both enemy hit quality and zero self-kill safety.
  function evaluateShotExact(state, map, enemies, fx, fy, angle, maxTime, maxBounces, targetId, meMove, meTurn) {
    const cfg = state.params;
    const mx = fx + Math.cos(angle) * cfg.muzzleLen;
    const my = fy + Math.sin(angle) * cfg.muzzleLen;
    // Stricter than server's 0.08 pad to prevent grazing blocks
    if (pointBlockedLocal(map, mx, my, 0.095)) return null;

    const bRad = cfg.bulletRadius;
    const tRad = cfg.tankRadius;
    const hitRad = tRad + bRad; // exact 0.53
    const armDist = hitRad + 0.16;

    const sb = {
      x: mx,
      y: my,
      vx: Math.cos(angle) * cfg.bulletSpeed,
      vy: Math.sin(angle) * cfg.bulletSpeed,
      life: Math.min(cfg.bulletLife, Math.max(maxTime, 2.35)),
      bounces: 0,
      armedSelf: false
    };

    // Simulate our own simple continuation + stationary self for self-kill checking
    const meCont = { x: fx, y: fy, angle };
    const totalTicks = Math.ceil(Math.min(sb.life, 2.4) / DT);
    const hitTicks = Math.ceil(Math.min(sb.life, maxTime) / DT);

    // Precompute enemy start & velocity for fast per-tick interpolation
    const eCount = enemies.length;
    let bestHit = null;
    let firstBounceDist = 999;
    let prevBounces = 0;
    let traveled = 0;
    let selfRisk = false;
    let selfMinClear = 99;

    for (let tick = 1; tick <= totalTicks; tick++) {
      const t = tick * DT;
      stepBulletLocal(map, sb, DT, 2, bRad);
      traveled += cfg.bulletSpeed * DT;
      if (sb.life <= 0) break;

      if (sb.bounces > prevBounces) {
        if (prevBounces === 0) firstBounceDist = traveled;
        prevBounces = sb.bounces;
      }

      // Advance predicted self continuation for first 1.2s
      if (tick <= 72) {
        meCont.angle = normAngle(meCont.angle + meTurn * cfg.turnSpeed * DT);
        if (meMove !== 0) {
          const sp = meMove > 0 ? cfg.fwdSpeed * meMove : cfg.revSpeed * meMove;
          meCont.x += Math.cos(meCont.angle) * sp * DT;
          meCont.y += Math.sin(meCont.angle) * sp * DT;
          resolveLocal(map, meCont, tRad);
        }
      }

      if (!sb.armedSelf) {
        if (Math.hypot(sb.x - fx, sb.y - fy) > armDist) sb.armedSelf = true;
      }

      // Self-kill check: check against both stationary (fx, fy) and moving continuation
      if (sb.armedSelf) {
        const dStay = Math.hypot(sb.x - fx, sb.y - fy);
        const dCont = Math.hypot(sb.x - meCont.x, sb.y - meCont.y);
        const dSelf = dStay < dCont ? dStay : dCont;
        if (dSelf < selfMinClear) selfMinClear = dSelf;
        // Strict self-kill barrier: never fire a shot that returns near us!
        const dangerRad = t < 0.75 ? (hitRad + 0.42) : (t < 1.5 ? (hitRad + 0.30) : (hitRad + 0.18));
        if (dSelf < dangerRad) {
          selfRisk = true;
          break;
        }
      }

      // Stop searching for enemy hits beyond maxTime or maxBounces,
      // but keep simulating briefly if bullet already hit nothing? Wait: if hit found, bullet stops at enemy!
      if (!bestHit && tick <= hitTicks && sb.bounces <= maxBounces) {
        for (let ei = 0; ei < eCount; ei++) {
          const e = enemies[ei];
          // Check against predicted moving enemy position (damped) AND stationary enemy
          const damp = 0.55 + 0.35 * e.confidence;
          const predX = clamp(e.x + e.vx * t * damp, tRad + map.wallHalf, map.worldSize - tRad - map.wallHalf);
          const predY = clamp(e.y + e.vy * t * damp, tRad + map.wallHalf, map.worldSize - tRad - map.wallHalf);
          const dPred = Math.hypot(sb.x - predX, sb.y - predY);
          const dNow = Math.hypot(sb.x - e.x, sb.y - e.y);

          // Tight hit radius so real server hit probability is very high
          const reqRad = sb.bounces === 0 ? (hitRad - 0.05) : (sb.bounces === 1 ? (hitRad - 0.08) : (hitRad - 0.11));
          const effectiveD = e.speed > 0.45 ? dPred : Math.min(dPred, dNow);

          if (effectiveD <= reqRad) {
            // Double check if wall actually blocked predicted enemy position when enemy is moving fast
            let verifiedD = effectiveD;
            if (e.speed > 0.45 && t > 0.15) {
              const wPos = predictEnemyPos(map, e, t, tRad, damp);
              verifiedD = Math.hypot(sb.x - wPos.x, sb.y - wPos.y);
              if (verifiedD > reqRad + 0.03) continue;
            }
            bestHit = {
              enemyId: e.id,
              isTarget: e.id === targetId,
              time: t,
              bounces: sb.bounces,
              err: verifiedD,
              alsoHitsStatic: dNow <= hitRad - 0.02,
              dist: traveled,
              firstBounceDist
            };
            // Once bullet hits an enemy, it disappears in the real game!
            // Still verify NO self-risk happened BEFORE the hit (already checked above).
            break;
          }
        }
        if (bestHit) break;
      }
    }

    if (selfRisk || !bestHit) return null;
    // Avoid shooting straight into an immediate face-wall (< 0.48 units away) unless it's a very clean angle
    if (firstBounceDist < 0.42) return null;

    bestHit.angle = angle;
    bestHit.selfMinClear = selfMinClear;
    return bestHit;
  }

  // Generate candidate aim angles: direct leads + exact mirror-plane 1-bounce + 2-bounce + current heading
  function findBestShot(state, map, enemies, fx, fy, curAngle, targetId, meMove, meTurn, tuning) {
    const cfg = state.params;
    const bounceOffset = map.wallHalf + cfg.bulletRadius;
    const candAngles = [];
    const seenBuckets = new Set();

    function pushAngle(a) {
      const na = normAngle(a);
      const bucket = Math.round(na * 72); // ~0.8 degree dedup resolution
      if (seenBuckets.has(bucket)) return;
      seenBuckets.add(bucket);
      candAngles.push(na);
    }

    // 1. Always check current heading (for zero-turn snap shots!)
    pushAngle(curAngle);

    // 2. Prioritize top 3 closest / target enemies for analytical direct + ricochet angles
    const rankedEnemies = enemies.slice().sort((a, b) => {
      const sa = (a.id === targetId ? -3 : 0) + Math.hypot(a.x - fx, a.y - fy);
      const sb = (b.id === targetId ? -3 : 0) + Math.hypot(b.x - fx, b.y - fy);
      return sa - sb;
    });

    const maxAimEnemies = Math.min(rankedEnemies.length, 3);
    for (let ei = 0; ei < maxAimEnemies; ei++) {
      const e = rankedEnemies[ei];
      const d0 = Math.hypot(e.x - fx, e.y - fy);
      const damp = 0.55 + 0.35 * e.confidence;

      // Direct stationary + 2-step iterative lead prediction
      pushAngle(Math.atan2(e.y - fy, e.x - fx));
      let tLead = Math.max(0, (d0 - cfg.muzzleLen) / cfg.bulletSpeed);
      let leadPos = predictEnemyPos(map, e, tLead, cfg.tankRadius, damp);
      tLead = Math.max(0, (Math.hypot(leadPos.x - fx, leadPos.y - fy) - cfg.muzzleLen) / cfg.bulletSpeed);
      leadPos = predictEnemyPos(map, e, tLead, cfg.tankRadius, damp);
      const directAng = Math.atan2(leadPos.y - fy, leadPos.x - fx);
      pushAngle(directAng);

      // Slight lead brackets for moving targets
      if (e.speed > 0.6) {
        const halfPos = predictEnemyPos(map, e, tLead * 0.5, cfg.tankRadius, damp);
        pushAngle(Math.atan2(halfPos.y - fy, halfPos.x - fx));
      }

      // Skip expensive ricochet wall reflection for very distant secondary enemies
      if (ei > 1 && d0 > 12) continue;

      // Collect nearby wall segments within bounding box + margin
      const minX = Math.min(fx, leadPos.x) - map.cellSize * 1.6;
      const maxX = Math.max(fx, leadPos.x) + map.cellSize * 1.6;
      const minY = Math.min(fy, leadPos.y) - map.cellSize * 1.6;
      const maxY = Math.max(fy, leadPos.y) + map.cellSize * 1.6;

      const nearV = [];
      for (let i = 0; i < map.vWalls.length; i++) {
        const w = map.vWalls[i];
        if (w.x >= minX && w.x <= maxX && w.y2 >= minY && w.y1 <= maxY) {
          // Both me and enemy must be on the same side of the vertical wall for a valid 1-bounce
          const sMe = fx - w.x;
          const sEn = leadPos.x - w.x;
          if (sMe * sEn > 0.04) {
            const side = sMe > 0 ? 1 : -1;
            const planeX = w.x + side * bounceOffset;
            const mx = 2 * planeX - leadPos.x;
            const my = leadPos.y;
            const dMir = Math.hypot(mx - fx, my - fy);
            if (dMir < 15.5) {
              // Check that intersection falls roughly within wall y-span
              const tHit = (planeX - fx) / (mx - fx + EPS);
              const yHit = fy + (my - fy) * tHit;
              if (yHit >= w.y1 - 0.35 && yHit <= w.y2 + 0.35) {
                const t1 = Math.max(0, (dMir - cfg.muzzleLen) / cfg.bulletSpeed);
                const lp = predictEnemyPos(map, e, t1, cfg.tankRadius, damp);
                const mx2 = 2 * planeX - lp.x;
                pushAngle(Math.atan2(lp.y - fy, mx2 - fx));
                nearV.push({ planeX, w });
              }
            }
          }
        }
      }

      const nearH = [];
      for (let i = 0; i < map.hWalls.length; i++) {
        const w = map.hWalls[i];
        if (w.y >= minY && w.y <= maxY && w.x2 >= minX && w.x1 <= maxX) {
          const sMe = fy - w.y;
          const sEn = leadPos.y - w.y;
          if (sMe * sEn > 0.04) {
            const side = sMe > 0 ? 1 : -1;
            const planeY = w.y + side * bounceOffset;
            const mx = leadPos.x;
            const my = 2 * planeY - leadPos.y;
            const dMir = Math.hypot(mx - fx, my - fy);
            if (dMir < 15.5) {
              const tHit = (planeY - fy) / (my - fy + EPS);
              const xHit = fx + (mx - fx) * tHit;
              if (xHit >= w.x1 - 0.35 && xHit <= w.x2 + 0.35) {
                const t1 = Math.max(0, (dMir - cfg.muzzleLen) / cfg.bulletSpeed);
                const lp = predictEnemyPos(map, e, t1, cfg.tankRadius, damp);
                const my2 = 2 * planeY - lp.y;
                pushAngle(Math.atan2(my2 - fy, lp.x - fx));
                nearH.push({ planeY, w });
              }
            }
          }
        }
      }

      // 2-bounce orthogonal wall-pair reflections (primary target only, fast & deadly around corners!)
      if (ei === 0 && d0 < 11) {
        const vLim = Math.min(nearV.length, 4);
        const hLim = Math.min(nearH.length, 4);
        for (let vi = 0; vi < vLim; vi++) {
          const px = nearV[vi].planeX;
          for (let hi = 0; hi < hLim; hi++) {
            const py = nearH[hi].planeY;
            const mx = 2 * px - leadPos.x;
            const my = 2 * py - leadPos.y;
            const d2 = Math.hypot(mx - fx, my - fy);
            if (d2 < 14.5) {
              pushAngle(Math.atan2(my - fy, mx - fx));
            }
          }
        }
      }
    }

    // 3. Light rotating angular sweep (4 extra rays/frame) to discover exotic 2-bounce corridors
    const sweepBase = (mem.frame * 0.39) % TAU;
    for (let k = 0; k < 4; k++) {
      pushAngle(sweepBase + (k * PI) * 0.5);
    }

    // Cap evaluation count for guaranteed sub-millisecond performance
    const maxEval = Math.min(candAngles.length, 24);
    let best = null;
    let bestScore = -1e9;

    for (let i = 0; i < maxEval; i++) {
      const ang = candAngles[i];
      const turnDiff = Math.abs(normAngle(ang - curAngle));
      const turnTime = turnDiff / cfg.turnSpeed;
      // Don't bother evaluating long multi-bounce shots that take forever to turn toward
      const maxShotTime = turnTime > 0.7 ? 1.55 : 2.15;

      const hit = evaluateShotExact(
        state, map, enemies, fx, fy, ang, maxShotTime, 2, targetId, meMove, meTurn
      );
      if (!hit) continue;

      // Score shot quality: faster arrival + fewer bounces + small turn needed + accuracy + safety
      let sc = 100;
      sc -= hit.time * 28;
      sc -= turnTime * 42;
      sc -= hit.err * 30;
      if (hit.bounces === 0) sc += 14;
      else if (hit.bounces === 1) sc += 8 * tuning.ricochetBias;
      else sc += 1 * tuning.ricochetBias - 6;

      if (hit.isTarget) sc += 7;
      if (hit.alsoHitsStatic) sc += 6;
      if (hit.selfMinClear < 1.1) sc -= (1.1 - hit.selfMinClear) * 20;

      // Slight anti-spam penalty if we JUST fired almost the exact same angle within 0.35s
      for (let r = 0; r < mem.recentFireAngles.length; r++) {
        const rf = mem.recentFireAngles[r];
        if (state.time - rf.time < 0.42 && Math.abs(normAngle(ang - rf.angle)) < 0.08) {
          sc -= 14;
        }
      }

      if (sc > bestScore) {
        bestScore = sc;
        best = hit;
        best.score = sc;
        best.turnDiff = normAngle(ang - curAngle);
      }
    }

    return best;
  }

  // Corridor / choke denial shot when ammo is plentiful and enemy is approaching a choke
  function findDenialShot(state, map, enemies, target, fx, fy, curAngle, tuning) {
    const cfg = state.params;
    const me = state.me;
    if (tuning.denial <= 0.05) return null;
    if (cfg.maxBullets < 5 || me.bulletsLeft < 2) return null;
    if (state.time - mem.lastDenialTime < 0.75) return null;
    if (!target) return null;

    const myCell = cellOf(map, fx, fy);
    const enCell = target.cell;
    const hopDist = map.dist[enCell * map.total + myCell];
    if (hopDist < 2 || hopDist > 5) return null;

    // Aim at the next cell the enemy would move through toward us (or along their velocity)
    const chokeCell = map.nextHop[enCell * map.total + myCell];
    if (chokeCell < 0) return null;
    const tx = map.centersX[chokeCell];
    const ty = map.centersY[chokeCell];
    const ang = Math.atan2(ty - fy, tx - fx);
    const diff = normAngle(ang - curAngle);
    if (Math.abs(diff) > 0.38) return null;

    // Verify muzzle clear + bullet travels safely without returning to us
    const mx = fx + Math.cos(ang) * cfg.muzzleLen;
    const my = fy + Math.sin(ang) * cfg.muzzleLen;
    if (pointBlockedLocal(map, mx, my, 0.11)) return null;

    const bRad = cfg.bulletRadius;
    const armDist = cfg.tankRadius + bRad + 0.16;
    const sb = {
      x: mx,
      y: my,
      vx: Math.cos(ang) * cfg.bulletSpeed,
      vy: Math.sin(ang) * cfg.bulletSpeed,
      life: Math.min(cfg.bulletLife, 2.2),
      bounces: 0,
      armedSelf: false
    };

    let reachesChoke = false;
    let firstBounce = 99;
    let prevB = 0;
    let dist = 0;
    for (let tick = 1; tick <= 125; tick++) {
      stepBulletLocal(map, sb, DT, 2, bRad);
      dist += cfg.bulletSpeed * DT;
      if (sb.bounces > prevB) {
        if (prevB === 0) firstBounce = dist;
        prevB = sb.bounces;
      }
      if (!sb.armedSelf && Math.hypot(sb.x - fx, sb.y - fy) > armDist) sb.armedSelf = true;
      if (sb.armedSelf && Math.hypot(sb.x - fx, sb.y - fy) < cfg.tankRadius + bRad + 0.48) {
        return null; // unsafe self return
      }
      if (sb.bounces <= 1 && Math.hypot(sb.x - tx, sb.y - ty) < 0.95) {
        reachesChoke = true;
      }
    }

    if (!reachesChoke || firstBounce < 1.1) return null;
    return { angle: ang, turnDiff: diff };
  }

  function chooseTarget(state, map, enemies) {
    const me = state.me;
    const myCell = cellOf(map, me.x, me.y);
    let best = enemies[0];
    let bestScore = -1e9;

    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      const euclid = Math.hypot(e.x - me.x, e.y - me.y);
      const bfs = map.dist[myCell * map.total + e.cell];
      const pathD = bfs >= 0 ? bfs * map.cellSize : euclid * 1.4;
      const los = hasLineOfSight(map, me.x, me.y, e.x, e.y, 0.08);

      // Penalize enemies surrounded by other enemies (crossfire cluster in FFA)
      let crowd = 0;
      for (let j = 0; j < enemies.length; j++) {
        if (i === j) continue;
        const dOther = Math.hypot(enemies[j].x - e.x, enemies[j].y - e.y);
        if (dOther < 5.2) crowd += (5.2 - dOther) * 0.4;
      }

      let sc = -pathD * 1.35 - euclid * 0.35;
      if (los) sc += 3.6;
      if (map.deg[e.cell] <= 1) sc += 2.2; // enemy trapped in a dead end is juicy
      sc -= crowd * 1.1;

      // Target hysteresis prevents oscillation between two equidistant foes
      if (e.id === mem.targetId && state.time < mem.targetLockUntil) {
        sc += 2.8;
      }

      if (sc > bestScore) {
        bestScore = sc;
        best = e;
      }
    }

    if (best && best.id !== mem.targetId) {
      mem.targetId = best.id;
      mem.targetLockUntil = state.time + 1.4;
    }
    return best;
  }

  // Pick tactical navigation goal cell: seeks safe flank / corner-peek / ambush / chase
  function chooseGoal(state, map, enemies, target, tuning) {
    const me = state.me;
    const myCell = cellOf(map, me.x, me.y);
    const enCell = target.cell;
    const endgame = state.timeLeft < 22 ? 0.25 : 0;
    const aggr = clamp(tuning.aggression + endgame, 0.1, 1.0);

    // If currently unstucking, keep unstuck goal briefly
    if (state.time < mem.unstuckUntil && mem.unstuckGoal) {
      return mem.unstuckGoal;
    }

    // Re-evaluate goal every ~0.3s or when reached
    if (mem.goal && state.time < mem.goalUntil) {
      if (Math.hypot(mem.goal.x - me.x, mem.goal.y - me.y) > 0.75) {
        return mem.goal;
      }
    }

    const myBfsToTarget = map.dist[myCell * map.total + enCell];
    const desiredHops = aggr > 0.78 ? 1 : (enemies.length >= 3 ? 2.6 : 1.9);

    let bestCell = enCell;
    let bestScore = -1e9;

    // Evaluate all reachable cells within reasonable tactical range
    for (let c = 0; c < map.total; c++) {
      const dMe = map.dist[myCell * map.total + c];
      if (dMe < 0 || dMe > 7) continue;
      const dEn = map.dist[enCell * map.total + c];
      if (dEn < 0) continue;

      const cx = map.centersX[c];
      const cy = map.centersY[c];
      let sc = 0;

      // Prefer ideal engagement band (not face-to-face trade unless chasing a cornered foe)
      const hopErr = Math.abs(dEn - desiredHops);
      sc -= hopErr * 2.6;

      // Prefer cells that bring us closer when far from target
      if (myBfsToTarget > 3 && dEn < myBfsToTarget) {
        sc += (myBfsToTarget - dEn) * 2.2;
      }

      // Mobility: strongly prefer junctions (deg >= 2), penalize dead-ends (deg === 1)
      const deg = map.deg[c];
      if (deg <= 1) sc -= 6.5;
      else if (deg === 2) sc += 0.6;
      else sc += 2.2;

      // Travel effort penalty
      sc -= dMe * 0.75;

      // Line-of-sight vs cover balance
      const losTarget = hasLineOfSight(map, cx, cy, target.x, target.y, 0.08);
      if (losTarget) {
        const eu = Math.hypot(cx - target.x, cy - target.y);
        if (eu > 2.3 && eu < 7.8) sc += 2.4 * aggr;
        else if (eu <= 1.9) sc -= 3.2; // avoid face-hug trades
      } else if (dEn <= 2) {
        // Adjacent behind cover: prime corner-peek / bank-shot spot!
        sc += 2.6;
      }

      // Crossfire avoidance in multi-enemy FFA
      let visCount = losTarget ? 1 : 0;
      for (let i = 0; i < enemies.length; i++) {
        const o = enemies[i];
        if (o.id === target.id) continue;
        const dO = Math.hypot(cx - o.x, cy - o.y);
        if (dO < 3.0) sc -= (3.0 - dO) * 2.5;
        if (dO < 9.0 && hasLineOfSight(map, cx, cy, o.x, o.y, 0.08)) {
          visCount++;
          sc -= 2.0;
        }
      }
      if (visCount >= 2) sc -= (visCount - 1) * 3.5;

      // Avoid cells currently flooded with nearby bullets
      let bulletHeat = 0;
      for (let i = 0; i < state.bullets.length; i++) {
        const b = state.bullets[i];
        if (b.isMine && !b.armedSelf) continue;
        const db2 = (b.x - cx) * (b.x - cx) + (b.y - cy) * (b.y - cy);
        if (db2 < 5.5) bulletHeat += 1 / (db2 + 0.6);
      }
      sc -= Math.min(bulletHeat * 1.4, 7.0);

      // Slight hysteresis toward previous goal cell
      if (mem.goal && mem.goal.cell === c) sc += 1.2;

      if (sc > bestScore) {
        bestScore = sc;
        bestCell = c;
      }
    }

    // Compute immediate waypoint using O(1) precomputed nextHop matrix
    let wpX, wpY;
    if (bestCell === myCell) {
      wpX = map.centersX[myCell];
      wpY = map.centersY[myCell];
    } else {
      const hop1 = map.nextHop[myCell * map.total + bestCell];
      const hop2 = hop1 >= 0 ? map.nextHop[hop1 * map.total + bestCell] : -1;
      // Smooth corner cutting: if hop2 has clean wide line of sight from me, aim directly for hop2
      if (hop2 >= 0 && hop2 !== hop1 &&
          hasLineOfSight(map, me.x, me.y, map.centersX[hop2], map.centersY[hop2], state.params.tankRadius + 0.14)) {
        wpX = map.centersX[hop2];
        wpY = map.centersY[hop2];
      } else if (hop1 >= 0) {
        wpX = map.centersX[hop1];
        wpY = map.centersY[hop1];
      } else {
        wpX = target.x;
        wpY = target.y;
      }
    }

    mem.goal = { x: wpX, y: wpY, cell: bestCell };
    mem.goalUntil = state.time + 0.28;
    return mem.goal;
  }

  // Evaluate a candidate maneuver (single or two-phase) over the threat horizon
  function simulateManeuver(state, map, enemies, plan, goal, aimShot, tuning) {
    const me = state.me;
    const cfg = state.params;
    const tRad = cfg.tankRadius;
    const hitRad = tRad + cfg.bulletRadius; // 0.53
    const safeBuf = hitRad + 0.24 * tuning.safetyMargin;
    const hardBuf = hitRad + 0.08 * tuning.safetyMargin;

    const p = { x: me.x, y: me.y, angle: me.angle };
    const rolloutSteps = 22; // 22 * 0.05s = 1.10s
    let minRealClear = 99;
    let firstHitStep = 99;
    let threatPenalty = 0;
    let wallScrape = 0;
    let endX = me.x;
    let endY = me.y;
    let after1X = me.x;
    let after1Y = me.y;
    let after1Ang = me.angle;

    for (let step = 0; step < rolloutSteps; step++) {
      const m = step < plan.switchStep ? plan.m1 : plan.m2;
      const tr = step < plan.switchStep ? plan.t1 : plan.t2;

      // Advance tank (use 3 sub-ticks of 1/60s = 0.05s on step 0 to record exact tick-1 pose)
      if (step === 0) {
        for (let sub = 0; sub < 3; sub++) {
          p.angle = normAngle(p.angle + tr * cfg.turnSpeed * DT);
          if (m !== 0) {
            const sp = m > 0 ? cfg.fwdSpeed * m : cfg.revSpeed * m;
            p.x += Math.cos(p.angle) * sp * DT;
            p.y += Math.sin(p.angle) * sp * DT;
            resolveLocal(map, p, tRad);
          }
          if (sub === 0) {
            after1X = p.x;
            after1Y = p.y;
            after1Ang = p.angle;
          }
        }
      } else {
        const preX = p.x;
        const preY = p.y;
        p.angle = normAngle(p.angle + tr * cfg.turnSpeed * THREAT_DT);
        if (m !== 0) {
          const sp = m > 0 ? cfg.fwdSpeed * m : cfg.revSpeed * m;
          const rawX = p.x + Math.cos(p.angle) * sp * THREAT_DT;
          const rawY = p.y + Math.sin(p.angle) * sp * THREAT_DT;
          p.x = rawX;
          p.y = rawY;
          resolveLocal(map, p, tRad);
          const pushed = Math.hypot(p.x - rawX, p.y - rawY);
          if (pushed > 0.02) wallScrape += pushed;
          // Mild penalty if trying to move but blocked completely
          if (Math.hypot(p.x - preX, p.y - preY) < Math.abs(sp) * THREAT_DT * 0.25) {
            wallScrape += 0.08;
          }
        }
      }

      // Check threat bullets at this exact time step
      const cnt = threatCounts[step];
      const base = step * MAX_THREATS;
      const timeDecay = 1 / (1 + step * 0.08);
      for (let bi = 0; bi < cnt; bi++) {
        const idx = base + bi;
        const d = Math.hypot(threatX[idx] - p.x, threatY[idx] - p.y);
        const w = threatW[idx];
        if (w >= 0.99) {
          if (d < minRealClear) minRealClear = d;
          if (d < hardBuf) {
            if (step < firstHitStep) firstHitStep = step;
            // Massive survival penalty weighted heavily by how soon the hit occurs
            threatPenalty += (1800 + (hardBuf - d) * 1400) * (1.6 - step * 0.05);
          } else if (d < safeBuf) {
            const pen = (safeBuf - d) / (safeBuf - hardBuf + EPS);
            threatPenalty += pen * pen * 240 * timeDecay;
          } else if (d < safeBuf + 0.65) {
            const pen = (safeBuf + 0.65 - d) / 0.65;
            threatPenalty += pen * pen * 22 * timeDecay;
          }
        } else {
          // Phantom enemy barrel line threat
          if (d < safeBuf + 0.15) {
            const pen = (safeBuf + 0.15 - d) / (safeBuf + 0.15);
            threatPenalty += pen * pen * 75 * w * timeDecay;
          }
        }
      }

      // Avoid ramming straight into enemy tanks
      for (let ei = 0; ei < enemies.length; ei++) {
        const e = enemies[ei];
        const de = Math.hypot(e.x - p.x, e.y - p.y);
        if (de < tRad * 2.5) {
          threatPenalty += (tRad * 2.5 - de) * 40 * timeDecay;
        }
      }

      if (step === 10) {
        endX = p.x;
        endY = p.y;
      }
    }

    // Extra lookahead check at end position for steps 22..27 so we don't park in an incoming bullet's path
    for (let step = rolloutSteps; step < THREAT_STEPS; step++) {
      const cnt = threatCounts[step];
      const base = step * MAX_THREATS;
      for (let bi = 0; bi < cnt; bi++) {
        const idx = base + bi;
        if (threatW[idx] < 0.99) continue;
        const d = Math.hypot(threatX[idx] - p.x, threatY[idx] - p.y);
        if (d < hardBuf) {
          threatPenalty += 220;
        } else if (d < safeBuf) {
          threatPenalty += (safeBuf - d) * 65;
        }
      }
    }

    // Base score: survival dominates everything
    let score = -threatPenalty;

    // Bonus for larger minimum bullet clearance up to a comfortable margin
    score += Math.min(minRealClear, 2.2) * 18;

    // Bonus for ending in a mobile cell (avoid backing into a dead end under pressure)
    const endCell = cellOf(map, p.x, p.y);
    if (map.deg[endCell] <= 1 && minRealClear < 2.5) {
      score -= 22;
    }

    // Penalize wall scraping so tank glides smoothly through corridors
    score -= wallScrape * 26;

    // Navigation progress toward tactical goal
    const dNowGoal = Math.hypot(goal.x - me.x, goal.y - me.y);
    const dMidGoal = Math.hypot(goal.x - endX, goal.y - endY);
    const dEndGoal = Math.hypot(goal.x - p.x, goal.y - p.y);
    const navWeight = firstHitStep < 99 ? 1.5 : (minRealClear < safeBuf + 0.3 ? 4.5 : 13.5);
    score += ((dNowGoal - dMidGoal) * 0.6 + (dNowGoal - dEndGoal) * 0.4) * navWeight;

    // Keep corridor centering when far from goal
    const curCell = cellOf(map, endX, endY);
    const centerOff = Math.hypot(endX - map.centersX[curCell], endY - map.centersY[curCell]);
    if (centerOff > 0.72) {
      score -= (centerOff - 0.72) * 5.0;
    }

    // Aiming alignment reward (if we have a verified shot and we're not about to die)
    if (aimShot && firstHitStep === 99) {
      const aimWeight = minRealClear < safeBuf + 0.1 ? 6 : 26;
      const errBefore = Math.abs(normAngle(aimShot.angle - me.angle));
      const errTick1 = Math.abs(normAngle(aimShot.angle - after1Ang));
      const errEnd = Math.abs(normAngle(aimShot.angle - p.angle));

      // Huge bonus if this maneuver aligns barrel within exact snap range on tick 1!
      if (errTick1 < 0.025 && me.cooldown <= DT + 1e-5 && me.bulletsLeft > 0) {
        score += aimWeight * 1.45;
      } else {
        score += (errBefore - errEnd) * aimWeight;
        score -= errTick1 * (aimWeight * 0.35);
      }
    }

    // Smoothness hysteresis (breaks ties cleanly without jittering)
    if (Math.sign(plan.m1) === Math.sign(mem.lastMove)) score += 0.9;
    if (Math.sign(plan.t1) === Math.sign(mem.lastTurn)) score += 0.6;
    if (plan.m1 === 0 && plan.t1 === 0 && minRealClear > 1.6) score -= 1.2;

    return {
      plan,
      score,
      minRealClear,
      firstHitStep,
      after1X,
      after1Y,
      after1Ang
    };
  }

  function buildManeuvers(state, goal, aimShot, urgent) {
    const me = state.me;
    const cfg = state.params;
    const maxTurnStep = cfg.turnSpeed * DT;
    const plans = [];

    // 1. Goal-following forward & reverse maneuvers
    const goalAng = Math.atan2(goal.y - me.y, goal.x - me.x);
    const fwdDiff = normAngle(goalAng - me.angle);
    const revDiff = normAngle(goalAng - (me.angle + PI));
    const fwdTurn = clamp(fwdDiff / (maxTurnStep * 4), -1, 1);
    const revTurn = clamp(revDiff / (maxTurnStep * 4), -1, 1);

    plans.push({ m1: Math.abs(fwdDiff) < 1.15 ? 1 : 0.25, t1: fwdTurn, m2: 1, t2: fwdTurn * 0.5, switchStep: 8 });
    plans.push({ m1: Math.abs(revDiff) < 1.15 ? -1 : -0.25, t1: revTurn, m2: -1, t2: revTurn * 0.5, switchStep: 8 });

    // 2. Exact-snap aiming maneuvers (turn precisely onto shot angle on tick 1!)
    if (aimShot) {
      const snapTurn = clamp(normAngle(aimShot.angle - me.angle) / maxTurnStep, -1, 1);
      const aimTurn = clamp(normAngle(aimShot.angle - me.angle) / (maxTurnStep * 3), -1, 1);
      plans.push({ m1: 0, t1: snapTurn, m2: 0, t2: 0, switchStep: 1 });
      plans.push({ m1: 0.45, t1: snapTurn, m2: 0.45, t2: 0, switchStep: 1 });
      plans.push({ m1: -0.65, t1: snapTurn, m2: -0.65, t2: 0, switchStep: 1 });
      plans.push({ m1: 0, t1: aimTurn, m2: 0, t2: aimTurn * 0.3, switchStep: 6 });
      plans.push({ m1: 0.6, t1: aimTurn, m2: 0.6, t2: 0, switchStep: 6 });
      plans.push({ m1: -0.8, t1: aimTurn, m2: -0.8, t2: 0, switchStep: 6 });
    }

    // 3. Core constant evasion grid (brake, forward, reverse, turn-strafe)
    const core = [
      [0, 0],
      [1, 0], [-1, 0],
      [1, 1], [1, -1],
      [-1, 1], [-1, -1],
      [0, 1], [0, -1],
      [0.5, 1], [0.5, -1],
      [-0.5, 1], [-0.5, -1]
    ];
    for (let i = 0; i < core.length; i++) {
      plans.push({ m1: core[i][0], t1: core[i][1], m2: core[i][0], t2: core[i][1], switchStep: 22 });
    }

    // 4. Two-phase evasion sequences when bullets are nearby (brake-then-dash, pivot-then-dash!)
    if (urgent) {
      const seqs = [
        // Let bullet pass in front, then dash forward or back
        { m1: 0, t1: 0, m2: 1, t2: 0, switchStep: 5 },
        { m1: 0, t1: 0, m2: -1, t2: 0, switchStep: 5 },
        // Pivot sharply, then sprint out of bullet lane
        { m1: 0, t1: 1, m2: 1, t2: 0, switchStep: 6 },
        { m1: 0, t1: -1, m2: 1, t2: 0, switchStep: 6 },
        { m1: 0, t1: 1, m2: -1, t2: 0, switchStep: 6 },
        { m1: 0, t1: -1, m2: -1, t2: 0, switchStep: 6 },
        // Reverse out of corridor then turn, or forward then hard brake
        { m1: -1, t1: 0, m2: -1, t2: 1, switchStep: 6 },
        { m1: -1, t1: 0, m2: -1, t2: -1, switchStep: 6 },
        { m1: 1, t1: 0, m2: 0, t2: 0, switchStep: 6 },
        { m1: -1, t1: 0, m2: 0, t2: 0, switchStep: 6 }
      ];
      for (let i = 0; i < seqs.length; i++) plans.push(seqs[i]);
    }

    return plans;
  }

  function readTuning(profile) {
    const p = profile && typeof profile === 'object' ? profile : {};
    return {
      aggression: Number.isFinite(p.aggression) ? clamp(p.aggression, 0.1, 1.0) : 0.65,
      ricochetBias: Number.isFinite(p.ricochetBias) ? clamp(p.ricochetBias, 0, 2.0) : 1.0,
      denial: Number.isFinite(p.denial) ? clamp(p.denial, 0, 1.0) : 0.72,
      safetyMargin: Number.isFinite(p.safetyMargin) ? clamp(p.safetyMargin, 0.7, 1.5) : 1.0
    };
  }

  function decide(state, profile) {
    if (!state || !state.me) return { move: 0, turn: 0, fire: false };
    const me = state.me;
    const cfg = state.params;

    // Detect new round or map change and reset memory
    if (!mem.map || state.time < mem.lastTime - 0.05 ||
        mem.map.worldSize !== state.worldSize ||
        mem.map.wallCount !== state.walls.length) {
      mem.map = buildMap(state);
      mem.frame = 0;
      mem.enemies.clear();
      mem.targetId = null;
      mem.targetLockUntil = 0;
      mem.goal = null;
      mem.goalUntil = 0;
      mem.lastMove = 0;
      mem.lastTurn = 0;
      mem.lastShotTime = -10;
      mem.lastDenialTime = -10;
      mem.stuckTicks = 0;
      mem.anchorX = me.x;
      mem.anchorY = me.y;
      mem.unstuckUntil = 0;
      mem.unstuckGoal = null;
      mem.plannedShot = null;
      mem.plannedShotTime = -10;
      mem.recentFireAngles = [];
    }

    mem.lastTime = state.time;
    mem.frame++;

    const map = mem.map;
    const tuning = readTuning(profile);
    const enemies = updateEnemies(state, map);

    // Prune old shot angle memory
    while (mem.recentFireAngles.length && state.time - mem.recentFireAngles[0].time > 0.6) {
      mem.recentFireAngles.shift();
    }

    if (!enemies.length) {
      return { move: 0, turn: 0, fire: false };
    }

    // 1. Build exact spatio-temporal bullet threat field
    buildThreatField(state, map, enemies);

    // Quick urgency check: is staying still threatened?
    const stayEval = simulateManeuver(
      state, map, enemies,
      { m1: 0, t1: 0, m2: 0, t2: 0, switchStep: 22 },
      { x: me.x, y: me.y }, null, tuning
    );
    const urgent = stayEval.minRealClear < (cfg.tankRadius + cfg.bulletRadius + 0.62 * tuning.safetyMargin) ||
      stayEval.firstHitStep < 22;

    // 2. Anti-stuck detection (only when not intentionally braking to dodge)
    if (Math.hypot(me.x - mem.anchorX, me.y - mem.anchorY) > 0.35) {
      mem.anchorX = me.x;
      mem.anchorY = me.y;
      mem.stuckTicks = 0;
    } else if (Math.abs(mem.lastMove) > 0.2 && !urgent) {
      mem.stuckTicks++;
      if (mem.stuckTicks > 24) {
        mem.stuckTicks = 0;
        const myCell = cellOf(map, me.x, me.y);
        const nb = map.adj[myCell];
        const pick = nb.length ? nb[mem.frame % nb.length] : myCell;
        mem.unstuckGoal = { x: map.centersX[pick], y: map.centersY[pick], cell: pick };
        mem.unstuckUntil = state.time + 0.55;
      }
    }

    // 3. Target selection & tactical goal
    const target = chooseTarget(state, map, enemies);
    const goal = chooseGoal(state, map, enemies, target, tuning);

    // 4. Find best verified shot (direct + 1-bounce + 2-bounce)
    const canFireSoon = me.bulletsLeft > 0 && me.cooldown <= 0.22;
    let aimShot = null;
    if (canFireSoon) {
      aimShot = findBestShot(state, map, enemies, me.x, me.y, me.angle, target.id, mem.lastMove, mem.lastTurn, tuning);
      if (aimShot) {
        mem.plannedShot = aimShot;
        mem.plannedShotTime = state.time;
      } else if (mem.plannedShot && state.time - mem.plannedShotTime < 0.16) {
        // Re-verify short-lived planned shot to avoid jitter
        const recheck = evaluateShotExact(
          state, map, enemies, me.x, me.y, mem.plannedShot.angle, 1.9, 2, target.id, mem.lastMove, mem.lastTurn
        );
        if (recheck) {
          recheck.turnDiff = normAngle(recheck.angle - me.angle);
          aimShot = recheck;
        }
      }
    }

    // Corridor denial fallback when no kill shot is available and not under urgent fire
    let denialShot = null;
    if (!aimShot && !urgent && me.bulletsLeft >= 2 && me.cooldown <= DT + 1e-5) {
      denialShot = findDenialShot(state, map, enemies, target, me.x, me.y, me.angle, tuning);
    }

    // 5. MPC maneuver selection (survival > safe kill-shot alignment > tactical navigation)
    const plans = buildManeuvers(state, goal, aimShot || denialShot, urgent);
    let bestEv = null;
    for (let i = 0; i < plans.length; i++) {
      const ev = simulateManeuver(state, map, enemies, plans[i], goal, aimShot || denialShot, tuning);
      if (!bestEv || ev.score > bestEv.score) {
        bestEv = ev;
      }
    }

    const chosenMove = clamp(bestEv.plan.m1, -1, 1);
    const chosenTurn = clamp(bestEv.plan.t1, -1, 1);

    // 6. Final post-turn, post-move fire verification!
    // Server executes turn -> move -> fire in the SAME tick, so we verify exact fire pose (after1X, after1Y, after1Ang).
    let fire = false;
    const canFireNow = me.bulletsLeft > 0 && me.cooldown <= DT + 1e-5;
    if (canFireNow) {
      const fx = bestEv.after1X;
      const fy = bestEv.after1Y;
      const fAng = bestEv.after1Ang;

      // Exact post-move shot verification (works even while dodging = shoot-while-evading!)
      const finalHit = evaluateShotExact(
        state, map, enemies, fx, fy, fAng, 2.05, 2, target.id, chosenMove, chosenTurn
      );

      if (finalHit) {
        // Don't fire redundant identical bullet within 0.20s unless enemy is very close or high-speed
        const tooSoonSame = mem.recentFireAngles.some(
          rf => state.time - rf.time < 0.22 && Math.abs(normAngle(fAng - rf.angle)) < 0.06
        );
        // Also avoid firing into a super risky close-range self-ricochet while under extreme dodge stress
        const safeEnough = finalHit.selfMinClear >= cfg.tankRadius + cfg.bulletRadius + 0.25;
        if (safeEnough && (!tooSoonSame || finalHit.time < 0.45)) {
          fire = true;
          mem.lastShotTime = state.time;
          mem.recentFireAngles.push({ time: state.time, angle: fAng });
        }
      } else if (denialShot && !urgent && bestEv.firstHitStep === 99 &&
                 Math.abs(normAngle(denialShot.angle - fAng)) < 0.08) {
        // Safe corridor denial shot
        const mx = fx + Math.cos(fAng) * cfg.muzzleLen;
        const my = fy + Math.sin(fAng) * cfg.muzzleLen;
        if (!pointBlockedLocal(map, mx, my, 0.11)) {
          fire = true;
          mem.lastShotTime = state.time;
          mem.lastDenialTime = state.time;
          mem.recentFireAngles.push({ time: state.time, angle: fAng });
        }
      }
    }

    mem.lastMove = chosenMove;
    mem.lastTurn = chosenTurn;

    return {
      move: Number.isFinite(chosenMove) ? chosenMove : 0,
      turn: Number.isFinite(chosenTurn) ? chosenTurn : 0,
      fire: Boolean(fire)
    };
  }

  return decide;
}

module.exports = { createGeminiController };
