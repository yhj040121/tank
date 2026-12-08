'use strict';

const {
  CELL_W, DT, PHYS_CONST, PRESETS, BOSS_DEFAULT, SLOT_COLORS, TEAM_META, MAPS, AI_CATALOG
} = require('../shared/constants');
const {
  buildWallRects, buildCellGraph, resolveCircleRects,
  pointHitsWall, stepBullet, traceRay, normalizeAngle, bfsNextCell, drawLayout
} = require('../shared/physics');
const { createAiController } = require('./ai');

const MAX_SLOTS = 8;
const MAX_SPECTATORS = 3;
const SNAPSHOT_STRIDE = 3; // 60Hz / 3 = 20Hz 快照

class GameRoom {
  constructor(code, io, onEmpty, library, random = Math.random) {
    this.library = library || {
      list: () => AI_CATALOG,
      get: id => AI_CATALOG.find(ai => ai.id === id),
      controller: revision => createAiController(revision.id)
    };
    this.random = random;
    const choices = this.library.list();
    this.code = code;
    this.io = io;
    this.onEmpty = onEmpty;
    this.phase = 'LOBBY';
    this.hostPlayerId = null;
    this.round = 0;
    this.settings = { mapKey: 'D', presetKey: 'rain7', mode: 'ffa', friendlyFire: false, bossHp: BOSS_DEFAULT.hp };
    this.slots = Array.from({ length: MAX_SLOTS }, (_, i) => ({
      index: i, type: 'OPEN', team: 0,
      aiId: choices[i % choices.length]?.id || null, isBoss: false, playerId: null, nickname: ''
    }));
    this.players = new Map();
    this.sim = null;
    this.tickTimer = null;
    this.tickCount = 0;
    this.pendingEvents = [];
    this.cleanupTimer = null;
  }

  getHumanCount() {
    let n = 0;
    for (const p of this.players.values()) if (p.connected) n++;
    return n;
  }

  getSpectators() {
    const connected = Array.from(this.players.values()).filter(p => p.connected && p.slot === -1);
    for (const p of connected) {
      if (!Number.isInteger(p.spectatorSlot) || p.spectatorSlot < 0 || p.spectatorSlot >= MAX_SPECTATORS ||
          this.isSpectatorSlotOccupied(p.spectatorSlot, p.playerId)) {
        const free = this.firstFreeSpectatorSlot(p.playerId);
        if (free >= 0) p.spectatorSlot = free;
      }
    }
    return connected
      .sort((a, b) => (a.spectatorSlot ?? 0) - (b.spectatorSlot ?? 0))
      .map(p => ({ playerId: p.playerId, nickname: p.nickname, spectatorSlot: p.spectatorSlot ?? 0 }));
  }

  isSpectatorSlotOccupied(specIdx, excludePlayerId = null) {
    for (const p of this.players.values()) {
      if (p.connected && p.slot === -1 && p.spectatorSlot === specIdx && p.playerId !== excludePlayerId) {
        return true;
      }
    }
    return false;
  }

  firstFreeSpectatorSlot(excludePlayerId = null) {
    for (let i = 0; i < MAX_SPECTATORS; i++) {
      if (!this.isSpectatorSlotOccupied(i, excludePlayerId)) return i;
    }
    return -1;
  }

  getSpectatorCount() {
    let n = 0;
    for (const p of this.players.values()) if (p.connected && p.slot === -1) n++;
    return n;
  }

  hasSpectatorCapacity() {
    return this.getSpectatorCount() < MAX_SPECTATORS;
  }

  emitPlayerError(playerId, message) {
    const p = this.players.get(playerId);
    if (p && p.socketId && this.io) {
      this.io.to(p.socketId).emit('room:error', message);
    }
  }

