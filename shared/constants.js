'use strict';

const CELL_W = 2.6;
const DT = 1 / 60;

const PHYS_CONST = {
  tankRadius: 0.42,
  bulletRadius: 0.11,
  wallHalfThick: 0.09,
  muzzleLen: 0.62
};

const PRESETS = {
  rain7: {
    label: '7 发弹雨 (2:00)',
    maxBullets: 7, fireCooldown: 0.24, bulletLife: 11.5, bulletSpeed: 5.4,
    fwdSpeed: 3.1, revSpeed: 2.3, turnDeg: 195, roundLimit: 120
  },
  classic3: {
    label: '3 发标准 (1:15)',
    maxBullets: 3, fireCooldown: 0.50, bulletLife: 6.0, bulletSpeed: 6.0,
    fwdSpeed: 3.0, revSpeed: 2.2, turnDeg: 180, roundLimit: 75
  },
  chaos10: {
    label: '10 发狂暴 (2:30)',
    maxBullets: 10, fireCooldown: 0.18, bulletLife: 13.0, bulletSpeed: 5.8,
    fwdSpeed: 3.3, revSpeed: 2.5, turnDeg: 210, roundLimit: 150
  }
};

const BOSS_DEFAULT = {
  hp: 8,
  maxBullets: 12,
  fireCooldown: 0.14,
  fwdSpeedMul: 1.08,
  revSpeedMul: 1.08,
  turnDegMul: 1.12,
  invulnSec: 0.35
};

const SLOT_COLORS = [
  { color: '#ef4444', light: '#fca5a5', name: '赤红' },
  { color: '#22c55e', light: '#86efac', name: '翠绿' },
  { color: '#3b82f6', light: '#93c5fd', name: '钴蓝' },
  { color: '#a855f7', light: '#d8b4fe', name: '紫罗兰' },
  { color: '#f59e0b', light: '#fcd34d', name: '琥珀' },
  { color: '#06b6d4', light: '#67e8f9', name: '青钢' },
  { color: '#ec4899', light: '#f9a8d4', name: '洋红' },
  { color: '#84cc16', light: '#bef264', name: '橄榄' }
];

const TEAM_META = {
  0: { name: '自由混战', color: '#94a3b8', light: '#e2e8f0' },
  1: { name: '红队',     color: '#dc2626', light: '#fca5a5' },
  2: { name: '蓝队',     color: '#2563eb', light: '#93c5fd' },
  3: { name: '绿队',     color: '#16a34a', light: '#86efac' },
  4: { name: '黄队',     color: '#d97706', light: '#fde68a' }
};

const AI_CATALOG = [
  { id: 'gpt', name: 'GPT' },
  { id: 'claude', name: 'Claude' },
  { id: 'deepseek', name: 'DeepSeek' },
  { id: 'gemini', name: 'Gemini' },
  { id: 'qwen', name: 'Qwen' }
];

function rot90Seg([x1, y1, x2, y2], n) { return [n - y1, x1, n - y2, x2]; }
function rot180Seg([x1, y1, x2, y2], n) { return [n - x1, n - y1, n - x2, n - y2]; }
function normSeg([x1, y1, x2, y2]) {
  if (x1 === x2) return y1 < y2 ? [x1, y1, x2, y2] : [x1, y2, x2, y1];
  return x1 < x2 ? [x1, y1, x2, y2] : [x2, y1, x1, y2];
}
function dedupSegs(segs) {
  const seen = new Set(), out = [];
  for (const s of segs) {
    const ns = normSeg(s), k = ns.join(',');
    if (!seen.has(k)) { seen.add(k); out.push(ns); }
  }
  return out;
}

const baseA = [[2,0,2,2],[1,2,3,2],[3,1,3,2],[0,3,2,3],[4,0,4,3],[2,3,2,4],[3,3,4,3]];
const wallsA = [];
for (const seg of baseA) { let c = seg; for (let r = 0; r < 4; r++) { wallsA.push(c); c = rot90Seg(c, 8); } }

