'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { GameRoom, MAX_SLOTS, MAX_SPECTATORS } = require('../server/GameRoom');

function createMockIo() {
  const emitted = [];
  return {
    emitted,
    to(target) {
      return {
        emit(event, payload) {
          emitted.push({ target, event, payload });
        }
      };
    }
  };
}

function createSocket(id) {
  const joined = [];
  const left = [];
  const emitted = [];
  return {
    id,
    joined,
    left,
    emitted,
    join(room) { joined.push(room); },
    leave(room) { left.push(room); },
    emit(event, payload) { emitted.push({ event, payload }); }
  };
}

test('new room defaults to 8 OPEN slots and broadcasts 3 spectator capacity', () => {
  const io = createMockIo();
  const room = new GameRoom('ROOM01', io, () => {});
  assert.equal(room.slots.length, MAX_SLOTS);
  assert.equal(MAX_SLOTS, 8);
  assert.equal(MAX_SPECTATORS, 3);
  assert.ok(room.slots.every(s => s.type === 'OPEN'));

  const res = room.addPlayer(createSocket('s1'), 'p1', '房主');
  assert.equal(res.ok, true);
  assert.equal(res.player.slot, 0);

  const lastState = io.emitted.filter(e => e.event === 'room:state').at(-1).payload;
  assert.equal(lastState.maxSpectators, 3);
  assert.deepEqual(lastState.spectators, []);
  assert.equal(lastState.slots.filter(s => s.type === 'OPEN').length, 7);
});

test('lobby enforces 3 spectator limit for joining, claiming spectate, and host overwrite', () => {
  const io = createMockIo();
  const room = new GameRoom('ROOM02', io, () => {});

  // Fill all 8 combat seats
  for (let i = 0; i < 8; i++) {
    const r = room.addPlayer(createSocket(`s${i}`), `p${i}`, `玩家${i + 1}`);
    assert.equal(r.ok, true);
    assert.equal(r.player.slot, i);
  }

  // Next 3 joins enter spectator seats
  for (let i = 0; i < 3; i++) {
    const r = room.addPlayer(createSocket(`sp${i}`), `spec${i}`, `观众${i + 1}`);
    assert.equal(r.ok, true);
    assert.equal(r.player.slot, -1);
  }
  assert.equal(room.getSpectators().length, 3);

  // 4th spectator join is rejected
  const overflow = room.addPlayer(createSocket('sp3'), 'spec3', '观众4');
  assert.equal(overflow.ok, false);
  assert.match(overflow.error, /观战席已满/);
  assert.equal(room.players.has('spec3'), false);

  // Seated player cannot move to spectator while full
  const claimFail = room.claimSeat('p1', -1);
  assert.equal(claimFail.ok, false);
  assert.match(claimFail.error, /观战席已满/);
  assert.equal(room.players.get('p1').slot, 1);

  // Host cannot overwrite another human into spectator while full
  const overwriteFail = room.updateSlot('p0', 1, { type: 'AI' });
  assert.equal(overwriteFail.ok, false);
  assert.match(overwriteFail.error, /观战席已满/);
  assert.equal(room.slots[1].type, 'HUMAN');

  // Once a spectator leaves, seated player can spectate and host can overwrite
  room.removePlayer('spec0', true);
  assert.equal(room.getSpectators().length, 2);

  const claimOk = room.claimSeat('p1', -1);
  assert.equal(claimOk.ok, true);
  assert.equal(room.players.get('p1').slot, -1);
  assert.equal(room.getSpectators().length, 3);

  // Free one more spectator seat and verify host overwrite succeeds
  room.removePlayer('spec1', true);
  const overwriteOk = room.updateSlot('p0', 2, { type: 'AI' });
  assert.equal(overwriteOk.ok, true);
  assert.equal(room.slots[2].type, 'AI');
  assert.equal(room.players.get('p2').slot, -1);
});

test('playing room enforces spectator cap on mid-game joins and spectator reconnects', t => {
  const io = createMockIo();
  const room = new GameRoom('ROOM03', io, () => {});
  t.after(() => {
    room.stopLoop();
    room.disposeControllers();
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
  });

  room.addPlayer(createSocket('s0'), 'p0', '房主');
  room.updateSlot('p0', 1, { type: 'AI' });
  assert.equal(room.startGame('p0').ok, true);
  room.stopLoop();

  // 3 mid-game spectators join
  for (let i = 0; i < 3; i++) {
    const r = room.addPlayer(createSocket(`sp${i}`), `spec${i}`, `观众${i + 1}`);
    assert.equal(r.ok, true);
    assert.equal(r.player.slot, -1);
  }

  // 4th mid-game spectator fails
  const fullJoin = room.addPlayer(createSocket('sp3'), 'spec3', '观众4');
  assert.equal(fullJoin.ok, false);
  assert.match(fullJoin.error, /观战席已满/);

  // spec0 disconnects (non-permanent during PLAYING), spec3 takes the freed seat
  room.removePlayer('spec0', false);
  assert.equal(room.getSpectators().length, 2);
  const takeSeat = room.addPlayer(createSocket('sp3b'), 'spec3', '观众4');
  assert.equal(takeSeat.ok, true);
  assert.equal(room.getSpectators().length, 3);

  // spec0 reconnect fails while full
  const reconFail = room.addPlayer(createSocket('sp0b'), 'spec0', '观众1');
  assert.equal(reconFail.ok, false);
  assert.match(reconFail.error, /观战席已满/);

  // Seated human reconnect still succeeds even when spectators are full
  room.removePlayer('p0', false);
  const hostRecon = room.addPlayer(createSocket('s0b'), 'p0', '房主');
  assert.equal(hostRecon.ok, true);
  assert.equal(hostRecon.player.slot, 0);
});