  addPlayer(socket, playerId, nickname) {
    const cleanName = String(nickname || '指挥官').trim().slice(0, 14) || '指挥官';
    if (this.players.has(playerId)) {
      const p = this.players.get(playerId);
      if (p.slot === -1 && !p.connected && !this.hasSpectatorCapacity()) {
        return { ok: false, error: `观战席已满（${MAX_SPECTATORS}/${MAX_SPECTATORS}）` };
      }
      if (this.cleanupTimer) { clearTimeout(this.cleanupTimer); this.cleanupTimer = null; }
      p.socketId = socket.id; p.connected = true; p.nickname = cleanName;
      if (!this.hostPlayerId) this.hostPlayerId = playerId;
      if (p.slot >= 0 && this.slots[p.slot].playerId === playerId) {
        this.slots[p.slot].nickname = cleanName;
        p.spectatorSlot = null;
      } else if (p.slot === -1) {
        if (!Number.isInteger(p.spectatorSlot) || p.spectatorSlot < 0 || p.spectatorSlot >= MAX_SPECTATORS ||
            this.isSpectatorSlotOccupied(p.spectatorSlot, playerId)) {
          p.spectatorSlot = this.firstFreeSpectatorSlot(playerId);
        }
      }
      socket.join(this.code);
      this.emitRoomState();
      this.syncRound(socket);
      return { ok: true, player: p };
    }

    const seat = this.phase === 'LOBBY' ? this.slots.find(s => s.type === 'OPEN') : null;
    if (!seat && !this.hasSpectatorCapacity()) {
      const error = this.phase === 'LOBBY'
        ? `房间已满，参战席无空位且观战席已满（${MAX_SPECTATORS}/${MAX_SPECTATORS}）`
        : `对局进行中，观战席已满（${MAX_SPECTATORS}/${MAX_SPECTATORS}）`;
      return { ok: false, error };
    }

    if (this.cleanupTimer) { clearTimeout(this.cleanupTimer); this.cleanupTimer = null; }
    const player = { playerId, socketId: socket.id, nickname: cleanName, slot: -1, spectatorSlot: null, connected: true, wins: 0, kills: 0, input: { move: 0, turn: 0, fire: false } };
    this.players.set(playerId, player);
    if (!this.hostPlayerId) this.hostPlayerId = playerId;

    if (seat) {
      seat.type = 'HUMAN'; seat.playerId = playerId; seat.nickname = cleanName;
      if (this.settings.mode === 'boss') seat.team = 2;
      else if (this.settings.mode === 'team' && seat.team === 0) seat.team = (seat.index % 2) + 1;
      player.slot = seat.index;
      player.spectatorSlot = null;
    } else {
      player.spectatorSlot = this.firstFreeSpectatorSlot(playerId);
    }
    socket.join(this.code);
    this.emitRoomState();
    this.syncRound(socket);
    return { ok: true, player };
  }

  removePlayer(playerId, permanent = false) {
    const p = this.players.get(playerId);
    if (!p) return;
    p.connected = false;
    p.input = { move: 0, turn: 0, fire: false };
    if (this.phase === 'LOBBY' || permanent) {
      if (p.slot >= 0 && this.slots[p.slot].playerId === playerId) {
        this.slots[p.slot].type = 'OPEN'; this.slots[p.slot].playerId = null; this.slots[p.slot].nickname = '';
      }
      this.players.delete(playerId);
    }
    if (this.hostPlayerId === playerId) {
      const next = Array.from(this.players.values()).find(x => x.connected);
      this.hostPlayerId = next ? next.playerId : null;
    }
    this.emitRoomState();
    if (this.getHumanCount() === 0) {
      this.cleanupTimer = setTimeout(() => {
        if (this.getHumanCount() === 0) { this.stopLoop(); this.disposeControllers(); this.onEmpty(this.code); }
      }, 20000);
    }
  }

  applyModePreset(playerId, mode) {
    if (playerId !== this.hostPlayerId || this.phase !== 'LOBBY') return;
    if (mode === 'boss' && this.slots.every(slot => slot.type === 'HUMAN')) {
      this.io.to(this.players.get(playerId).socketId).emit('room:error', 'Boss 需要一个席位，请先让一名玩家切到观战席。');
      this.emitRoomState();
      return;
    }
    this.settings.mode = mode;
    if (mode === 'ffa') {
      this.slots.forEach(s => { s.team = 0; s.isBoss = false; });
    } else if (mode === 'team') {
      this.slots.forEach((s, i) => { s.isBoss = false; s.team = (i % 2 === 0) ? 1 : 2; });
    } else if (mode === 'boss') {
      const s0 = this.slots[0];
      if (s0.type === 'HUMAN' && s0.playerId) {
        const empty = this.slots.find((s, i) => i > 0 && s.type === 'OPEN')
          || this.slots.find((s, i) => i > 0 && s.type === 'AI')
          || this.slots.find((s, i) => i > 0 && s.type === 'CLOSED');
        if (empty) {
          const pl = this.players.get(s0.playerId);
          empty.type = 'HUMAN'; empty.playerId = s0.playerId; empty.nickname = s0.nickname;
          if (pl) pl.slot = empty.index;
        }
      }
      s0.type = 'AI'; s0.playerId = null; s0.nickname = ''; s0.aiId = this.library.get('gpt') ? 'gpt' : (this.library.list()[0]?.id || null); s0.team = 1; s0.isBoss = true;
      for (let i = 1; i < MAX_SLOTS; i++) {
        const s = this.slots[i]; s.isBoss = false; s.team = 2;
        if (s.type === 'AI') s.type = 'OPEN';
      }
      this.settings.friendlyFire = false;
    }
    this.emitRoomState();
  }

