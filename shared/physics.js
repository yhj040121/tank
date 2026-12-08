'use strict';

const { CELL_W, PHYS_CONST, MAPS } = require('./constants');
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const WAYPOINT_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const spawnGraphCache = new Map();

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function shuffled(items, random = Math.random) {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildWallRects(mapKey) {
  const map = MAPS[mapKey] || MAPS.D;
  const worldSize = map.cells * CELL_W;
  const h = PHYS_CONST.wallHalfThick;
  const rects = [
    { x1: -h, y1: -h, x2: worldSize + h, y2: h },
    { x1: -h, y1: worldSize - h, x2: worldSize + h, y2: worldSize + h },
    { x1: -h, y1: -h, x2: h, y2: worldSize + h },
    { x1: worldSize - h, y1: -h, x2: worldSize + h, y2: worldSize + h }
  ];
  const segs = [
    { x1: 0, y1: 0, x2: worldSize, y2: 0 },
    { x1: 0, y1: worldSize, x2: worldSize, y2: worldSize },
    { x1: 0, y1: 0, x2: 0, y2: worldSize },
    { x1: worldSize, y1: 0, x2: worldSize, y2: worldSize }
  ];
  for (const [gx1, gy1, gx2, gy2] of map.walls) {
    const x1 = gx1 * CELL_W, y1 = gy1 * CELL_W, x2 = gx2 * CELL_W, y2 = gy2 * CELL_W;
    segs.push({ x1, y1, x2, y2 });
    if (gy1 === gy2) rects.push({ x1: Math.min(x1, x2) - h, y1: y1 - h, x2: Math.max(x1, x2) + h, y2: y1 + h });
    else rects.push({ x1: x1 - h, y1: Math.min(y1, y2) - h, x2: x1 + h, y2: Math.max(y1, y2) + h });
  }
  return { rects, segs, cells: map.cells, worldSize };
}

function buildCellGraph(mapKey) {
  const map = MAPS[mapKey] || MAPS.D;
  const blocked = new Set();
  for (const [x1, y1, x2, y2] of map.walls) {
    if (y1 === y2) {
      for (let x = Math.min(x1, x2); x < Math.max(x1, x2); x++) {
        blocked.add(`${x},${y1 - 1}|${x},${y1}`);
        blocked.add(`${x},${y1}|${x},${y1 - 1}`);
      }
    } else {
      for (let y = Math.min(y1, y2); y < Math.max(y1, y2); y++) {
        blocked.add(`${x1 - 1},${y}|${x1},${y}`);
        blocked.add(`${x1},${y}|${x1 - 1},${y}`);
      }
    }
  }
  return blocked;
}

function resolveCircleRects(rects, obj, radius, worldSize) {
  for (let pass = 0; pass < 2; pass++) {
    for (const r of rects) {
      const cx = Math.max(r.x1, Math.min(obj.x, r.x2));
      const cy = Math.max(r.y1, Math.min(obj.y, r.y2));
      const dx = obj.x - cx, dy = obj.y - cy, d2 = dx * dx + dy * dy;
      if (d2 < radius * radius) {
        const d = Math.sqrt(d2);
        if (d > 1e-6) {
          const ov = radius - d;
          obj.x += (dx / d) * ov; obj.y += (dy / d) * ov;
        } else obj.x += 0.02;
      }
    }
  }
  const pad = radius + PHYS_CONST.wallHalfThick;
  obj.x = Math.max(pad, Math.min(worldSize - pad, obj.x));
  obj.y = Math.max(pad, Math.min(worldSize - pad, obj.y));
}

function pointHitsWall(rects, x, y, pad = 0.04) {
  for (const r of rects) {
    if (x >= r.x1 - pad && x <= r.x2 + pad && y >= r.y1 - pad && y <= r.y2 + pad) return true;
  }
  return false;
}

function stepBullet(rects, b, dt, onBounce) {
  const sub = 2, sdt = dt / sub, rad = PHYS_CONST.bulletRadius;
  let bounced = false;
  for (let s = 0; s < sub; s++) {
    b.x += b.vx * sdt; b.y += b.vy * sdt;
    let bx = false, by = false;
    for (const r of rects) {
      const cx = Math.max(r.x1, Math.min(b.x, r.x2));
      const cy = Math.max(r.y1, Math.min(b.y, r.y2));
      const dx = b.x - cx, dy = b.y - cy, d2 = dx * dx + dy * dy;
      if (d2 < rad * rad) {
        const d = Math.sqrt(d2);
        if (d > 1e-6) {
          const nx = dx / d, ny = dy / d, ov = rad - d;
          b.x += nx * ov; b.y += ny * ov;
          if (Math.abs(nx) > 0.6 && Math.abs(ny) > 0.6) { bx = true; by = true; }
          else if (Math.abs(nx) >= Math.abs(ny)) { if (b.vx * nx < 0) bx = true; }
          else { if (b.vy * ny < 0) by = true; }
        } else { bx = true; by = true; }
      }
    }
    if (bx) b.vx = -b.vx;
    if (by) b.vy = -b.vy;
    if (bx || by) {
      b.bounces++; b.armedSelf = true; bounced = true;
      if (onBounce) onBounce(b.x, b.y);
    }
  }
  b.life -= dt;
  return bounced;
}

function traceRay(rects, sx, sy, angle, maxDist, maxBounces) {
  const pts = [{ x: sx, y: sy }];
  const sb = { x: sx, y: sy, vx: Math.cos(angle) * 10, vy: Math.sin(angle) * 10, bounces: 0, armedSelf: true, life: 99 };
  const stepDt = 0.012;
  let dist = 0, lastB = 0;
  while (dist < maxDist) {
    stepBullet(rects, sb, stepDt, null);
    dist += 10 * stepDt;
    if (sb.bounces !== lastB) {
      pts.push({ x: sb.x, y: sb.y });
      lastB = sb.bounces;
      if (lastB > maxBounces) break;
    }
  }
  pts.push({ x: sb.x, y: sb.y });
  return pts;
}

function bfsNextCell(blocked, cells, sx, sy, tx, ty) {
  const cx0 = Math.max(0, Math.min(cells - 1, Math.floor(sx / CELL_W)));
  const cy0 = Math.max(0, Math.min(cells - 1, Math.floor(sy / CELL_W)));
  const gx = Math.max(0, Math.min(cells - 1, Math.floor(tx / CELL_W)));
  const gy = Math.max(0, Math.min(cells - 1, Math.floor(ty / CELL_W)));
  if (cx0 === gx && cy0 === gy) return { x: tx, y: ty };

  const total = cells * cells;
  const vis = new Uint8Array(total);
  const par = new Int16Array(total).fill(-1);
  const start = cy0 * cells + cx0, target = gy * cells + gx;
  const q = [start];
  vis[start] = 1;
  let head = 0, found = false;
  while (head < q.length) {
    const cur = q[head++];
    if (cur === target) { found = true; break; }
    const cx = cur % cells, cy = (cur - cx) / cells;
    for (const [dx, dy] of WAYPOINT_DIRS) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= cells || ny >= cells) continue;
      if (blocked.has(`${cx},${cy}|${nx},${ny}`)) continue;
      const idx = ny * cells + nx;
      if (vis[idx]) continue;
      vis[idx] = 1; par[idx] = cur; q.push(idx);
    }
  }
  if (!found) return { x: tx, y: ty };
  let cur = target;
  while (par[cur] !== -1 && par[cur] !== start) cur = par[cur];
  return { x: (cur % cells + 0.5) * CELL_W, y: (Math.floor(cur / cells) + 0.5) * CELL_W };
}

