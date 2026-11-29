// WebAudio sound engine: loads locally exported CS2 OGG sounds from `/cache/sounds/<weapon>/` when available,
// with punchy procedural WebAudio synthesized fallbacks so audio works out-of-the-box everywhere.

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.volume = 0.7;
    this.availableSoundWeapons = new Set();
    this.bufferCache = new Map();
  }

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : this.volume;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setAvailableWeapons(list) {
    this.availableSoundWeapons = new Set(list || []);
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, Number(v) || 0));
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volume;
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volume;
    return this.muted;
  }

  async playCachedOgg(url, gainVal = 0.85) {
    this.ensure();
    if (!this.ctx || this.muted) return false;
    try {
      let buf = this.bufferCache.get(url);
      if (!buf) {
        const res = await fetch(url);
        if (!res.ok) return false;
        buf = await this.ctx.decodeAudioData(await res.arrayBuffer());
        this.bufferCache.set(url, buf);
      }
      const src = this.ctx.createBufferSource();
      const g = this.ctx.createGain();
      g.gain.value = gainVal;
      src.buffer = buf;
      src.connect(g);
      g.connect(this.master);
      src.start();
      return true;
    } catch {
      return false;
    }
  }

  playShot(weaponId) {
    this.ensure();
    if (!this.ctx || this.muted) return;
    if (this.availableSoundWeapons.has(weaponId)) {
      this.playCachedOgg(`/cache/sounds/${weaponId}/fire.ogg`, 0.7).then((ok) => {
        if (!ok) this.synthShot(weaponId);
      });
      return;
    }
    this.synthShot(weaponId);
  }

  synthShot(weaponId) {
    const now = this.ctx.currentTime;
    const dur = weaponId === 'awp' ? 0.34 : weaponId === 'glock' ? 0.12 : 0.18;
    const buf = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * dur), this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      const env = Math.exp((-i / data.length) * (weaponId === 'awp' ? 4.5 : 8.0));
      data[i] = (Math.random() * 2 - 1) * env;
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = buf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(weaponId === 'awp' ? 420 : weaponId === 'glock' ? 1400 : 850, now);
    filter.Q.value = 0.8;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(weaponId === 'awp' ? 0.9 : 0.55, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    noise.start(now);

    // Low punch thump
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(weaponId === 'awp' ? 140 : 190, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.09);
    og.gain.setValueAtTime(weaponId === 'awp' ? 0.7 : 0.35, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(og);
    og.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  playTone(freq, dur, type = 'square', gainVal = 0.18, endFreq = null) {
    this.ensure();
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, now + dur);
    g.gain.setValueAtTime(gainVal, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + dur + 0.01);
  }

  playHitmarker(headshot = false) {
    if (headshot) {
      this.playTone(1320, 0.08, 'triangle', 0.28, 1760);
      setTimeout(() => this.playTone(1980, 0.09, 'sine', 0.24, 1520), 45);
    } else {
      this.playTone(960, 0.055, 'triangle', 0.2, 620);
    }
  }

  playReload() {
    this.playTone(420, 0.06, 'square', 0.12, 280);
    setTimeout(() => this.playTone(620, 0.06, 'square', 0.12, 740), 160);
  }

  playScope() {
    this.playTone(880, 0.045, 'sine', 0.15, 620);
  }

  playKnife() {
    this.playTone(520, 0.09, 'sawtooth', 0.14, 180);
  }

  playCheckpoint() {
    this.playTone(587, 0.09, 'square', 0.16);
    setTimeout(() => this.playTone(880, 0.14, 'square', 0.16), 85);
  }
}
