import { applyGrainDrop, applyMegaVoice, applyPcDac, applyPeak } from './dsp-modules.js';
import { applyCdjTransport, isCdjScrubbing, recordCdjInput } from './cdj-dsp.js';

export const DEFAULT_CHAIN = [
  'syncFreeze', 'freeze', 'stall', 'glitch', 'blowout', 'peak',
  'dropout', 'grainDrop', 'pcDac', 'megaVoice', 'cdjTransport'
];

export function sanitizeChain(raw) {
  if (!Array.isArray(raw)) return [...DEFAULT_CHAIN];
  const seen = new Set(), out = [];
  for (const id of raw) if (DEFAULT_CHAIN.includes(id) && !seen.has(id)) { seen.add(id); out.push(id); }
  for (const id of DEFAULT_CHAIN) if (!seen.has(id)) out.push(id);
  return out;
}

export function createChainBuffers(sr) {
  const sfLen = Math.max(98000, Math.floor(sr * 2.05)), frzLen = Math.max(32768, Math.floor(sr * 0.75)), stlLen = Math.max(110000, Math.floor(sr * 2.5));
  return {
    sfLen, sfInL: new Float32Array(sfLen), sfInR: new Float32Array(sfLen), sfCapL: new Float32Array(sfLen), sfCapR: new Float32Array(sfLen), sfW: 0, sfCaptured: false,
    frzLen, frzL: new Float32Array(frzLen), frzR: new Float32Array(frzLen), frzW: 0,
    stlLen, stlL: new Float32Array(stlLen), stlR: new Float32Array(stlLen), stlW: 0
  };
}

export function captureSyncFreeze(proc) {
  const b = proc.bufs, w = b.sfW, n = b.sfLen, tail = n - w;
  b.sfCapL.set(b.sfInL.subarray(w, n), 0); if (w > 0) b.sfCapL.set(b.sfInL.subarray(0, w), tail);
  b.sfCapR.set(b.sfInR.subarray(w, n), 0); if (w > 0) b.sfCapR.set(b.sfInR.subarray(0, w), tail);
  b.sfCaptured = true; proc.sfPos = 0; proc.sfBeatPos = 0;
}

function shapeBlowout(x, bias, drv, sev) {
  const v = (x + bias) * drv;
  if (sev < 0.3) return Math.tanh(v);
  const folded = Math.sin(Math.max(-9.5, Math.min(9.5, v))) * (0.7 + sev * 0.55);
  return sev > 0.75 && Math.abs(x) < (sev - 0.72) * 0.35 ? folded * 0.15 : folded;
}

function applyDropoutStep(proc, l, r, sr) {
  const s = proc.st.dropout, drp = proc.drp, active = s.left > 0;
  const ring = Math.abs(drp.bpL) + Math.abs(drp.bpR) + Math.abs(drp.lpL) + Math.abs(drp.lpR) > 0.0004;
  if (!active && !ring) return;
  let oL = l, oR = r, exL = 0, exR = 0;
  const sev = proc.eff.dropout.severity;
  if (active) {
    proc.winAct.dropout = 1;
    const kp = Math.pow(Math.max(0, 1 - sev), 3.0);
    oL = l * kp; oR = r * kp;
    if ((s.left === s.total || s.left === 1) && sev > 0.08) {
      const pop = (Math.random() - 0.5) * Math.pow(sev, 1.3) * 0.62;
      exL += pop; exR += pop * (0.72 + Math.random() * 0.48);
    } else if (sev > 0.25 && Math.random() < (sev - 0.25) * 0.00038) {
      const sp = (Math.random() * 2 - 1) * (0.2 + sev * 0.42);
      exL += sp; exR -= sp * 0.75;
    }
    s.left--;
  }
  const freq = Math.max(20, Math.min(20000, proc.eff.dropout.crackleHz || 2400));
  const f = Math.min(0.985, 2 * Math.sin((Math.PI * Math.min(sr * 0.46, freq)) / sr));
  const q = freq < 180 ? 0.28 : freq > 8000 ? 0.58 : 0.42;
  const hpL = exL - drp.lpL - q * drp.bpL, hpR = exR - drp.lpR - q * drp.bpR;
  drp.bpL = Math.max(-1.4, Math.min(1.4, (drp.bpL + f * hpL) * 0.996)); drp.lpL = (drp.lpL + f * drp.bpL) * 0.996;
  drp.bpR = Math.max(-1.4, Math.min(1.4, (drp.bpR + f * hpR) * 0.996)); drp.lpR = (drp.lpR + f * drp.bpR) * 0.996;
  const hiMix = Math.max(0, Math.min(1, (freq - 6500) / 11500)), loMix = Math.max(0, Math.min(1, (380 - freq) / 360));
  proc.sL = oL + drp.bpL * (1.15 - hiMix * 0.45) + drp.lpL * (loMix * 1.15) + hpL * (hiMix * 0.68);
  proc.sR = oR + drp.bpR * (1.15 - hiMix * 0.45) + drp.lpR * (loMix * 1.15) + hpR * (hiMix * 0.68);
}

