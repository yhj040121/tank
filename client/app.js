(() => {
  'use strict';

  const socket = io();
  const playerId = sessionStorage.getItem('tank_pid') || ('p_' + Math.random().toString(36).slice(2, 10));
  sessionStorage.setItem('tank_pid', playerId);

  const $ = id => document.getElementById(id);
  const renderer = new window.ArenaRenderer($('arenaCanvas'), $('canvasWrap'));

  const MODE_DESC = {
    ffa: '各自为战，最后存活者获胜',
    team: '同队协作，最后剩下的阵营获胜',
    boss: '全员合力讨伐一台高血量 Boss'
  };
  const RANDOM_NICKS = [
    '疾风炮手', '钢铁萌新', '几何大师', '弹雨指挥官', '迷宫猎手',
    '跳弹专家', '稳健老兵', '闪击队长', '炮塔艺术家', '冷静狙击手',
    '星辰骑士', '闪电车长', '铁壁先锋', '风暴领航'
  ];

  let meta = null;
  let latestCatalog;
  let roomState = null;
  let gameMeta = null;
  let tankStates = [];
  let bullets = [];
  let roundTime = 0;
  let myTank = null;
  let wasDisconnected = false;
  let netBannerTimer = null;
  let countdownTimer = null;
  let tipTimer = null;
  let autoNextTimer = null;
  let autoNextSec = 0;
  let lastAmmoKey = '';
  let dragSource = null;
  let mapDrawerOpen = false;
  let lastMapKey = null;
  let prevSpectatorMap = new Map();

  // ================= 全局点击波纹脉冲与轻触音效 =================
  const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  function spawnClickBurst(clientX, clientY) {
    if (prefersReducedMotion() || (!clientX && !clientY)) return;
    const burst = document.createElement('span');
    burst.className = 'click-burst';
    burst.setAttribute('aria-hidden', 'true');
    burst.style.left = clientX + 'px';
    burst.style.top = clientY + 'px';
    document.body.append(burst);
    burst.addEventListener('animationend', () => burst.remove(), { once: true });
    setTimeout(() => burst.remove(), 380);
  }

  document.addEventListener('pointerdown', e => {
    if (e.button !== undefined && e.button !== 0) return;
    const target = e.target.closest('button:not(:disabled), select:not(:disabled), .slot-card.type-open');
    if (!target) return;
    spawnClickBurst(e.clientX, e.clientY);
    if (target.id !== 'btnMute') {
      window.ArenaAudio?.unlockAudio?.();
      window.ArenaAudio?.playSound?.('ui');
    }
  }, { passive: true });

  const keys = { up: false, down: false, left: false, right: false, fire: false };

  // ================= 站内 Toast 与 Confirm 弹窗 =================
  const ui = {
    toast(text, type = 'info') {
      const stack = $('toastStack');
      while (stack.children.length >= 3) stack.firstElementChild.remove();
      const el = document.createElement('div');
      el.className = `toast-item ${type}`;
      el.textContent = text;
      stack.append(el);
      setTimeout(() => {
        el.classList.add('is-leaving');
        el.addEventListener('animationend', () => el.remove(), { once: true });
        setTimeout(() => el.remove(), 260);
      }, 2400);
    },
    confirm({ title = '确认操作', body = '', okText = '确定', cancelText = '取消', danger = false, alertOnly = false }) {
      return new Promise(resolve => {
        const dlg = $('confirmDialog');
        const okBtn = $('confirmOk');
        const cancelBtn = $('confirmCancel');
        $('confirmTitle').textContent = title;
        $('confirmBody').textContent = body;
        okBtn.textContent = okText;
        okBtn.className = 'mini-btn ' + (danger ? 'danger-solid' : 'sky');
        cancelBtn.textContent = cancelText;
        cancelBtn.classList.toggle('hidden', alertOnly);

        const done = val => {
          okBtn.onclick = cancelBtn.onclick = dlg.oncancel = null;
          if (dlg.open) dlg.close();
          resolve(val);
        };
        okBtn.onclick = () => done(true);
        cancelBtn.onclick = () => done(false);
        dlg.oncancel = e => { e.preventDefault(); done(false); };
        dlg.showModal();
        (alertOnly ? okBtn : cancelBtn).focus({ preventScroll: true });
      });
    }
  };

  // ================= 本地偏好持久化 =================
  const isCoarse = () => matchMedia('(pointer: coarse)').matches;
  function getAutoFs() {
    const raw = localStorage.getItem('tank_autofs');
    return raw === null ? isCoarse() : raw === '1';
  }
  function setAutoFs(val) {
    localStorage.setItem('tank_autofs', val ? '1' : '0');
    $('btnAutoFs').classList.toggle('on', val);
    $('btnAutoFs').setAttribute('aria-pressed', String(val));
  }
  function syncMuteBtn() {
    const muted = window.ArenaAudio.isMuted();
    $('btnMute').setAttribute('aria-pressed', String(muted));
    $('btnMute').setAttribute('aria-label', muted ? '音效：已静音' : '音效：开启');
    $('btnMute').title = muted ? '点击开启音效' : '点击静音';
  }

  function formatDuration(sec) {
    const m = Math.floor(sec / 60), s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function showNetBanner(state, text) {
    clearTimeout(netBannerTimer);
    const el = $('netBanner');
    el.dataset.state = state;
    $('netBannerText').textContent = text;
    el.hidden = false;
    if (state === 'online') {
      netBannerTimer = setTimeout(() => { el.hidden = true; }, 1200);
    }
  }

  function clearAutoNext() {
    clearInterval(autoNextTimer);
    autoNextTimer = null;
    $('btnCancelAuto').classList.add('hidden');
  }

  function showView(name) {
    $('viewHome').classList.toggle('hidden', name !== 'home');
    $('viewLobby').classList.toggle('hidden', name !== 'lobby');
    $('viewGame').classList.toggle('hidden', name !== 'game');
    $('btnLeave').classList.toggle('hidden', name === 'home');
    $('btnCopyInvite').classList.toggle('hidden', name === 'home');
    document.body.dataset.view = name;
    document.body.classList.toggle('playing', name === 'game');
    $('btnFullscreen').classList.toggle('hidden', name !== 'game' || !document.fullscreenEnabled);
    if (name !== 'lobby') setMapDrawerOpen(false);
    if (name !== 'game') {
      clearAutoNext();
      $('killFeed').innerHTML = '';
      $('countdownOverlay').hidden = true;
      $('battleTip').hidden = true;
    }
    if (name === 'game') {
      renderer.resize();
      $('arenaCanvas').focus({ preventScroll: true });
    } else if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }

  async function init() {
    window.ArenaAudio.setMuted(localStorage.getItem('tank_muted') === '1');
    syncMuteBtn();
    setAutoFs(getAutoFs());
    if (!document.fullscreenEnabled) $('rowAutoFs').classList.add('hidden');
    $('chkAutoNext').checked = localStorage.getItem('tank_auto_next') === '1';

    meta = await fetch('/api/meta').then(r => r.json());
    if (latestCatalog) meta.aiCatalog = latestCatalog;
    renderPresetOptions();
    renderBossHpOptions();
    renderMapOptions();

    $('inpNickname').value = localStorage.getItem('tank_nick') || '';
    const params = new URLSearchParams(location.search);
    const inviteCode = params.get('room');
    if (inviteCode) $('inpRoomCode').value = inviteCode.toUpperCase().slice(0, 6);
    refreshEntry();
    renderLobby();
  }

  function escapeText(text) {
    return String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  }

  function formatPresetLabel(key, preset) {
    if (preset?.maxBullets && preset?.roundLimit) {
      return `${preset.maxBullets}发 · ${formatDuration(preset.roundLimit)}`;
    }
    return String(preset?.label || key).trim();
  }

  function renderPresetOptions() {
    const sel = $('presetSelect');
    if (!sel || !meta?.presets || sel.options.length > 0) return;
    sel.innerHTML = Object.entries(meta.presets)
      .map(([key, p]) => `<option value="${escapeText(key)}">${escapeText(formatPresetLabel(key, p))}</option>`)
      .join('');
  }

  function renderBossHpOptions() {
    const sel = $('bossHpSelect');
    if (!sel || sel.options.length > 0) return;
    const opts = [];
    for (let hp = 2; hp <= 30; hp++) {
      opts.push(`<option value="${hp}">${hp} HP</option>`);
    }
    sel.innerHTML = opts.join('');
  }

  function parseMapInfo(map) {
    const raw = String(map?.name || '');
    const shortName = raw.split(' (')[0] || raw;
    const cells = map?.cells || 8;
    const tagMatch = raw.match(/·\s*([^)]+)\)/);
    let tag = tagMatch ? tagMatch[1].trim() : '';
    tag = tag.replace('推荐8人', '推荐').replace('8人大会战', '大会战').replace('四向对称', '对称');
    return {
      shortName,
      sizeText: `${cells} × ${cells}`,
      sizeCompact: `${cells}×${cells}`,
      tag
    };
  }

  function setMapDrawerOpen(open) {
    const canOpen = Boolean(open && isHost() && (!roomState || roomState.phase === 'LOBBY'));
    mapDrawerOpen = canOpen;
    const sec = $('mapSection');
    const btn = $('mapCurrentBtn');
    const drawer = $('mapDrawer');
    if (!sec || !btn || !drawer) return;
    sec.classList.toggle('is-open', canOpen);
    btn.setAttribute('aria-expanded', String(canOpen));
    drawer.inert = !canOpen;
  }

  function renderMapOptions() {
    const picker = $('mapPicker');
    if (!picker || !meta?.maps) return;
    const curKey = roomState?.settings?.mapKey || Object.keys(meta.maps)[0] || 'D';
    const curMap = meta.maps[curKey];
    if (curMap) {
      const curInfo = parseMapInfo(curMap);
      $('mapCurrentUse')?.setAttribute('href', `#map-${curKey}`);
      if ($('mapCurrentName')) $('mapCurrentName').textContent = curInfo.shortName;
      if ($('mapCurrentSize')) $('mapCurrentSize').textContent = curInfo.sizeText;
      if ($('mapSubTag')) $('mapSubTag').textContent = curInfo.tag;
      if (lastMapKey !== null && lastMapKey !== curKey && $('mapCurrentBtn')) {
        const btn = $('mapCurrentBtn');
        btn.classList.remove('is-switched');
        void btn.offsetWidth;
        btn.classList.add('is-switched');
      }
      lastMapKey = curKey;
    }

    const host = roomState ? isHost() : true;
    if ($('mapCurrentBtn')) $('mapCurrentBtn').disabled = !host;
    if ($('mapSwitchCue')) $('mapSwitchCue').classList.toggle('hidden', !host);
    if (!host && mapDrawerOpen) setMapDrawerOpen(false);

    const othersKey = Object.keys(meta.maps).filter(k => k !== curKey).join(',') + (host ? ':h' : ':g');
    if (picker.dataset.renderedKey === othersKey) return;
    picker.dataset.renderedKey = othersKey;

    picker.innerHTML = Object.entries(meta.maps)
      .filter(([key]) => key !== curKey)
      .map(([key, map], idx) => {
        const info = parseMapInfo(map);
        return `<button class="map-option" type="button" data-map="${escapeText(key)}" style="--stagger:${idx}" ${!host ? 'disabled' : ''} title="${escapeText(info.shortName)} (${info.sizeCompact})">
          <span class="map-thumb-wrap">
            <svg class="map-thumb" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
              <use href="#map-${escapeText(key)}" width="100" height="100"></use>
            </svg>
          </span>
          <span class="map-opt-meta">
            <span class="map-name">${escapeText(info.shortName)}</span>
            <span class="map-size mono">${info.sizeCompact}${info.tag ? ' · ' + escapeText(info.tag) : ''}</span>
          </span>
        </button>`;
      }).join('');
  }

  function tankSvg(color, isBoss, muted = false) {
    const fill = muted ? '#cbd5e1' : color;
    const stroke = muted ? '#94a3b8' : '#1f2937';
    return `<svg aria-hidden="true" width="32" height="32" viewBox="0 0 36 36">
      <rect x="4" y="6" width="6" height="24" rx="2.5" fill="${muted ? '#cbd5e1' : '#334155'}" stroke="${stroke}" stroke-width="2"/>
      <rect x="26" y="6" width="6" height="24" rx="2.5" fill="${muted ? '#cbd5e1' : '#334155'}" stroke="${stroke}" stroke-width="2"/>
      <rect x="8" y="8" width="20" height="20" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="2.2"/>
      <rect x="15" y="1.5" width="6" height="14" rx="2" fill="#f8fafc" stroke="${stroke}" stroke-width="2"/>
      <circle cx="18" cy="19" r="5.5" fill="${fill}" stroke="${stroke}" stroke-width="2"/>
      <circle cx="16.5" cy="17.5" r="1.5" fill="rgba(255,255,255,0.75)"/>
      ${isBoss ? '<text x="18" y="34" text-anchor="middle" font-size="10" fill="#b45309">★</text>' : ''}
    </svg>`;
  }

  function isHost() {
    return roomState?.hostPlayerId === playerId;
  }

  function teamSwatchesHtml(slot, seat) {
    const cur = slot.team || 1;
    return `<div class="team-swatches" role="group" aria-label="席位 ${seat} 阵营">${[1, 2, 3, 4].map(id => {
      const tm = meta.teamMeta[id];
      const active = cur === id;
      return `<button type="button" class="team-dot ${active ? 'active' : ''}" data-action="team" data-team="${id}" style="--swatch:${tm.color}" title="${tm.name}" aria-label="${tm.name}" aria-pressed="${active}">${active ? '✓' : ''}</button>`;
    }).join('')}</div>`;
  }

  function aiSelectHtml(seat, currentAiId, isAddMode) {
    const catalog = Array.isArray(meta?.aiCatalog) ? meta.aiCatalog : [];
    const empty = catalog.length === 0;
    const hasCurrent = !isAddMode && catalog.some(a => a.id === currentAiId);
    const options = [];
    if (isAddMode) {
      options.push(`<option value="" selected disabled>${empty ? '无 AI' : '＋ AI'}</option>`);
    } else if (empty) {
      options.push('<option value="" selected disabled>无 AI</option>');
    } else if (!hasCurrent) {
      options.push('<option value="" selected disabled>重选 AI</option>');
    }
    for (const a of catalog) {
      const selected = !isAddMode && a.id === currentAiId ? ' selected' : '';
      options.push(`<option value="${escapeText(a.id)}"${selected}>${escapeText(a.name)}</option>`);
    }
    const cls = isAddMode
      ? 'arena-select slot-select slot-add-select'
      : `arena-select slot-select slot-ai-select${!hasCurrent ? ' is-invalid' : ''}`;
    const label = isAddMode ? `为席位 ${seat} 添加 AI` : `选择席位 ${seat} 的 AI`;
    return `<select class="${cls}" data-field="aiId" aria-label="${label}"${empty ? ' disabled' : ''}>${options.join('')}</select>`;
  }

  function slotCard(s) {
    const seat = s.index + 1;
    const host = isHost();
    if (s.type === 'CLOSED') {
      return host
        ? `<button class="slot-card type-closed" data-action="reopen" data-slot="${s.index}" type="button">＋ 开启 #${seat}</button>`
        : `<div class="slot-card type-closed" data-slot="${s.index}">#${seat} 关闭</div>`;
    }
    const ai = s.type === 'AI';
    const open = s.type === 'OPEN';
    const me = s.playerId === playerId;
    const team = roomState.settings.mode !== 'ffa' && meta.teamMeta[s.team || 1];
    const color = team ? team.color : meta.slotColors[s.index].color;
    const catalog = Array.isArray(meta.aiCatalog) ? meta.aiCatalog : [];
    const name = ai ? (catalog.find(a => a.id === s.aiId)?.name || '重选 AI') : s.nickname;
    const teamControl = team && host && !open ? teamSwatchesHtml(s, seat) : '';
    let footHtml = '';
    if (host && open) {
      footHtml = `<div class="slot-foot">${aiSelectHtml(seat, null, true)}<button class="icon-btn del" data-action="close" type="button" aria-label="关闭席位 ${seat}" title="关闭空位">×</button></div>`;
    } else if (host) {
      const rightBtns = [
        `<button class="icon-btn ${s.isBoss ? 'boss-on' : ''}" data-action="boss" type="button" aria-pressed="${s.isBoss}" aria-label="席位 ${seat} 设为 Boss" title="设为 Boss">★</button>`
      ];
      if (!me) {
        rightBtns.push(`<button class="icon-btn del" data-action="${ai ? 'remove' : 'kick'}" type="button" aria-label="移除席位 ${seat}" title="移除">×</button>`);
      }
      footHtml = `<div class="slot-foot">${teamControl}<div class="slot-actions-right">${rightBtns.join('')}</div></div>`;
    }
    const seatBadge = `<span class="seat-num mono">#${seat}</span>`;
    const nameNode = host && ai
      ? aiSelectHtml(seat, s.aiId, false)
      : open
        ? `<span class="slot-open-cta">＋ 入座</span>`
        : `<strong class="slot-name">${escapeText(name || 'AI')}</strong>`;
    const teamTag = !host && team && !open ? `<span class="team-pill" style="--swatch:${team.color}">${escapeText(team.name)}</span>` : '';
    const header = `${tankSvg(color, s.isBoss, open)}
      <span class="slot-info">${nameNode}</span>`;
    const dragAttr = host ? 'draggable="true"' : '';
    const grip = host ? '<span class="drag-grip" aria-hidden="true" title="拖动交换位置">⋮⋮</span>' : '';
    return `<article class="slot-card ${open ? 'type-open' : ''} ${me ? 'is-me' : ''} ${s.isBoss ? 'is-boss' : ''}" data-slot="${s.index}" data-kind="${s.type}" ${dragAttr}>
      ${open
        ? `<button class="slot-top seat-claim" data-action="claim" type="button" aria-label="入座席位 ${seat}">${header}${seatBadge}</button>`
        : `<div class="slot-top">${header}<div class="seat-tags">${teamTag}${me ? '<span class="tag me">你</span>' : ''}${s.playerId === roomState.hostPlayerId && s.playerId ? '<span class="tag host">房主</span>' : ''}${ai && !host ? '<span class="tag ai">AI</span>' : ''}${s.isBoss ? '<span class="tag boss">BOSS</span>' : ''}${seatBadge}</div>${grip}</div>`}
      ${footHtml}
    </article>`;
  }

  function renderLobby() {
    if (!roomState || !meta) return;
    const host = isHost(), { settings, slots } = roomState;
    const catalog = Array.isArray(meta.aiCatalog) ? meta.aiCatalog : [];
    const spectators = Array.isArray(roomState.spectators) ? roomState.spectators : [];
    const maxSpectators = Math.max(1, Number(roomState.maxSpectators) || 3);
    const spectatorsFull = spectators.length >= maxSpectators;
    const active = slots.filter(s => s.type === 'AI' || s.type === 'HUMAN');
    const unavailable = active.some(s => s.type === 'AI' && !catalog.some(a => a.id === s.aiId));
    const canStart = !unavailable && active.length >= 2 && (settings.mode === 'ffa' || new Set(active.map(s => s.team || 1)).size >= 2);
    const seated = slots.some(s => s.playerId === playerId);
    const firstOpenSlot = slots.find(s => s.type === 'OPEN');

    $('lobbyCode').textContent = roomState.code;
    const countText = active.length + ' / ' + slots.length;
    const countBadge = $('activeCountBadge');
    if (countBadge.textContent !== countText) {
      countBadge.textContent = countText;
      countBadge.classList.remove('bump');
      void countBadge.offsetWidth;
      countBadge.classList.add('bump');
    }

    const spectateBtn = $('btnSpectate');
    if (!seated) {
      spectateBtn.textContent = firstOpenSlot ? '参战' : '观战中';
      spectateBtn.disabled = !firstOpenSlot;
      spectateBtn.classList.toggle('sky', Boolean(firstOpenSlot));
      spectateBtn.title = firstOpenSlot ? '回到空闲参战席' : '当前无空闲参战席';
    } else {
      spectateBtn.textContent = spectatorsFull ? '观战满' : '观战';
      spectateBtn.disabled = spectatorsFull;
      spectateBtn.classList.remove('sky');
      spectateBtn.title = spectatorsFull ? `观战已满 (${spectators.length}/${maxSpectators})` : '切换到观战席';
    }

    $('btnFillAi').hidden = $('btnClearAi').hidden = !host;
    $('btnFillAi').disabled = !firstOpenSlot || catalog.length === 0;
    $('btnClearAi').disabled = !slots.some(s => s.type === 'AI' && !(s.isBoss && settings.mode === 'boss'));
    $('btnStartGame').disabled = !host || !canStart || !socket.connected;
    $('btnStartGame').textContent = host ? '开始对战' : '等待开战';
    $('startHint').textContent = !socket.connected ? '重连中…'
      : !host ? (seated ? '' : '点空位可入座')
      : unavailable ? '请更换下架 AI'
      : active.length < 2 ? '差 1 人开战'
      : !canStart ? '需分属两队'
      : '';

    renderPresetOptions();
    renderBossHpOptions();
    renderMapOptions();
    $('modeSelect').value = settings.mode;
    $('modeSelect').disabled = !host;
    $('modeSelect').title = MODE_DESC[settings.mode] || '';
    $('presetSelect').value = settings.presetKey;
    $('presetSelect').disabled = !host;

    const hasBoss = settings.mode === 'boss' || active.some(s => s.isBoss);
    $('contextOptions').classList.toggle('hidden', !hasBoss && settings.mode === 'ffa');
    $('rowFriendlyFire').classList.toggle('hidden', settings.mode === 'ffa');
    $('rowBossHp').classList.toggle('hidden', !hasBoss);
    $('bossHpSelect').value = String(settings.bossHp);
    $('bossHpSelect').disabled = !host;
    $('btnFriendlyFire').classList.toggle('on', Boolean(settings.friendlyFire));
    $('btnFriendlyFire').setAttribute('aria-pressed', String(Boolean(settings.friendlyFire)));
    $('btnFriendlyFire').disabled = !host;

    // 席位渲染：2 个及以上已关闭席位折叠为一条展开栏
    const grid = $('slotGrid');
    const closedSlots = slots.filter(s => s.type === 'CLOSED');
    const collapseClosed = closedSlots.length >= 2;
    const items = [];
    for (const slot of slots) {
      if (collapseClosed && slot.type === 'CLOSED') continue;
      items.push({ key: 'slot-' + slot.index, html: slotCard(slot) });
    }
    if (collapseClosed) {
      const firstClosed = closedSlots[0].index;
      const barHtml = host
        ? `<button class="slot-card type-closed collapsed-bar" data-action="reopen" data-slot="${firstClosed}" type="button">＋ 开启空位 (${closedSlots.length})</button>`
        : `<div class="slot-card type-closed collapsed-bar">${closedSlots.length} 个席位未开放</div>`;
      items.push({ key: 'closed-bar', html: barHtml });
    }

    while (grid.children.length > items.length) grid.lastElementChild.remove();
    items.forEach((item, i) => {
      const old = grid.children[i];
      if (old?.slotMarkup === item.html) return;
      const focus = old?.contains(document.activeElement) && document.activeElement.dataset;
      const tpl = document.createElement('template');
      tpl.innerHTML = item.html.trim();
      const card = tpl.content.firstElementChild;
      card.slotMarkup = item.html;
      if (old) {
        card.classList.add('is-entering');
        card.addEventListener('animationend', () => card.classList.remove('is-entering'), { once: true });
        old.replaceWith(card);
      } else {
        grid.append(card);
      }
      if (focus) {
        const field = focus.field || focus.action;
        const next = field && card.querySelector(`[data-field="${field}"],[data-action="${field}"]`);
        (next || (card.matches('button') ? card : card.querySelector('button,select')))?.focus({ preventScroll: true });
      }
    });

    // 固定 1/2/3 号观战席（支持自由点击换位 + 房主拖拽换位）
    const specBadge = $('spectatorCountBadge');
    const specCountText = `${spectators.length} / ${maxSpectators}`;
    if (specBadge.textContent !== specCountText) {
      specBadge.textContent = specCountText;
      specBadge.classList.remove('bump');
      void specBadge.offsetWidth;
      specBadge.classList.add('bump');
    }
    specBadge.classList.toggle('is-full', spectatorsFull);

    const specBySlot = new Map();
    spectators.forEach((sp, fallbackIdx) => {
      const idx = Number.isInteger(sp.spectatorSlot) ? sp.spectatorSlot : fallbackIdx;
      if (idx >= 0 && idx < maxSpectators && !specBySlot.has(idx)) specBySlot.set(idx, sp);
    });

    const nextSpectatorMap = new Map();
    $('spectatorGrid').innerHTML = Array.from({ length: maxSpectators }, (_, idx) => {
      const spec = specBySlot.get(idx);
      const numBadge = `<span class="spec-num mono">#${idx + 1}</span>`;
      if (spec) {
        nextSpectatorMap.set(idx, spec.playerId);
        const justLanded = prevSpectatorMap.get(idx) !== spec.playerId;
        const isMe = spec.playerId === playerId;
        const isRoomHost = spec.playerId === roomState.hostPlayerId;
        const tags = `${isMe ? '<span class="tag me">你</span>' : ''}${isRoomHost ? '<span class="tag host">房主</span>' : ''}`;
        const dragAttr = host ? 'draggable="true"' : '';
        const grip = host ? '<span class="drag-grip" aria-hidden="true" title="拖动交换位置">⋮⋮</span>' : '';
        return `<div class="spectator-seat is-occupied ${isMe ? 'is-me' : ''} ${justLanded ? 'is-landing' : ''}" data-spec-slot="${idx}" ${dragAttr}>
          ${numBadge}
          <strong class="spectator-name">${escapeText(spec.nickname || '指挥官')}</strong>
          ${tags ? `<span class="spectator-tags">${tags}</span>` : ''}
          ${grip}
        </div>`;
      }
      const actionLabel = seated ? '观战' : '换位';
      return `<button class="spectator-seat is-empty" data-action="spectate" data-spec-slot="${idx}" type="button" aria-label="切换到观战位 ${idx + 1}">
        ${numBadge}
        <span class="spectator-cta">＋ ${actionLabel}</span>
      </button>`;
    }).join('');
    prevSpectatorMap = nextSpectatorMap;
  }

  function updateSlot(slotIndex, patch) {
    if (isHost()) socket.emit('room:updateSlot', { slotIndex, patch });
  }
  function updateSettings(patch) {
    if (isHost()) socket.emit('room:updateSettings', patch);
  }

  // 席位点击与阵营切换
  $('slotGrid').onclick = async e => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const hostEl = btn.closest('[data-slot]');
    if (!hostEl) return;
    const i = Number(hostEl.dataset.slot), slot = roomState.slots[i];
    switch (btn.dataset.action) {
      case 'claim':
        window.ArenaAudio.playSound('switch');
        socket.emit('room:claimSeat', { slotIndex: i });
        break;
      case 'reopen': case 'remove': updateSlot(i, { type: 'OPEN', isBoss: false }); break;
      case 'close': updateSlot(i, { type: 'CLOSED', isBoss: false }); break;
      case 'boss': updateSlot(i, { isBoss: !slot.isBoss }); break;
      case 'team': updateSlot(i, { team: Number(btn.dataset.team) }); break;
      case 'kick': {
        const ok = await ui.confirm({
          title: '移出玩家',
          body: `确定将 ${slot.nickname} 移出房间？`,
          okText: '移出',
          danger: true
        });
        if (ok) updateSlot(i, { kick: true });
        break;
      }
    }
  };
  $('slotGrid').onchange = e => {
    const field = e.target.dataset.field;
    if (!field || !roomState || !isHost()) return;
    const hostEl = e.target.closest('[data-slot]');
    if (!hostEl) return;
    const i = Number(hostEl.dataset.slot);
    const slot = roomState.slots[i];
    if (!slot) return;
    if (field === 'aiId') {
      const aiId = e.target.value;
      if (!aiId) return;
      if (slot.type === 'OPEN') updateSlot(i, { type: 'AI', aiId });
      else if (slot.type === 'AI' && aiId !== slot.aiId) updateSlot(i, { aiId });
      return;
    }
    updateSlot(i, {
      [field]: field === 'team' ? Number(e.target.value) : e.target.value
    });
  };

  // 房主拖拽席位交换位置（支持参战席 ↔ 参战席、观战席 ↔ 观战席、真人参战席 ↔ 观战席）
  const rosterPanel = document.querySelector('.panel.roster');
  function resolveSeatEndpoint(target) {
    const slotCardEl = target.closest('.slot-card[data-slot]');
    if (slotCardEl && !slotCardEl.classList.contains('type-closed')) {
      const idx = Number(slotCardEl.dataset.slot);
      return { el: slotCardEl, area: 'slot', index: idx, kind: roomState?.slots?.[idx]?.type || 'OPEN' };
    }
    const specEl = target.closest('.spectator-seat[data-spec-slot]');
    if (specEl) {
      const idx = Number(specEl.dataset.specSlot);
      const occupied = specEl.classList.contains('is-occupied');
      return { el: specEl, area: 'spectator', index: idx, kind: occupied ? 'HUMAN' : 'OPEN' };
    }
    return null;
  }
  function canDropEndpoint(src, dst) {
    if (!src || !dst) return false;
    if (src.area === dst.area && src.index === dst.index) return false;
    if (src.area === 'slot' && dst.area === 'slot') return true;
    if (src.area === 'spectator' && dst.area === 'spectator') return src.kind === 'HUMAN';
    if (src.area === 'slot' && dst.area === 'spectator') return src.kind === 'HUMAN';
    if (src.area === 'spectator' && dst.area === 'slot') {
      if (src.kind !== 'HUMAN') return false;
      if (roomState?.settings?.mode === 'boss' && dst.index === 0 && roomState?.slots?.[0]?.isBoss) return false;
      return true;
    }
    return false;
  }
  function clearDragStyles() {
    document.querySelectorAll('.is-dragging, .is-drag-over').forEach(el => el.classList.remove('is-dragging', 'is-drag-over'));
  }

  rosterPanel.ondragstart = e => {
    if (!isHost()) return;
    if (e.target.closest('select')) {
      e.preventDefault();
      return;
    }
    const ep = resolveSeatEndpoint(e.target);
    if (!ep || (ep.area === 'spectator' && ep.kind !== 'HUMAN')) {
      e.preventDefault();
      return;
    }
    dragSource = { area: ep.area, index: ep.index, kind: ep.kind };
    ep.el.classList.add('is-dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `${ep.area}:${ep.index}`);
  };
  rosterPanel.ondragover = e => {
    if (!dragSource || !isHost()) return;
    const dst = resolveSeatEndpoint(e.target);
    if (!canDropEndpoint(dragSource, dst)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    document.querySelectorAll('.is-drag-over').forEach(el => { if (el !== dst.el) el.classList.remove('is-drag-over'); });
    dst.el.classList.add('is-drag-over');
  };
  rosterPanel.ondragleave = e => {
    const over = e.target.closest('.is-drag-over');
    if (over && !over.contains(e.relatedTarget)) over.classList.remove('is-drag-over');
  };
  rosterPanel.ondrop = e => {
    if (!dragSource || !isHost()) return;
    const dst = resolveSeatEndpoint(e.target);
    if (!canDropEndpoint(dragSource, dst)) return;
    e.preventDefault();
    window.ArenaAudio.playSound('switch');
    socket.emit('room:swapSeats', {
      from: { area: dragSource.area, index: dragSource.index },
      to: { area: dst.area, index: dst.index }
    });
    dragSource = null;
    clearDragStyles();
  };
  rosterPanel.ondragend = () => {
    dragSource = null;
    clearDragStyles();
  };

  $('modeSelect').onchange = e => {
    if (!roomState || !isHost()) return;
    const mode = e.target.value;
    if (mode && mode !== roomState.settings.mode) updateSettings({ mode });
  };
  $('presetSelect').onchange = e => {
    if (!roomState || !isHost()) return;
    const presetKey = e.target.value;
    if (presetKey && presetKey !== roomState.settings.presetKey) updateSettings({ presetKey });
  };
  $('mapCurrentBtn').onclick = () => {
    if (!isHost() || !roomState) return;
    setMapDrawerOpen(!mapDrawerOpen);
  };
  $('mapPicker').onclick = e => {
    const btn = e.target.closest('button[data-map]');
    if (!btn || btn.disabled || !roomState) return;
    const mapKey = btn.dataset.map;
    setMapDrawerOpen(false);
    if (mapKey && mapKey !== roomState.settings.mapKey) {
      window.ArenaAudio.playSound('switch');
      updateSettings({ mapKey });
    }
  };
  document.addEventListener('click', e => {
    if (!mapDrawerOpen) return;
    const sec = $('mapSection');
    if (sec && !sec.contains(e.target)) setMapDrawerOpen(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && mapDrawerOpen) {
      setMapDrawerOpen(false);
      $('mapCurrentBtn')?.focus({ preventScroll: true });
    }
  });
  $('bossHpSelect').onchange = e => {
    if (!roomState || !isHost()) return;
    const bossHp = Number(e.target.value);
    if (Number.isInteger(bossHp) && bossHp >= 2 && bossHp <= 30 && bossHp !== roomState.settings.bossHp) {
      updateSettings({ bossHp });
    }
  };
  $('btnFriendlyFire').onclick = () => updateSettings({ friendlyFire: !roomState.settings.friendlyFire });
  $('btnAutoFs').onclick = () => setAutoFs(!getAutoFs());
  $('btnFillAi').onclick = () => roomState.slots.filter(s => s.type === 'OPEN').forEach(s => updateSlot(s.index, { type: 'AI' }));
  $('btnClearAi').onclick = () => roomState.slots.filter(s => s.type === 'AI' && !(s.isBoss && roomState.settings.mode === 'boss'))
    .forEach(s => updateSlot(s.index, { type: 'OPEN', isBoss: false }));
  document.querySelectorAll('.lobby-tabs button').forEach(btn => btn.onclick = () => {
    $('viewLobby').dataset.pane = btn.dataset.pane;
    document.querySelectorAll('.lobby-tabs button').forEach(b => {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-pressed', String(b === btn));
    });
  });

  // ================= 对战 HUD / 弹药 / 击杀播报 / 倒计时 =================
  function updateAmmoHud(justFired = false) {
    const wrap = $('hudAmmo');
    if (!myTank || !myTank.alive || !myTank.maxBullets) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');
    let active = 0;
    for (const b of bullets) if (b[4] === myTank.slot) active++;
    const maxB = myTank.maxBullets;
    const rem = Math.max(0, maxB - active);
    const key = `${rem}/${maxB}`;
    if (key !== lastAmmoKey || justFired) {
      lastAmmoKey = key;
      const dots = $('hudAmmoDots');
      if (dots.children.length !== maxB) {
        dots.innerHTML = Array.from({ length: maxB }, () => '<span class="ammo-dot"></span>').join('');
      }
      const cdMs = Math.round((myTank.fireCooldown || 0.24) * 1000);
      Array.from(dots.children).forEach((dot, idx) => {
        const spent = idx >= rem;
        dot.classList.toggle('spent', spent);
        dot.classList.remove('reloading');
        if (justFired && idx === rem) {
          dot.style.setProperty('--cd', cdMs + 'ms');
          void dot.offsetWidth;
          dot.classList.add('reloading');
        }
      });
      $('hudAmmoCount').textContent = key;
      wrap.classList.toggle('is-empty', rem === 0);
    }
  }

  function pushKillFeed(victimSlot, killerSlot) {
    const victim = tankStates.find(t => t.slot === victimSlot);
    if (!victim) return;
    const killer = killerSlot >= 0 ? tankStates.find(t => t.slot === killerSlot) : null;
    const selfKill = !killer || killer.slot === victim.slot;
    const isMine = (myTank && (victim.slot === myTank.slot || (killer && killer.slot === myTank.slot)));

    const feed = $('killFeed');
    while (feed.children.length >= 4) feed.firstElementChild.remove();
    const item = document.createElement('div');
    item.className = 'kill-item' + (isMine ? ' is-mine' : '');
    const vName = victim.isMe ? '你' : escapeText(victim.name);
    if (selfKill) {
      item.innerHTML = `<span class="kill-dot" style="--c:${victim.color}"></span><span>${vName}</span><span class="kill-verb">被自己的子弹击破</span>`;
    } else {
      const kName = killer.isMe ? '你' : escapeText(killer.name);
      item.innerHTML = `<span class="kill-dot" style="--c:${killer.color}"></span><span>${kName}</span><span class="kill-verb">击破</span><span class="kill-dot" style="--c:${victim.color}"></span><span>${vName}</span>`;
    }
    feed.append(item);
    setTimeout(() => {
      item.classList.add('is-leaving');
      item.addEventListener('animationend', () => item.remove(), { once: true });
      setTimeout(() => item.remove(), 260);
    }, 4000);
  }

  function showCountdown(seconds) {
    clearTimeout(countdownTimer);
    const ov = $('countdownOverlay');
    const num = $('countdownNum');
    if (seconds > 0) {
      ov.hidden = false;
      num.className = 'countdown-num';
      num.textContent = String(seconds);
      void num.offsetWidth;
      window.ArenaAudio.playSound('tick');
    } else if (!ov.hidden) {
      num.className = 'countdown-num is-go';
      num.textContent = '开战！';
      void num.offsetWidth;
      window.ArenaAudio.playSound('go');
      countdownTimer = setTimeout(() => {
        num.classList.add('is-leaving');
        countdownTimer = setTimeout(() => { ov.hidden = true; }, 240);
      }, 600);
    }
  }

  function maybeShowBattleTip() {
    if (localStorage.getItem('tank_seen_tip') === '1') return;
    localStorage.setItem('tank_seen_tip', '1');
    clearTimeout(tipTimer);
    $('battleTip').hidden = false;
    tipTimer = setTimeout(() => { $('battleTip').hidden = true; }, 3800);
  }

  function updateHud() {
    if (!gameMeta) return;
    const status = !socket.connected ? '重连中…' : !myTank ? '观战中' : myTank.alive ? '' : '已阵亡 · 观战中';
    const statusEl = $('playerStatus');
    if (statusEl.textContent !== status) statusEl.textContent = status;
    statusEl.classList.toggle('hidden', !status);
    statusEl.dataset.out = String(!myTank?.alive);
    const activeDrive = Boolean(myTank?.alive && socket.connected);
    $('controlBar').classList.toggle('hidden', !activeDrive);
    $('touchOverlay').classList.toggle('hidden', !activeDrive);
    const tenths = Math.round(Math.max(0, gameMeta.roundLimit - roundTime) * 10);
    const m = Math.floor(tenths / 600), s = ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
    $('hudTimer').textContent = `${m}:${s}`;
    updateAmmoHud(false);
    $('hudTanks').innerHTML = tankStates.map(t => `
      <div class="hud-row ${t.alive ? '' : 'is-dead'}">
        <span class="hud-name" style="--tank-color:${t.color}">${t.isMe ? '你 · ' : t.isBoss ? '★ ' : ''}${escapeText(t.name)}</span>
        <span class="hud-stat mono">${t.alive ? (t.maxHp > 1 ? `HP ${t.hp}/${t.maxHp} · ` : '') : '✕ · '}${t.kills} 破</span>
      </div>`).join('');
  }

  // ================= 首页入口与房间交互 =================
  let entering = false;
  let activeEnterBtn = null;

  function refreshEntry() {
    const codeLen = $('inpRoomCode').value.trim().length;
    const blocked = !meta || !socket.connected || entering;
    $('btnCreateRoom').disabled = blocked;
    $('btnJoinRoom').disabled = blocked || codeLen !== 6;

    for (const [btn, label] of [[$('btnCreateRoom'), '创建房间'], [$('btnJoinRoom'), '加入']]) {
      const loading = entering && activeEnterBtn === btn;
      btn.classList.toggle('is-loading', loading);
      btn.textContent = loading ? '连接中' : label;
    }
  }

  function enterRoom(join, triggerBtn = null) {
    if (entering || !meta || !socket.connected) return;
    const code = $('inpRoomCode').value.trim().toUpperCase();
    if (join && code.length !== 6) return;
    window.ArenaAudio.unlockAudio();
    const nickname = $('inpNickname').value.trim() || '指挥官';
    localStorage.setItem('tank_nick', nickname);
    entering = true;
    activeEnterBtn = triggerBtn || (join ? $('btnJoinRoom') : $('btnCreateRoom'));
    refreshEntry();
    $('homeError').classList.add('hidden');
    socket.timeout(6500).emit(join ? 'room:join' : 'room:create', { code, playerId, nickname }, (err, res) => {
      entering = false;
      activeEnterBtn = null;
      refreshEntry();
      if (res?.ok) {
        history.replaceState(null, '', '?room=' + res.code);
      } else {
        const msg = err ? '未收到服务器回复，请重试' : res?.error || '进入房间失败';
        $('homeError').textContent = msg;
        $('homeError').classList.remove('hidden');
        ui.toast(msg, 'error');
      }
    });
  }

  $('btnRandNick').onclick = () => {
    const cur = $('inpNickname').value.trim();
    const pool = RANDOM_NICKS.filter(n => n !== cur);
    const inp = $('inpNickname');
    inp.value = pool[Math.floor(Math.random() * pool.length)];
    const btn = $('btnRandNick');
    btn.classList.remove('is-spinning');
    inp.classList.remove('is-popped');
    void btn.offsetWidth;
    btn.classList.add('is-spinning');
    inp.classList.add('is-popped');
    inp.focus();
  };
  $('btnCreateRoom').onclick = () => enterRoom(false, $('btnCreateRoom'));
  $('btnJoinRoom').onclick = () => enterRoom(true, $('btnJoinRoom'));
  $('inpRoomCode').oninput = e => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    refreshEntry();
  };
  for (const id of ['inpRoomCode', 'inpNickname']) {
    $(id).onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) enterRoom(id === 'inpRoomCode' || Boolean($('inpRoomCode').value));
    };
  }

  let copyTimer;
  $('btnCopyInvite').onclick = async () => {
    const url = location.origin + '/?room=' + roomState.code;
    try {
      await navigator.clipboard.writeText(url);
      clearTimeout(copyTimer);
      $('btnCopyInvite').classList.add('copied');
      $('copyTag').textContent = '已复制 ✓';
      ui.toast('链接已复制', 'success');
      copyTimer = setTimeout(() => {
        $('btnCopyInvite').classList.remove('copied');
        $('copyTag').textContent = '复制';
      }, 1800);
    } catch {
      $('inviteLink').value = url;
      $('inviteDialog').showModal();
      $('inviteLink').select();
    }
  };

  $('btnSpectate').onclick = () => {
    if (!roomState) return;
    const seated = roomState.slots.some(s => s.playerId === playerId);
    window.ArenaAudio.playSound('switch');
    if (!seated) {
      const openSlot = roomState.slots.find(s => s.type === 'OPEN');
      if (openSlot) socket.emit('room:claimSeat', { slotIndex: openSlot.index });
    } else {
      socket.emit('room:claimSeat', { slotIndex: -1 });
    }
  };
  $('spectatorGrid').onclick = e => {
    const btn = e.target.closest('button[data-action="spectate"]');
    if (!btn) return;
    const specIdx = Number(btn.dataset.specSlot);
    window.ArenaAudio.playSound('switch');
    socket.emit('room:claimSeat', {
      slotIndex: -1,
      spectatorSlot: Number.isInteger(specIdx) ? specIdx : undefined
    });
  };
  $('btnLeave').onclick = async () => {
    if (roomState?.phase === 'PLAYING') {
      const ok = await ui.confirm({
        title: '退出当前对战',
        body: '当前正在对战中，确定退出并返回首页？',
        okText: '退出',
        danger: true
      });
      if (!ok) return;
    }
    location.href = location.origin;
  };
  $('btnMute').onclick = () => {
    const muted = window.ArenaAudio.toggleMute();
    localStorage.setItem('tank_muted', muted ? '1' : '0');
    syncMuteBtn();
    ui.toast(muted ? '已静音' : '已开启音效', 'info');
  };

  function enterFullscreen() {
    if (document.fullscreenEnabled && !document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  }
  function syncFsBtn() {
    const isFs = Boolean(document.fullscreenElement);
    $('btnFullscreen').dataset.fs = String(isFs);
    $('btnFullscreen').setAttribute('aria-label', isFs ? '退出全屏' : '进入全屏');
    $('btnFullscreen').title = isFs ? '退出全屏' : '进入全屏';
  }
  $('btnFullscreen').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else enterFullscreen();
    $('arenaCanvas').focus({ preventScroll: true });
  };
  document.addEventListener('fullscreenchange', () => {
    syncFsBtn();
    renderer.resize();
  });

  $('btnStartGame').onclick = () => {
    if (getAutoFs() && roomState.slots.filter(s => s.type === 'AI' || s.type === 'HUMAN').length >= 2) enterFullscreen();
    window.ArenaAudio.unlockAudio();
    socket.emit('room:start', {}, res => {
      if (res && !res.ok) {
        showView('lobby');
        ui.toast(res.error, 'error');
      } else {
        $('lobbyError').classList.add('hidden');
      }
    });
  };
  function requestRematch() {
    socket.emit('room:start', {}, res => {
      if (res && !res.ok) {
        socket.emit('room:returnLobby');
        ui.toast(res.error, 'error');
      }
    });
  }
  $('btnPlayAgain').onclick = () => { clearAutoNext(); requestRematch(); };
  $('btnBackLobby').onclick = () => { clearAutoNext(); socket.emit('room:returnLobby'); };
  $('chkAutoNext').onchange = () => {
    localStorage.setItem('tank_auto_next', $('chkAutoNext').checked ? '1' : '0');
    if ($('chkAutoNext').checked) startAutoNextCountdown();
    else {
      clearAutoNext();
      $('autoNextText').textContent = '10s 后下一局';
    }
  };
  $('btnCancelAuto').onclick = () => {
    $('chkAutoNext').checked = false;
    localStorage.setItem('tank_auto_next', '0');
    clearAutoNext();
    $('autoNextText').textContent = '已取消';
  };

  function startAutoNextCountdown() {
    clearAutoNext();
    autoNextSec = 10;
    $('autoNextText').textContent = `${autoNextSec}s 后下一局`;
    $('btnCancelAuto').classList.remove('hidden');
    autoNextTimer = setInterval(() => {
      autoNextSec--;
      if (autoNextSec <= 0) {
        clearAutoNext();
        if (isHost() && roomState?.phase === 'ROUND_OVER') requestRematch();
      } else {
        $('autoNextText').textContent = `${autoNextSec}s 后下一局`;
      }
    }, 1000);
  }

  // ================= Socket 监听 =================
  socket.on('ai:catalog', entries => {
    latestCatalog = entries;
    if (meta) meta.aiCatalog = entries;
    if (roomState?.phase === 'LOBBY') renderLobby();
  });
  socket.on('room:state', state => {
    roomState = state;
    if (state.phase === 'LOBBY') {
      $('lobbyError').classList.add('hidden');
      $('roundOverlay').classList.add('hidden');
      clearAutoNext();
      showView('lobby');
      renderLobby();
    }
  });

  socket.on('room:error', message => {
    ui.toast(message, 'error');
  });

  socket.on('disconnect', () => {
    wasDisconnected = true;
    showNetBanner('offline', '连接中断，正在重连');
    refreshEntry();
    resetInput();
    renderLobby();
    updateHud();
  });

  socket.on('connect', () => {
    if (wasDisconnected) {
      wasDisconnected = false;
      showNetBanner('online', '已重新连接');
    }
    refreshEntry();
    if (roomState) {
      socket.emit('room:join', {
        code: roomState.code, playerId, nickname: localStorage.getItem('tank_nick')
      }, res => {
        if (!res?.ok) {
          roomState = gameMeta = myTank = null;
          showView('home');
          ui.toast(res?.error || '房间已关闭', 'warn');
        }
      });
    }
  });

  socket.on('room:kicked', async ({ reason }) => {
    await ui.confirm({ title: '已离开房间', body: reason || '你已被移出房间', okText: '返回首页', alertOnly: true });
    location.href = location.origin;
  });

  socket.on('game:start', payload => {
    gameMeta = payload;
    roundTime = 0;
    bullets = [];
    lastAmmoKey = '';
    clearAutoNext();
    resetInput();
    tankStates = payload.tanks.map(t => ({
      ...t, isMe: t.type === 'HUMAN' && t.playerId === playerId,
      tx: t.x, ty: t.y, tAngle: t.angle, kills: 0, invuln: false
    }));
    myTank = tankStates.find(t => t.isMe);
    $('killFeed').innerHTML = '';
    renderer.setMap(payload.mapKey, payload.cells, payload.walls);
    $('roundOverlay').classList.add('hidden');
    showView('game');
    if (getAutoFs() && !document.fullscreenElement) enterFullscreen();
    showCountdown(payload.ready);
    maybeShowBattleTip();
    updateHud();
  });

  socket.on('game:ready', showCountdown);

  socket.on('game:snapshot', snap => {
    roundTime = snap.t;
    bullets = snap.bullets;
    for (const row of snap.tanks) {
      const t = tankStates.find(x => x.slot === row[0]);
      if (!t) continue;
      if (t.x === 0 && t.y === 0) { t.x = row[1]; t.y = row[2]; t.angle = row[3]; }
      t.tx = row[1]; t.ty = row[2]; t.tAngle = row[3];
      t.hp = row[4]; t.alive = Boolean(row[5]); t.kills = row[6]; t.invuln = Boolean(row[7]);
    }
    let myFired = false;
    if (snap.events && snap.events.length) {
      renderer.pushEvents(snap.events);
      for (const ev of snap.events) {
        if (ev[0] === 'f' && myTank && ev[1] === myTank.slot) myFired = true;
        else if (ev[0] === 'k') pushKillFeed(ev[1], ev[5] ?? -1);
      }
    }
    updateHud();
    if (myFired) updateAmmoHud(true);
  });

  socket.on('game:over', res => {
    $('ovWinner').textContent = res.winnerText;
    $('ovDuration').textContent = `耗时 ${res.duration}s`;

    // 排序：存活优先，其次按击破数降序
    const sorted = [...res.stats].sort((a, b) => (Number(b.alive) - Number(a.alive)) || (b.kills - a.kills));
    const maxKills = Math.max(0, ...sorted.map(s => s.kills));
    const myStat = myTank ? sorted.find(s => s.slot === myTank.slot) : null;

    const summaryEl = $('ovMySummary');
    if (myStat) {
      const rank = sorted.indexOf(myStat) + 1;
      summaryEl.textContent = `第 ${rank} 名 · ${myStat.kills} 击破`;
      summaryEl.classList.remove('hidden');
    } else {
      summaryEl.textContent = '观战';
      summaryEl.classList.remove('hidden');
    }

    $('ovStats').innerHTML = sorted.map((s, idx) => {
      const rank = idx + 1;
      const isMe = Boolean(myTank && s.slot === myTank.slot);
      const isMvp = maxKills > 0 && s.kills === maxKills;
      const rankCls = rank <= 3 ? `r${rank}` : '';
      return `
        <div class="result-row ${isMe ? 'is-me' : ''}" style="animation-delay:${idx * 40}ms">
          <div class="result-row-left">
            <span class="rank-badge ${rankCls}">${rank}</span>
            <span class="hud-name" style="--tank-color:${s.color}">${isMe ? '你 · ' : s.isBoss ? '★ ' : ''}${escapeText(s.name)}</span>
            ${isMvp ? '<span class="mvp-badge">MVP</span>' : ''}
          </div>
          <span class="hud-stat mono">${s.alive ? '' : '✕ · '}${s.kills} 破</span>
        </div>`;
    }).join('');

    const host = isHost();
    $('ovHostBtns').classList.toggle('hidden', !host);
    $('ovAutoRow').classList.toggle('hidden', !host);
    $('ovGuestWait').classList.toggle('hidden', host);
    $('roundOverlay').classList.remove('hidden');

    if (host && $('chkAutoNext').checked) startAutoNextCountdown();
    else {
      clearAutoNext();
      $('autoNextText').textContent = '10s 后下一局';
    }
  });

  // ================= 键盘与触屏虚拟摇杆输入 =================
  const bindings = {
    KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
    KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right', Space: 'fire'
  };
  function canDrive() {
    return socket.connected && roomState?.phase === 'PLAYING' && myTank?.alive;
  }
  function sendInput() {
    if (canDrive()) socket.emit('game:input', {
      move: Number(keys.up) - Number(keys.down),
      turn: Number(keys.right) - Number(keys.left),
      fire: keys.fire
    });
  }
  function resetInput() {
    for (const key of Object.keys(keys)) keys[key] = false;
    $('joystickKnob').style.transform = '';
    $('joystickZone').classList.remove('active');
    $('touchFireBtn').classList.remove('active');
    sendInput();
  }
  function checkEmptyAmmoFeedback() {
    if (!myTank || !myTank.maxBullets) return;
    let active = 0;
    for (const b of bullets) if (b[4] === myTank.slot) active++;
    if (active >= myTank.maxBullets) renderer.triggerAmmoShake();
  }
  function handleKey(e) {
    const key = bindings[e.code];
    if (!key || !canDrive() || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    const down = e.type === 'keydown';
    if (keys[key] === down) return;
    keys[key] = down;
    if (down && key === 'fire') {
      window.ArenaAudio.unlockAudio();
      checkEmptyAmmoFeedback();
    }
    sendInput();
  }
  window.addEventListener('keydown', handleKey);
  window.addEventListener('keyup', handleKey);
  window.addEventListener('blur', resetInput);
  document.addEventListener('visibilitychange', () => { if (document.hidden) resetInput(); });

  // 触屏左摇杆（死区 0.3）
  const joyZone = $('joystickZone');
  const joyKnob = $('joystickKnob');
  let joyPid = null;
  function updateJoystick(clientX, clientY) {
    const rect = joyZone.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const maxR = rect.width * 0.34;
    let dx = clientX - cx, dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) { dx = (dx / dist) * maxR; dy = (dy / dist) * maxR; }
    joyKnob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
    const nx = dx / maxR, ny = dy / maxR;
    const prev = `${keys.up}${keys.down}${keys.left}${keys.right}`;
    keys.up = ny < -0.3;
    keys.down = ny > 0.3;
    keys.left = nx < -0.3;
    keys.right = nx > 0.3;
    if (`${keys.up}${keys.down}${keys.left}${keys.right}` !== prev) sendInput();
  }
  function releaseJoystick() {
    joyPid = null;
    joyZone.classList.remove('active');
    joyKnob.style.transform = '';
    keys.up = keys.down = keys.left = keys.right = false;
    sendInput();
  }
  joyZone.onpointerdown = e => {
    if (!canDrive()) return;
    e.preventDefault();
    joyPid = e.pointerId;
    joyZone.setPointerCapture(e.pointerId);
    joyZone.classList.add('active');
    window.ArenaAudio.unlockAudio();
    updateJoystick(e.clientX, e.clientY);
  };
  joyZone.onpointermove = e => { if (e.pointerId === joyPid) updateJoystick(e.clientX, e.clientY); };
  joyZone.onlostpointercapture = releaseJoystick;
  joyZone.onpointerup = e => { if (e.pointerId === joyPid) releaseJoystick(); };

  // 触屏右开火键
  const fireBtn = $('touchFireBtn');
  fireBtn.onpointerdown = e => {
    if (!canDrive()) return;
    e.preventDefault();
    fireBtn.setPointerCapture(e.pointerId);
    fireBtn.classList.add('active');
    window.ArenaAudio.unlockAudio();
    navigator.vibrate?.(10);
    checkEmptyAmmoFeedback();
    keys.fire = true;
    sendInput();
  };
  fireBtn.onlostpointercapture = () => {
    fireBtn.classList.remove('active');
    keys.fire = false;
    sendInput();
  };

  // ================= 60fps 客户端插值渲染循环 =================
  let lastTs = performance.now();
  function frame(ts) {
    const dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;
    if (gameMeta && !$('viewGame').classList.contains('hidden')) {
      for (const t of tankStates) {
        t.x += (t.tx - t.x) * 0.35;
        t.y += (t.ty - t.y) * 0.35;
        let da = t.tAngle - t.angle;
        while (da > Math.PI) da -= Math.PI * 2;
        while (da < -Math.PI) da += Math.PI * 2;
        t.angle += da * 0.35;
      }
      renderer.render(tankStates, bullets, dt);
    }
    requestAnimationFrame(frame);
  }
  new ResizeObserver(() => renderer.resize()).observe($('canvasWrap'));
  window.addEventListener('resize', () => renderer.resize());
  refreshEntry();
  init().then(() => requestAnimationFrame(frame)).catch(() => {
    $('homeError').textContent = '游戏资料加载失败，请刷新重试。';
    $('homeError').classList.remove('hidden');
  });
})();