  updateSettings(playerId, patch) {
    if (playerId !== this.hostPlayerId || this.phase !== 'LOBBY') return;
    if (patch.mapKey && MAPS[patch.mapKey]) this.settings.mapKey = patch.mapKey;
    if (patch.presetKey && PRESETS[patch.presetKey]) this.settings.presetKey = patch.presetKey;
    if (typeof patch.friendlyFire === 'boolean') this.settings.friendlyFire = patch.friendlyFire;
    if (patch.bossHp !== undefined) this.settings.bossHp = Math.max(2, Math.min(30, parseInt(patch.bossHp, 10) || BOSS_DEFAULT.hp));
    if (patch.mode && ['ffa', 'team', 'boss'].includes(patch.mode) && patch.mode !== this.settings.mode) {
      this.applyModePreset(playerId, patch.mode);
      return;
    }
    this.emitRoomState();
  }

  updateSlot(playerId, slotIndex, patch) {
    if (playerId !== this.hostPlayerId || this.phase !== 'LOBBY') return { ok: false, error: '无权调整席位' };
    const s = this.slots[slotIndex];
    if (!s) return { ok: false, error: '席位不存在' };
    if (patch.kick && s.type === 'HUMAN' && s.playerId && s.playerId !== this.hostPlayerId) {
      const target = this.players.get(s.playerId);
      if (target) {
        this.io.to(target.socketId).emit('room:kicked', { reason: '你已被房主移出房间' });
        this.removePlayer(target.playerId, true);
      }
      return { ok: true };
    }
    if (patch.type && ['OPEN', 'CLOSED', 'AI'].includes(patch.type)) {
      if (s.type === 'HUMAN' && s.playerId) {
        if (s.playerId === this.hostPlayerId) return { ok: false, error: '不能直接覆盖房主席位' };
        const p = this.players.get(s.playerId);
        if (p && p.connected && !this.hasSpectatorCapacity()) {
          const error = `观战席已满（${MAX_SPECTATORS}/${MAX_SPECTATORS}），无法将该玩家移至观战席`;
          this.emitPlayerError(playerId, error);
          return { ok: false, error };
        }
        if (p) {
          p.slot = -1;
          p.spectatorSlot = p.connected ? this.firstFreeSpectatorSlot(p.playerId) : null;
        }
        s.playerId = null; s.nickname = '';
      }
      if (patch.type === 'AI' && s.type !== 'AI' && !this.library.get(s.aiId)) {
        s.aiId = this.library.list()[0]?.id || null;
      }
      s.type = patch.type;
    }
    if (patch.aiId && this.library.get(patch.aiId)) s.aiId = patch.aiId;
    if (patch.team !== undefined) s.team = Math.max(0, Math.min(4, parseInt(patch.team, 10) || 0));
    if (typeof patch.isBoss === 'boolean') s.isBoss = patch.isBoss;
    this.emitRoomState();
    return { ok: true };
  }

  claimSeat(playerId, targetSlot, spectatorSlot = undefined) {
    if (this.phase !== 'LOBBY') return { ok: false, error: '仅可在大厅切换席位' };
    const p = this.players.get(playerId);
    if (!p) return { ok: false, error: '玩家不在房间内' };
    if (targetSlot === -1) {
      const hasExplicitSpec = spectatorSlot !== undefined && spectatorSlot !== null;
      if (hasExplicitSpec) {
        const specIdx = Number(spectatorSlot);
        if (!Number.isInteger(specIdx) || specIdx < 0 || specIdx >= MAX_SPECTATORS) {
          return { ok: false, error: '该观战席位不存在' };
        }
        if (p.slot === -1 && p.spectatorSlot === specIdx) return { ok: true };
        if (this.isSpectatorSlotOccupied(specIdx, playerId)) {
          const error = '该观战席位已被占用';
          this.emitPlayerError(playerId, error);
          return { ok: false, error };
        }
        if (p.slot >= 0 && this.slots[p.slot]?.playerId === playerId) {
          this.slots[p.slot].type = 'OPEN'; this.slots[p.slot].playerId = null; this.slots[p.slot].nickname = ''; this.slots[p.slot].isBoss = false;
        }
        p.slot = -1;
        p.spectatorSlot = specIdx;
        this.emitRoomState();
        return { ok: true };
      }
      if (p.slot === -1) return { ok: true };
      if (!this.hasSpectatorCapacity()) {
        const error = `观战席已满（${MAX_SPECTATORS}/${MAX_SPECTATORS}）`;
        this.emitPlayerError(playerId, error);
        return { ok: false, error };
      }
      if (p.slot >= 0 && this.slots[p.slot].playerId === playerId) {
        this.slots[p.slot].type = 'OPEN'; this.slots[p.slot].playerId = null; this.slots[p.slot].nickname = ''; this.slots[p.slot].isBoss = false;
        p.slot = -1;
        p.spectatorSlot = this.firstFreeSpectatorSlot(playerId);
        this.emitRoomState();
      }
      return { ok: true };
    }
    const s = this.slots[targetSlot];
    if (!s || s.type !== 'OPEN') return { ok: false, error: '该参战席位不可用' };
    if (p.slot >= 0 && this.slots[p.slot].playerId === playerId) {
      this.slots[p.slot].type = 'OPEN'; this.slots[p.slot].playerId = null; this.slots[p.slot].nickname = ''; this.slots[p.slot].isBoss = false;
    }
    s.type = 'HUMAN'; s.playerId = playerId; s.nickname = p.nickname;
    if (this.settings.mode === 'boss') s.team = 2;
    else if (this.settings.mode === 'team' && s.team === 0) s.team = (s.index % 2) + 1;
    p.slot = targetSlot;
    p.spectatorSlot = null;
    this.emitRoomState();
    return { ok: true };
  }

