import { PARAM_DEFS } from './chaos-mod.js';

Object.assign(PARAM_DEFS, {
  rateHz: [0.05, 20, 2.2],
  depth: [0, 1, 1],
  smooth: [0, 1, 1.2]
});

const SYNC_BEATS = { '4b': 16, '2b': 8, '1b': 4, '1/2': 2, '1/4': 1, '1/8': 0.5, '1/16': 0.25, '1/32': 0.125 };

function sampleTable(tbl, ph) {
  const len = tbl.length, pos = (((ph % 1) + 1) % 1) * len;
  const i0 = Math.floor(pos) % len, i1 = (i0 + 1) % len, f = pos - Math.floor(pos);
  return tbl[i0] + (tbl[i1] - tbl[i0]) * f;
}

export function evalLfoPreset(shape, ph, shVal = 0.5) {
  const p = ((ph % 1) + 1) % 1;
  if (shape === 'sine') return 0.5 + 0.5 * Math.sin(p * Math.PI * 2);
  if (shape === 'tri') return p < 0.25 ? 0.5 + p * 2 : p < 0.75 ? 1.5 - p * 2 : p * 2 - 1.5;
  if (shape === 'saw') return 1 - p;
  if (shape === 'ramp') return p;
  if (shape === 'square') return p < 0.5 ? 1 : 0;
  if (shape === 'step') return shVal;
  return 0.5;
}

class SingleLfo {
  constructor() {
    this.phase = 0; this.val = 0.5; this.effDepth = 0.6; this.effSmooth = 0.08;
    this.shSlot = -1; this.shVal = 0.5; this.vis = Object.create(null);
  }

  step(blockSamples, cfg, bpm, sr, effRateHz, effDepth, effSmooth) {
    this.vis = Object.create(null);
    const fallbackDepth = Number.isFinite(Number(cfg?.depth)) ? Number(cfg.depth) : 0.6;
    const fallbackSmooth = Number.isFinite(Number(cfg?.smooth)) ? Number(cfg.smooth) : 0;
    this.effDepth = Math.max(0, Math.min(1, Number.isFinite(effDepth) ? effDepth : fallbackDepth));
    this.effSmooth = Math.max(0, Math.min(1, Number.isFinite(effSmooth) ? effSmooth : fallbackSmooth));
    if (!cfg || !cfg.enabled) return;
    const safeBpm = Math.max(30, Math.min(300, Number(bpm) || 120));
    const freeHz = Math.max(0.05, Math.min(20, Number.isFinite(effRateHz) ? effRateHz : (Number(cfg.rateHz) || 1)));
    const rateHz = cfg.sync ? (safeBpm / 60) / (SYNC_BEATS[cfg.syncDiv] || 1) : freeHz;
    this.phase = (this.phase + (blockSamples / Math.max(8000, sr)) * rateHz) % 1;
    if (cfg.shape === 'step') {
      const slot = Math.floor(this.phase * 8);
      if (slot !== this.shSlot) { this.shSlot = slot; this.shVal = Math.random(); }
    }
    const useDraw = cfg.shape === 'draw' && Array.isArray(cfg.table) && cfg.table.length >= 8;
    const raw = Math.max(0, Math.min(1, useDraw ? sampleTable(cfg.table, this.phase) : evalLfoPreset(cfg.shape, this.phase, this.shVal)));
    if (this.effSmooth <= 0.005) this.val = raw;
    else this.val += (raw - this.val) * Math.max(0.025, 1 - Math.pow(this.effSmooth, 0.32) * 0.965);
  }

  apply(scope, field, currentVal, cfg) {
    if (!cfg || !cfg.enabled) return currentVal;
    const depth = this.effDepth;
    if (depth <= 0.002) return currentVal;
    const key = `${scope}.${field}`, targets = Array.isArray(cfg.targets) ? cfg.targets : [];
    if (!targets.includes(key)) return currentVal;
    const def = PARAM_DEFS[field];
    if (!def) return currentVal;
    const [min, max, curve] = def;
    const safe = Number.isFinite(currentVal) ? Math.max(min, Math.min(max, currentVal)) : min;
    const lin = max > min ? (safe - min) / (max - min) : 0;
    const baseNorm = curve !== 1 ? Math.pow(Math.max(0, lin), 1 / curve) : lin;
    const delta = cfg.bipolar !== false ? (this.val - 0.5) * 2 * depth : this.val * depth;
    const effNorm = Math.max(0, Math.min(1, baseNorm + delta));
    this.vis[key] = Number(effNorm.toFixed(3));
    const shaped = curve !== 1 ? Math.pow(effNorm, curve) : effNorm;
    return min + shaped * (max - min);
  }
}

