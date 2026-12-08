(() => {
  const canvas = document.getElementById('animeCanvas');
  const homeView = document.getElementById('viewHome');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  let W = window.innerWidth, H = window.innerHeight;
  const INK = '#1f2937';

  // 对称清爽掩体布局（避开正中央卡片区域）
  const wallsNorm = [
    { x: 0.10, y: 0.16, w: 0.13, h: 0.036 },
    { x: 0.10, y: 0.16, w: 0.024, h: 0.24 },
    { x: 0.77, y: 0.16, w: 0.13, h: 0.036 },
    { x: 0.876, y: 0.16, w: 0.024, h: 0.24 },
    { x: 0.10, y: 0.78, w: 0.14, h: 0.036 },
    { x: 0.76, y: 0.78, w: 0.14, h: 0.036 }
  ];

  // 明快动漫配色坦克小队
  const tanks = [
    { x: 0.22, y: 0.30, a: 0.5,  va: 0.011, spd: 0.85, body: '#ff6b6b', shade: '#e04848', recoil: 0, cd: 60, puff: 0 },
    { x: 0.78, y: 0.32, a: 2.5,  va: -0.010, spd: 0.82, body: '#4ecdc4', shade: '#2ba89f', recoil: 0, cd: 95, puff: 0 },
    { x: 0.20, y: 0.70, a: -0.8, va: 0.009, spd: 0.80, body: '#ffd166', shade: '#e6ae32', recoil: 0, cd: 80, puff: 0 },
    { x: 0.80, y: 0.70, a: -2.3, va: -0.011, spd: 0.84, body: '#6c8cff', shade: '#4868db', recoil: 0, cd: 110, puff: 0 }
  ];

  // 缓缓飘过的阳光云影
  const clouds = [
    { x: 0.15, y: 0.20, rx: 140, ry: 55, spd: 0.18 },
    { x: 0.70, y: 0.65, rx: 180, ry: 68, spd: 0.14 },
    { x: 0.45, y: 0.88, rx: 120, ry: 46, spd: 0.22 }
  ];

  const shells = [];
  const puffs = [];
  const stars = [];

  function roundRectPath(x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  window.addEventListener('resize', resize);
  resize();

  function getWallsPx() {
    return wallsNorm.map(r => ({
      x: r.x * W, y: r.y * H, w: Math.max(20, r.w * W), h: Math.max(20, r.h * H)
    }));
  }

  function drawGround() {
    // 晴朗柔亮底色
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#eef7fc');
    grad.addColorStop(0.5, '#e6f3f2');
    grad.addColorStop(1, '#e1f0e7');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // 干净动漫方格地砖（极淡）
    const step = 64;
    ctx.strokeStyle = 'rgba(31, 41, 55, 0.055)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let x = step; x < W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (let y = step; y < H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();

    // 柔和云影掠过地面
    ctx.fillStyle = 'rgba(148, 197, 232, 0.14)';
    for (const c of clouds) {
      c.x += c.spd / W;
      if (c.x * W - c.rx > W + 40) c.x = -c.rx / W;
      ctx.beginPath();
      ctx.ellipse(c.x * W, c.y * H, c.rx, c.ry, -0.12, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawWalls(walls) {
    for (const r of walls) {
      // 动漫砖白/蓝灰墙体
      ctx.fillStyle = '#ffffff';
      roundRectPath(r.x, r.y, r.w, r.h, 8);
      ctx.fill();

      // 底部半截赛璐璐色块
      ctx.save();
      ctx.clip();
      ctx.fillStyle = '#d4e4f2';
      ctx.fillRect(r.x, r.y + r.h * 0.52, r.w, r.h * 0.5);
      ctx.restore();

      // 干净粗描边
      roundRectPath(r.x, r.y, r.w, r.h, 8);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      ctx.stroke();
    }
  }

  function drawAnimeTank(t) {
    const px = t.x * W, py = t.y * H;
    const s = Math.max(20, Math.min(28, Math.min(W, H) * 0.034));
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(t.a);

    // 圆润履带
    ctx.fillStyle = '#334155';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.2;
    roundRectPath(-s * 0.62, -s * 0.52, s * 1.24, s * 0.24, 5);
    ctx.fill(); ctx.stroke();
    roundRectPath(-s * 0.62,  s * 0.28, s * 1.24, s * 0.24, 5);
    ctx.fill(); ctx.stroke();

    // Q版厚实车体（双色赛璐璐明暗）
    ctx.fillStyle = t.body;
    roundRectPath(-s * 0.54, -s * 0.36, s * 1.08, s * 0.72, 8);
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = t.shade;
    ctx.fillRect(-s * 0.54, s * 0.04, s * 1.08, s * 0.34);
    ctx.fillStyle = 'rgba(255,255,255,0.38)';
    ctx.fillRect(-s * 0.42, -s * 0.30, s * 0.78, s * 0.10);
    ctx.restore();
    roundRectPath(-s * 0.54, -s * 0.36, s * 1.08, s * 0.72, 8);
    ctx.stroke();

    // 短粗可爱动漫炮管（带后坐力）
    const rc = t.recoil * 5;
    ctx.fillStyle = '#f8fafc';
    roundRectPath(s * 0.08 - rc, -s * 0.11, s * 0.80, s * 0.22, 4);
    ctx.fill(); ctx.stroke();
    // 炮口环
    ctx.fillStyle = t.body;
    roundRectPath(s * 0.76 - rc, -s * 0.14, s * 0.16, s * 0.28, 3);
    ctx.fill(); ctx.stroke();

    // 圆润炮塔 + 高光点
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.32, 0, Math.PI * 2);
    ctx.fillStyle = t.body;
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(-s * 0.10, -s * 0.12, s * 0.11, s * 0.06, -0.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.fill();

    ctx.restore();
  }

  function drawStar(x, y, r, alpha) {
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#ffd166';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const ang = (i * Math.PI) / 4;
      const rad = i % 2 === 0 ? r : r * 0.36;
      if (i === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
      else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function tick() {
    requestAnimationFrame(tick);
    if (document.hidden || homeView.classList.contains('hidden')) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches && canvas.dataset.frame === String(W) + 'x' + H) return;
    canvas.dataset.frame = String(W) + 'x' + H;

    drawGround();
    const walls = getWallsPx();
    drawWalls(walls);

    // 卡通小烟团
    for (let i = puffs.length - 1; i >= 0; i--) {
      const p = puffs[i];
      p.x += p.vx; p.y += p.vy; p.r += 0.12; p.life--;
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife) * 0.85;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      if (p.life <= 0) puffs.splice(i, 1);
    }

    // 更新坦克
    for (const t of tanks) {
      if (t.recoil > 0) t.recoil = Math.max(0, t.recoil - 0.1);
      t.a += t.va;
      const nx = t.x + (Math.cos(t.a) * t.spd) / W;
      const ny = t.y + (Math.sin(t.a) * t.spd) / H;

      let blocked = nx < 0.06 || nx > 0.94 || ny < 0.08 || ny > 0.92;
      if (!blocked) {
        const px = nx * W, py = ny * H;
        for (const r of walls) {
          if (px > r.x - 28 && px < r.x + r.w + 28 && py > r.y - 28 && py < r.y + r.h + 28) {
            blocked = true; break;
          }
        }
      }
      if (blocked) {
        t.a += 0.12 * Math.sign(t.va || 1);
        if (Math.random() < 0.04) t.va = -t.va;
      } else {
        t.x = nx; t.y = ny;
        t.puff++;
        if (t.puff % 18 === 0) {
          puffs.push({
            x: t.x * W - Math.cos(t.a) * 14,
            y: t.y * H - Math.sin(t.a) * 14,
            vx: (Math.random() - 0.5) * 0.3,
            vy: (Math.random() - 0.5) * 0.3,
            r: 4.5, life: 28, maxLife: 28
          });
        }
      }

      t.cd--;
      if (t.cd <= 0) {
        t.cd = 105 + Math.floor(Math.random() * 80);
        t.recoil = 1;
        const mx = t.x * W + Math.cos(t.a) * 24;
        const my = t.y * H + Math.sin(t.a) * 24;
        shells.push({
          x: mx, y: my,
          vx: Math.cos(t.a) * 4.2, vy: Math.sin(t.a) * 4.2,
          color: t.body, trail: [], life: 130
        });
        for (let k = 0; k < 3; k++) {
          puffs.push({
            x: mx, y: my,
            vx: Math.cos(t.a) * 0.6 + (Math.random() - 0.5) * 0.9,
            vy: Math.sin(t.a) * 0.6 + (Math.random() - 0.5) * 0.9,
            r: 5 + Math.random() * 3, life: 22, maxLife: 22
          });
        }
      }

      drawAnimeTank(t);
    }

    // 动漫风圆弹与星花跳弹
    for (let i = shells.length - 1; i >= 0; i--) {
      const s = shells[i];
      s.trail.push({ x: s.x, y: s.y });
      if (s.trail.length > 10) s.trail.shift();
      s.x += s.vx; s.y += s.vy; s.life--;

      let bounced = false;
      if (s.x < 8 || s.x > W - 8) { s.vx = -s.vx; bounced = true; }
      if (s.y < 8 || s.y > H - 8) { s.vy = -s.vy; bounced = true; }
      for (const r of walls) {
        if (s.x > r.x && s.x < r.x + r.w && s.y > r.y && s.y < r.y + r.h) {
          const dl = Math.abs(s.x - r.x), dr = Math.abs(s.x - (r.x + r.w));
          const dt = Math.abs(s.y - r.y), db = Math.abs(s.y - (r.y + r.h));
          if (Math.min(dl, dr) < Math.min(dt, db)) s.vx = -s.vx;
          else s.vy = -s.vy;
          bounced = true;
          break;
        }
      }
      if (bounced) stars.push({ x: s.x, y: s.y, r: 10, life: 14 });

      if (s.trail.length > 1) {
        ctx.strokeStyle = s.color;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        s.trail.forEach((p, idx) => idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y));
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      ctx.beginPath();
      ctx.arc(s.x, s.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.stroke();

      if (s.life <= 0) shells.splice(i, 1);
    }

    // 撞墙漫画星花
    for (let i = stars.length - 1; i >= 0; i--) {
      const st = stars[i];
      st.life--;
      st.r += 0.4;
      drawStar(st.x, st.y, st.r, st.life / 14);
      if (st.life <= 0) stars.splice(i, 1);
    }
  }

  requestAnimationFrame(tick);
})();
