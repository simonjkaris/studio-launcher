const OUT_PAIR = [0, 0];
const CDJ_SYNC_BEATS = { '1b': 4, '1/2': 2, '1/4': 1, '1/8': 0.5, '1/16': 0.25 };

function readLin(buf, len, idx) {
  let p = idx % len;
  if (p < 0) p += len;
  const i0 = Math.floor(p), i1 = (i0 + 1) % len;
  return buf[i0] + (buf[i1] - buf[i0]) * (p - i0);
}

const makeWin = (ph, grit) => {
  const tri = 1 - Math.abs(ph * 2 - 1);
  return tri * (1 - grit * 0.65) + Math.min(1, tri * (1.15 + grit * 2.4)) * (grit * 0.65);
};

function ensureState(st, sr) {
  const sLen = Math.max(48000, Math.floor(sr * 1.2)), oLen = Math.max(16384, Math.floor(sr * 0.35)), skLen = Math.max(88200, Math.floor(sr * 2.0));
  if (!st.sBufL || st.sBufL.length !== sLen) {
    Object.assign(st, { sBufL: new Float32Array(sLen), sBufR: new Float32Array(sLen), sLen, sw: 0, scrubHeld: false, scrubOff: 48, scrubCenter: Math.floor(sr * 0.22), scrubPh: 0, manVel: 0, manHold: 0, spinUp: 0, nudgeLeft: 0, nudgeTot: 1, nudgeDepth: 0, nudgeSign: 1, fCnt: 0, fHoldL: 0, fHoldR: 0 });
  }
  if (!st.bufL || st.bufL.length !== oLen) {
    Object.assign(st, { bufL: new Float32Array(oLen), bufR: new Float32Array(oLen), oLen, w: 0, ph: 0, jogCnt: 0, jogHold: 0, frameCnt: 0, frameJump: 0, combL: 0, combR: 0, lpL: 0, lpR: 0, dacPh: 0, hL: 0, hR: 0 });
  }
  if (!st.skBufL || st.skBufL.length !== skLen) {
    Object.assign(st, { skBufL: new Float32Array(skLen), skBufR: new Float32Array(skLen), skLen, skW: 0, skEnv: 0, skipCool: Math.floor(sr * 0.2), skipLeft: 0, skipGapLeft: 0, skipType: 0, skipLoopLen: 1, skipPos: 0, skipAnchor: 0, skipReps: 0, skipSwitchAt: 2, skipHop: 0, skipPrev: 0, skipLastL: 0, skipLastR: 0 });
  }
}

export function recordCdjInput(st, l, r, sr) { ensureState(st, sr); if (!st.scrubHeld) { st.sBufL[st.sw] = l; st.sBufR[st.sw] = r; st.sw = (st.sw + 1) % st.sLen; } }
export function startCdjScrub(st, sr) { ensureState(st, sr); Object.assign(st, { scrubHeld: true, spinUp: 0, nudgeLeft: 0, scrubCenter: Math.floor(sr * 0.22), scrubOff: Math.floor(sr * 0.04), scrubPh: 0, manVel: 0, manHold: 0 }); }
export function moveCdjScrub(st, vel) { if (st.scrubHeld) { st.manVel = Math.max(-2.6, Math.min(2.6, Number(vel) || 0)); st.manHold = 1; } }
export function stopCdjScrub(st, quickTap, sr) { ensureState(st, sr); const was = st.scrubHeld; st.scrubHeld = false; st.manHold = 0; st.manVel = 0; if (quickTap) triggerCdjNudge(st, sr); else if (was) st.spinUp = Math.floor(sr * 0.085); }
export function triggerCdjNudge(st, sr = 48000) { ensureState(st, sr); st.nudgeSign = -(st.nudgeSign || 1); st.nudgeTot = Math.floor(sr * 0.22); st.nudgeLeft = st.nudgeTot; st.nudgeDepth = Math.floor(sr * (st.nudgeSign > 0 ? 0.038 : 0.024)); }
export const isCdjScrubbing = (st) => Boolean(st && (st.scrubHeld || st.spinUp > 0 || st.nudgeLeft > 0));