  swapSlots(playerId, from, to) {
    if (playerId !== this.hostPlayerId || this.phase !== 'LOBBY') return { ok: false, error: '无权调整席位' };
    const a = this.slots[from], b = this.slots[to];
    if (!a || !b || a === b) return { ok: false, error: '无效席位' };
    const keys = ['type', 'team', 'aiId', 'isBoss', 'playerId', 'nickname'];
    for (const k of keys) [a[k], b[k]] = [b[k], a[k]];
    for (const s of [a, b]) {
      if (s.playerId && this.players.has(s.playerId)) {
        const pl = this.players.get(s.playerId);
        pl.slot = s.index;
        pl.spectatorSlot = null;
      }
    }
    this.emitRoomState();
    return { ok: true };
  }

  swapSeats(playerId, from, to) {
    if (playerId !== this.hostPlayerId || this.phase !== 'LOBBY') return { ok: false, error: '无权调整席位' };
    if (!from || !to) return { ok: false, error: '参数无效' };
    const validEndpoint = ep => (ep.area === 'slot' && Number.isInteger(ep.index) && ep.index >= 0 && ep.index < MAX_SLOTS) ||
      (ep.area === 'spectator' && Number.isInteger(ep.index) && ep.index >= 0 && ep.index < MAX_SPECTATORS);
    if (!validEndpoint(from) || !validEndpoint(to)) return { ok: false, error: '席位超出范围' };
    if (from.area === to.area && from.index === to.index) return { ok: true };

    if (from.area === 'slot' && to.area === 'slot') {
      return this.swapSlots(playerId, from.index, to.index);
    }

    if (from.area === 'spectator' && to.area === 'spectator') {
      this.getSpectators();
      const findSpec = idx => Array.from(this.players.values()).find(p => p.connected && p.slot === -1 && p.spectatorSlot === idx) || null;
      const pA = findSpec(from.index);
      const pB = findSpec(to.index);
      if (!pA && !pB) return { ok: true };
      if (pA) pA.spectatorSlot = to.index;
      if (pB) pB.spectatorSlot = from.index;
      this.emitRoomState();
      return { ok: true };
    }

    // Cross-area: combat slot <-> spectator slot
    this.getSpectators();
    const slotEp = from.area === 'slot' ? from : to;
    const specEp = from.area === 'spectator' ? from : to;
    const slot = this.slots[slotEp.index];
    const specPlayer = Array.from(this.players.values()).find(
      p => p.connected && p.slot === -1 && p.spectatorSlot === specEp.index
    ) || null;

    if (!slot || slot.type === 'CLOSED') return { ok: false, error: '未开放席位不可交换' };

    if (slot.type === 'HUMAN') {
      const seatPlayer = slot.playerId ? this.players.get(slot.playerId) : null;
      if (specPlayer) {
        slot.playerId = specPlayer.playerId;
        slot.nickname = specPlayer.nickname;
        specPlayer.slot = slot.index;
        specPlayer.spectatorSlot = null;
        if (seatPlayer) {
          seatPlayer.slot = -1;
          seatPlayer.spectatorSlot = specEp.index;
        }
      } else {
        slot.type = 'OPEN';
        slot.playerId = null;
        slot.nickname = '';
        slot.isBoss = false;
        if (seatPlayer) {
          seatPlayer.slot = -1;
          seatPlayer.spectatorSlot = specEp.index;
        }
      }
      this.emitRoomState();
      return { ok: true };
    }

    if (slot.type === 'OPEN') {
      if (!specPlayer) return { ok: false, error: '空位无需交换' };
      slot.type = 'HUMAN';
      slot.playerId = specPlayer.playerId;
      slot.nickname = specPlayer.nickname;
      if (this.settings.mode === 'boss') slot.team = 2;
      else if (this.settings.mode === 'team' && slot.team === 0) slot.team = (slot.index % 2) + 1;
      specPlayer.slot = slot.index;
      specPlayer.spectatorSlot = null;
      this.emitRoomState();
      return { ok: true };
    }

    if (slot.type === 'AI') {
      if (!specPlayer) return { ok: false, error: 'AI 不能移入观战席' };
      if (this.settings.mode === 'boss' && slot.index === 0 && slot.isBoss) {
        const error = 'BOSS 席位不可替换为玩家';
        this.emitPlayerError(playerId, error);
        return { ok: false, error };
      }
      slot.type = 'HUMAN';
      slot.playerId = specPlayer.playerId;
      slot.nickname = specPlayer.nickname;
      slot.isBoss = false;
      if (this.settings.mode === 'boss') slot.team = 2;
      else if (this.settings.mode === 'team' && slot.team === 0) slot.team = (slot.index % 2) + 1;
      specPlayer.slot = slot.index;
      specPlayer.spectatorSlot = null;
      this.emitRoomState();
      return { ok: true };
    }

    return { ok: false, error: '不支持的席位交换' };
  }

