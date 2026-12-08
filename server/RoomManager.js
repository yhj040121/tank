'use strict';

const { GameRoom } = require('./GameRoom');
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

class RoomManager {
  constructor(io, library) {
    this.io = io;
    this.library = library;
    this.rooms = new Map();
  }

  generateCode() {
    for (let k = 0; k < 50; k++) {
      let code = '';
      for (let i = 0; i < 6; i++) code += CHARS[Math.floor(Math.random() * CHARS.length)];
      if (!this.rooms.has(code)) return code;
    }
    return String(Date.now()).slice(-6);
  }

  createRoom() {
    const code = this.generateCode();
    const room = new GameRoom(code, this.io, (c) => this.rooms.delete(c), this.library);
    this.rooms.set(code, room);
    return room;
  }

  getRoom(code) {
    return this.rooms.get(String(code || '').trim().toUpperCase()) || null;
  }

  getStats() {
    let players = 0;
    for (const r of this.rooms.values()) players += r.getHumanCount();
    return { rooms: this.rooms.size, players };
  }
}

module.exports = { RoomManager };
