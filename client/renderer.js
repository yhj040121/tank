(function (global) {
  'use strict';

  const CELL_W = 2.6;
  const WALL_HALF = 0.09;
  const PAD = 10;

  let audioCtx = null, noiseBuf = null, muted = false;
  function unlockAudio() {
    try {
      if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) {
          audioCtx = new Ctx();
          const len = Math.floor(audioCtx.sampleRate * 0.5);
          noiseBuf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
          const d = noiseBuf.getChannelData(0);
          for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        }
      }
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    } catch (_) {}
  }

  function playSound(type) {
    if (muted || !audioCtx || audioCtx.state !== 'running') return;
    try {
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
      osc.connect(gain); gain.connect(audioCtx.destination);
      if (type === 'shoot') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(190, now); osc.frequency.exponentialRampToValueAtTime(52, now + 0.08);
        gain.gain.setValueAtTime(0.1, now); gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
        osc.start(now); osc.stop(now + 0.08);
      } else if (type === 'bounce') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1020, now); osc.frequency.exponentialRampToValueAtTime(580, now + 0.04);
        gain.gain.setValueAtTime(0.03, now); gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
        osc.start(now); osc.stop(now + 0.04);
      } else if (type === 'boom') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(110, now); osc.frequency.exponentialRampToValueAtTime(24, now + 0.32);
        gain.gain.setValueAtTime(0.2, now); gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
        osc.start(now); osc.stop(now + 0.32);
      } else if (type === 'tick') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(520, now); osc.frequency.exponentialRampToValueAtTime(440, now + 0.07);
        gain.gain.setValueAtTime(0.08, now); gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
        osc.start(now); osc.stop(now + 0.07);
      } else if (type === 'go') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(660, now);
        osc.frequency.setValueAtTime(990, now + 0.07);
        gain.gain.setValueAtTime(0.11, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc.start(now); osc.stop(now + 0.22);
      } else if (type === 'ui') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(640, now);
        osc.frequency.exponentialRampToValueAtTime(920, now + 0.028);
        gain.gain.setValueAtTime(0.028, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
        osc.start(now); osc.stop(now + 0.028);
      } else if (type === 'switch') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.exponentialRampToValueAtTime(820, now + 0.055);
        gain.gain.setValueAtTime(0.045, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
        osc.start(now); osc.stop(now + 0.055);
      }
    } catch (_) {}
  }

  function drawRoundRect(c, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, Math.abs(w) * 0.5, Math.abs(h) * 0.5));
    c.beginPath();
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr);
    c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }

  class ArenaRenderer {
    constructor(canvas, wrap) {
      this.canvas = canvas;
      this.wrap = wrap;
      this.ctx = canvas.getContext('2d');
      this.ground = document.createElement('canvas');
      this.gCtx = this.ground.getContext('2d');
      this.scale = 24;
      this.size = 400;
      this.cachedKey = '';
      this.cells = 10;
      this.worldSize = 26;
      this.rects = [];
      this.sparks = [];
      this.smokes = [];
      this.scorches = [];
      this.shake = 0;
      this.ammoShake = 0;
      this.lastMyRem = null;
    }

    setMap(mapKey, cells, walls) {
      this.mapKey = mapKey;
      this.cells = cells;
      this.worldSize = cells * CELL_W;
      const h = WALL_HALF, ws = this.worldSize;
      this.rects = [
        { x1: -h, y1: -h, x2: ws + h, y2: h }, { x1: -h, y1: ws - h, x2: ws + h, y2: ws + h },
        { x1: -h, y1: -h, x2: h, y2: ws + h }, { x1: ws - h, y1: -h, x2: ws + h, y2: ws + h }
      ];
      for (const [gx1, gy1, gx2, gy2] of walls) {
        const x1 = gx1 * CELL_W, y1 = gy1 * CELL_W, x2 = gx2 * CELL_W, y2 = gy2 * CELL_W;
        if (gy1 === gy2) this.rects.push({ x1: Math.min(x1, x2) - h, y1: y1 - h, x2: Math.max(x1, x2) + h, y2: y1 + h });
        else this.rects.push({ x1: x1 - h, y1: Math.min(y1, y2) - h, x2: x1 + h, y2: Math.max(y1, y2) + h });
      }
      this.sparks = []; this.smokes = []; this.scorches = [];
      this.shake = 0; this.ammoShake = 0; this.lastMyRem = null;
      this.cachedKey = '';
      this.resize();
    }

    triggerAmmoShake() {
      this.ammoShake = 0.22;
    }

    resize() {
      const s = Math.min(this.wrap.clientWidth, this.wrap.clientHeight);
      if (s <= PAD * 2) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.size = s;
      this.canvas.width = Math.round(s * dpr);
      this.canvas.height = Math.round(s * dpr);
      this.canvas.style.width = s + 'px';
      this.canvas.style.height = s + 'px';
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.scale = (s - PAD * 2) / this.worldSize;
      this.cachedKey = '';
    }

    buildGround() {
      const key = `${this.size}_${this.mapKey}_${this.cells}`;
      if (this.cachedKey === key) return;
      this.cachedKey = key;
      const dpr = Math.min(window.devicePixelRatio || 1, 2), s = this.size;
      this.ground.width = Math.round(s * dpr);
      this.ground.height = Math.round(s * dpr);
      const g = this.gCtx;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const grad = g.createRadialGradient(s * 0.45, s * 0.45, s * 0.05, s * 0.5, s * 0.5, s * 0.75);
      grad.addColorStop(0, '#f4faf9'); grad.addColorStop(0.65, '#e3f0f2'); grad.addColorStop(1, '#d2e5e4');
      g.fillStyle = grad; g.fillRect(0, 0, s, s);

      let seed = 1337;
      const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
      for (let i = 0; i < 1200; i++) {
        g.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.07)';
        g.fillRect(rnd() * s, rnd() * s, 1.2, 1.2);
      }
      g.save(); g.translate(PAD, PAD);
      const bp = this.worldSize * this.scale;
      g.strokeStyle = 'rgba(31,41,55,0.11)'; g.lineWidth = 1; g.beginPath();
      for (let i = 1; i < this.cells; i++) {
        const p = i * CELL_W * this.scale;
        g.moveTo(p, 0); g.lineTo(p, bp); g.moveTo(0, p); g.lineTo(bp, p);
      }
      g.stroke(); g.restore();
    }

    pushEvents(events) {
      for (const ev of events) {
        const t = ev[0];
        if (t === 'f') {
          playSound('shoot');
          this.sparks.push({ x: ev[2], y: ev[3], vx: 0, vy: 0, color: '#fef08a', size: 0.24, life: 0.06, maxLife: 0.06 });
        } else if (t === 'b') {
          playSound('bounce');
          for (let k = 0; k < 4; k++) {
            const a = Math.random() * Math.PI * 2, sp = 2 + Math.random() * 3;
            this.sparks.push({ x: ev[1], y: ev[2], vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: '#fbbf24', size: 0.06, life: 0.16, maxLife: 0.16 });
          }
        } else if (t === 'h') {
          playSound('bounce');
          this.shake = Math.min(0.2, this.shake + 0.1);
          for (let k = 0; k < 8; k++) {
            const a = Math.random() * Math.PI * 2, sp = 2 + Math.random() * 4;
            this.sparks.push({ x: ev[2], y: ev[3], vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: '#fb923c', size: 0.08, life: 0.22, maxLife: 0.22 });
          }
        } else if (t === 'k') {
          playSound('boom');
          this.shake = Math.min(0.45, this.shake + 0.3);
          this.scorches.push({ x: ev[2], y: ev[3], angle: ev[4] });
          for (let k = 0; k < 20; k++) {
            const a = Math.random() * Math.PI * 2, sp = 1.5 + Math.random() * 5;
            this.sparks.push({ x: ev[2], y: ev[3], vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: k % 2 ? '#ef4444' : '#fbbf24', size: 0.14, life: 0.4, maxLife: 0.4 });
          }
        }
      }
    }

    render(tanks, bullets, dt) {
      this.buildGround();
      const ctx = this.ctx, sc = this.scale;
      const boardPx = this.worldSize * sc;
      if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 1.8);
      if (this.ammoShake > 0) this.ammoShake = Math.max(0, this.ammoShake - dt);

      ctx.save();
      if (this.shake > 0.01) ctx.translate((Math.random() - 0.5) * this.shake * 8, (Math.random() - 0.5) * this.shake * 8);
      ctx.drawImage(this.ground, 0, 0, this.size, this.size);
      ctx.save(); ctx.translate(PAD, PAD);

      // 阵亡焦痕
      for (const s of this.scorches) {
        const sx = s.x * sc, sy = s.y * sc, sr = 0.9 * sc;
        const gr = ctx.createRadialGradient(sx, sy, 2, sx, sy, sr);
        gr.addColorStop(0, 'rgba(9,13,22,0.75)'); gr.addColorStop(1, 'rgba(9,13,22,0)');
        ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.fill();
      }

      // 扁平掩体墙本体
      for (const r of this.rects) {
        const x = r.x1 * sc, y = r.y1 * sc, w = (r.x2 - r.x1) * sc, h = (r.y2 - r.y1) * sc;
        ctx.fillStyle = '#afc8d8'; ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#35465a'; ctx.lineWidth = 1.2; ctx.strokeRect(x, y, w, h);
      }

      // 炮弹
      for (const b of bullets) {
        const bx = b[0] * sc, by = b[1] * sc, br = Math.max(2.4, 0.11 * sc * 1.15);
        ctx.fillStyle = '#fef08a'; ctx.strokeStyle = '#b45309'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }

      // 坦克
      for (const t of tanks) {
        if (!t.alive) continue;
        const tx = t.x * sc, ty = t.y * sc, w = 0.94 * sc, l = 1.12 * sc;
        ctx.save(); ctx.translate(tx, ty); ctx.rotate(t.angle);
        if (t.isMe) {
          ctx.strokeStyle = '#26344a'; ctx.lineWidth = Math.max(4, sc * 0.16);
          ctx.beginPath(); ctx.arc(0, 0, w * 0.86, 0, Math.PI * 2); ctx.stroke();
          ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(2, sc * 0.08);
          ctx.beginPath(); ctx.arc(0, 0, w * 0.86, 0, Math.PI * 2); ctx.stroke();
        }
        if (t.isBoss) {
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(0, 0, w * 0.78, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.fillStyle = '#18181b';
        ctx.fillRect(-l * 0.5, -w * 0.55, l, w * 0.22);
        ctx.fillRect(-l * 0.5, w * 0.33, l, w * 0.22);
        ctx.fillStyle = t.invuln ? '#ffffff' : t.color;
        ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.2;
        drawRoundRect(ctx, -l * 0.45, -w * 0.38, l * 0.9, w * 0.76, 3);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#cbd5e1';
        ctx.fillRect(0, -w * 0.1, l * 0.65, w * 0.2); ctx.strokeRect(0, -w * 0.1, l * 0.65, w * 0.2);
        ctx.fillStyle = t.light;
        ctx.beginPath(); ctx.arc(0, 0, w * 0.26, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.restore();

        // 名称与 Boss 血条（钳位防越界，靠顶边时改画在坦克下方）
        ctx.save();
        const fp = Math.max(9, Math.round(sc * 0.42));
        const label = (t.isMe ? '你 · ' : t.isBoss ? '★ ' : '') + t.name;
        ctx.font = `700 ${fp}px sans-serif`;
        ctx.textAlign = 'center';
        const lw = ctx.measureText(label).width;
        const lx = Math.max(lw * 0.5 + 4, Math.min(boardPx - lw * 0.5 - 4, tx));
        const topNeed = fp + (t.maxHp > 1 ? 10 : 2);
        const flipBelow = (ty - w * 0.76 - topNeed) < 2;

        ctx.fillStyle = '#172537';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3;
        ctx.lineJoin = 'round';
        if (flipBelow) {
          ctx.textBaseline = 'top';
          const ly = Math.min(boardPx - fp - 2, ty + w * 0.78);
          ctx.strokeText(label, lx, ly);
          ctx.fillText(label, lx, ly);
          if (t.maxHp > 1) {
            const bw = w * 1.1, bh = 4;
            const bx = Math.max(2, Math.min(boardPx - bw - 2, tx - bw * 0.5));
            const by = Math.min(boardPx - bh - 2, ly + fp + 3);
            ctx.fillStyle = 'rgba(15,23,42,0.8)'; ctx.fillRect(bx, by, bw, bh);
            ctx.fillStyle = '#f59e0b'; ctx.fillRect(bx, by, bw * Math.max(0, t.hp / t.maxHp), bh);
          }
        } else {
          ctx.textBaseline = 'bottom';
          const ly = ty - w * 0.74;
          ctx.strokeText(label, lx, ly);
          ctx.fillText(label, lx, ly);
          if (t.maxHp > 1) {
            const bw = w * 1.1, bh = 4;
            const bx = Math.max(2, Math.min(boardPx - bw - 2, tx - bw * 0.5));
            const by = Math.max(2, ly - fp - 5);
            ctx.fillStyle = 'rgba(15,23,42,0.8)'; ctx.fillRect(bx, by, bw, bh);
            ctx.fillStyle = '#f59e0b'; ctx.fillRect(bx, by, bw * Math.max(0, t.hp / t.maxHp), bh);
          }
        }

        // 自己坦克下方的细弹药条
        if (t.isMe && t.maxBullets > 0) {
          let active = 0;
          for (const b of bullets) if (b[4] === t.slot) active++;
          const rem = Math.max(0, t.maxBullets - active);
          if (rem === 0 && this.lastMyRem !== null && this.lastMyRem > 0) this.ammoShake = 0.22;
          this.lastMyRem = rem;
          const bw = Math.max(22, w * 1.05), bh = 3.5;
          const shakeX = this.ammoShake > 0 ? Math.sin(this.ammoShake * 90) * 2.5 : 0;
          const bx = Math.max(2, Math.min(boardPx - bw - 2, tx - bw * 0.5 + shakeX));
          const by = flipBelow
            ? Math.max(2, ty - w * 0.82 - bh)
            : Math.min(boardPx - bh - 2, ty + w * 0.78);
          ctx.fillStyle = 'rgba(31,41,55,0.22)';
          ctx.fillRect(bx, by, bw, bh);
          ctx.fillStyle = rem === 0 ? '#ef4444' : '#2da8ff';
          ctx.fillRect(bx, by, rem === 0 ? bw : bw * (rem / t.maxBullets), bh);
        }
        ctx.restore();
      }

      // 火花粒子
      for (let i = this.sparks.length - 1; i >= 0; i--) {
        const p = this.sparks[i];
        p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
        if (p.life <= 0) { this.sparks.splice(i, 1); continue; }
        ctx.save(); ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
        ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(p.x * sc, p.y * sc, Math.max(1.5, p.size * sc), 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }

      ctx.restore(); ctx.restore();
    }
  }

  global.ArenaRenderer = ArenaRenderer;
  global.ArenaAudio = {
    unlockAudio,
    playSound,
    isMuted: () => muted,
    setMuted: v => { muted = Boolean(v); return muted; },
    toggleMute: () => (muted = !muted)
  };
})(window);