function applyDiscmanSkip(l, r, st, skip, sync, syncDiv, bpm, sr) {
  st.skBufL[st.skW] = l; st.skBufR[st.skW] = r; st.skW = (st.skW + 1) % st.skLen;
  const sig = Math.abs(l) + Math.abs(r); st.skEnv = sig > st.skEnv ? sig : st.skEnv * 0.9992;
  if (skip <= 0.01) { st.skipLeft = 0; st.skipGapLeft = 0; st.skipPrev = 0; return null; }
  if (st.skipPrev <= 0.01) st.skipCool = Math.floor(sr * 0.05);
  st.skipPrev = skip;
  const frame = sr / 75;
  if (st.skipLeft <= 0 && st.skipGapLeft <= 0) {
    const safeBpm = Math.max(30, Math.min(300, Number(bpm) || 120));
    const beatGap = (60 / safeBpm) * (CDJ_SYNC_BEATS[syncDiv] || 0.5);
    const maxCool = sync ? Math.floor(sr * Math.max(0.08, beatGap * (1 + Math.round(Math.pow(1 - skip, 1.4) * 5)))) : Math.floor(sr * (0.08 + Math.pow(1 - skip, 1.8) * 3.0));
    if (st.skipCool > maxCool) st.skipCool = maxCool;
    if (--st.skipCool > 0 || st.skEnv < 0.006) return null;
    st.skipCool = Math.max(Math.floor(frame * 3), Math.floor(maxCool * (0.6 + Math.random() * 0.8)));
    if (Math.random() > 0.35 + skip * 0.65) return null;
    const roll = Math.random();
    st.skipType = roll < 0.56 ? 0 : roll < 0.84 ? 1 : 2;
    const fCount = st.skipType === 0 ? (6 + Math.floor(Math.random() * 8)) : st.skipType === 1 ? (5 + Math.floor(Math.random() * 6)) : (3 + Math.floor(Math.random() * 3));
    const reps = st.skipType === 0 ? (3 + Math.floor(Math.random() * (3 + skip * 5))) : st.skipType === 1 ? (4 + Math.floor(Math.random() * 4)) : (5 + Math.floor(Math.random() * (4 + skip * 5)));
    st.skipLoopLen = Math.max(Math.floor(frame * 2), Math.min(Math.floor(st.skLen * 0.28), Math.floor(fCount * frame)));
    st.skipAnchor = (st.skW - st.skipLoopLen + st.skLen) % st.skLen;
    st.skipLeft = Math.min(Math.floor(st.skLen * 0.65), reps * st.skipLoopLen);
    st.skipPos = 0; st.skipReps = 0; st.skipSwitchAt = 2 + Math.floor(Math.random() * 2);
    st.skipHop = -Math.floor((2 + Math.floor(Math.random() * 5)) * frame);
    st.skipGapLeft = Math.floor(sr * 0.0018); st.skipLastL = l; st.skipLastR = r;
  }
  if (st.skipGapLeft > 0) {
    st.skipGapLeft--; st.skipLastL *= 0.68; st.skipLastR *= 0.68;
    OUT_PAIR[0] = st.skipLastL; OUT_PAIR[1] = st.skipLastR; return OUT_PAIR;
  }
  const idx = (st.skipAnchor + st.skipPos) % st.skLen, edge = Math.min(10, st.skipLoopLen >> 3);
  const fade = edge > 1 ? Math.min(1, st.skipPos / edge, (st.skipLoopLen - st.skipPos) / edge) : 1;
  const oL = st.skBufL[idx] * fade, oR = st.skBufR[idx] * fade;
  st.skipLastL = oL; st.skipLastR = oR; st.skipPos++; st.skipLeft--;
  if (st.skipPos >= st.skipLoopLen) {
    st.skipPos = 0; st.skipReps++;
    if (st.skipLeft > 0) {
      if (st.skipType === 1 && st.skipReps === st.skipSwitchAt) {
        st.skipGapLeft = Math.floor(sr * (0.015 + Math.random() * 0.014));
        st.skipAnchor = (st.skipAnchor + st.skipHop + st.skLen) % st.skLen;
      } else {
        st.skipGapLeft = Math.floor(sr * (0.0015 + Math.random() * 0.0014));
        if (st.skipType === 2 && st.skipReps % 2 === 0) st.skipAnchor = (st.skipAnchor - Math.floor(frame) + st.skLen) % st.skLen;
      }
    }
  }
  OUT_PAIR[0] = oL; OUT_PAIR[1] = oR; return OUT_PAIR;
}