test('spectators can pick specific slots, switch between spectator positions, and return to combat', () => {
  const io = createMockIo();
  const room = new GameRoom('ROOM04', io, () => {});

  room.addPlayer(createSocket('s0'), 'p0', '房主');
  room.addPlayer(createSocket('s1'), 'p1', '二号');
  room.addPlayer(createSocket('s2'), 'p2', '三号');

  // p1 jumps directly to spectator slot 2 (#3)
  assert.deepEqual(room.claimSeat('p1', -1, 2), { ok: true });
  assert.equal(room.players.get('p1').slot, -1);
  assert.equal(room.players.get('p1').spectatorSlot, 2);

  // p1 switches while spectating from slot 2 -> slot 1 (#2)
  assert.deepEqual(room.claimSeat('p1', -1, 1), { ok: true });
  assert.equal(room.players.get('p1').spectatorSlot, 1);

  // p2 enters spectator slot 0 (#1); attempting to overwrite p1 at slot 1 is rejected
  assert.deepEqual(room.claimSeat('p2', -1, 0), { ok: true });
  const conflict = room.claimSeat('p2', -1, 1);
  assert.equal(conflict.ok, false);
  assert.match(conflict.error, /占用/);
  assert.equal(room.players.get('p2').spectatorSlot, 0);

  // p2 switches to free spectator slot 2 (#3)
  assert.deepEqual(room.claimSeat('p2', -1, 2), { ok: true });
  assert.deepEqual(
    room.getSpectators().map(s => ({ id: s.playerId, slot: s.spectatorSlot })),
    [{ id: 'p1', slot: 1 }, { id: 'p2', slot: 2 }]
  );

  // p1 returns to combat seat 4, freeing spectator slot 1
  assert.deepEqual(room.claimSeat('p1', 4), { ok: true });
  assert.equal(room.players.get('p1').slot, 4);
  assert.equal(room.players.get('p1').spectatorSlot, null);
  assert.deepEqual(
    room.getSpectators().map(s => ({ id: s.playerId, slot: s.spectatorSlot })),
    [{ id: 'p2', slot: 2 }]
  );
});

test('host swapSeats supports spectator-to-spectator and combat-to-spectator swaps', () => {
  const io = createMockIo();
  const room = new GameRoom('ROOM05', io, () => {});

  room.addPlayer(createSocket('s0'), 'p0', '房主');
  room.addPlayer(createSocket('s1'), 'p1', '玩家B');
  room.addPlayer(createSocket('s2'), 'p2', '玩家C');

  // Move p1 (combat slot 1) to empty spectator slot 2
  assert.deepEqual(
    room.swapSeats('p0', { area: 'slot', index: 1 }, { area: 'spectator', index: 2 }),
    { ok: true }
  );
  assert.equal(room.slots[1].type, 'OPEN');
  assert.equal(room.players.get('p1').slot, -1);
  assert.equal(room.players.get('p1').spectatorSlot, 2);

  // Move p1 within spectator strip from slot 2 -> slot 0
  assert.deepEqual(
    room.swapSeats('p0', { area: 'spectator', index: 2 }, { area: 'spectator', index: 0 }),
    { ok: true }
  );
  assert.equal(room.players.get('p1').spectatorSlot, 0);

  // Swap seated p2 (combat slot 2) with spectating p1 (spectator slot 0)
  assert.deepEqual(
    room.swapSeats('p0', { area: 'slot', index: 2 }, { area: 'spectator', index: 0 }),
    { ok: true }
  );
  assert.equal(room.players.get('p1').slot, 2);
  assert.equal(room.players.get('p1').spectatorSlot, null);
  assert.equal(room.slots[2].playerId, 'p1');
  assert.equal(room.players.get('p2').slot, -1);
  assert.equal(room.players.get('p2').spectatorSlot, 0);

  // Seat spectating p2 into open combat slot 5
  assert.deepEqual(
    room.swapSeats('p0', { area: 'spectator', index: 0 }, { area: 'slot', index: 5 }),
    { ok: true }
  );
  assert.equal(room.players.get('p2').slot, 5);
  assert.equal(room.players.get('p2').spectatorSlot, null);
  assert.equal(room.getSpectators().length, 0);
});
