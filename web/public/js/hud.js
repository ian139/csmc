// RowdyCraft In-Game HUD, Pause/Loadout/Settings Modal, Crosshair, Scope & TAB Scoreboard.

import { SKIN_FINISHES } from './viewmodel.js';

export class RowdyHud {
  constructor(callbacks) {
    this.cb = callbacks;

    this.statUser = document.getElementById('stat-user');
    this.statMap = document.getElementById('stat-map');
    this.statMetrics = document.getElementById('stat-metrics');
    this.clickHint = document.getElementById('click-to-lock');

    this.hpFill = document.getElementById('hp-fill');
    this.hpVal = document.getElementById('hp-val');
    this.armorFill = document.getElementById('armor-fill');
    this.armorVal = document.getElementById('armor-val');

    this.speedVal = document.getElementById('speed-val');
    this.modePill = document.getElementById('mode-pill');
    this.surfTimerWrap = document.getElementById('surf-timer-wrap');
    this.surfCp = document.getElementById('surf-cp');
    this.surfClock = document.getElementById('surf-clock');
    this.surfBest = document.getElementById('surf-best');

    this.ammoWeapon = document.getElementById('ammo-weapon');
    this.ammoMag = document.getElementById('ammo-mag');
    this.ammoReserve = document.getElementById('ammo-reserve');
    this.ammoNotice = document.getElementById('ammo-notice');

    this.feedEl = document.getElementById('feed');
    this.actionbarEl = document.getElementById('actionbar');
    this.crosshairEl = document.getElementById('crosshair');
    this.chTop = document.getElementById('ch-top');
    this.chBot = document.getElementById('ch-bot');
    this.chLeft = document.getElementById('ch-left');
    this.chRight = document.getElementById('ch-right');
    this.hitmarkerEl = document.getElementById('hitmarker');
    this.scopeEl = document.getElementById('scope-overlay');
    this.hurtEl = document.getElementById('hurt-vignette');

    this.pauseModal = document.getElementById('pause-modal');
    this.scoreboardEl = document.getElementById('scoreboard');
    this.sbTitle = document.getElementById('sb-map-title');
    this.sbCount = document.getElementById('sb-player-count');
    this.sbBody = document.getElementById('sb-body');
    this.skinGrid = document.getElementById('skin-grid');
    this.btnToggleGltf = document.getElementById('btn-toggle-gltf');
    this.btnAudio = document.getElementById('btn-audio');

    this.slotEls = Array.from(document.querySelectorAll('#hotbar .slot'));
    this.hitmarkerTimer = null;
    this.actionbarTimer = null;
    this.hurtTimer = null;
    this.selectedSkin = localStorage.getItem('rowdy_skin') || 'default';
    this.gltfEnabled = false;
    this.gltfAvailable = false;

    this.bindUI();
    this.renderSkinCards();
  }

