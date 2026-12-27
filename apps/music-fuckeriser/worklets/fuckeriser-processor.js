import { ChaosEngine } from './chaos-mod.js';
import { LfoBankEngine } from './lfo-mod.js';
import { moveCdjScrub, startCdjScrub, stopCdjScrub, triggerCdjNudge } from './cdj-dsp.js';
import { captureSyncFreeze, createChainBuffers, DEFAULT_CHAIN, runChainStep, sanitizeChain } from './chain-dsp.js';
import { MixBandCrossover } from './mix-band.js';
import { SpectralWideProcessor } from './spectral-wide.js';

const IDS = ['freeze', 'dropout', 'glitch', 'blowout', 'peak', 'stall'];
const ALL_MODS = ['syncFreeze', 'pcDac', 'grainDrop', 'megaVoice', 'cdjTransport', ...IDS];
const EMPTY_VIS = {};
const softLimit = (x, k = 0.78) => { const a = Math.abs(x); return a <= k ? x : (x < 0 ? -1 : 1) * (k + (0.99 - k) * Math.tanh((a - k) / (1 - k))); };

class FuckeriserProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.bufs = createChainBuffers(sampleRate); this.chainOrder = [...DEFAULT_CHAIN];
    this.mixBand = new MixBandCrossover(); this.spectral = new SpectralWideProcessor();
    this.sL = 0; this.sR = 0; this.sigEnv = 0; this.totalSamples = 0;
    this.lastTrig = Object.create(null); this.winAct = Object.create(null);
    this.drp = { bpL: 0, lpL: 0, bpR: 0, lpR: 0 };
    this.burst = { syncFreeze: 0, pcDac: 0, grainDrop: 0, megaVoice: 0, cdjTransport: 0, lfo: [0, 0, 0] };
    this.master = { mix: 1, mixLowHz: 20, mixHighHz: 20000, mixInvert: false, chaos: 0, outputGain: 0.88, safetyLimiter: true, spectralWide: false, bypass: false };
    this.sf = { enabled: true, frozen: false, sync: true, bpmSource: 'daw', bpm: 120, sliceMs: 125, amount: 1, chaosOn: true, captureSeq: 0 };
    this.sfOn = false; this.sfPos = 0; this.sfBeatPos = 0; this.lastCapSeq = 0;
    this.dac = { enabled: false, mode: 'sb8', sampleRateHz: 11025, bits: 8, codecTone: 0.45, dirt: 0.35, amount: 1, chaosOn: true };
    this.d = { ph: 0, hL: 0, hR: 0, lpL: 0, lpR: 0, hpL: 0, hpR: 0, pL: 0, pR: 0, eL: 0, eR: 0, osc: 0, env: 0, freq: 220, zc: 0, sgn: 1, bus: 0 };
    this.gd = { enabled: false, intervalMs: 22, randomness: 0.55, tonality: 0.62, freqHz: 1850, amount: 1, chaosOn: true };
    this.g = { cnt: 0, dropLeft: 0, dropTot: 1, chMask: 3, prick: 1, fCur: 1850, bpL: 0, lpL: 0, bpR: 0, lpR: 0, ph: 0, env: 0, spkL: 0, spkR: 0, pL: 0, pR: 0 };
    this.mv = { enabled: false, dacRateHz: 13500, ladderFuzz: 0.68, z80Jitter: 0.45, vocalTone: 0.58, amount: 1, chaosOn: true };
    this.m = { ph: 0, nextStep: 3, held: 0, env: 0, hp: 0, bp: 0, lp1: 0, lp2: 0 };
    this.cdj = { enabled: false, mode: 'mt500', pitchPct: -18, grainMs: 26, grit: 0.68, jogStep: 0.35, skip: 0, sync: true, syncDiv: '1/8', amount: 1, chaosOn: true };
    this.c = {};
    this.lfos = [0, 1, 2].map((i) => ({ enabled: false, shape: ['sine', 'tri', 'saw'][i], rateHz: [1.5, 2.5, 0.8][i], sync: false, syncDiv: ['1/4', '1/8', '1/2'][i], depth: [0.65, 0.55, 0.6][i], smooth: [0.08, 0.05, 0.12][i], bipolar: true, chaosOn: true, targets: [], table: null }));
    this.bp = {
      ch: 0, sfSliceMs: 125, amt: Object.fromEntries(ALL_MODS.map((k) => [k, 1])),
      dac: { mode: 'sb8', sampleRateHz: 11025, bits: 8, codecTone: 0.45, dirt: 0.35 },
      dacSpam: { mode: 'sb8', sampleRateHz: 2400, bits: 4, codecTone: 0.85, dirt: 0.8 },
      gd: { intervalMs: 22, randomness: 0.55, tonality: 0.62, freqHz: 1850 },
      mv: { dacRateHz: 13500, ladderFuzz: 0.68, z80Jitter: 0.45, vocalTone: 0.58 },
      mvSpam: { dacRateHz: 5200, ladderFuzz: 0.92, z80Jitter: 0.95, vocalTone: 0.78 },
      cdj: { mode: 'mt500', pitchPct: -18, grainMs: 26, grit: 0.68, jogStep: 0.35, skip: 0, sync: true, syncDiv: '1/8', bpm: 120 }
    };
    this.mods = {}; this.eff = {}; this.st = {};
    for (const id of IDS) {
      this.mods[id] = { enabled: false, prob: 0.2, rate: 2, lengthMs: 120, severity: 0.6, crackleHz: 2400, amount: 1, chaosOn: true };
      this.eff[id] = { prob: 0.2, rate: 2, lengthMs: 120, severity: 0.6, crackleHz: 2400 };
      this.st[id] = { left: 0, total: 1, cool: 4096, a: 0, b: 0, c: 0, d: 0, e: 0 };
    }
    this.chaosEng = new ChaosEngine(); this.lfoBank = new LfoBankEngine(3);
    this.holdL = 0; this.holdR = 0; this.holdCnt = 0; this.telemCnt = 0; this.pkL = 0; this.pkR = 0;

    this.port.onmessage = ({ data }) => {
      if (!data) return;
      if (data.type === 'state') {
        if (data.master) this.master = { ...this.master, ...data.master };
        if (data.modules) for (const id of IDS) if (data.modules[id]) { this.mods[id] = { ...this.mods[id], ...data.modules[id] }; if (!this.mods[id].enabled) this.handleRelease(id); }
        if (data.syncFreeze) {
          this.sf = { ...this.sf, ...data.syncFreeze };
          if ((this.sf.captureSeq || 0) !== this.lastCapSeq) { this.lastCapSeq = this.sf.captureSeq || 0; captureSyncFreeze(this); }
          if (!this.sf.frozen) this.handleRelease('syncFreeze');
        }
        if (data.pcDac) { this.dac = { ...this.dac, ...data.pcDac }; if (!this.dac.enabled) this.handleRelease('pcDac'); }
        if (data.grainDrop) { this.gd = { ...this.gd, ...data.grainDrop }; if (!this.gd.enabled) this.handleRelease('grainDrop'); }
        if (data.megaVoice) { this.mv = { ...this.mv, ...data.megaVoice }; if (!this.mv.enabled) this.handleRelease('megaVoice'); }
        if (data.cdjTransport) { this.cdj = { ...this.cdj, ...data.cdjTransport }; if (!this.cdj.enabled) this.handleRelease('cdjTransport'); }
        if (Array.isArray(data.lfos)) for (let i = 0; i < 3; i++) if (data.lfos[i]) this.lfos[i] = { ...this.lfos[i], ...data.lfos[i] };
        if (Array.isArray(data.signalChain)) this.chainOrder = sanitizeChain(data.signalChain);
      } else if (data.type === 'trigger') this.handleTrigger(data.id, data.spam, data.idx);
    };
  }

  handleRelease(id, idx = 0) {
    if (id === 'lfo') { this.burst.lfo[Math.max(0, Math.min(2, Number(idx) || 0))] = 0; return; }
    if (this.burst[id] !== undefined) this.burst[id] = 0;
    if (id === 'glitch') this.holdCnt = 0;
    if (this.st[id]) { this.st[id].left = 0; if (id === 'dropout' && !this.mods.dropout.enabled) this.drp = { bpL: 0, lpL: 0, bpR: 0, lpR: 0 }; }
    if (id === 'grainDrop' && !this.gd.enabled) { this.g.dropLeft = 0; this.g.spkL = 0; this.g.spkR = 0; this.g.bpL = 0; this.g.lpL = 0; this.g.bpR = 0; this.g.lpR = 0; }
    if (id === 'cdjTransport' && !this.cdj.enabled) { this.c.nudgeLeft = 0; this.c.spinUp = 0; this.c.scrubHeld = false; }
    this.winAct[id] = 0;
  }

  handleTrigger(id, arg = false, idx = 0) {
    if (arg === 'release') return this.handleRelease(id, idx);
    if (id === 'cdjScrubStart') return startCdjScrub(this.c, sampleRate);
    if (id === 'cdjScrubMove') return moveCdjScrub(this.c, arg);
    if (id === 'cdjScrubEnd') return stopCdjScrub(this.c, Boolean(arg), sampleRate);
    if (id === 'cdjNudge') return triggerCdjNudge(this.c, sampleRate);
    const prev = this.lastTrig[id] ?? -999999, spam = Boolean(arg) || (this.totalSamples - prev < sampleRate * 0.13);
    this.lastTrig[id] = this.totalSamples;
    const dur = Math.floor(sampleRate * (spam ? 0.042 : 0.13));
    if (id === 'ALL') { IDS.forEach((m) => this.fire(m, true, spam)); this.triggerGrainBurst(spam); this.burst.pcDac = dur; this.burst.megaVoice = dur; this.burst.cdjTransport = dur; triggerCdjNudge(this.c, sampleRate); return; }
    if (id === 'grainDrop') { this.burst.grainDrop = dur; this.triggerGrainBurst(spam); return; }
    if (id === 'syncFreeze') { if (!this.sfOn) captureSyncFreeze(this); else { this.sfPos = 0; this.sfBeatPos = 0; } this.burst.syncFreeze = dur; return; }
    if (id === 'pcDac') { this.d.ph = 999; this.burst.pcDac = dur; return; }
    if (id === 'megaVoice') { this.m.ph = 999; this.burst.megaVoice = dur; return; }
    if (id === 'cdjTransport') { this.c.ph = 0; triggerCdjNudge(this.c, sampleRate); this.burst.cdjTransport = dur; return; }
    if (id === 'lfo') { const i = Math.max(0, Math.min(2, Number(idx) || 0)); this.lfoBank.lfos[i].phase = 0; this.burst.lfo[i] = dur; return; }
    if (this.st[id]) this.fire(id, true, spam);
  }

  triggerGrainBurst(spam = false) {
    const g = this.g, f = Math.max(60, Math.min(14000, Number(this.gd.freqHz) || 1850));
    g.cnt = Math.max(18, Math.floor((Math.max(1, Number(this.gd.intervalMs) || 22) / 1000) * sampleRate));
    g.dropTot = spam ? Math.floor(sampleRate * 0.036) : Math.max(12, Math.floor(g.cnt * 0.65));
    g.dropLeft = g.dropTot; g.chMask = 3; g.prick = Math.random() < 0.5 ? 1 : -1; g.fCur = f; g.spkL = g.prick * 0.95; g.spkR = -g.prick * 0.95;
  }

  fire(id, forced = false, spam = false) {
    const m = this.mods[id], em = this.eff[id], s = this.st[id], b = this.bufs;
    if (!m || (!m.enabled && !forced)) return;
    const sev = Math.max(0, Math.min(1, forced ? (m.severity ?? 0.5) : em.severity));
    const lenMs = spam ? 40 : (forced ? Math.min(260, m.lengthMs || 100) : em.lengthMs);
    const len = Math.max(16, Math.floor((Math.max(1, Math.min(4500, spam ? lenMs : lenMs * (0.5 + Math.random() * 1.05))) / 1000) * sampleRate));
    s.left = len; s.total = len; this.holdCnt = 0;
    if (id === 'freeze') { s.a = Math.max(24, Math.min(b.frzLen - 64, Math.floor(((420 * Math.pow(0.0022, sev)) / 1000) * sampleRate))); s.b = (b.frzW - s.a + b.frzLen) % b.frzLen; s.c = 0; s.d = sev > 0.72 ? Math.floor(s.a * 0.17) : 0; }
    else if (id === 'stall') { s.a = (b.stlW - 256 + b.stlLen) % b.stlLen; const rev = Math.random() < sev * 0.45; s.b = rev ? -(0.18 + Math.pow(sev, 1.8) * 2.3) : (0.96 - Math.pow(sev, 1.15) * 0.945); s.c = sev > 0.55 ? (rev ? 1.0 : -0.75 * sev) : 0; }
    else if (id === 'peak') { s.a = Math.random() < 0.5 ? 1 : -1; s.b = 1.8 + Math.pow(sev, 1.65) * 34; s.c = Math.floor(Math.random() * 4); s.d = 0; s.e = s.a * (0.35 + sev * 1.15); }
    else if (id === 'blowout') { s.a = (Math.random() - 0.5) * Math.pow(sev, 1.5) * 0.85; s.b = 1.25 * Math.pow(115, sev); }
  }

  modParam(sc, fl, base, ch, chOn) {
    const v = chOn && ch > 0.005 ? this.chaosEng.mod(sc, fl, base, ch, true) : base;
    return this.lfoBank.applyAll(sc, fl, v, this.lfos, this.burst.lfo);
  }

  evalBlockParams(n) {
    const ch = Math.max(0, Math.min(2, Number(this.master.chaos) || 0)), bp = this.bp; bp.ch = ch;
    this.chaosEng.beginBlock(); if (ch > 0.005) this.chaosEng.step(n, ch, sampleRate);
    this.lfoBank.step(n, this.lfos, this.burst.lfo, this.sf.bpm, sampleRate, this.chaosEng, ch);
    for (let i = 0; i < 3; i++) if (this.burst.lfo[i] > 0) this.burst.lfo[i] = Math.max(0, this.burst.lfo[i] - n);
    for (let k = 0; k < IDS.length; k++) {
      const id = IDS[k], m = this.mods[id], ef = this.eff[id], on = Boolean(m.enabled), chOn = on && m.chaosOn !== false;
      ef.prob = this.modParam(id, 'prob', m.prob, ch, chOn); ef.rate = this.modParam(id, 'rate', m.rate, ch, chOn);
      ef.lengthMs = this.modParam(id, 'lengthMs', m.lengthMs, ch, chOn); ef.severity = this.modParam(id, 'severity', m.severity, ch, chOn);
      bp.amt[id] = this.modParam(id, 'amount', m.amount ?? 1, ch, chOn);
      if (id === 'dropout') ef.crackleHz = this.modParam(id, 'crackleHz', m.crackleHz ?? 2400, ch, chOn);
      const s = this.st[id]; if (s.left > 0 || !on) continue;
      const baseStep = Math.max(64, Math.floor(sampleRate / Math.max(0.03, Math.min(60, ef.rate))));
      if (s.cool > baseStep * 1.4) s.cool = baseStep;
      if ((s.cool -= n) <= 0) { const p = Math.max(0, Math.min(1, ef.prob)); s.cool = Math.max(48, Math.floor(baseStep * (p >= 0.99 ? 0.35 : 0.35 + Math.random() * 1.3))); if (p > 0 && Math.random() < p) this.fire(id, false, false); }
    }
    const sfOn = Boolean(this.sf.frozen && this.sf.enabled !== false) && this.sf.chaosOn !== false, dacOn = Boolean(this.dac.enabled) && this.dac.chaosOn !== false;
    const gdOn = Boolean(this.gd.enabled) && this.gd.chaosOn !== false, mvOn = Boolean(this.mv.enabled) && this.mv.chaosOn !== false, cdjOn = Boolean(this.cdj.enabled) && this.cdj.chaosOn !== false;
    bp.sfSliceMs = this.modParam('syncFreeze', 'sliceMs', this.sf.sliceMs, ch, sfOn); bp.amt.syncFreeze = this.modParam('syncFreeze', 'amount', this.sf.amount ?? 1, ch, sfOn);
    bp.dac.mode = this.dac.mode; bp.dac.sampleRateHz = this.modParam('pcDac', 'sampleRateHz', this.dac.sampleRateHz, ch, dacOn); bp.dac.bits = this.modParam('pcDac', 'bits', this.dac.bits, ch, dacOn); bp.dac.codecTone = this.modParam('pcDac', 'codecTone', this.dac.codecTone, ch, dacOn); bp.dac.dirt = this.modParam('pcDac', 'dirt', this.dac.dirt, ch, dacOn); bp.amt.pcDac = this.modParam('pcDac', 'amount', this.dac.amount ?? 1, ch, dacOn);
    bp.dacSpam.mode = this.dac.mode; bp.dacSpam.sampleRateHz = Math.max(450, bp.dac.sampleRateHz * 0.28);
    bp.gd.intervalMs = this.modParam('grainDrop', 'intervalMs', this.gd.intervalMs, ch, gdOn); bp.gd.randomness = this.modParam('grainDrop', 'randomness', this.gd.randomness, ch, gdOn); bp.gd.tonality = this.modParam('grainDrop', 'tonality', this.gd.tonality, ch, gdOn); bp.gd.freqHz = this.modParam('grainDrop', 'freqHz', this.gd.freqHz, ch, gdOn); bp.amt.grainDrop = this.modParam('grainDrop', 'amount', this.gd.amount ?? 1, ch, gdOn);
    bp.mv.dacRateHz = this.modParam('megaVoice', 'dacRateHz', this.mv.dacRateHz, ch, mvOn); bp.mv.ladderFuzz = this.modParam('megaVoice', 'ladderFuzz', this.mv.ladderFuzz, ch, mvOn); bp.mv.z80Jitter = this.modParam('megaVoice', 'z80Jitter', this.mv.z80Jitter, ch, mvOn); bp.mv.vocalTone = this.modParam('megaVoice', 'vocalTone', this.mv.vocalTone, ch, mvOn); bp.amt.megaVoice = this.modParam('megaVoice', 'amount', this.mv.amount ?? 1, ch, mvOn);
    bp.cdj.mode = this.cdj.mode; bp.cdj.sync = this.cdj.sync !== false; bp.cdj.syncDiv = this.cdj.syncDiv || '1/8'; bp.cdj.bpm = Number(this.sf.bpm) || 120;
    bp.cdj.pitchPct = this.modParam('cdjTransport', 'pitchPct', this.cdj.pitchPct, ch, cdjOn); bp.cdj.grainMs = this.modParam('cdjTransport', 'grainMs', this.cdj.grainMs, ch, cdjOn); bp.cdj.grit = this.modParam('cdjTransport', 'grit', this.cdj.grit, ch, cdjOn); bp.cdj.jogStep = this.modParam('cdjTransport', 'jogStep', this.cdj.jogStep, ch, cdjOn); bp.cdj.skip = this.modParam('cdjTransport', 'skip', this.cdj.skip ?? 0, ch, cdjOn); bp.amt.cdjTransport = this.modParam('cdjTransport', 'amount', this.cdj.amount ?? 1, ch, cdjOn);
    return bp;
  }

  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0]; if (!out || !out.length) return true;
    const outL = out[0], outR = out[1] || out[0], inL = inp && inp[0] ? inp[0] : null, inR = inp && inp[1] ? inp[1] : inL, n = outL.length;
    this.totalSamples += n;
    const bp = this.evalBlockParams(n), { mix, outputGain, safetyLimiter, spectralWide, bypass } = this.master, chain = this.chainOrder, chainLen = chain.length;
    const bandActive = !bypass && this.mixBand.prepare(this.master, sampleRate), mb = this.mixBand, limKnee = spectralWide ? 0.84 : 0.78;
    const sfSliceLen = Math.max(24, Math.min(this.bufs.sfLen - 64, Math.floor((Math.max(1, Math.min(2000, bp.sfSliceMs)) / 1000) * sampleRate)));
    const beatSamples = Math.max(1024, Math.floor((60 / Math.max(30, Math.min(300, Number(this.sf.bpm) || 120))) * sampleRate));
    const wantFreeze = Boolean(this.sf.frozen && this.sf.enabled !== false);
    if (wantFreeze && !this.sfOn) { captureSyncFreeze(this); this.sfOn = true; } else if (!wantFreeze && this.sfOn) this.sfOn = false;
    for (let i = 0; i < n; i++) {
      const dryL = inL ? inL[i] : 0, dryR = inR ? inR[i] : 0, absIn = Math.abs(dryL) + Math.abs(dryR);
      this.sigEnv = absIn > this.sigEnv ? absIn : this.sigEnv * 0.9996;
      let l = dryL, r = dryR;
      if (!bypass) {
        this.sL = dryL; this.sR = dryR;
        for (let c = 0; c < chainLen; c++) runChainStep(this, chain[c], bp, sampleRate, sfSliceLen, beatSamples);
        if (spectralWide) { this.spectral.process(dryL, dryR, this.sL, this.sR, sampleRate); this.sL = this.spectral.outL; this.sR = this.spectral.outR; }
        let cleanL = dryL, cleanR = dryR;
        if (bandActive) { mb.split(0, dryL); cleanL = mb.inBand; mb.split(1, dryR); cleanR = mb.inBand; }
        l = cleanL * (1 - mix) + this.sL * mix; r = cleanR * (1 - mix) + this.sR * mix;
      }
      l *= outputGain; r *= outputGain;
      if (safetyLimiter) { l = softLimit(l, limKnee); r = softLimit(r, limKnee); } else { l = Math.max(-1, Math.min(1, l)); r = Math.max(-1, Math.min(1, r)); }
      outL[i] = l; outR[i] = r;
      if (Math.abs(l) > this.pkL) this.pkL = Math.abs(l);
      if (Math.abs(r) > this.pkR) this.pkR = Math.abs(r);
    }
    if ((this.telemCnt += n) >= 1536) {
      const audible = !bypass && mix > 0.002 && outputGain > 0.002, active = {};
      for (let i = 0; i < ALL_MODS.length; i++) { const k = ALL_MODS[i]; active[k] = Boolean(audible && this.winAct[k]); this.winAct[k] = 0; }
      const lfoT = this.lfoBank.telemetry(this.lfos, this.burst.lfo), anyLfo = this.lfos.some((c, idx) => c.enabled || this.burst.lfo[idx] > 0);
      const chaosVis = (bp.ch > 0.005 && this.chaosEng.hasVis) || anyLfo ? this.lfoBank.mergeVis(this.chaosEng.snapshotVis(bp.ch)) : EMPTY_VIS;
      this.port.postMessage({ type: 'telemetry', active, peakL: this.pkL, peakR: this.pkR, chaosVis, lfoPhases: lfoT.phases, lfoVals: lfoT.vals, lfoDepths: lfoT.depths, lfoSmooths: lfoT.smooths, lfoActive: lfoT.active });
      this.pkL = 0; this.pkR = 0; this.telemCnt = 0;
    }
    return true;
  }
}

registerProcessor('fuckeriser-processor', FuckeriserProcessor);
