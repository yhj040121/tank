'use strict';

// Each tank gets an independent copy of the five-player GPT controller's memory.
function createGptController() {
  const TT = {
      map: null,
      frame: 0,
      lastTime: -1,
      history: new Map(),
      plan: null,
      goal: null,
      goalTime: -1,
      lastShot: -100,
      lastMove: 0,
      lastTurn: 0,
      stuck: 0,
      px: 0,
      py: 0
  };

  const PI = Math.PI;
  const TAU = PI * 2;
  const DT = 0.1;
  const STEPS = 11;
  const HORIZON = DT * STEPS;
  const EPS = 0.000001;

  function clamp(v, lo, hi) {
      return Math.max(lo, Math.min(hi, v));
  }

  function angleDiff(a, b) {
      let d = (a - b) % TAU;
      if (d > PI) d -= TAU;
      if (d < -PI) d += TAU;
      return d;
  }

  function sq(v) {
      return v * v;
  }

  function dist2(x1, y1, x2, y2) {
      return sq(x1 - x2) + sq(y1 - y2);
  }

  function segmentDistance2(px, py, ax, ay, bx, by) {
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;

      if (l2 < EPS) {
          return dist2(px, py, ax, ay);
      }

      const t = clamp(
          ((px - ax) * dx + (py - ay) * dy) / l2,
          0,
          1
      );

      return dist2(
          px,
          py,
          ax + dx * t,
          ay + dy * t
      );
  }

  function buildMap(state) {
      const n = state.cells || 8;
      const c = state.cellSize || 2.6;
      const size = state.worldSize || n * c;

      const vertical = new Uint8Array((n + 1) * n);
      const horizontal = new Uint8Array((n + 1) * n);

      for (let i = 0; i < n; i++) {
          vertical[i] = 1;
          vertical[n * n + i] = 1;
          horizontal[i] = 1;
          horizontal[n * n + i] = 1;
      }

      for (const w of state.walls) {
          if (Math.abs(w.x1 - w.x2) < 0.001) {
              const col = clamp(Math.round(w.x1 / c), 0, n);

              const a = clamp(
                  Math.round(Math.min(w.y1, w.y2) / c),
                  0,
                  n
              );

              const b = clamp(
                  Math.round(Math.max(w.y1, w.y2) / c),
                  0,
                  n
              );

              for (let y = a; y < b; y++) {
                  vertical[col * n + y] = 1;
              }
          } else if (Math.abs(w.y1 - w.y2) < 0.001) {
              const row = clamp(Math.round(w.y1 / c), 0, n);

              const a = clamp(
                  Math.round(Math.min(w.x1, w.x2) / c),
                  0,
                  n
              );

              const b = clamp(
                  Math.round(Math.max(w.x1, w.x2) / c),
                  0,
                  n
              );

              for (let x = a; x < b; x++) {
                  horizontal[row * n + x] = 1;
              }
          }
      }

      const neighbors = Array.from(
          { length: n * n },
          () => []
      );

      for (let y = 0; y < n; y++) {
          for (let x = 0; x < n; x++) {
              const id = y * n + x;

              if (x > 0 && !vertical[x * n + y]) {
                  neighbors[id].push(id - 1);
              }

              if (x < n - 1 && !vertical[(x + 1) * n + y]) {
                  neighbors[id].push(id + 1);
              }

              if (y > 0 && !horizontal[y * n + x]) {
                  neighbors[id].push(id - n);
              }

              if (y < n - 1 && !horizontal[(y + 1) * n + x]) {
                  neighbors[id].push(id + n);
              }
          }
      }

      const distances = [];
      const routes = [];

      for (let start = 0; start < n * n; start++) {
          const d = new Int16Array(n * n);
          const next = new Int16Array(n * n);

          d.fill(999);
          next.fill(-1);

          d[start] = 0;
          next[start] = start;

          const q = [start];

          for (let i = 0; i < q.length; i++) {
              const u = q[i];

              for (const v of neighbors[u]) {
                  if (d[v] !== 999) continue;

                  d[v] = d[u] + 1;
                  next[v] = u === start ? v : next[u];
                  q.push(v);
              }
          }

          distances.push(d);
          routes.push(next);
      }

      const mirrors = [];

      for (let i = 0; i <= n; i++) {
          let hasV = false;
          let hasH = false;

          for (let j = 0; j < n; j++) {
              if (vertical[i * n + j]) hasV = true;
              if (horizontal[i * n + j]) hasH = true;
          }

          if (hasV) {
              mirrors.push({
                  sx: -1,
                  sy: 1,
                  ox: 2 * i * c,
                  oy: 0,
                  b: 1
              });
          }

          if (hasH) {
              mirrors.push({
                  sx: 1,
                  sy: -1,
                  ox: 0,
                  oy: 2 * i * c,
                  b: 1
              });
          }
      }

      const doubleMirrors = [];
      const seen = new Set();

      for (const a of mirrors) {
          for (const b of mirrors) {
              const m = {
                  sx: a.sx * b.sx,
                  sy: a.sy * b.sy,
                  ox: a.sx * b.ox + a.ox,
                  oy: a.sy * b.oy + a.oy,
                  b: 2
              };

              if (
                  m.sx === 1 &&
                  m.sy === 1 &&
                  Math.abs(m.ox) < EPS &&
                  Math.abs(m.oy) < EPS
              ) {
                  continue;
              }

              const key = [
                  m.sx,
                  m.sy,
                  Math.round(m.ox / c),
                  Math.round(m.oy / c)
              ].join(",");

              if (seen.has(key)) continue;

              seen.add(key);
              doubleMirrors.push(m);
          }
      }

      return {
          n,
          c,
          size,
          vertical,
          horizontal,
          neighbors,
          distances,
          routes,
          mirrors,
          doubleMirrors,
          direct: {
              sx: 1,
              sy: 1,
              ox: 0,
              oy: 0,
              b: 0
          }
      };
  }

  function cellId(x, y) {
      const m = TT.map;

      return (
          clamp(Math.floor(y / m.c), 0, m.n - 1) * m.n +
          clamp(Math.floor(x / m.c), 0, m.n - 1)
      );
  }

  function cellCenter(id) {
      const m = TT.map;

      return {
          x: (id % m.n + 0.5) * m.c,
          y: (Math.floor(id / m.n) + 0.5) * m.c
      };
  }

  function hasV(col, row) {
      const m = TT.map;

      return (
          col >= 0 &&
          col <= m.n &&
          row >= 0 &&
          row < m.n &&
          m.vertical[col * m.n + row] !== 0
      );
  }

  function hasH(row, col) {
      const m = TT.map;

      return (
          row >= 0 &&
          row <= m.n &&
          col >= 0 &&
          col < m.n &&
          m.horizontal[row * m.n + col] !== 0
      );
  }

  function clearPosition(x, y, radius) {
      const m = TT.map;
      const c = m.c;

      if (
          x < radius ||
          y < radius ||
          x > m.size - radius ||
          y > m.size - radius
      ) {
          return false;
      }

      const rr = radius * radius;

      const vx = Math.round(x / c);
      const vy = Math.floor(y / c);
      const dx = x - vx * c;

      if (Math.abs(dx) < radius) {
          for (let row = vy - 1; row <= vy + 1; row++) {
              if (!hasV(vx, row)) continue;

              const yy = clamp(y, row * c, (row + 1) * c);

              if (dx * dx + sq(y - yy) < rr) {
                  return false;
              }
          }
      }

      const hy = Math.round(y / c);
      const hx = Math.floor(x / c);
      const dy = y - hy * c;

      if (Math.abs(dy) < radius) {
          for (let col = hx - 1; col <= hx + 1; col++) {
              if (!hasH(hy, col)) continue;

              const xx = clamp(x, col * c, (col + 1) * c);

              if (dy * dy + sq(x - xx) < rr) {
                  return false;
              }
          }
      }

      return true;
  }

  function rayHit(x, y, ux, uy, limit) {
      const m = TT.map;
      const c = m.c;

      let ix = Math.floor((x + ux * EPS) / c);
      let iy = Math.floor((y + uy * EPS) / c);

      ix = clamp(ix, 0, m.n - 1);
      iy = clamp(iy, 0, m.n - 1);

      const stepx = ux >= 0 ? 1 : -1;
      const stepy = uy >= 0 ? 1 : -1;

      const deltaX =
          Math.abs(ux) > EPS ? c / Math.abs(ux) : Infinity;

      const deltaY =
          Math.abs(uy) > EPS ? c / Math.abs(uy) : Infinity;

      let tx = Math.abs(ux) > EPS
          ? ((ux > 0 ? ix + 1 : ix) * c - x) / ux
          : Infinity;

      let ty = Math.abs(uy) > EPS
          ? ((uy > 0 ? iy + 1 : iy) * c - y) / uy
          : Infinity;

      tx = Math.max(0, tx);
      ty = Math.max(0, ty);

      for (let k = 0; k < m.n * 2 + 6; k++) {
          const t = Math.min(tx, ty);

          if (t > limit || !Number.isFinite(t)) {
              break;
          }

          if (Math.abs(tx - ty) < 0.00001) {
              const col = stepx > 0 ? ix + 1 : ix;
              const row = stepy > 0 ? iy + 1 : iy;

              if (
                  hasV(col, row - 1) ||
                  hasV(col, row) ||
                  hasH(row, col - 1) ||
                  hasH(row, col)
              ) {
                  return { d: t, flipX: true, flipY: true };
              }

              ix += stepx;
              iy += stepy;
              tx += deltaX;
              ty += deltaY;
          } else if (tx < ty) {
              const col = stepx > 0 ? ix + 1 : ix;

              if (hasV(col, iy)) {
                  const hitY = y + uy * tx;
                  const vertex =
                      Math.abs(hitY / c - Math.round(hitY / c)) <
                      0.00001;

                  return {
                      d: tx,
                      flipX: true,
                      flipY: vertex
                  };
              }

              ix += stepx;
              tx += deltaX;
          } else {
              const row = stepy > 0 ? iy + 1 : iy;

              if (hasH(row, ix)) {
                  const hitX = x + ux * ty;
                  const vertex =
                      Math.abs(hitX / c - Math.round(hitX / c)) <
                      0.00001;

                  return {
                      d: ty,
                      flipX: vertex,
                      flipY: true
                  };
              }

              iy += stepy;
              ty += deltaY;
          }

          if (
              ix < 0 || iy < 0 ||
              ix >= m.n || iy >= m.n
          ) {
              break;
          }
      }

      return null;
  }

  function fastTrace(x, y, ux, uy, maxDist, maxBounces) {
      const path = [x, y, 0];

      let traveled = 0;
      let bounces = 0;

      for (let k = 0; k <= maxBounces; k++) {
          const remain = maxDist - traveled;

          if (remain <= EPS) break;

          const hit = rayHit(x, y, ux, uy, remain);

          if (!hit) {
              path.push(
                  x + ux * remain,
                  y + uy * remain,
                  maxDist
              );
              break;
          }

          const d = Math.max(0, hit.d);

          x += ux * d;
          y += uy * d;
          traveled += d;

          path.push(x, y, traveled);

          bounces++;

          if (bounces > maxBounces) break;

          if (hit.flipX) ux = -ux;
          if (hit.flipY) uy = -uy;

          const offset = Math.min(
              0.00001,
              maxDist - traveled
          );

          x += ux * offset;
          y += uy * offset;
          traveled += offset;
      }

      return path;
  }

  function lineClear(ax, ay, bx, by) {
      const dx = bx - ax;
      const dy = by - ay;
      const d = Math.sqrt(dx * dx + dy * dy);

      if (d < EPS) return true;

      const hit = rayHit(
          ax,
          ay,
          dx / d,
          dy / d,
          d
      );

      return !hit || hit.d >= d - 0.0001;
  }

  function updateEnemies(state) {
      const out = [];
      const p = state.params;

      for (const e of state.enemies) {
          const old = TT.history.get(e.id);

          let vx = 0;
          let vy = 0;

          if (old) {
              const dt = state.time - old.time;

              if (dt > 0.002 && dt < 0.3) {
                  const rawX = (e.x - old.x) / dt;
                  const rawY = (e.y - old.y) / dt;

                  vx = old.vx * 0.55 + rawX * 0.45;
                  vy = old.vy * 0.55 + rawY * 0.45;

                  const speed = Math.sqrt(vx * vx + vy * vy);
                  const maxSpeed =
                      Math.max(p.fwdSpeed, p.revSpeed) * 1.1;

                  if (speed > maxSpeed) {
                      vx *= maxSpeed / speed;
                      vy *= maxSpeed / speed;
                  }
              }
          }

          TT.history.set(e.id, {
              x: e.x,
              y: e.y,
              vx,
              vy,
              time: state.time
          });

          out.push({
              id: e.id,
              x: e.x,
              y: e.y,
              angle: e.angle,
              vx,
              vy,
              cell: cellId(e.x, e.y)
          });
      }

      return out;
  }

  function predictEnemy(e, t, radius) {
      const lead = Math.min(t, 0.65);

      let x = e.x + e.vx * lead;
      let y = e.y + e.vy * lead;

      if (
          !clearPosition(x, y, radius) ||
          !lineClear(e.x, e.y, x, y)
      ) {
          x = e.x + e.vx * lead * 0.35;
          y = e.y + e.vy * lead * 0.35;

          if (
              !clearPosition(x, y, radius) ||
              !lineClear(e.x, e.y, x, y)
          ) {
              x = e.x;
              y = e.y;
          }
      }

      return { x, y };
  }

  function addDangerSegment(
      bins,
      ax,
      ay,
      bx,
      by,
      t0,
      t1,
      minTime,
      me,
      maxSpeed
  ) {
      if (t1 <= minTime || t0 >= HORIZON) return;

      const duration = t1 - t0;

      if (duration < EPS) return;

      const vx = (bx - ax) / duration;
      const vy = (by - ay) / duration;

      const start = Math.max(0, t0, minTime);
      const end = Math.min(HORIZON, t1);

      if (end <= start) return;

      const reach = maxSpeed * end + 1.35;

      if (
          segmentDistance2(
              me.x, me.y,
              ax, ay, bx, by
          ) > reach * reach
      ) {
          return;
      }

      const first = clamp(
          Math.floor(start / DT),
          0,
          STEPS - 1
      );

      const last = clamp(
          Math.floor((end - EPS) / DT),
          first,
          STEPS - 1
      );

      for (let i = first; i <= last; i++) {
          const a = Math.max(start, i * DT);
          const b = Math.min(end, (i + 1) * DT);

          if (b <= a) continue;

          const x = ax + vx * (a - t0);
          const y = ay + vy * (a - t0);

          bins[i].push(
              x,
              y,
              (a - i * DT) / DT,
              (b - i * DT) / DT,
              vx * DT,
              vy * DT
          );
      }
  }

  function buildDanger(state) {
      const bins = Array.from(
          { length: STEPS },
          () => []
      );

      const me = state.me;
      const p = state.params;
      const maxSpeed = Math.max(p.fwdSpeed, p.revSpeed);

      for (const b of state.bullets) {
          if (b.life <= 0) continue;

          const speed = Math.sqrt(
              b.vx * b.vx + b.vy * b.vy
          );

          if (speed < EPS) continue;

          const horizon = Math.min(
              HORIZON,
              b.life
          );

          const reach =
              (speed + maxSpeed) * horizon + 1.4;

          if (
              dist2(me.x, me.y, b.x, b.y) >
              reach * reach
          ) {
              continue;
          }

          const ux = b.vx / speed;
          const uy = b.vy / speed;

          // Use the same finite-radius reflections as the arena for incoming fire.
          const path = verifiedTrace(state, b.x, b.y, Math.atan2(uy, ux), speed * horizon);

          let armTime = 0;

          if (b.isMine && !b.armedSelf && !b.bounces) {
              const rx = b.x - me.x;
              const ry = b.y - me.y;

              const radius =
                  p.tankRadius + p.bulletRadius + 0.015;

              const dot = rx * ux + ry * uy;

              const disc =
                  dot * dot -
                  (rx * rx + ry * ry - radius * radius);

              if (disc >= 0) {
                  armTime = Math.max(
                      0,
                      (-dot + Math.sqrt(disc)) / speed
                  );
              }

              if (path.length >= 9) {
                  armTime = Math.min(
                      armTime,
                      path[5] / speed
                  );
              }
          }

          for (let i = 3; i < path.length; i += 3) {
              addDangerSegment(
                  bins,
                  path[i - 3],
                  path[i - 2],
                  path[i],
                  path[i + 1],
                  path[i - 1] / speed,
                  path[i + 2] / speed,
                  armTime,
                  me,
                  maxSpeed
              );
          }
      }

      return bins;
  }

  function dangerDistance2(bin, x, y, nx, ny) {
      let best = Infinity;

      const dx = nx - x;
      const dy = ny - y;

      for (let i = 0; i < bin.length; i += 6) {
          const bx = bin[i];
          const by = bin[i + 1];
          const start = bin[i + 2];
          const duration = bin[i + 3] - start;

          const rx = bx - x - dx * start;
          const ry = by - y - dy * start;

          const vx = bin[i + 4] - dx;
          const vy = bin[i + 5] - dy;

          const vv = vx * vx + vy * vy;

          const t = vv > EPS
              ? clamp(
                  -(rx * vx + ry * vy) / vv,
                  0,
                  duration
              )
              : 0;

          const d2 = sq(rx + vx * t) +
                     sq(ry + vy * t);

          if (d2 < best) best = d2;
      }

      return best;
  }

  function chooseTarget(state, enemies) {
      const me = state.me;
      const myCell = cellId(me.x, me.y);

      let best = null;
      let bestScore = Infinity;

      for (const e of enemies) {
          const d = Math.sqrt(
              dist2(me.x, me.y, e.x, e.y)
          );

          const steps =
              TT.map.distances[myCell][e.cell];

          const visible = lineClear(
              me.x, me.y, e.x, e.y
          );

          const score =
              d * 0.6 +
              steps * 1.5 -
              (visible ? 2.4 : 0) -
              (TT.plan && TT.plan.id === e.id ? 0.7 : 0);

          if (score < bestScore) {
              bestScore = score;
              best = e;
          }
      }

      return best;
  }

  function chooseGoal(state, enemies, target) {
      const me = state.me;
      const p = state.params;

      const myCell = cellId(me.x, me.y);
      const center = cellCenter(myCell);
      const m = TT.map;

      if (!target) return center;

      const d = Math.sqrt(
          dist2(me.x, me.y, target.x, target.y)
      );

      const visible = lineClear(
          me.x, me.y,
          target.x, target.y
      );

      let nearest = Infinity;

      for (const e of enemies) {
          nearest = Math.min(
              nearest,
              Math.sqrt(
                  dist2(me.x, me.y, e.x, e.y)
              )
          );
      }

      const retreat = nearest < 3.1;
      const lateGame = state.timeLeft < 15;

      const candidates = [center];

      for (const id of m.neighbors[myCell]) {
          const c = cellCenter(id);
          c.id = id;
          candidates.push(c);
      }

      if (visible && d > 5.8) {
          const step = Math.min(1.8, d - 4.8);

          const x = me.x + (target.x - me.x) / d * step;
          const y = me.y + (target.y - me.y) / d * step;

          if (
              clearPosition(x, y, p.tankRadius + 0.12) &&
              lineClear(me.x, me.y, x, y)
          ) {
              candidates.push({ x, y });
          }
      }

      if (visible && d >= 3.1 && d <= 6.0) {
          candidates.push({
              x: me.x,
              y: me.y
          });
      }

      if (!visible && !retreat) {
          let wp = null;

          if (typeof state.nextWaypoint === "function") {
              wp = state.nextWaypoint(
                  me.x,
                  me.y,
                  target.x,
                  target.y
              );
          }

          if (
              wp &&
              Number.isFinite(wp.x) &&
              Number.isFinite(wp.y) &&
              clearPosition(
                  wp.x,
                  wp.y,
                  p.tankRadius + 0.04
              )
          ) {
              candidates.push(wp);
          }

          const next = m.routes[myCell][target.cell];

          if (next >= 0 && next !== myCell) {
              candidates.push(cellCenter(next));
          }
      }

      let best = center;
      let bestScore = -Infinity;

      for (const q of candidates) {
          const id = cellId(q.x, q.y);
          const moveDistance = Math.sqrt(
              dist2(me.x, me.y, q.x, q.y)
          );

          const td = Math.sqrt(
              dist2(q.x, q.y, target.x, target.y)
          );

          const pathDistance =
              m.distances[id][target.cell];

          let minEnemy = Infinity;
          let exposed = 0;

          for (const e of enemies) {
              const ed = Math.sqrt(
                  dist2(q.x, q.y, e.x, e.y)
              );

              minEnemy = Math.min(minEnemy, ed);

              if (lineClear(q.x, q.y, e.x, e.y)) {
                  const toward = Math.atan2(
                      q.y - e.y,
                      q.x - e.x
                  );

                  const aligned = Math.abs(
                      angleDiff(toward, e.angle)
                  );

                  exposed +=
                      0.5 +
                      (aligned < 0.4 ? 1.5 : 0) +
                      (ed < 3 ? 1 : 0);
              }
          }

          let score =
              -Math.abs(td - 4.7) * 0.5 -
              exposed * 0.75 -
              moveDistance * 0.12 +
              Math.min(minEnemy, 5) * 0.32 +
              m.neighbors[id].length * 0.24;

          if (!visible) {
              score -= pathDistance * 1.9;
          }

          if (retreat) {
              score += minEnemy * 1.6;
              score -= exposed * 0.8;
          }

          if (lateGame && !retreat) {
              score -= pathDistance * 0.65;
              score -= td * 0.25;
          }

          if (minEnemy < 2.3) {
              score -= (2.3 - minEnemy) * 4;
          }

          if (
              TT.goal &&
              dist2(q.x, q.y, TT.goal.x, TT.goal.y) <
              0.25
          ) {
              score += 0.4;
          }

          if (
              TT.stuck > 0.35 &&
              moveDistance < 0.6
          ) {
              score -= 2;
          }

          if (score > bestScore) {
              bestScore = score;
              best = q;
          }
      }

      return best;
  }

  function shotHit(path, e, p, radius) {
      let best = null;

      for (let i = 3; i < path.length; i += 3) {
          const ax = path[i - 3];
          const ay = path[i - 2];
          const bx = path[i];
          const by = path[i + 1];

          const dx = bx - ax;
          const dy = by - ay;
          const l2 = dx * dx + dy * dy;

          if (l2 < EPS) continue;

          let u = clamp(
              ((e.x - ax) * dx + (e.y - ay) * dy) / l2,
              0,
              1
          );

          let travel =
              path[i - 1] +
              (path[i + 2] - path[i - 1]) * u;

          const pred = predictEnemy(
              e,
              travel / p.bulletSpeed,
              p.tankRadius
          );

          u = clamp(
              ((pred.x - ax) * dx +
               (pred.y - ay) * dy) / l2,
              0,
              1
          );

          const hitX = ax + dx * u;
          const hitY = ay + dy * u;

          const d2 = dist2(
              pred.x, pred.y,
              hitX, hitY
          );

          travel =
              path[i - 1] +
              (path[i + 2] - path[i - 1]) * u;

          const bounceCount = i / 3 - 1;

          if (
              d2 <= radius * radius &&
              bounceCount <= 2
          ) {
              const score =
                  d2 * 3 +
                  travel * 0.075 +
                  bounceCount * 0.25;

              if (!best || score < best.score) {
                  best = {
                      d2,
                      travel,
                      bounces: bounceCount,
                      score
                  };
              }
          }
      }

      return best;
  }

  function evaluateAim(state, e, mirror) {
      const me = state.me;
      const p = state.params;

      let ix = mirror.sx * e.x + mirror.ox;
      let iy = mirror.sy * e.y + mirror.oy;

      let d = Math.sqrt(
          dist2(me.x, me.y, ix, iy)
      );

      const maxRange = Math.min(
          p.bulletSpeed * p.bulletLife,
          19
      );

      if (
          d > maxRange ||
          d < p.muzzleLen + 0.06
      ) {
          return null;
      }

      const pred = predictEnemy(
          e,
          Math.max(0, d - p.muzzleLen) / p.bulletSpeed,
          p.tankRadius
      );

      ix = mirror.sx * pred.x + mirror.ox;
      iy = mirror.sy * pred.y + mirror.oy;

      const angle = Math.atan2(
          iy - me.y,
          ix - me.x
      );

      const ux = Math.cos(angle);
      const uy = Math.sin(angle);

      const mx = me.x + ux * p.muzzleLen;
      const my = me.y + uy * p.muzzleLen;

      if (
          !clearPosition(mx, my, p.bulletRadius * 0.75) ||
          !lineClear(me.x, me.y, mx, my)
      ) {
          return null;
      }

      d = Math.sqrt(
          dist2(mx, my, ix, iy)
      );

      const path = fastTrace(
          mx,
          my,
          ux,
          uy,
          Math.min(
              maxRange,
              Math.max(
                  d + 0.75,
                  p.bulletSpeed * 0.65
              )
          ),
          3
      );

      const hit = shotHit(
          path,
          e,
          p,
          p.tankRadius + p.bulletRadius + 0.045
      );

      if (!hit) return null;

      let selfPenalty = 0;

      const rr = sq(
          p.tankRadius + p.bulletRadius + 0.16
      );

      for (let i = 6; i < path.length; i += 3) {
          const selfD2 = segmentDistance2(
              me.x,
              me.y,
              path[i - 3],
              path[i - 2],
              path[i],
              path[i + 1]
          );

          if (selfD2 < rr) {
              const t = path[i - 1] / p.bulletSpeed;

              if (t < 0.32) return null;

              selfPenalty += 1.1 / Math.max(0.2, t);
          }
      }

      const turnTime =
          Math.abs(angleDiff(angle, me.angle)) /
          Math.max(0.1, p.turnSpeed);

      const range = hit.travel;
      const flightTime = range / p.bulletSpeed;

      let score =
          9.0 -
          flightTime * 2.2 -
          hit.bounces * 0.75 -
          turnTime * 1.85 -
          Math.sqrt(hit.d2) * 2.5 -
          selfPenalty;

      if (range < 4 && hit.bounces === 0) {
          score += 1.5;
      }

      if (range > 10) {
          score -= (range - 10) * 0.15;
      }

      const enemyAim = Math.atan2(
          me.y - e.y,
          me.x - e.x
      );

      if (
          range < 3 &&
          Math.abs(angleDiff(enemyAim, e.angle)) < 0.35
      ) {
          score -= 1.0;
      }

      return {
          id: e.id,
          angle,
          mirror,
          score,
          travel: range,
          bounces: hit.bounces
      };
  }

  function findAim(state, enemies) {
      const m = TT.map;

      let best = null;

      const consider = (e, mirror, bonus) => {
          const result = evaluateAim(
              state,
              e,
              mirror
          );

          if (!result) return;

          result.score += bonus;

          if (!best || result.score > best.score) {
              best = result;
          }
      };

      for (let ei = 0; ei < enemies.length; ei++) {
          const e = enemies[ei];

          consider(e, m.direct, 0);

          if (TT.plan && TT.plan.id === e.id) {
              consider(e, TT.plan.mirror, 0.55);
          }

          const one = m.mirrors.length;

          for (let k = 0; k < Math.min(5, one); k++) {
              const idx =
                  (TT.frame * 5 + ei * 3 + k) % one;

              consider(e, m.mirrors[idx], 0);
          }

          const two = m.doubleMirrors.length;

          for (let k = 0; k < Math.min(7, two); k++) {
              const idx =
                  (TT.frame * 7 + ei * 11 + k) % two;

              consider(e, m.doubleMirrors[idx], 0);
          }
      }

      return best;
  }

  function driveTurn(angle, x, y, goal, move, turnSpeed) {
      if (!goal || Math.abs(move) < EPS) return 0;

      const dx = goal.x - x;
      const dy = goal.y - y;

      if (dx * dx + dy * dy < 0.01) return 0;

      let desired = Math.atan2(dy, dx);

      if (move < 0) desired += PI;

      return clamp(
          angleDiff(desired, angle) /
          Math.max(0.07, turnSpeed * 0.22),
          -1,
          1
      );
  }

  function simulateMovement(
      state,
      bins,
      goal,
      aim,
      enemies,
      move,
      turn,
      mode
  ) {
      const me = state.me;
      const p = state.params;

      const radius = p.tankRadius + 0.09;

      const hitRadius =
          p.tankRadius + p.bulletRadius + 0.035;

      const hitR2 = hitRadius * hitRadius;
      const caution = hitRadius + 0.66;
      const caution2 = caution * caution;

      let x = me.x;
      let y = me.y;
      let angle = me.angle;

      let risk = 0;
      let collisions = 0;
      let firstHit = Infinity;
      let nearestBullet = Infinity;
      let aimCost = 0;
      let traveled = 0;

      const path = [x, y];
      const gx = goal ? goal.x : x;
      const gy = goal ? goal.y : y;

      for (let step = 0; step < STEPS; step++) {
          let mv = move;
          let tr = turn;

          if (step >= 3 && mode === 1) {
              if (mv === 0) {
                  const desired = Math.atan2(
                      gy - y,
                      gx - x
                  );

                  mv = Math.abs(
                      angleDiff(desired, angle)
                  ) <= PI / 2 ? 1 : -1;
              }

              if (dist2(x, y, gx, gy) < 0.12) {
                  mv = 0;
              }

              tr = driveTurn(
                  angle,
                  x,
                  y,
                  goal,
                  mv,
                  p.turnSpeed
              );
          }

          if (step >= 3 && mode === 2) {
              mv = 0;

              tr = aim
                  ? clamp(
                      angleDiff(aim.angle, angle) /
                      Math.max(0.05, p.turnSpeed * DT),
                      -1,
                      1
                  )
                  : 0;
          }

          const da = tr * p.turnSpeed * DT;
          const midAngle = angle + da * 0.5;

          const speed =
              mv >= 0
                  ? mv * p.fwdSpeed
                  : mv * p.revSpeed;

          const dx = Math.cos(midAngle) * speed * DT;
          const dy = Math.sin(midAngle) * speed * DT;

          let nx = x + dx;
          let ny = y + dy;

          if (
              !clearPosition(nx, ny, radius) ||
              !clearPosition(
                  x + dx * 0.5,
                  y + dy * 0.5,
                  radius
              )
          ) {
              collisions++;

              if (
                  clearPosition(x + dx, y, radius) &&
                  clearPosition(x + dx * 0.5, y, radius)
              ) {
                  nx = x + dx;
                  ny = y;
              } else if (
                  clearPosition(x, y + dy, radius) &&
                  clearPosition(x, y + dy * 0.5, radius)
              ) {
                  nx = x;
                  ny = y + dy;
              } else {
                  nx = x;
                  ny = y;
              }
          }

          angle += da;

          const d2 = dangerDistance2(
              bins[step],
              x,
              y,
              nx,
              ny
          );

          nearestBullet = Math.min(
              nearestBullet,
              d2
          );

          if (d2 < hitR2) {
              if (firstHit === Infinity) {
                  firstHit = step * DT;
              }

              risk +=
                  100 +
                  (hitR2 - d2) * 120;
          } else if (d2 < caution2) {
              const gap =
                  (caution - Math.sqrt(d2)) /
                  (caution - hitRadius);

              risk +=
                  gap * gap *
                  (8.0 - step * 0.38);
          }

          traveled += Math.sqrt(
              dist2(x, y, nx, ny)
          );

          x = nx;
          y = ny;

          path.push(x, y);

          if (aim && step < 4) {
              aimCost += Math.abs(
                  angleDiff(aim.angle, angle)
              );
          }
      }

      const startD = Math.sqrt(
          dist2(me.x, me.y, gx, gy)
      );

      const endD = Math.sqrt(
          dist2(x, y, gx, gy)
      );

      const progress = startD - endD;

      const px = path[6];
      const py = path[7];

      const nearProgress = startD - Math.sqrt(
          dist2(px, py, gx, gy)
      );

      let score =
          progress * 3.6 +
          nearProgress * 2.0 -
          risk -
          collisions * 1.1;

      if (firstHit !== Infinity) {
          score -=
              2500 +
              (HORIZON - firstHit) * 2200;
      }

      if (Number.isFinite(nearestBullet)) {
          score += Math.min(
              Math.sqrt(nearestBullet),
              2
          ) * 0.4;
      }

      if (aim) {
          const aimWeight =
              state.me.cooldown <= 0.3 ? 0.85 : 0.40;

          score -= aimCost * aimWeight;
      } else {
          const desired = Math.atan2(
              gy - me.y,
              gx - me.x
          );

          const endAngle = me.angle +
              turn * p.turnSpeed * 0.3;

          const headingError = Math.min(
              Math.abs(angleDiff(desired, endAngle)),
              Math.abs(angleDiff(desired + PI, endAngle))
          );

          score -= headingError * 0.75;
      }

      for (const e of enemies) {
          const startEnemy = Math.sqrt(
              dist2(me.x, me.y, e.x, e.y)
          );

          const endEnemy = Math.sqrt(
              dist2(x, y, e.x, e.y)
          );

          if (endEnemy < 2.7) {
              score -= sq(2.7 - endEnemy) * 2.8;
          }

          if (startEnemy < 2.8) {
              score += (endEnemy - startEnemy) * 1.7;
          }

          if (endEnemy < 1.15) {
              score -= 12;
          }
      }

      if (
          !clearPosition(
              x,
              y,
              p.tankRadius + 0.15
          )
      ) {
          score -= 0.6;
      }

      if (Math.abs(move) > 0 && traveled < 0.16) {
          score -= 2.0 + TT.stuck * 3;
      }

      if (
          Math.abs(move) > 0 &&
          Math.sign(move) === Math.sign(TT.lastMove)
      ) {
          score += 0.22;
      }

      if (
          Math.abs(turn) > 0.1 &&
          Math.sign(turn) === Math.sign(TT.lastTurn)
      ) {
          score += 0.12;
      }

      if (move === 0 && Math.abs(turn) < 0.01) {
          score += startD < 0.35 ? 0.5 : -0.18;
      }

      return {
          move,
          turn,
          score,
          path,
          firstHit,
          nearestBullet
      };
  }

  function chooseMovement(
      state,
      bins,
      goal,
      aim,
      enemies
  ) {
      const me = state.me;
      const p = state.params;

      let best = null;

      const tested = new Set();

      const test = (move, turn, mode) => {
          move = clamp(move, -1, 1);
          turn = clamp(turn, -1, 1);

          const key =
              Math.round(move * 10) + ":" +
              Math.round(turn * 20) + ":" +
              mode;

          if (tested.has(key)) return;

          tested.add(key);

          const result = simulateMovement(
              state,
              bins,
              goal,
              aim,
              enemies,
              move,
              turn,
              mode
          );

          if (!best || result.score > best.score) {
              best = result;
          }
      };

      for (const move of [1, -1, 0]) {
          for (const turn of [-1, 0, 1]) {
              test(move, turn, 1);
          }
      }

      test(0, 0, 0);
      test(1, 0, 0);
      test(-1, 0, 0);

      for (const move of [1, -1]) {
          const turn = driveTurn(
              me.angle,
              me.x,
              me.y,
              goal,
              move,
              p.turnSpeed
          );

          test(move, turn, 1);
      }

      if (aim) {
          const turn = clamp(
              angleDiff(aim.angle, me.angle) /
              Math.max(0.001, p.turnSpeed / 60),
              -1,
              1
          );

          test(0, turn, 2);
          test(1, turn, 2);
          test(-1, turn, 2);
          test(0.5, turn, 2);
          test(-0.5, turn, 2);
      }

      if (
          best.firstHit !== Infinity ||
          best.nearestBullet <
          sq(p.tankRadius + p.bulletRadius + 0.3)
      ) {
          test(1, -1, 0);
          test(1, 1, 0);
          test(-1, -1, 0);
          test(-1, 1, 0);

          test(0.5, 0, 1);
          test(-0.5, 0, 1);

          test(0, -1, 1);
          test(0, 1, 1);
      }

      return best;
  }

  function verifiedTrace(state, x, y, angle, distance) {
      if (typeof state.traceRay === "function") {
          const points = state.traceRay(
              x,
              y,
              angle,
              distance,
              12
          );

          if (
              Array.isArray(points) &&
              points.length >= 2
          ) {
              const path = [x, y, 0];

              let px = x;
              let py = y;
              let traveled = 0;

              for (const point of points) {
                  if (
                      !point ||
                      !Number.isFinite(point.x) ||
                      !Number.isFinite(point.y)
                  ) {
                      continue;
                  }

                  const d = Math.sqrt(
                      dist2(px, py, point.x, point.y)
                  );

                  if (d < EPS) continue;

                  if (traveled + d > distance) {
                      const ratio =
                          (distance - traveled) / d;

                      path.push(
                          px + (point.x - px) * ratio,
                          py + (point.y - py) * ratio,
                          distance
                      );

                      break;
                  }

                  traveled += d;

                  path.push(
                      point.x,
                      point.y,
                      traveled
                  );

                  px = point.x;
                  py = point.y;
              }

              if (path.length >= 6) return path;
          }
      }

      return fastTrace(
          x,
          y,
          Math.cos(angle),
          Math.sin(angle),
          distance,
          12
      );
  }

  function safeOwnShot(state, path, movement) {
      const me = state.me;
      const p = state.params;

      const speed = p.bulletSpeed;

      const radius =
          p.tankRadius + p.bulletRadius + 0.10;

      const rr = radius * radius;

      const planned = movement.path;

      for (let i = 3; i < path.length; i += 3) {
          const ax = path[i - 3];
          const ay = path[i - 2];
          const bx = path[i];
          const by = path[i + 1];

          const t0 = path[i - 1] / speed;
          const t1 = path[i + 2] / speed;

          if (t1 - t0 < EPS) continue;

          const bvx = (bx - ax) / (t1 - t0);
          const bvy = (by - ay) / (t1 - t0);

          let startTime = t0;

          if (i === 3) {
              startTime = Math.max(
                  startTime,
                  0.02
              );
          }

          const begin = Math.max(
              0,
              Math.floor(startTime / DT)
          );

          const end = Math.min(
              STEPS - 1,
              Math.floor((t1 - EPS) / DT)
          );

          for (let k = begin; k <= end; k++) {
              const a = Math.max(
                  startTime,
                  k * DT
              );

              const b = Math.min(
                  t1,
                  (k + 1) * DT
              );

              if (b <= a) continue;

              const tvx =
                  (planned[k * 2 + 2] -
                   planned[k * 2]) / DT;

              const tvy =
                  (planned[k * 2 + 3] -
                   planned[k * 2 + 1]) / DT;

              const tx =
                  planned[k * 2] +
                  tvx * (a - k * DT);

              const ty =
                  planned[k * 2 + 1] +
                  tvy * (a - k * DT);

              const rx =
                  ax + bvx * (a - t0) - tx;

              const ry =
                  ay + bvy * (a - t0) - ty;

              const vx = bvx - tvx;
              const vy = bvy - tvy;

              const vv = vx * vx + vy * vy;

              const t = vv > EPS
                  ? clamp(
                      -(rx * vx + ry * vy) / vv,
                      0,
                      b - a
                  )
                  : 0;

              const d2 =
                  sq(rx + vx * t) +
                  sq(ry + vy * t);

              if (d2 < rr) return false;
          }

          if (
              i >= 6 &&
              t0 < 0.48 &&
              segmentDistance2(
                  me.x,
                  me.y,
                  ax,
                  ay,
                  bx,
                  by
              ) < rr
          ) {
              return false;
          }

          if (
              i >= 6 &&
              t0 < 2.0 &&
              t1 > HORIZON
          ) {
              const endX =
                  planned[planned.length - 2];

              const endY =
                  planned[planned.length - 1];

              if (
                  segmentDistance2(
                      endX,
                      endY,
                      ax,
                      ay,
                      bx,
                      by
                  ) < rr &&
                  Math.abs(movement.move) < 0.1
              ) {
                  return false;
              }
          }
      }

      return true;
  }

  function barrelBlocked(walls, x, y, ux, uy, length, pad) {
      for (const w of walls) {
          const x1 = Math.min(w.x1, w.x2) - pad;
          const x2 = Math.max(w.x1, w.x2) + pad;
          const y1 = Math.min(w.y1, w.y2) - pad;
          const y2 = Math.max(w.y1, w.y2) + pad;
          let enter = 0, exit = length;
          if (Math.abs(ux) < EPS) {
              if (x < x1 || x > x2) continue;
          } else {
              const a = (x1 - x) / ux, b = (x2 - x) / ux;
              enter = Math.max(enter, Math.min(a, b));
              exit = Math.min(exit, Math.max(a, b));
          }
          if (Math.abs(uy) < EPS) {
              if (y < y1 || y > y2) continue;
          } else {
              const a = (y1 - y) / uy, b = (y2 - y) / uy;
              enter = Math.max(enter, Math.min(a, b));
              exit = Math.min(exit, Math.max(a, b));
          }
          if (enter <= exit) return true;
      }
      return false;
  }

  function shouldFire(state, enemies, movement) {
      // The arena applies the steering command before spawning the projectile.
      const current = state.me;
      const angle = current.angle + movement.turn * state.params.turnSpeed / 60;
      const speed = movement.move * (movement.move < 0 ? state.params.revSpeed : state.params.fwdSpeed);
      const x = current.x + Math.cos(angle) * speed / 60;
      const y = current.y + Math.sin(angle) * speed / 60;
      const clear = clearPosition(x, y, state.params.tankRadius + 0.09);
      const me = { ...current, x: clear ? x : current.x, y: clear ? y : current.y, angle };
      const p = state.params;

      if (me.cooldown > 0.001) return false;
      if (me.activeBullets >= p.maxBullets) return false;
      if (me.bulletsLeft <= 0) return false;

      if (
          state.time - TT.lastShot <
          Math.max(0.05, p.fireCooldown * 0.85)
      ) {
          return false;
      }

      const ux = Math.cos(me.angle);
      const uy = Math.sin(me.angle);

      const mx = me.x + ux * p.muzzleLen;
      const my = me.y + uy * p.muzzleLen;

      if (barrelBlocked(state.walls, me.x, me.y, ux, uy,
          p.muzzleLen + 0.22, p.bulletRadius + 0.09)) return false;

      const reserve =
          p.maxBullets - me.activeBullets;

      const range = Math.min(
          p.bulletSpeed * p.bulletLife,
          Math.max(
              19,
              p.bulletSpeed * 2.3
          )
      );

      const quickPath = fastTrace(
          mx,
          my,
          ux,
          uy,
          range,
          8
      );

      let bestHit = null;
      let bestEnemy = null;

      const hitRadius =
          p.tankRadius + p.bulletRadius;

      for (const e of enemies) {
          const hit = shotHit(
              quickPath,
              e,
              p,
              hitRadius
          );

          if (
              hit &&
              (!bestHit || hit.score < bestHit.score)
          ) {
              bestHit = hit;
              bestEnemy = e;
          }
      }

      let suppression = false;

      if (!bestHit) {
          if (
              reserve < 4 ||
              state.time - TT.lastShot < 0.45 ||
              movement.firstHit !== Infinity
          ) {
              return false;
          }

          for (const e of enemies) {
              const d2 = dist2(
                  me.x, me.y,
                  e.x, e.y
              );

              if (d2 > 90) continue;

              const hit = shotHit(
                  quickPath,
                  e,
                  p,
                  hitRadius + 0.30
              );

              if (
                  hit &&
                  hit.bounces <= 1 &&
                  hit.travel < 9
              ) {
                  bestHit = hit;
                  bestEnemy = e;
                  suppression = true;
                  break;
              }
          }
      }

      if (!bestHit || !bestEnemy) return false;

      if (
          reserve <= 2 &&
          (
              bestHit.travel > 9 ||
              bestHit.bounces > 1
          )
      ) {
          return false;
      }

      if (
          reserve === 1 &&
          bestHit.travel > 5.5 &&
          state.timeLeft > 8
      ) {
          return false;
      }

      if (
          bestHit.bounces === 2 &&
          bestHit.travel / p.bulletSpeed > 1.8
      ) {
          return false;
      }

      const safetyDistance = Math.min(
          p.bulletSpeed * p.bulletLife,
          Math.max(
              bestHit.travel + 0.8,
              p.bulletSpeed * 2.2
          )
      );

      const path = verifiedTrace(
          state,
          mx,
          my,
          me.angle,
          safetyDistance
      );

      const confirmed = shotHit(
          path,
          bestEnemy,
          p,
          suppression
              ? hitRadius + 0.30
              : hitRadius
      );

      if (!confirmed) return false;

      if (!safeOwnShot(state, path, movement)) {
          return false;
      }

      if (
          movement.firstHit < 0.15 &&
          confirmed.travel / p.bulletSpeed >
          movement.firstHit
      ) {
          return false;
      }

      return true;
  }

  function decide(state) {
      const me = state.me;
      const p = state.params;

      if (!me || !p) {
          return {
              move: 0,
              turn: 0,
              fire: false
          };
      }

      if (
          !TT.map ||
          state.time < TT.lastTime ||
          TT.map.size !== state.worldSize
      ) {
          TT.map = buildMap(state);
          TT.frame = 0;
          TT.history.clear();
          TT.plan = null;
          TT.goal = null;
          TT.goalTime = -1;
          TT.lastShot = -100;
          TT.lastMove = 0;
          TT.lastTurn = 0;
          TT.stuck = 0;
          TT.px = me.x;
          TT.py = me.y;
      }

      const elapsed = clamp(
          state.time - TT.lastTime,
          0,
          0.1
      );

      const displacement = Math.sqrt(
          dist2(
              me.x,
              me.y,
              TT.px,
              TT.py
          )
      );

      if (
          Math.abs(TT.lastMove) > 0.4 &&
          displacement <
          Math.max(
              0.001,
              p.revSpeed * elapsed * 0.12
          )
      ) {
          TT.stuck = Math.min(
              2,
              TT.stuck + elapsed
          );
      } else {
          TT.stuck = Math.max(
              0,
              TT.stuck - elapsed * 2
          );
      }

      TT.px = me.x;
      TT.py = me.y;
      TT.lastTime = state.time;
      TT.frame++;

      const enemies = updateEnemies(state);

      if (enemies.length === 0) {
          return {
              move: 0,
              turn: 0,
              fire: false
          };
      }

      const bins = buildDanger(state);
      const target = chooseTarget(state, enemies);

      if (
          !TT.goal ||
          state.time - TT.goalTime > 0.16 ||
          dist2(
              me.x,
              me.y,
              TT.goal.x,
              TT.goal.y
          ) < 0.12 ||
          TT.stuck > 0.40
      ) {
          TT.goal = chooseGoal(
              state,
              enemies,
              target
          );

          TT.goalTime = state.time;
      }

      const aim = findAim(state, enemies);

      TT.plan = aim;

      const movement = chooseMovement(
          state,
          bins,
          TT.goal,
          aim,
          enemies
      );

      let move = movement.move;
      let turn = movement.turn;

      const fire = shouldFire(
          state,
          enemies,
          movement
      );

      if (fire) {
          TT.lastShot = state.time;
      }

      TT.lastMove = move;
      TT.lastTurn = turn;

      return {
          move: Number.isFinite(move)
              ? clamp(move, -1, 1)
              : 0,

          turn: Number.isFinite(turn)
              ? clamp(turn, -1, 1)
              : 0,

          fire: Boolean(fire)
      };
  }

  return decide;
}

module.exports = { createGptController };
