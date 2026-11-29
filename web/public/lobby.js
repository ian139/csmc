// RowdyCraft menu art (from PR #1 design language).
// Everything is drawn procedurally on canvas with zero external image assets.

function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// ---- Block logo -----------------------------------------------------------------------------

const GLYPHS = {
  R: ['11110', '11011', '11011', '11110', '11110', '11011', '11011'],
  O: ['01110', '11011', '11011', '11011', '11011', '11011', '01110'],
  W: ['1100011', '1100011', '1100011', '1101011', '1111111', '1110111', '1100011'],
  D: ['11110', '11011', '11011', '11011', '11011', '11011', '11110'],
  Y: ['110011', '110011', '110011', '011110', '001100', '001100', '001100'],
  C: ['01111', '11000', '11000', '11000', '11000', '11000', '01111'],
  A: ['01110', '11011', '11011', '11111', '11011', '11011', '11011'],
  F: ['11111', '11000', '11000', '11110', '11000', '11000', '11000'],
  T: ['111111', '001100', '001100', '001100', '001100', '001100', '001100'],
};
const FACE = ['#ffd257', '#ffc63f', '#ffbb2f', '#f9ad22', '#f09f1a', '#e69016', '#d98112'];

export function drawLogo(canvas) {
  if (!canvas) return;
  const cell = 8;
  const depth = 10;
  const word = [...'ROWDYCRAFT'];
  const cols = word.reduce((n, ch) => n + GLYPHS[ch][0].length + 1, -1);
  canvas.width = cols * cell + 8;
  canvas.height = 7 * cell + depth + 8;
  const ctx = canvas.getContext('2d');
  const rand = rng(7);
  const cells = [];
  let x = 4;
  for (const ch of word) {
    GLYPHS[ch].forEach((row, r) =>
      [...row].forEach((on, c) => on === '1' && cells.push([x + c * cell, 4 + r * cell, r])),
    );
    x += (GLYPHS[ch][0].length + 1) * cell;
  }
  const taken = new Set(cells.map(([cx, cy]) => `${cx},${cy}`));
  ctx.fillStyle = '#17100c';
  for (const [cx, cy] of cells) ctx.fillRect(cx - 3, cy - 3, cell + 6, cell + depth + 6);
  ctx.fillStyle = '#6b3818';
  for (const [cx, cy] of cells) ctx.fillRect(cx, cy, cell, cell + depth);
  ctx.fillStyle = '#4a240f';
  for (const [cx, cy] of cells) ctx.fillRect(cx, cy + cell + depth - 4, cell, 4);
  for (const [cx, cy, r] of cells) {
    ctx.fillStyle = FACE[r];
    ctx.fillRect(cx, cy, cell, cell);
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = rand() < 0.5 ? 'rgba(255,240,170,.35)' : 'rgba(140,70,0,.22)';
      ctx.fillRect(cx + Math.floor(rand() * 4) * 2, cy + Math.floor(rand() * 4) * 2, 2, 2);
    }
    ctx.fillStyle = '#fff0b0';
    if (!taken.has(`${cx},${cy - cell}`)) ctx.fillRect(cx, cy, cell, 2);
    if (!taken.has(`${cx - cell},${cy}`)) ctx.fillRect(cx, cy, 2, cell);
  }
}

drawLogo(document.getElementById('logo'));
drawLogo(document.getElementById('loading-logo'));

// ---- Crate-plank tile behind loading screen & modal overlays --------------------------------

const tile = document.createElement('canvas');
tile.width = tile.height = 16;
{
  const t = tile.getContext('2d');
  const rand = rng(21);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const seam = y % 8 === 7 || (x === (y < 8 ? 3 : 11));
      const v = rand() * 9;
      t.fillStyle = seam ? '#1c100a' : `rgb(${44 + v},${27 + v * 0.7},${17 + v * 0.5})`;
      t.fillRect(x, y, 1, 1);
    }
  }
}
const tileUrl = `url(${tile.toDataURL()})`;
document.documentElement.style.setProperty('--plank-tile', tileUrl);
const loadingOverlay = document.getElementById('loading-overlay');
if (loadingOverlay) loadingOverlay.style.backgroundImage = tileUrl;

// ---- Desert outpost at dusk (slow parallax) -------------------------------------------------

const lobby = document.getElementById('lobby');
const scene = document.getElementById('scene');
const sctx = scene.getContext('2d');
const LOOP = 768;
const H = 216;

function layer(draw) {
  const c = document.createElement('canvas');
  c.width = LOOP;
  c.height = H;
  draw(c.getContext('2d'));
  return c;
}