  setInput(playerId, input) {
    const p = this.players.get(playerId);
    if (!p) return;
    p.input = {
      move: Math.max(-1, Math.min(1, Number(input.move) || 0)),
      turn: Math.max(-1, Math.min(1, Number(input.turn) || 0)),
      fire: Boolean(input.fire)
    };
  }

  startGame(playerId) {
    if (playerId !== this.hostPlayerId || this.phase === 'PLAYING') return { ok: false, error: '无权开局' };
    const activeSlots = this.slots.filter(s => s.type === 'HUMAN' || s.type === 'AI');
    if (activeSlots.some(s => s.type === 'AI' && !this.library.get(s.aiId))) {
      return {ok:false,error:'有 AI 已下架，请返回大厅重新选择'};
    }
    if (activeSlots.length < 2) return { ok: false, error: '至少需要 2 名参战单位（真人或 AI）' };
    if (this.settings.mode !== 'ffa') {
      const teams = new Set(activeSlots.map(s => s.team || 1));
      if (teams.size < 2) return { ok: false, error: '阵营战至少需要 2 个不同阵营' };
    }

    const cfg = PRESETS[this.settings.presetKey] || PRESETS.rain7;
    const { rects, segs, cells, worldSize } = buildWallRects(this.settings.mapKey);
    const blocked = buildCellGraph(this.settings.mapKey);
    const spawns = drawLayout(this.settings.mapKey, activeSlots.length, this.random);

    const tanks = activeSlots.map((slot, idx) => {
      const sp = spawns[idx];
      const isTeam = this.settings.mode !== 'ffa';
      const teamId = isTeam ? (slot.team || 1) : 0;
      const palette = isTeam ? TEAM_META[teamId] : SLOT_COLORS[slot.index % SLOT_COLORS.length];
      const aiMeta = this.library.get(slot.aiId);
      const maxHp = slot.isBoss ? this.settings.bossHp : 1;
      return {
        slot: slot.index,
        idx,
        type: slot.type,
        playerId: slot.playerId,
        name: slot.type === 'HUMAN' ? slot.nickname : (aiMeta ? aiMeta.name : 'AI'),
        team: teamId,
        isBoss: slot.isBoss,
        color: palette.color,
        light: palette.light,
        x: sp.cx * CELL_W,
        y: sp.cy * CELL_W,
        angle: sp.angle,
        hp: maxHp,
        maxHp,
        invuln: 0,
        alive: true,
        cooldown: 0.4,
        kills: 0,
        deathTime: null,
        aiVersion: slot.type === 'AI' ? aiMeta.version : undefined,
        aiFn: slot.type === 'AI' ? this.library.controller(aiMeta, this.settings.mapKey) : null
      };
    });

    for (const player of this.players.values()) player.input = { move: 0, turn: 0, fire: false };
    this.round++;
    this.phase = 'PLAYING';
    this.tickCount = 0;
    this.pendingEvents = [];
    this.sim = {
      mapKey: this.settings.mapKey, cfg: { ...cfg }, rects, segs, blocked, cells, worldSize,
      tanks, bullets: [], readyTicks: 180, time: 0, finished: false
    };

    this.emitRoomState();
    this.io.to(this.code).emit('game:start', this.buildGameStartPayload());
    this.startLoop();
    return { ok: true };
  }