function readScrubSample(st, p, sr) {
  const maxOff = st.sLen - 64;
  if (st.scrubHeld) {
    if (st.manHold > 0.04) {
      st.scrubOff = Math.max(32, Math.min(maxOff, st.scrubOff - st.manVel));
      st.scrubCenter = Math.max(Math.floor(sr * 0.14), Math.min(maxOff - Math.floor(sr * 0.14), st.scrubOff));
      st.manVel *= 0.9992; st.manHold *= 0.9991;
    } else {
      const synced = p.sync !== false, safeBpm = Math.max(30, Math.min(300, Number(p.bpm) || 120));
      const scrubHz = synced ? (safeBpm / 60) / (CDJ_SYNC_BEATS[p.syncDiv] || 0.5) : 3.15;
      const depthSec = synced ? Math.max(0.032, Math.min(0.175, 0.22 / Math.max(0.8, scrubHz))) : 0.075;
      st.scrubPh = (st.scrubPh + scrubHz / sr) % 1;
      const swing = Math.sin(st.scrubPh * 6.2831853) + 0.22 * Math.sin(st.scrubPh * 12.56637);
      st.scrubOff = Math.max(32, Math.min(maxOff, st.scrubOff + ((st.scrubCenter + swing * (sr * depthSec)) - st.scrubOff) * (synced ? 0.0085 : 0.0055)));
    }
  } else if (st.spinUp > 0) { st.scrubOff += (24 - st.scrubOff) * 0.0032; st.spinUp--; }
  else if (st.nudgeLeft > 0) { st.scrubOff = 24 + Math.sin((1 - st.nudgeLeft / Math.max(1, st.nudgeTot)) * Math.PI) * st.nudgeDepth; st.nudgeLeft--; }
  const frameStep = p.mode === 'scan75' ? Math.max(1, Math.floor(sr / 150)) : Math.max(1, Math.floor(1 + (Number(p.jogStep) || 0.35) * 6));
  if (++st.fCnt >= frameStep) { st.fCnt = 0; st.fHoldL = readLin(st.sBufL, st.sLen, st.sw - st.scrubOff); st.fHoldR = readLin(st.sBufR, st.sLen, st.sw - st.scrubOff); }
  OUT_PAIR[0] = st.fHoldL; OUT_PAIR[1] = st.fHoldR; return OUT_PAIR;
}