function getSpawnGraph(mapKey) {
  if (spawnGraphCache.has(mapKey)) return spawnGraphCache.get(mapKey);
  const map = MAPS[mapKey] || MAPS.D, cells = map.cells, blocked = buildCellGraph(mapKey);
  const nodes = Array.from({ length: cells * cells }, (_, id) => {
    const x = id % cells, y = Math.floor(id / cells);
    const exits = DIRS.filter(([dx, dy]) => {
      const nx = x + dx, ny = y + dy;
      return nx >= 0 && ny >= 0 && nx < cells && ny < cells && !blocked.has(`${x},${y}|${nx},${ny}`);
    });
    return { id, x: x + 0.5, y: y + 0.5, exits };
  });
  let main = [];
  const distances = nodes.map(node => {
    const dist = new Int16Array(nodes.length).fill(-1);
    const q = [node.id]; dist[node.id] = 0;
    for (let i = 0; i < q.length; i++) {
      const id = q[i];
      for (const [dx, dy] of nodes[id].exits) {
        const next = id + dx + dy * cells;
        if (dist[next] >= 0) continue;
        dist[next] = dist[id] + 1; q.push(next);
      }
    }
    if (q.length > main.length) main = q;
    return dist;
  });
  function hasCover(a, b) {
    return map.walls.some(([x1, y1, x2, y2]) => {
      const v = x1 === x2, delta = v ? b.x - a.x : b.y - a.y;
      if (!delta) return false;
      const t = v ? (x1 - a.x) / delta : (y1 - a.y) / delta;
      if (t <= 0 || t >= 1) return false;
      const cross = v ? a.y + t * (b.y - a.y) : a.x + t * (b.x - a.x);
      return v ? cross >= y1 && cross <= y2 : cross >= x1 && cross <= x2;
    });
  }
  const cover = nodes.map(a => nodes.map(b => hasCover(a, b)));
  const pool2 = main.filter(id => nodes[id].exits.length >= 2);
  const graph = { nodes, distances, cover, pool: pool2.length >= 8 ? pool2 : main, main };
  spawnGraphCache.set(mapKey, graph);
  return graph;
}