  returnToLobby(playerId) {
    if (playerId !== this.hostPlayerId) return;
    this.stopLoop();
    this.phase = 'LOBBY';
    this.disposeControllers();
    this.sim = null;
    this.emitRoomState();
  }

  syncRound(socket) {
    if (!this.sim) return;
    socket.emit('game:start', this.buildGameStartPayload());
    if (this.sim.result) socket.emit('game:over', this.sim.result);
  }

  buildGameStartPayload() {
    const s = this.sim;
    return {
      round: this.round,
      mapKey: s.mapKey,
      cells: s.cells,
      worldSize: s.worldSize,
      walls: MAPS[s.mapKey].walls,
      mode: this.settings.mode,
      roundLimit: s.cfg.roundLimit,
      ready: Math.ceil(s.readyTicks / 60),
      tanks: s.tanks.map(t => ({
        slot: t.slot, name: t.name, type: t.type, aiVersion: t.aiVersion, playerId: t.playerId,
        x: t.x, y: t.y, angle: t.angle, alive: t.alive, hp: t.hp,
        team: t.team, isBoss: t.isBoss, color: t.color, light: t.light, maxHp: t.maxHp,
        maxBullets: t.isBoss ? Math.max(s.cfg.maxBullets, BOSS_DEFAULT.maxBullets) : s.cfg.maxBullets,
        fireCooldown: t.isBoss ? Math.min(s.cfg.fireCooldown, BOSS_DEFAULT.fireCooldown) : s.cfg.fireCooldown
      }))
    };
  }

  startLoop() {
    this.stopLoop();
    this.tickTimer = setInterval(() => this.tick(), 1000 / 60);
  }

  disposeControllers() {
    for (const tank of this.sim?.tanks || []) tank.aiFn?.dispose?.();
  }

  stopLoop() {
    if (this.tickTimer) { clearInterval(this.tickTimer); this.tickTimer = null; }
  }