const baseB = [[2,0,2,2],[1,2,2,2],[0,3,1,3],[3,1,3,3],[3,2,5,2],[5,0,5,1],[6,1,7,1],[6,1,6,3],[5,3,7,3],[4,2,4,4],[2,4,4,4],[1,4,1,6],[2,5,3,5]];
const wallsB = [];
for (const seg of baseB) { wallsB.push(seg); wallsB.push(rot180Seg(seg, 8)); }

const wallsC = [
  [1,1,1,4],[2,1,2,3],[2,3,3,3],[3,1,3,3],[0,4,4,4],[4,1,4,5],
  [5,1,6,1],[5,2,5,4],[6,2,8,2],[6,2,6,5],[5,5,7,5],
  [1,5,1,7],[2,5,2,8],[3,6,3,8],[3,6,4,6],
  [4,6,5,6],[5,6,5,7],[6,6,7,6],[7,4,7,7],[6,7,6,8]
];

const baseD = [
  [2,0,2,2],[1,2,3,2],[0,4,2,4],[3,1,5,1],[4,1,4,3],
  [2,3,2,5],[3,3,4,3],[4,4,5,4],[3,5,4,5],[1,5,1,6]
];
const wallsD = [];
for (const seg of baseD) { let c = seg; for (let r = 0; r < 4; r++) { wallsD.push(c); c = rot90Seg(c, 10); } }

const baseE = [
  [2,0,2,2],[1,2,3,2],[4,1,4,3],[3,3,5,3],[0,4,2,4],
  [2,4,2,6],[5,0,5,2],[5,2,6,2],[4,4,4,6],[4,5,6,5],
  [1,6,3,6],[6,3,6,4],[3,1,4,1]
];
const wallsE = [];
for (const seg of baseE) { let c = seg; for (let r = 0; r < 4; r++) { wallsE.push(c); c = rot90Seg(c, 12); } }

const MAPS = {
  D: { name: '十字要塞 (10×10 · 推荐8人)', short: 'CROSS BASTION 10×10', cells: 10, walls: dedupSegs(wallsD), nodes: [{cx:5,cy:5},{cx:2.5,cy:2.5},{cx:7.5,cy:2.5},{cx:7.5,cy:7.5},{cx:2.5,cy:7.5}] },
  E: { name: '工业废墟 (12×12 · 8人大会战)', short: 'INDUSTRIAL RUINS 12×12', cells: 12, walls: dedupSegs(wallsE), nodes: [{cx:6,cy:6},{cx:2.5,cy:2.5},{cx:9.5,cy:2.5},{cx:9.5,cy:9.5},{cx:2.5,cy:9.5},{cx:6,cy:2.5},{cx:6,cy:9.5}] },
  B: { name: '双堡迷阵 (8×8 · 经典)', short: 'TWIN BASTION 8×8', cells: 8, walls: dedupSegs(wallsB), nodes: [{cx:4.5,cy:1.5},{cx:6.5,cy:4.5},{cx:3.5,cy:6.5},{cx:1.5,cy:3.5}] },
  A: { name: '风车迷宫 (8×8 · 四向对称)', short: 'PINWHEEL MAZE 8×8', cells: 8, walls: dedupSegs(wallsA), nodes: [{cx:3.5,cy:0.5},{cx:7.5,cy:3.5},{cx:4.5,cy:7.5},{cx:0.5,cy:4.5},{cx:3.5,cy:3.5},{cx:4.5,cy:4.5}] },
  C: { name: '错层迷宫 (8×8 · 非对称)', short: 'EXHIBITION MAZE 8×8', cells: 8, walls: dedupSegs(wallsC), nodes: [{cx:4.5,cy:0.5},{cx:4.5,cy:4.5},{cx:1.5,cy:4.5},{cx:6.5,cy:5.5}] }
};

module.exports = {
  CELL_W, DT, PHYS_CONST, PRESETS, BOSS_DEFAULT,
  SLOT_COLORS, TEAM_META, AI_CATALOG, MAPS
};