function drawLayout(mapKey, count, random = Math.random) {
  const { nodes, distances, cover, pool, main } = getSpawnGraph(mapKey);
  const tiers = [
    { minDist: 3, needCover: true, trials: 64 },
    { minDist: 2, needCover: true, trials: 48 },
    { minDist: 2, needCover: false, trials: 32 }
  ];
  let best = null, bestScore = -Infinity;
  for (const tier of tiers) {
    for (let t = 0; t < tier.trials; t++) {
      const ids = [];
      for (const id of shuffled(pool, random)) {
        if (ids.every(o => distances[id][o] >= tier.minDist && (!tier.needCover || cover[id][o]))) ids.push(id);
        if (ids.length === count) break;
      }
      if (ids.length === count) {
        const nearest = ids.map(a => Math.min(...ids.filter(b => b !== a).map(b => distances[a][b])));
        const low = Math.min(...nearest), sc = low - (Math.max(...nearest) - low) * 0.5;
        if (sc > bestScore) { bestScore = sc; best = ids; }
      }
    }
    if (best) break;
  }
  if (!best) {
    const cands = shuffled(main, random);
    best = [cands[0]];
    while (best.length < count && best.length < cands.length) {
      let pick = cands[0], far = -1;
      for (const id of cands) {
        if (best.includes(id)) continue;
        const d = Math.min(...best.map(b => distances[id][b]));
        if (d > far) { far = d; pick = id; }
      }
      best.push(pick);
    }
  }
  return shuffled(best, random).map((id, idx) => {
    const n = nodes[id];
    const [dx, dy] = n.exits.length ? n.exits[Math.floor(random() * n.exits.length)] : [1, 0];
    return { id: String.fromCharCode(65 + idx), cx: n.x, cy: n.y, angle: Math.atan2(dy, dx) };
  });
}

module.exports = {
  normalizeAngle, shuffled, buildWallRects, buildCellGraph,
  resolveCircleRects, pointHitsWall, stepBullet, traceRay, bfsNextCell, drawLayout
};