export function applyCdjTransport(l, r, st, p, sr, olaEnabled = true) {
  ensureState(st, sr);
  if (isCdjScrubbing(st)) { const sc = readScrubSample(st, p, sr); l = sc[0]; r = sc[1]; if (!olaEnabled) return sc; }
  st.bufL[st.w] = l; st.bufR[st.w] = r;
  const mode = p.mode || 'mt500', pitchPct = Math.max(-100, Math.min(100, Number(p.pitchPct) || 0)), grainMs = Math.max(13, Math.min(80, Number(p.grainMs) || 26));
  const grit = Math.max(0, Math.min(1, Number(p.grit) ?? 0.65)), jogStep = Math.max(0, Math.min(1, Number(p.jogStep) ?? 0.35));
  const rawRate = pitchPct >= 0 ? 1 + pitchPct / 100 : Math.max(0.22, 1 + (pitchPct / 100) * 0.78);
  if (++st.jogCnt >= Math.max(180, Math.floor(sr / (18 + jogStep * 57)))) {
    st.jogCnt = 0; const qs = mode === 'jog1000' ? 0.008 + jogStep * 0.065 : 0.003 + jogStep * 0.035;
    st.jogHold = Math.round(rawRate / qs) * qs - rawRate + (jogStep > 0.02 ? (Math.random() * 2 - 1) * jogStep * (mode === 'jog1000' ? 0.055 : 0.028) : 0);
  }
  const effRate = Math.max(0.18, Math.min(2.35, rawRate + st.jogHold * (0.35 + jogStep * 0.65))), frameSamp = sr / 75;
  let winSamp = Math.max(frameSamp, Math.floor((grainMs / 1000) * sr));
  if (mode === 'scan75') { winSamp = Math.max(1, Math.min(6, Math.round(winSamp / frameSamp))) * frameSamp; if (++st.frameCnt >= frameSamp) { st.frameCnt -= frameSamp; st.frameJump = Math.abs(1 - effRate) > 0.01 ? (Math.random() - 0.5) * grit * 0.35 * frameSamp : 0; } }
  else st.frameJump = 0;
  let speedDiff = 1 - effRate;
  if (Math.abs(speedDiff) < 0.003 && grit > 0.05) speedDiff = (mode === 'mt500' ? 0.005 : 0.003) * grit;
  st.ph = (st.ph + speedDiff / winSamp) % 1; if (st.ph < 0) st.ph += 1;
  const p1 = st.ph, p2 = (st.ph + 0.5) % 1, w1 = makeWin(p1, grit), w2 = makeWin(p2, grit), norm = Math.max(0.55, w1 + w2);
  const d1 = p1 * winSamp + 16 + st.frameJump, d2 = p2 * winSamp + 16 + st.frameJump, skew = (mode === 'jog1000' ? 18 : 11) * grit;
  const oL = (readLin(st.bufL, st.oLen, st.w - d1) * w1 + readLin(st.bufL, st.oLen, st.w - d2) * w2) / norm;
  const oR = (readLin(st.bufR, st.oLen, st.w - d1 - skew) * w1 + readLin(st.bufR, st.oLen, st.w - d2 - skew) * w2) / norm;
  const combFb = grit * (mode === 'mt500' ? 0.34 : mode === 'scan75' ? 0.28 : 0.18) * Math.min(1, Math.abs(speedDiff) * 2.2 + 0.25), tap = Math.max(32, Math.floor(winSamp * 0.25));
  st.combL = oL * (1 - combFb * 0.45) + (readLin(st.bufL, st.oLen, st.w - tap) - st.combL * 0.35) * combFb;
  st.combR = oR * (1 - combFb * 0.45) + (readLin(st.bufR, st.oLen, st.w - tap - skew) - st.combR * 0.35) * combFb;
  if ((st.dacPh += 1) >= Math.max(1, sr / (mode === 'scan75' ? Math.max(16000, 44100 - grit * 21000) : Math.max(22050, 44100 - grit * 14500)))) {
    st.dacPh = 0; const lv = Math.pow(2, 14.5 - grit * 4.2);
    st.hL = Math.max(-1, Math.min(1, Math.round(st.combL * lv) / lv)); st.hR = Math.max(-1, Math.min(1, Math.round(st.combR * lv) / lv));
  }
  st.lpL += (st.hL - st.lpL) * 0.26; st.lpR += (st.hR - st.lpR) * 0.26;
  const sh = grit * 0.34, outL = Math.max(-1, Math.min(1, st.hL + (st.hL - st.lpL) * sh)), outR = Math.max(-1, Math.min(1, st.hR + (st.hR - st.lpR) * sh));
  st.w = (st.w + 1) % st.oLen;
  const sk = applyDiscmanSkip(outL, outR, st, Math.max(0, Math.min(1, Number(p.skip) || 0)), p.sync !== false, p.syncDiv, p.bpm, sr);
  OUT_PAIR[0] = sk ? sk[0] : outL; OUT_PAIR[1] = sk ? sk[1] : outR;
  return OUT_PAIR;
}