export class LfoBankEngine {
  constructor(count = 3) {
    this.lfos = Array.from({ length: count }, () => new SingleLfo());
    this.mergedVis = Object.create(null);
  }

  step(blockSamples, cfgs, bursts, bpm, sr, chaosEng = null, ch = 0) {
    this.mergedVis = Object.create(null);
    for (let i = 0; i < this.lfos.length; i++) {
      const base = cfgs?.[i] || {}, b = (bursts?.[i] || 0) > 0, on = Boolean(base.enabled || b);
      const scope = `lfo${i}`, chOn = on && base.chaosOn !== false;
      let rateHz = Number(base.rateHz) || 1.5;
      let depth = Number.isFinite(Number(base.depth)) ? Number(base.depth) : 0.6;
      let smooth = Number.isFinite(Number(base.smooth)) ? Number(base.smooth) : 0;
      if (chaosEng && chOn && ch > 0.005) {
        if (!base.sync) rateHz = chaosEng.mod(scope, 'rateHz', rateHz, ch, true);
        depth = chaosEng.mod(scope, 'depth', depth, ch, true);
        smooth = chaosEng.mod(scope, 'smooth', smooth, ch, true);
      }
      for (let j = 0; j < this.lfos.length; j++) {
        if (j === i) continue;
        const bj = cfgs?.[j] || {}, onJ = Boolean(bj.enabled || (bursts?.[j] || 0) > 0);
        if (!onJ) continue;
        const runJ = { ...bj, enabled: true }, lj = this.lfos[j];
        if (!base.sync) rateHz = lj.apply(scope, 'rateHz', rateHz, runJ);
        depth = lj.apply(scope, 'depth', depth, runJ);
        smooth = lj.apply(scope, 'smooth', smooth, runJ);
        for (const f of ['rateHz', 'depth', 'smooth']) {
          const k = `${scope}.${f}`;
          if (lj.vis[k] !== undefined) this.mergedVis[k] = lj.vis[k];
        }
      }
      this.lfos[i].step(blockSamples, { ...base, enabled: on }, bpm, sr, rateHz, depth, smooth);
    }
  }

  applyAll(scope, field, baseVal, cfgs, bursts) {
    let cur = baseVal;
    for (let i = 0; i < this.lfos.length; i++) {
      const base = cfgs?.[i], b = (bursts?.[i] || 0) > 0;
      const run = b && !base?.enabled ? { ...(base || {}), enabled: true } : base;
      if (run?.enabled) {
        const next = this.lfos[i].apply(scope, field, cur, run);
        if (this.lfos[i].vis[`${scope}.${field}`] !== undefined) this.mergedVis[`${scope}.${field}`] = this.lfos[i].vis[`${scope}.${field}`];
        cur = next;
      }
    }
    return cur;
  }

  mergeVis(chaosSnap) {
    const out = { ...(chaosSnap || {}) }, keys = Object.keys(this.mergedVis);
    for (let i = 0; i < keys.length; i++) out[keys[i]] = this.mergedVis[keys[i]];
    return out;
  }

  telemetry(cfgs, bursts) {
    const phases = [], vals = [], depths = [], smooths = [], active = [];
    for (let i = 0; i < this.lfos.length; i++) {
      const e = this.lfos[i], c = cfgs?.[i] || {}, hasT = Array.isArray(c.targets) && c.targets.length > 0;
      phases.push(e.phase); vals.push(e.val);
      depths.push(Number(e.effDepth.toFixed(3))); smooths.push(Number(e.effSmooth.toFixed(3)));
      active.push(Boolean((c.enabled && hasT && e.effDepth > 0.005) || (bursts?.[i] || 0) > 0));
    }
    return { phases, vals, depths, smooths, active };
  }
}