  bindUI() {
    document.getElementById('btn-menu').addEventListener('click', () => this.openPause());
    document.getElementById('btn-resume').addEventListener('click', () => this.closePause(true));
    document.getElementById('btn-resume-top').addEventListener('click', () => this.closePause(true));
    document.getElementById('btn-disconnect').addEventListener('click', () => this.cb.onDisconnect());
    document.getElementById('btn-leave-modal').addEventListener('click', () => {
      this.closePause(false);
      this.cb.onDisconnect();
    });
    document.getElementById('btn-reset-run').addEventListener('click', () => {
      this.cb.onResetRun();
      this.closePause(true);
    });
    document.getElementById('btn-cp-tp').addEventListener('click', () => {
      this.cb.onCheckpointTp();
      this.closePause(true);
    });
    document.getElementById('btn-switch-map').addEventListener('click', () => {
      this.cb.onSwitchMap();
      this.closePause(true);
    });

    this.btnAudio.addEventListener('click', () => {
      const muted = this.cb.onToggleMute();
      this.btnAudio.textContent = muted ? 'Audio: Off' : 'Audio: On';
    });

    // Modal tabs
    const tabBtns = document.querySelectorAll('#pause-modal .tab-bar .mode-btn');
    const panes = document.querySelectorAll('#pause-modal .tab-pane');
    tabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        tabBtns.forEach((b) => b.classList.toggle('active', b === btn));
        panes.forEach((p) => p.classList.toggle('active', p.dataset.pane === btn.dataset.tab));
      });
    });

    // Movement preset strip
    const presetBtns = document.querySelectorAll('#preset-strip .mode-btn');
    presetBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        presetBtns.forEach((b) => b.classList.toggle('active', b === btn));
        this.cb.onPresetChange(btn.dataset.preset);
      });
    });

    // Viewmodel GLTF toggle
    this.btnToggleGltf.addEventListener('click', () => {
      if (!this.gltfAvailable) {
        this.addFeed('No ~/.csmc/cache GLTF models found — using Rowdy Voxel viewmodels', 'amber');
        return;
      }
      this.gltfEnabled = !this.gltfEnabled;
      this.updateGltfButton();
      this.cb.onToggleGltf(this.gltfEnabled);
    });

    // Settings sliders
    const optSens = document.getElementById('opt-sens');
    const sensVal = document.getElementById('sens-val');
    optSens.addEventListener('input', () => {
      sensVal.textContent = Number(optSens.value).toFixed(1);
      this.cb.onSensitivity(Number(optSens.value));
    });

    const optFov = document.getElementById('opt-fov');
    const fovVal = document.getElementById('fov-val');
    optFov.addEventListener('input', () => {
      fovVal.textContent = optFov.value;
      this.cb.onBaseFov(Number(optFov.value));
    });

    const optVol = document.getElementById('opt-vol');
    const volVal = document.getElementById('vol-val');
    optVol.addEventListener('input', () => {
      volVal.textContent = optVol.value;
      this.cb.onVolume(Number(optVol.value) / 100);
    });
  }

  renderSkinCards() {
    this.skinGrid.innerHTML = '';
    for (const [id, sk] of Object.entries(SKIN_FINISHES)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `skin-card${id === this.selectedSkin ? ' active' : ''}`;
      btn.innerHTML = `
        <div class="skin-swatch">
          <span style="background:${sk.primary}"></span>
          <span style="background:${sk.accent}"></span>
          <span style="background:${sk.metal}"></span>
        </div>
        <span>${sk.name}</span>
      `;
      btn.addEventListener('click', () => {
        this.selectedSkin = id;
        localStorage.setItem('rowdy_skin', id);
        this.renderSkinCards();
        this.cb.onSkinChange(id);
      });
      this.skinGrid.appendChild(btn);
    }
  }

  setGltfAvailable(available, count = 0) {
    this.gltfAvailable = available;
    this.gltfCount = count;
    this.updateGltfButton();
  }

  updateGltfButton() {
    if (!this.gltfAvailable) {
      this.btnToggleGltf.textContent = 'Rowdy Voxel (No CS2 cache)';
    } else {
      this.btnToggleGltf.textContent = this.gltfEnabled
        ? `CS2 GLTF (${this.gltfCount} cached)`
        : 'Rowdy Voxel (Click for GLTF)';
    }
  }

  isPauseOpen() {
    return this.pauseModal.classList.contains('open');
  }

  openPause() {
    if (document.pointerLockElement) document.exitPointerLock();
    this.pauseModal.classList.add('open');
    this.clickHint.style.display = 'none';
  }

  closePause(relock = false) {
    this.pauseModal.classList.remove('open');
    if (relock) this.cb.onRequestLock();
    else this.clickHint.style.display = 'block';
  }

  setPointerLocked(locked) {
    document.body.classList.toggle('pointer-locked', locked);
    this.clickHint.style.display = locked || this.isPauseOpen() ? 'none' : 'block';
  }

  setHeader(username, mapName, movementMode) {
    this.statUser.textContent = username;
    this.statMap.textContent = mapName;
    this.sbTitle.textContent = mapName;
    this.setMovementMode(movementMode);
  }

  setMovementMode(mode) {
    this.modePill.textContent = (mode || 'surf').toUpperCase();
    document.querySelectorAll('#preset-strip .mode-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.preset === mode);
    });
  }

  setMetrics(fps, rttMs, backend) {
    this.statMetrics.textContent = `${fps} fps · ${Math.round(rttMs)} ms · ${backend}`;
  }

  setVitals(health, armor = 100, hurt = false) {
    const hp = Math.max(0, Math.min(100, Math.round(health)));
    const arm = Math.max(0, Math.min(100, Math.round(armor)));
    this.hpVal.textContent = String(hp);
    this.hpFill.style.width = `${hp}%`;
    this.hpFill.classList.toggle('low', hp <= 30);
    this.armorVal.textContent = String(arm);
    this.armorFill.style.width = `${arm}%`;
    if (hurt) {
      this.hurtEl.classList.add('show');
      clearTimeout(this.hurtTimer);
      this.hurtTimer = setTimeout(() => this.hurtEl.classList.remove('show'), 260);
    }
  }

  setActiveSlot(slot) {
    this.slotEls.forEach((el, i) => el.classList.toggle('active', i === slot));
  }

  setAmmo(weaponName, mag, reserve, reloading, notice) {
    this.ammoWeapon.textContent = weaponName;
    if (mag < 0) {
      this.ammoMag.textContent = '∞';
      this.ammoReserve.textContent = '';
    } else {
      this.ammoMag.textContent = String(mag);
      this.ammoReserve.textContent = `/ ${reserve}`;
    }
    if (reloading) this.ammoNotice.textContent = 'RELOADING...';
    else if (notice === 'no_ammo') this.ammoNotice.textContent = 'OUT OF AMMO';
    else this.ammoNotice.textContent = '';
  }

  setSpeed(unitsPerSec, surfing) {
    const spd = Math.round(unitsPerSec);
    this.speedVal.textContent = `${spd} u/s`;
    this.speedVal.classList.toggle('fast', spd >= 320 && spd < 650);
    this.speedVal.classList.toggle('blazing', spd >= 650 || surfing);
  }

  setSurfTimer(visible, cp, elapsedMs, bestMs) {
    this.surfTimerWrap.style.display = visible ? 'flex' : 'none';
    if (!visible) return;
    this.surfCp.textContent = `CP ${cp}/5`;
    this.surfClock.textContent = `${(elapsedMs / 1000).toFixed(2)} s`;
    this.surfBest.textContent = bestMs != null ? `PB ${(bestMs / 1000).toFixed(2)} s` : 'PB --';
  }

  setCrosshairSpread(px) {
    const gap = Math.round(Math.max(4, Math.min(28, 5 + px)));
    this.chTop.style.bottom = `${gap}px`;
    this.chBot.style.top = `${gap}px`;
    this.chLeft.style.right = `${gap}px`;
    this.chRight.style.left = `${gap}px`;
  }

  setScope(active) {
    this.scopeEl.classList.toggle('active', active);
    this.crosshairEl.style.display = active ? 'none' : 'block';
  }

  flashHitmarker(headshot = false) {
    this.hitmarkerEl.classList.toggle('headshot', headshot);
    this.hitmarkerEl.classList.add('show');
    clearTimeout(this.hitmarkerTimer);
    this.hitmarkerTimer = setTimeout(() => this.hitmarkerEl.classList.remove('show'), 140);
  }

  addFeed(text, tone = 'default') {
    const item = document.createElement('div');
    item.className = `feed-item ${tone}`;
    item.textContent = text;
    this.feedEl.appendChild(item);
    while (this.feedEl.children.length > 6) {
      this.feedEl.removeChild(this.feedEl.firstChild);
    }
    setTimeout(() => item.remove(), 5500);
  }

  showActionbar(text) {
    this.actionbarEl.textContent = text;
    this.actionbarEl.classList.add('show');
    clearTimeout(this.actionbarTimer);
    this.actionbarTimer = setTimeout(() => this.actionbarEl.classList.remove('show'), 2600);
  }

  setScoreboardVisible(open) {
    this.scoreboardEl.classList.toggle('open', open);
  }

  updateScoreboard(players, selfId) {
    this.sbCount.textContent = `${players.length} player${players.length === 1 ? '' : 's'}`;
    this.sbBody.innerHTML = '';
    const sorted = [...players].sort((a, b) => (b.kills - a.kills) || (b.surfCp - a.surfCp));
    for (const p of sorted) {
      const tr = document.createElement('tr');
      if (p.id === selfId) tr.className = 'me';
      const pb = p.surfBestMs != null ? ` (${(p.surfBestMs / 1000).toFixed(2)}s)` : '';
      tr.innerHTML = `
        <td>${escapeHtml(p.name)}</td>
        <td>${escapeHtml(p.clientType || 'WebGL')}</td>
        <td>${p.kills ?? 0}</td>
        <td>CP ${p.surfCp ?? 0}/5${pb}</td>
        <td>${p.speed ?? 0} u/s</td>
        <td>${p.pingMs ?? 0} ms</td>
      `;
      this.sbBody.appendChild(tr);
    }
  }
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