function terrain(ctx, base, amp, step, waves, top, body, seed) {
  const rand = rng(seed);
  for (let x = 0; x < LOOP; x += step) {
    let h = 0;
    for (const [k, p] of waves) h += Math.sin((x / LOOP) * Math.PI * 2 * k + p);
    const y = Math.round((base + (h / waves.length) * amp) / step) * step;
    ctx.fillStyle = body;
    ctx.fillRect(x, y, step, H - y);
    ctx.fillStyle = top;
    ctx.fillRect(x, y, step, Math.max(2, step / 2));
    for (let yy = y + step; yy < H; yy += step) {
      if (rand() < 0.22) {
        ctx.fillStyle = rand() < 0.5 ? 'rgba(255,200,130,.07)' : 'rgba(0,0,0,.12)';
        ctx.fillRect(x, yy, step, step);
      }
    }
  }
}

const far = layer((c) => terrain(c, 122, 20, 8, [[2, 0], [5, 1]], '#a96a68', '#935a62', 1));
const mid = layer((c) => {
  const rand = rng(5);
  for (let x = 16; x < LOOP - 60; x += 64 + Math.floor(rand() * 5) * 8) {
    const w = 32 + Math.floor(rand() * 3) * 8;
    const h = 32 + Math.floor(rand() * 5) * 8;
    const y = 168 - h;
    c.fillStyle = '#7d4a42';
    c.fillRect(x, y, w, h + 48);
    c.fillStyle = '#94594a';
    c.fillRect(x - 2, y, w + 4, 4);
    for (let m = 0; m < w; m += 16) c.fillRect(x + m, y - 6, 8, 6);
    for (let yy = y + 12; yy < 156; yy += 16) {
      for (let xx = x + 6; xx < x + w - 8; xx += 14) {
        c.fillStyle = rand() < 0.4 ? '#ffcb63' : '#54302f';
        c.fillRect(xx, yy, 6, 8);
      }
    }
  }
  terrain(c, 160, 8, 8, [[3, 2], [7, 0]], '#7c5140', '#663f36', 2);
});
const near = layer((c) => {
  const rand = rng(11);
  for (let x = 24; x < LOOP - 40; x += 96 + Math.floor(rand() * 6) * 16) {
    const stack = rand() < 0.45 ? 2 : 1;
    for (let i = 0; i < stack; i++) {
      const y = 170 - i * 24;
      c.fillStyle = '#2a170e';
      c.fillRect(x, y, 24, 24);
      c.fillStyle = '#80502b';
      c.fillRect(x + 2, y + 2, 20, 20);
      c.fillStyle = '#5c361d';
      c.fillRect(x + 5, y + 5, 14, 14);
      c.fillStyle = '#95633a';
      for (let d = 0; d < 14; d += 2) c.fillRect(x + 5 + d, y + 17 - d, 3, 2);
    }
  }
  terrain(c, 190, 4, 8, [[4, 0], [9, 2]], '#5c8a35', '#472c20', 3);
});

const SKY = ['#3b2f5c', '#513863', '#6e4368', '#925067', '#b76361', '#d97c58', '#f09a55', '#f9b862', '#fdd07a'];

function paint(t) {
  const w = scene.width;
  SKY.forEach((color, i) => {
    sctx.fillStyle = color;
    sctx.fillRect(0, i * 18, w, i === SKY.length - 1 ? H : 18);
  });
  const sx = Math.round(w * 0.13);
  sctx.fillStyle = 'rgba(255,236,170,.22)';
  sctx.fillRect(sx - 6, 72, 44, 44);
  sctx.fillStyle = '#ffeeb0';
  sctx.fillRect(sx, 78, 32, 32);
  for (const [img, speed] of [[far, 2], [mid, 5], [near, 10]]) {
    const off = Math.floor(t * speed) % LOOP;
    for (let x = -off; x < w; x += LOOP) sctx.drawImage(img, x, 0);
  }
}

function resize() {
  scene.height = H;
  scene.width = Math.max(1, Math.round((H * innerWidth) / Math.max(1, innerHeight)));
  paint(performance.now() / 1000);
}
addEventListener('resize', resize);
resize();

if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
  // 20 fps pixel scroll; stops painting once the lobby is hidden so 3D WebGL frame pacing stays pristine.
  setInterval(() => {
    if (lobby.style.display !== 'none' && !document.hidden) paint(performance.now() / 1000);
  }, 50);
}

// ---- Splash tooltip (fixes PR #1 focus overlap nit by clearing rotated splash bounds) -------

const splash = document.getElementById('splash');
const tip = document.getElementById('splash-tip');

function showTip(x, y) {
  tip.classList.add('show');
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(innerWidth - r.width - 8, x))}px`;
  tip.style.top = `${Math.max(8, Math.min(innerHeight - r.height - 8, y))}px`;
}
function hideTip() {
  tip.classList.remove('show');
}
splash.addEventListener('pointermove', (e) => showTip(e.clientX + 16, e.clientY + 14));
splash.addEventListener('pointerleave', hideTip);
splash.addEventListener('focus', () => {
  const r = splash.getBoundingClientRect();
  showTip(r.left, r.bottom + 18);
});
splash.addEventListener('blur', hideTip);
