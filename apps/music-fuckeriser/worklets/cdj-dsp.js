const OUT_PAIR = [0, 0];
const CDJ_SYNC_BEATS = { '1b': 4, '1/2': 2, '1/4': 1, '1/8': 0.5, '1/16': 0.25 };

function readLin(buf, len, idx) {
  let p = idx % len;
  if (p < 0) p += len;
  const i0 = Math.floor(p), i1 = (i0 + 1) % len;
  return buf[i0] + (buf[i1] - buf[i0]) * (p - i0);
}

function makeWin(ph, grit) {
  const tri = 1 - Math.abs(ph * 2 - 1);
  return tri * (1 - grit * 0.65) + Math.min(1, tri * (1.15 + grit * 2.4)) * (grit * 0.65);
}

function ensureState(st, sr) {
  const sLen = Math.max(48000, Math.floor(sr * 1.2)), oLen = Math.max(16384, Math.floor(sr * 0.35));
  if (!st.sBufL || st.sBufL.length !== sLen) {
    st.sBufL = new Float32Array(sLen); st.sBufR = new Float32Array(sLen);
    st.sLen = sLen; st.sw = 0; st.scrubHeld = false; st.scrubOff = 48; st.scrubCenter = Math.floor(sr * 0.22);
    st.scrubPh = 0; st.manVel = 0; st.manHold = 0; st.spinUp = 0;
    st.nudgeLeft = 0; st.nudgeTot = 1; st.nudgeDepth = 0; st.nudgeSign = 1;
    st.fCnt = 0; st.fHoldL = 0; st.fHoldR = 0;
  }
  if (!st.bufL || st.bufL.length !== oLen) {
    st.bufL = new Float32Array(oLen); st.bufR = new Float32Array(oLen);
    st.oLen = oLen; st.w = 0; st.ph = 0; st.jogCnt = 0; st.jogHold = 0;
    st.frameCnt = 0; st.frameJump = 0; st.combL = 0; st.combR = 0;
    st.lpL = 0; st.lpR = 0; st.dacPh = 0; st.hL = 0; st.hR = 0;
  }
}

export function recordCdjInput(st, l, r, sr) {
  ensureState(st, sr);
  if (!st.scrubHeld) { st.sBufL[st.sw] = l; st.sBufR[st.sw] = r; st.sw = (st.sw + 1) % st.sLen; }
}

export function startCdjScrub(st, sr) {
  ensureState(st, sr);
  st.scrubHeld = true; st.spinUp = 0; st.nudgeLeft = 0;
  st.scrubCenter = Math.floor(sr * 0.22); st.scrubOff = Math.floor(sr * 0.04);
  st.scrubPh = 0; st.manVel = 0; st.manHold = 0;
}

export function moveCdjScrub(st, vel) {
  if (!st.scrubHeld) return;
  st.manVel = Math.max(-2.6, Math.min(2.6, Number(vel) || 0));
  st.manHold = 1;
}

export function stopCdjScrub(st, quickTap, sr) {
  ensureState(st, sr);
  const wasHeld = st.scrubHeld;
  st.scrubHeld = false; st.manHold = 0; st.manVel = 0;
  if (quickTap) triggerCdjNudge(st, sr);
  else if (wasHeld) st.spinUp = Math.floor(sr * 0.085);
}

export function triggerCdjNudge(st, sr = 48000) {
  ensureState(st, sr);
  st.nudgeSign = -(st.nudgeSign || 1);
  st.nudgeTot = Math.floor(sr * 0.22); st.nudgeLeft = st.nudgeTot;
  st.nudgeDepth = Math.floor(sr * (st.nudgeSign > 0 ? 0.038 : 0.024));
}

export function isCdjScrubbing(st) {
  return Boolean(st && (st.scrubHeld || st.spinUp > 0 || st.nudgeLeft > 0));
}

function readScrubSample(st, p, sr) {
  const maxOff = st.sLen - 64;
  if (st.scrubHeld) {
    if (st.manHold > 0.04) {
      st.scrubOff = Math.max(32, Math.min(maxOff, st.scrubOff - st.manVel));
      st.scrubCenter = Math.max(Math.floor(sr * 0.14), Math.min(maxOff - Math.floor(sr * 0.14), st.scrubOff));
      st.manVel *= 0.9992; st.manHold *= 0.9991;
    } else {
      const synced = p.sync !== false;
      const safeBpm = Math.max(30, Math.min(300, Number(p.bpm) || 120));
      const beats = CDJ_SYNC_BEATS[p.syncDiv] || 0.5;
      const scrubHz = synced ? (safeBpm / 60) / beats : 3.15;
      const depthSec = synced ? Math.max(0.032, Math.min(0.175, 0.22 / Math.max(0.8, scrubHz))) : 0.075;
      st.scrubPh = (st.scrubPh + scrubHz / sr) % 1;
      const swing = Math.sin(st.scrubPh * 6.2831853) + 0.22 * Math.sin(st.scrubPh * 12.56637);
      const tgt = st.scrubCenter + swing * (sr * depthSec);
      st.scrubOff = Math.max(32, Math.min(maxOff, st.scrubOff + (tgt - st.scrubOff) * (synced ? 0.0085 : 0.0055)));
    }
  } else if (st.spinUp > 0) {
    st.scrubOff += (24 - st.scrubOff) * 0.0032; st.spinUp--;
  } else if (st.nudgeLeft > 0) {
    const prog = 1 - st.nudgeLeft / Math.max(1, st.nudgeTot);
    st.scrubOff = 24 + Math.sin(prog * Math.PI) * st.nudgeDepth; st.nudgeLeft--;
  }
  const frameStep = p.mode === 'scan75' ? Math.max(1, Math.floor(sr / 150)) : Math.max(1, Math.floor(1 + (Number(p.jogStep) || 0.35) * 6));
  if (++st.fCnt >= frameStep) {
    st.fCnt = 0;
    st.fHoldL = readLin(st.sBufL, st.sLen, st.sw - st.scrubOff);
    st.fHoldR = readLin(st.sBufR, st.sLen, st.sw - st.scrubOff);
  }
  OUT_PAIR[0] = st.fHoldL; OUT_PAIR[1] = st.fHoldR;
  return OUT_PAIR;
}

