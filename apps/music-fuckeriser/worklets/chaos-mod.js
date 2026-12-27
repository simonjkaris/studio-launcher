export const PARAM_DEFS = {
  amount: [0, 1, 1],
  prob: [0, 1, 1.35],
  rate: [0.05, 40, 2.6],
  lengthMs: [1, 4000, 2.8],
  severity: [0, 1, 1.2],
  crackleHz: [20, 20000, 3.0],
  sliceMs: [1, 2000, 2.6],
  sampleRateHz: [400, 44100, 2.5],
  bits: [1, 16, 1],
  codecTone: [0, 1, 1.2],
  dirt: [0, 1, 1.2],
  intervalMs: [1, 400, 2.4],
  randomness: [0, 1, 1.2],
  tonality: [0, 1, 1.2],
  freqHz: [60, 14000, 2.6],
  dacRateHz: [3000, 26000, 1.8],
  ladderFuzz: [0, 1, 1.2],
  z80Jitter: [0, 1, 1.2],
  vocalTone: [0, 1, 1.1],
  pitchPct: [-100, 100, 1],
  grainMs: [13, 80, 1.3],
  grit: [0, 1, 1.2],
  jogStep: [0, 1, 1.2],
  skip: [0, 1, 1.35]
};

export class ChaosEngine {
  constructor() {
    this.nodes = Object.create(null);
    this.vis = Object.create(null);
    this.hasVis = false;
  }

  beginBlock() {
    if (!this.hasVis) return;
    this.vis = Object.create(null);
    this.hasVis = false;
  }

  getNode(key) {
    let n = this.nodes[key];
    if (!n) {
      n = { v: 0, tgt: (Math.random() * 2 - 1) * 0.6, hold: 40 + Math.random() * 320, slew: 0.08 };
      this.nodes[key] = n;
    }
    return n;
  }

  step(blockSamples, chaos, sr) {
    const c = Math.max(0, Math.min(2, Number(chaos) || 0));
    const dtMs = (blockSamples / Math.max(8000, sr)) * 1000;
    const keys = Object.keys(this.nodes);
    for (let i = 0; i < keys.length; i++) {
      const n = this.nodes[keys[i]];
      if (c <= 0.005) { n.v *= 0.72; continue; }
      n.hold -= dtMs;
      if (n.hold <= 0) {
        const snap = Math.random() < 0.35 + c * 0.2;
        const spread = Math.min(1, 0.45 + c * 0.55);
        n.tgt = (Math.random() * 2 - 1) * spread;
        if (Math.random() < 0.25 * c) n.tgt = Math.sign(n.tgt || 1) * (0.75 + Math.random() * 0.25);
        n.slew = snap ? 0.38 + Math.random() * 0.52 : 0.014 + Math.random() * 0.075;
        const minMs = 45 + Math.max(0, 1 - c) * 380;
        const maxMs = 260 + Math.max(0, 1 - c) * 1650;
        n.hold = minMs + Math.random() * (maxMs - minMs);
      }
      n.v += (n.tgt - n.v) * n.slew;
    }
  }

  mod(scope, field, base, chaos, active) {
    const key = `${scope}.${field}`;
    const def = PARAM_DEFS[field];
    const safeBase = Number.isFinite(base) ? base : (def ? def[0] : 0);
    if (!def) return safeBase;
    const [min, max, curve] = def;
    const c = Math.max(0, Math.min(2, Number(chaos) || 0));
    if (!active || c <= 0.005) return Math.max(min, Math.min(max, safeBase));
    const n = this.getNode(key);
    const lin = max > min ? Math.max(0, Math.min(1, (safeBase - min) / (max - min))) : 0;
    const baseNorm = curve !== 1 ? Math.pow(lin, 1 / curve) : lin;
    const depth = Math.min(0.95, Math.pow(Math.min(1.5, c), 0.85) * 0.82);
    let effNorm = baseNorm + n.v * depth;
    if (effNorm < 0) effNorm = Math.min(1, -effNorm * 0.4);
    else if (effNorm > 1) effNorm = Math.max(0, 1 - (effNorm - 1) * 0.4);
    this.vis[key] = Number(effNorm.toFixed(3));
    this.hasVis = true;
    const shaped = curve !== 1 ? Math.pow(effNorm, curve) : effNorm;
    return min + shaped * (max - min);
  }

  snapshotVis(chaos) {
    return chaos > 0.005 && this.hasVis ? { ...this.vis } : {};
  }
}
