'use strict';

const path = require('path');
const fs = require('node:fs');
const {Store} = require('./admin/store');
const {adminApi} = require('./admin/http');
const {createController} = require('./ai/execution');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { MAPS, PRESETS, TEAM_META, SLOT_COLORS } = require('../shared/constants');
const { RoomManager } = require('./RoomManager');

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, pingInterval: 10000, pingTimeout: 20000 });
const dataDir = path.resolve(process.env.TANK_DATA_DIR || path.join(__dirname, '../data'));
fs.mkdirSync(dataDir,{recursive:true,mode:0o700});
const library = new Store(path.join(dataDir,'ai.sqlite'));
library.controller = createController;
const roomManager = new RoomManager(io, library);

app.use('/api/admin',adminApi(library,dataDir,()=>io.emit('ai:catalog',library.list())));
app.use('/admin',(req,res,next)=>{
  res.set('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.set('X-Content-Type-Options','nosniff');
  next();
});
app.get('/admin/ai',(req,res)=>res.sendFile(path.join(__dirname,'../client/admin/index.html')));

app.use(express.static(path.join(__dirname, '..', 'client')));

app.get('/api/meta', (_req, res) => {
  res.json({
    maps: Object.fromEntries(Object.entries(MAPS).map(([k, v]) => [k, { name: v.name, short: v.short, cells: v.cells }])),
    presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, { label: v.label, maxBullets: v.maxBullets, roundLimit: v.roundLimit }])),
    aiCatalog: library.list(),
    teamMeta: TEAM_META,
    slotColors: SLOT_COLORS
  });
});

app.get('/health', (_req, res) => {
  const mem = process.memoryUsage();
  res.json({
    ok: true,
    uptimeSec: Math.floor(process.uptime()),
    ...roomManager.getStats(),
    rssMB: +(mem.rss / 1048576).toFixed(1),
    heapMB: +(mem.heapUsed / 1048576).toFixed(1)
  });
});

io.on('connection', (socket) => {
  socket.emit('ai:catalog',library.list());
  let currentRoom = null;
  let currentPlayerId = null;

  socket.on('room:create', ({ playerId, nickname } = {}, cb) => {
    const room = roomManager.createRoom();
    const nextPlayerId = playerId || socket.id;
    const res = room.addPlayer(socket, nextPlayerId, nickname);
    if (!res?.ok) {
      room.onEmpty?.(room.code);
      if (typeof cb === 'function') cb({ ok: false, error: res?.error || '创建房间失败' });
      return;
    }
    if (currentRoom && currentRoom !== room && currentPlayerId) {
      socket.leave(currentRoom.code);
      currentRoom.removePlayer(currentPlayerId, true);
    }
    currentRoom = room;
    currentPlayerId = nextPlayerId;
    if (typeof cb === 'function') cb({ ok: true, code: room.code });
  });

  socket.on('room:join', ({ code, playerId, nickname } = {}, cb) => {
    const room = roomManager.getRoom(code);
    if (!room) return typeof cb === 'function' && cb({ ok: false, error: '房间不存在或已关闭' });
    const nextPlayerId = playerId || socket.id;
    const res = room.addPlayer(socket, nextPlayerId, nickname);
    if (!res?.ok) {
      if (typeof cb === 'function') cb({ ok: false, error: res?.error || '加入房间失败' });
      return;
    }
    if (currentRoom && currentRoom !== room && currentPlayerId) {
      socket.leave(currentRoom.code);
      currentRoom.removePlayer(currentPlayerId, true);
    }
    currentRoom = room;
    currentPlayerId = nextPlayerId;
    if (typeof cb === 'function') cb({ ok: true, code: room.code });
  });

  socket.on('room:updateSettings', (patch) => {
    if (currentRoom && currentPlayerId) currentRoom.updateSettings(currentPlayerId, patch || {});
  });

  socket.on('room:updateSlot', ({ slotIndex, patch }) => {
    if (currentRoom && currentPlayerId) currentRoom.updateSlot(currentPlayerId, slotIndex, patch || {});
  });

  socket.on('room:swapSlots', ({ from, to } = {}) => {
    if (currentRoom && currentPlayerId) currentRoom.swapSlots(currentPlayerId, Number(from), Number(to));
  });

  socket.on('room:swapSeats', ({ from, to } = {}) => {
    if (currentRoom && currentPlayerId) {
      currentRoom.swapSeats(
        currentPlayerId,
        from ? { area: from.area, index: Number(from.index) } : null,
        to ? { area: to.area, index: Number(to.index) } : null
      );
    }
  });

  socket.on('room:claimSeat', ({ slotIndex, spectatorSlot } = {}) => {
    if (currentRoom && currentPlayerId) currentRoom.claimSeat(currentPlayerId, slotIndex, spectatorSlot);
  });

  socket.on('room:start', (_data, cb) => {
    if (!currentRoom || !currentPlayerId) return;
    const res = currentRoom.startGame(currentPlayerId);
    if (typeof cb === 'function') cb(res);
  });

  socket.on('room:returnLobby', () => {
    if (currentRoom && currentPlayerId) currentRoom.returnToLobby(currentPlayerId);
  });

  socket.on('game:input', (input) => {
    if (currentRoom && currentPlayerId) currentRoom.setInput(currentPlayerId, input || {});
  });

  socket.on('disconnect', () => {
    if (currentRoom && currentPlayerId) currentRoom.removePlayer(currentPlayerId, false);
  });
});

const host = process.env.HOST || '127.0.0.1';
server.listen(PORT, host, () => {
  console.log(`[TANK ARENA ONLINE] listening on http://${host}:${PORT}`);
});