function runModuleCore(proc, id, bp, sr, sfSliceLen, beatSamples) {
  const l = proc.sL, r = proc.sR, b = proc.bufs, wAct = proc.winAct;
  if (id === 'syncFreeze') {
    b.sfInL[b.sfW] = l; b.sfInR[b.sfW] = r; b.sfW = (b.sfW + 1) % b.sfLen;
    const burst = proc.burst.syncFreeze > 0; if (burst) proc.burst.syncFreeze--;
    if (!proc.sfOn && !burst) return;
    if (!b.sfCaptured) captureSyncFreeze(proc);
    wAct.syncFreeze = 1;
    const useLen = burst && !proc.sfOn ? Math.min(sfSliceLen, Math.max(64, Math.floor(sr * 0.045))) : sfSliceLen;
    if (proc.sf.sync && ++proc.sfBeatPos >= beatSamples) { proc.sfBeatPos = 0; proc.sfPos = 0; }
    const p = proc.sfPos % useLen, startIdx = Math.max(0, b.sfLen - useLen), idx = startIdx + p, xf = Math.min(24, useLen >> 3);
    let oL = b.sfCapL[idx], oR = b.sfCapR[idx];
    if (xf > 1 && p >= useLen - xf) {
      const g = (p - (useLen - xf)) / xf, sIdx = Math.max(0, startIdx - xf + (p - (useLen - xf)));
      oL = oL * (1 - g) + b.sfCapL[sIdx] * g; oR = oR * (1 - g) + b.sfCapR[sIdx] * g;
    }
    proc.sfPos = (p + 1) % useLen; proc.sL = oL; proc.sR = oR; return;
  }
  if (id === 'freeze') {
    const s = proc.st.freeze;
    if (s.left <= 0) { b.frzL[b.frzW] = l; b.frzR[b.frzW] = r; b.frzW = (b.frzW + 1) % b.frzLen; return; }
    wAct.freeze = 1; proc.sL = b.frzL[(s.b + (s.c % s.a)) % b.frzLen]; proc.sR = b.frzR[(s.b + ((s.c + s.d) % s.a)) % b.frzLen]; s.c++; s.left--; return;
  }
  if (id === 'stall') {
    const s = proc.st.stall;
    if (s.left <= 0) { b.stlL[b.stlW] = l; b.stlR[b.stlW] = r; b.stlW = (b.stlW + 1) % b.stlLen; return; }
    wAct.stall = 1; const idx = ((Math.floor(s.a) % b.stlLen) + b.stlLen) % b.stlLen;
    s.a += s.b * Math.max(0.015, 1 + s.c * (1 - s.left / Math.max(1, s.total))); s.left--; proc.sL = b.stlL[idx]; proc.sR = b.stlR[idx]; return;
  }
  if (id === 'glitch') {
    const s = proc.st.glitch; if (s.left <= 0) return;
    wAct.glitch = 1; const sev = proc.eff.glitch.severity, stp = Math.max(1, Math.floor(Math.pow(220, sev))), q = Math.pow(2, Math.max(1.1, 15 - sev * 13.9));
    if (proc.holdCnt <= 0) { proc.holdL = Math.round(l * q) / q; proc.holdR = Math.round(r * q) / q; if (sev > 0.72 && Math.random() < (sev - 0.7) * 0.45) { proc.holdL *= -1; proc.holdR = (Math.random() * 2 - 1) * sev; } proc.holdCnt = stp; }
    proc.holdCnt--; s.left--; proc.sL = proc.holdL; proc.sR = proc.holdR; return;
  }
  if (id === 'blowout') {
    const s = proc.st.blowout; if (s.left <= 0) return;
    wAct.blowout = 1; const sev = proc.eff.blowout.severity, drv = 1.25 * Math.pow(115, sev);
    s.left--; proc.sL = shapeBlowout(l, s.a, drv, sev); proc.sR = shapeBlowout(r, s.a, drv, sev); return;
  }
  if (id === 'peak') { if (proc.st.peak.left <= 0) return; wAct.peak = 1; const p = applyPeak(l, r, proc.st.peak, proc.eff.peak.severity); proc.sL = p[0]; proc.sR = p[1]; return; }
  if (id === 'dropout') { applyDropoutStep(proc, l, r, sr); return; }
  if (id === 'grainDrop') {
    const burst = proc.burst.grainDrop > 0; if (burst) proc.burst.grainDrop--;
    if (!(proc.gd.enabled || burst || proc.g.dropLeft > 0 || Math.abs(proc.g.spkL) > 0.001)) return;
    if (proc.g.dropLeft > 0 || burst) wAct.grainDrop = 1;
    const p = applyGrainDrop(l, r, proc.g, bp.gd, sr); proc.sL = p[0]; proc.sR = p[1]; return;
  }
  if (id === 'pcDac') {
    const burst = proc.burst.pcDac > 0; if (burst) proc.burst.pcDac--;
    if (!proc.dac.enabled && !burst) return;
    if (burst || proc.sigEnv > 0.002) wAct.pcDac = 1;
    const p = applyPcDac(l, r, proc.d, burst && proc.dac.enabled ? bp.dacSpam : bp.dac, sr); proc.sL = p[0]; proc.sR = p[1]; return;
  }
  if (id === 'megaVoice') {
    const burst = proc.burst.megaVoice > 0; if (burst) proc.burst.megaVoice--;
    if (!proc.mv.enabled && !burst) return;
    if (burst || proc.sigEnv > 0.002) wAct.megaVoice = 1;
    const p = applyMegaVoice(l, r, proc.m, burst && proc.mv.enabled ? bp.mvSpam : bp.mv, sr); proc.sL = p[0]; proc.sR = p[1]; return;
  }
  if (id === 'cdjTransport') {
    recordCdjInput(proc.c, l, r, sr);
    const burst = proc.burst.cdjTransport > 0, scrubbing = isCdjScrubbing(proc.c); if (burst) proc.burst.cdjTransport--;
    if (!proc.cdj.enabled && !burst && !scrubbing) return;
    if (burst || scrubbing || proc.sigEnv > 0.002) wAct.cdjTransport = 1;
    const p = applyCdjTransport(l, r, proc.c, bp.cdj, sr, Boolean(proc.cdj.enabled || burst)); proc.sL = p[0]; proc.sR = p[1];
  }
}

export function runChainStep(proc, id, bp, sr, sfSliceLen, beatSamples) {
  const inL = proc.sL, inR = proc.sR;
  runModuleCore(proc, id, bp, sr, sfSliceLen, beatSamples);
  const amt = bp.amt?.[id] ?? 1;
  if (amt < 0.999) {
    proc.sL = inL + (proc.sL - inL) * amt;
    proc.sR = inR + (proc.sR - inR) * amt;
    if (amt <= 0.001) proc.winAct[id] = 0;
  }
}