  tick() {
    const sim = this.sim;
    if (!sim || sim.finished) return;
    if (sim.readyTicks > 0) {
      sim.readyTicks--;
      if (sim.readyTicks % 60 === 0) this.io.to(this.code).emit('game:ready', sim.readyTicks / 60);
      return;
    }
    const cfg = sim.cfg;
    const turnRad = cfg.turnDeg * Math.PI / 180;
    sim.time += DT;
    this.tickCount++;

    // The five-player controllers plan each command for one physics tick.
    const cmds = sim.tanks.map(t => {
      if (!t.alive) return null;
      if (t.type === 'HUMAN') {
        const p = this.players.get(t.playerId);
        return (p && p.connected) ? p.input : { move: 0, turn: 0, fire: false };
      }
      if (t.aiError) return {move:0,turn:0,fire:false};
      const activeBullets = sim.bullets.filter(b => b.owner === t.slot).length;
      const maxB = t.isBoss ? Math.max(cfg.maxBullets, BOSS_DEFAULT.maxBullets) : cfg.maxBullets;
      const fCd = t.isBoss ? Math.min(cfg.fireCooldown, BOSS_DEFAULT.fireCooldown) : cfg.fireCooldown;
      const state = {
        time: sim.time, timeLeft: Math.max(0, cfg.roundLimit - sim.time),
        worldSize: sim.worldSize, cellSize: CELL_W, cells: sim.cells, rects: sim.rects, nodes: MAPS[sim.mapKey].nodes,
        params: {
          fwdSpeed: cfg.fwdSpeed * (t.isBoss ? BOSS_DEFAULT.fwdSpeedMul : 1),
          revSpeed: cfg.revSpeed * (t.isBoss ? BOSS_DEFAULT.revSpeedMul : 1),
          turnSpeed: turnRad * (t.isBoss ? BOSS_DEFAULT.turnDegMul : 1),
          bulletSpeed: cfg.bulletSpeed, fireCooldown: fCd, maxBullets: maxB,
          bulletLife: cfg.bulletLife, tankRadius: PHYS_CONST.tankRadius,
          bulletRadius: PHYS_CONST.bulletRadius, muzzleLen: PHYS_CONST.muzzleLen
        },
        me: { id: t.slot, slot: t.slot, x: t.x, y: t.y, angle: t.angle, cooldown: t.cooldown, activeBullets, bulletsLeft: maxB - activeBullets },
        enemies: sim.tanks.filter(o => o.alive && o.slot !== t.slot && (this.settings.mode === 'ffa' || o.team !== t.team))
          .map(o => ({ id: o.slot, x: o.x, y: o.y, angle: o.angle })),
        bullets: sim.bullets.filter(b =>
          this.settings.mode === 'ffa' || this.settings.friendlyFire || b.team !== t.team || b.owner === t.slot
        ).map(b => ({
          x: b.x, y: b.y, vx: b.vx, vy: b.vy, life: b.life, bounces: b.bounces,
          isMine: b.owner === t.slot, armedSelf: b.armedSelf
        })),
        walls: sim.segs,
        nextWaypoint: (sx, sy, tx, ty) => bfsNextCell(sim.blocked, sim.cells, sx, sy, tx, ty),
        traceRay: (sx, sy, ang, maxD = 15, maxB = 2) => traceRay(sim.rects, sx, sy, ang, Math.min(25, maxD), Math.min(4, maxB))
      };
      try {
        return t.aiFn(state);
      } catch (error) {
        if (!t.aiError) {
          t.aiError = true;
          console.error('AI decision failed', this.code, t.slot, t.name, error);
        }
        return { move: 0, turn: 0, fire: false };
      }
    });

    // 2. 坦克移动、碰撞与开火
    for (let i = 0; i < sim.tanks.length; i++) {
      const t = sim.tanks[i], c = cmds[i];
      if (!t.alive || !c) continue;
      t.cooldown = Math.max(0, t.cooldown - DT);
      if (t.invuln > 0) t.invuln = Math.max(0, t.invuln - DT);
      const tMul = t.isBoss ? BOSS_DEFAULT.turnDegMul : 1;
      const fMul = t.isBoss ? BOSS_DEFAULT.fwdSpeedMul : 1;
      const rMul = t.isBoss ? BOSS_DEFAULT.revSpeedMul : 1;
      t.angle = normalizeAngle(t.angle + c.turn * turnRad * tMul * DT);
      if (c.move !== 0) {
        const spd = c.move > 0 ? cfg.fwdSpeed * fMul * c.move : cfg.revSpeed * rMul * c.move;
        t.x += Math.cos(t.angle) * spd * DT;
        t.y += Math.sin(t.angle) * spd * DT;
        resolveCircleRects(sim.rects, t, PHYS_CONST.tankRadius, sim.worldSize);
      }
      for (let j = i + 1; j < sim.tanks.length; j++) {
        const o = sim.tanks[j];
        if (!o.alive) continue;
        const dx = o.x - t.x, dy = o.y - t.y, d = Math.hypot(dx, dy), minD = PHYS_CONST.tankRadius * 2.1;
        if (d > 1e-5 && d < minD) {
          const push = (minD - d) * 0.5;
          t.x -= (dx / d) * push; t.y -= (dy / d) * push;
          o.x += (dx / d) * push; o.y += (dy / d) * push;
          resolveCircleRects(sim.rects, t, PHYS_CONST.tankRadius, sim.worldSize);
          resolveCircleRects(sim.rects, o, PHYS_CONST.tankRadius, sim.worldSize);
        }
      }
      const maxB = t.isBoss ? Math.max(cfg.maxBullets, BOSS_DEFAULT.maxBullets) : cfg.maxBullets;
      const fCd = t.isBoss ? Math.min(cfg.fireCooldown, BOSS_DEFAULT.fireCooldown) : cfg.fireCooldown;
      if (c.fire && t.cooldown <= 0 && sim.bullets.filter(b => b.owner === t.slot).length < maxB) {
        const mx = t.x + Math.cos(t.angle) * PHYS_CONST.muzzleLen;
        const my = t.y + Math.sin(t.angle) * PHYS_CONST.muzzleLen;
        if (!pointHitsWall(sim.rects, mx, my, 0.08)) {
          sim.bullets.push({
            owner: t.slot, team: t.team, x: mx, y: my,
            vx: Math.cos(t.angle) * cfg.bulletSpeed, vy: Math.sin(t.angle) * cfg.bulletSpeed,
            life: cfg.bulletLife, bounces: 0, armedSelf: false
          });
          t.cooldown = fCd;
          this.pendingEvents.push(['f', t.slot, +mx.toFixed(2), +my.toFixed(2), +t.angle.toFixed(2)]);
        }
      }
    }

    // 3. 子弹步进与命中判定
    for (let bi = sim.bullets.length - 1; bi >= 0; bi--) {
      const b = sim.bullets[bi];
      stepBullet(sim.rects, b, DT, (bx, by) => {
        if (this.pendingEvents.length < 40) this.pendingEvents.push(['b', +bx.toFixed(2), +by.toFixed(2)]);
      });
      if (b.life <= 0) { sim.bullets.splice(bi, 1); continue; }
      const ow = sim.tanks.find(t => t.slot === b.owner);
      if (!b.armedSelf && ow && ow.alive && Math.hypot(b.x - ow.x, b.y - ow.y) > PHYS_CONST.tankRadius + PHYS_CONST.bulletRadius + 0.16) {
        b.armedSelf = true;
      }
      let hit = false;
      for (const t of sim.tanks) {
        if (!t.alive) continue;
        if (b.owner === t.slot && !b.armedSelf) continue;
        if (this.settings.mode !== 'ffa' && !this.settings.friendlyFire && b.team === t.team && b.owner !== t.slot) continue;
        if (Math.hypot(b.x - t.x, b.y - t.y) <= PHYS_CONST.tankRadius + PHYS_CONST.bulletRadius) {
          hit = true;
          if (t.invuln <= 0) {
            t.hp--;
            if (t.hp <= 0) {
              t.alive = false; t.deathTime = sim.time;
              if (ow && ow.slot !== t.slot) {
                ow.kills++;
                if (ow.playerId && this.players.has(ow.playerId)) this.players.get(ow.playerId).kills++;
              }
              this.pendingEvents.push(['k', t.slot, +t.x.toFixed(2), +t.y.toFixed(2), +t.angle.toFixed(2), ow ? ow.slot : -1]);
            } else {
              t.invuln = BOSS_DEFAULT.invulnSec;
              this.pendingEvents.push(['h', t.slot, +t.x.toFixed(2), +t.y.toFixed(2), t.hp]);
            }
          }
          break;
        }
      }
      if (hit) sim.bullets.splice(bi, 1);
    }

    // 4. 胜负判定
    const alive = sim.tanks.filter(t => t.alive);
    let over = sim.time >= cfg.roundLimit;
    let winnerText = '平局';
    if (this.settings.mode === 'ffa') {
      if (alive.length <= 1) {
        over = true;
        if (alive.length === 1) {
          winnerText = `${alive[0].name} 获胜！`;
          if (alive[0].playerId && this.players.has(alive[0].playerId)) this.players.get(alive[0].playerId).wins++;
        } else winnerText = '同归于尽 · 平局';
      }
    } else {
      const aliveTeams = new Set(alive.map(t => t.team));
      if (aliveTeams.size <= 1) {
        over = true;
        if (aliveTeams.size === 1) {
          const wt = Array.from(aliveTeams)[0];
          winnerText = this.settings.mode === 'boss'
            ? (wt === 1 ? '终极 AI Boss 获胜！' : '人类联军 讨伐成功！')
            : `${TEAM_META[wt].name} 获胜！`;
          sim.tanks.filter(t => t.team === wt && t.playerId && this.players.has(t.playerId))
            .forEach(t => { this.players.get(t.playerId).wins++; });
        } else winnerText = '全军覆没 · 平局';
      }
    }

    if (this.tickCount % SNAPSHOT_STRIDE === 0 || over) {
      this.io.to(this.code).emit('game:snapshot', {
        t: +sim.time.toFixed(2),
        tanks: sim.tanks.map(t => [t.slot, +t.x.toFixed(2), +t.y.toFixed(2), +t.angle.toFixed(3), t.hp, t.alive ? 1 : 0, t.kills, t.invuln > 0 ? 1 : 0]),
        bullets: sim.bullets.map(b => [+b.x.toFixed(2), +b.y.toFixed(2), +b.vx.toFixed(1), +b.vy.toFixed(1), b.owner]),
        events: this.pendingEvents
      });
      this.pendingEvents = [];
    }

    if (over) {
      sim.finished = true;
      this.disposeControllers();
      this.stopLoop();
      this.phase = 'ROUND_OVER';
      sim.result = {
        winnerText,
        duration: +sim.time.toFixed(1),
        stats: sim.tanks.map(t => ({
          slot: t.slot, name: t.name, team: t.team, isBoss: t.isBoss,
          alive: t.alive, kills: t.kills, color: t.color
        }))
      };
      this.io.to(this.code).emit('game:over', sim.result);
      this.emitRoomState();
    }
  }

  emitRoomState() {
    this.io.to(this.code).emit('room:state', {
      code: this.code,
      phase: this.phase,
      hostPlayerId: this.hostPlayerId,
      round: this.round,
      settings: this.settings,
      slots: this.slots,
      spectators: this.getSpectators(),
      maxSpectators: MAX_SPECTATORS,
      leaderboard: Array.from(this.players.values()).map(p => ({ playerId: p.playerId, nickname: p.nickname, wins: p.wins, kills: p.kills, connected: p.connected }))
    });
  }
}

module.exports = { GameRoom, MAX_SLOTS, MAX_SPECTATORS };