export function applyCdjTransport(l, r, st, p, sr, olaEnabled = true) {
  ensureState(st, sr);
  if (isCdjScrubbing(st)) {
    const sc = readScrubSample(st, p, sr);
    l = sc[0]; r = sc[1];
    if (!olaEnabled) return sc;
  }
  st.bufL[st.w] = l; st.bufR[st.w] = r;
  const mode = p.mode || 'mt500', pitchPct = Math.max(-100, Math.min(100, Number(p.pitchPct) || 0));
  const grainMs = Math.max(13, Math.min(80, Number(p.grainMs) || 26));
  const grit = Math.max(0, Math.min(1, Number(p.grit) ?? 0.65)), jogStep = Math.max(0, Math.min(1, Number(p.jogStep) ?? 0.35));
  const rawRate = pitchPct >= 0 ? 1 + pitchPct / 100 : Math.max(0.22, 1 + (pitchPct / 100) * 0.78);
  if (++st.jogCnt >= Math.max(180, Math.floor(sr / (18 + jogStep * 57)))) {
    st.jogCnt = 0;
    const qs = mode === 'jog1000' ? 0.008 + jogStep * 0.065 : 0.003 + jogStep * 0.035;
    st.jogHold = Math.round(rawRate / qs) * qs - rawRate + (jogStep > 0.02 ? (Math.random() * 2 - 1) * jogStep * (mode === 'jog1000' ? 0.055 : 0.028) : 0);
  }
  const effRate = Math.max(0.18, Math.min(2.35, rawRate + st.jogHold * (0.35 + jogStep * 0.65)));
  const frameSamp = sr / 75;
  let winSamp = Math.max(frameSamp, Math.floor((grainMs / 1000) * sr));
  if (mode === 'scan75') {
    winSamp = Math.max(1, Math.min(6, Math.round(winSamp / frameSamp))) * frameSamp;
    if (++st.frameCnt >= frameSamp) { st.frameCnt -= frameSamp; st.frameJump = Math.abs(1 - effRate) > 0.01 ? (Math.random() - 0.5) * grit * 0.35 * frameSamp : 0; }
  } else st.frameJump = 0;

  let speedDiff = 1 - effRate;
  if (Math.abs(speedDiff) < 0.003 && grit > 0.05) speedDiff = (mode === 'mt500' ? 0.005 : 0.003) * grit;
  st.ph = (st.ph + speedDiff / winSamp) % 1; if (st.ph < 0) st.ph += 1;
  const p1 = st.ph, p2 = (st.ph + 0.5) % 1, w1 = makeWin(p1, grit), w2 = makeWin(p2, grit), norm = Math.max(0.55, w1 + w2);
  const d1 = p1 * winSamp + 16 + st.frameJump, d2 = p2 * winSamp + 16 + st.frameJump, skew = (mode === 'jog1000' ? 18 : 11) * grit;
  const oL = (readLin(st.bufL, st.oLen, st.w - d1) * w1 + readLin(st.bufL, st.oLen, st.w - d2) * w2) / norm;
  const oR = (readLin(st.bufR, st.oLen, st.w - d1 - skew) * w1 + readLin(st.bufR, st.oLen, st.w - d2 - skew) * w2) / norm;
  const combFb = grit * (mode === 'mt500' ? 0.34 : mode === 'scan75' ? 0.28 : 0.18) * Math.min(1, Math.abs(speedDiff) * 2.2 + 0.25);
  const tap = Math.max(32, Math.floor(winSamp * 0.25));
  st.combL = oL * (1 - combFb * 0.45) + (readLin(st.bufL, st.oLen, st.w - tap) - st.combL * 0.35) * combFb;
  st.combR = oR * (1 - combFb * 0.45) + (readLin(st.bufR, st.oLen, st.w - tap - skew) - st.combR * 0.35) * combFb;
  if ((st.dacPh += 1) >= Math.max(1, sr / (mode === 'scan75' ? Math.max(16000, 44100 - grit * 21000) : Math.max(22050, 44100 - grit * 14500)))) {
    st.dacPh = 0; const lv = Math.pow(2, 14.5 - grit * 4.2);
    st.hL = Math.max(-1, Math.min(1, Math.round(st.combL * lv) / lv)); st.hR = Math.max(-1, Math.min(1, Math.round(st.combR * lv) / lv));
  }
  st.lpL += (st.hL - st.lpL) * 0.26; st.lpR += (st.hR - st.lpR) * 0.26;
  const sh = grit * 0.34;
  OUT_PAIR[0] = Math.max(-1, Math.min(1, st.hL + (st.hL - st.lpL) * sh));
  OUT_PAIR[1] = Math.max(-1, Math.min(1, st.hR + (st.hR - st.lpR) * sh));
  st.w = (st.w + 1) % st.oLen;
  return OUT_PAIR;
}
