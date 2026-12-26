export function applyPeak(l, r, s, sev) {
  const prog = 1 - s.left / Math.max(1, s.total), clip = (x) => Math.max(-1, Math.min(1, x));
  if (s.c === 0) {
    const env = 1 - prog * 0.55, drv = 1 + s.b * env, bias = s.a * sev * 0.32 * env;
    if (--s.d <= 0) { s.d = Math.max(12, Math.floor((18 + Math.random() * 190) * (1.25 - sev * 0.75))); s.e = (Math.random() < 0.5 ? 1 : -1) * (0.25 + sev * 0.95); }
    const spk = s.e; s.e *= -0.45;
    l = clip((l + bias) * drv + spk); r = clip((r - bias * 0.7) * (drv * 0.92) - spk * 0.85);
  } else if (s.c === 1) {
    if (--s.d <= 0) { s.d = Math.max(8, Math.floor((12 + Math.random() * 240) * (1.3 - sev * 0.85))); s.e = (Math.random() < 0.5 ? 1 : -1) * (0.45 + sev * 1.35); }
    const imp = s.e, hot = Math.abs(imp) > 0.12 ? 1 + s.b * 0.8 : 1 + sev * 1.8;
    s.e = Math.abs(s.e) > 0.02 ? s.e * -0.52 : 0;
    l = clip(l * hot + imp); r = clip(r * hot + imp * (s.a * -0.78));
  } else if (s.c === 2) {
    const kick = s.a * (0.28 + sev * 1.05) * Math.exp(-prog * 14), rel = s.left <= 3 ? -s.a * (0.25 + sev * 0.65) : 0;
    const drv = 1.4 + s.b * (0.45 + 0.55 * Math.exp(-prog * 6));
    l = clip(Math.tanh((l + kick) * drv) + rel); r = clip(Math.tanh((r + kick * 0.85) * drv) - rel * 0.7);
  } else {
    if (--s.d <= 0) { s.d = Math.max(16, Math.floor((24 + Math.random() * 260) * (1.2 - sev * 0.7))); s.e = Math.random() < (0.45 + sev * 0.42) ? 1 : 0; }
    if (s.e) { const drv = 2 + s.b * 1.15; l = Math.sin(Math.max(-6, Math.min(6, (l + s.a * 0.14) * drv))); r = Math.sin(Math.max(-6, Math.min(6, (r - s.a * 0.11) * drv))); }
    else { l *= 0.25; r *= 0.25; }
  }
  s.left--;
  return [l, r];
}

export function applyMegaVoice(l, r, st, p, sr) {
  const rate = Math.max(3000, Math.min(26000, p.dacRateHz)), fuzz = Math.max(0, Math.min(1, p.ladderFuzz));
  const jit = Math.max(0, Math.min(1, p.z80Jitter)), tone = Math.max(0, Math.min(1, p.vocalTone));
  const mono = (l + r) * 0.5; st.env = st.env * 0.992 + Math.abs(mono) * 0.008;
  const sigOn = st.env > 0.0022 || Math.abs(mono) > 0.004;
  st.hp += (mono - st.hp) * (0.018 + tone * 0.045);
  const hpOut = mono - st.hp, fMid = Math.min(0.6, 2 * Math.sin(Math.PI * (1250 + tone * 1150) / sr));
  st.bp = Math.max(-2, Math.min(2, st.bp + fMid * (hpOut - st.lp1 - 0.55 * st.bp))); st.lp1 += fMid * st.bp;
  const pre = Math.tanh((hpOut + st.bp * (0.45 + tone * 1.35)) * (1.8 + fuzz * 2.4)), baseStep = Math.max(1.2, sr / rate);
  if ((st.ph += 1) >= st.nextStep) {
    st.ph -= st.nextStep;
    const stall = jit > 0.05 && Math.random() < jit * 0.22 ? 1 + jit * (1.2 + Math.random() * 2.4) : 1 + (Math.random() * 2 - 1) * jit * 0.42;
    st.nextStep = Math.max(1, baseStep * stall);
    const qLevels = Math.pow(2, 7 - fuzz * 1.6);
    let q = Math.max(-1, Math.min(1, Math.round(pre * qLevels) / qLevels));
    if (sigOn && fuzz > 0.01) {
      const dead = 0.016 + fuzz * 0.095;
      q = Math.abs(q) < dead * 1.45 ? (q >= 0 ? 1 : -1) * dead + (Math.random() - 0.5) * fuzz * 0.055 : q + (q >= 0 ? 1 : -1) * dead * 0.42;
    }
    st.held = Math.max(-1, Math.min(1, q));
  }
  const aLp = Math.min(0.92, 1 - Math.exp((-2 * Math.PI * Math.min(9500, Math.max(1800, 7400 - tone * 4600))) / sr));
  st.lp2 += (st.held - st.lp2) * aLp;
  const out = st.lp2 * 0.96;
  return [out, out];
}

export function applyGrainDrop(l, r, g, p, sr) {
  const ivMs = Math.max(1, Math.min(400, p.intervalMs)), rand = Math.max(0, Math.min(1, p.randomness));
  const tone = Math.max(0, Math.min(1, p.tonality)), freq = Math.max(60, Math.min(14000, p.freqHz));
  g.env = g.env * 0.992 + (Math.abs(l) + Math.abs(r)) * 0.004;
  const sigOn = g.env > 0.002 || Math.abs(l) + Math.abs(r) > 0.005, base = Math.max(16, Math.floor((ivMs / 1000) * sr));
  if (g.cnt > base * 2) g.cnt = base;
  if (--g.cnt <= 0) {
    g.cnt = Math.max(14, Math.floor(base * (1 - rand + rand * Math.max(0.08, Math.pow(0.14 + Math.random() * 1.75, 0.35 + rand * 1.25)))));
    g.dropTot = Math.max(5, Math.min(g.cnt - 2, Math.floor(g.cnt * (0.14 + Math.random() * (0.26 + rand * 0.52))))); g.dropLeft = g.dropTot;
    g.chMask = rand > 0.15 && Math.random() < 0.25 + rand * 0.65 ? (Math.random() < 0.5 ? 1 : 2) : 3;
    g.prick = (Math.random() < 0.5 ? 1 : -1) * (0.65 + rand * 0.85);
    g.fCur = Math.max(60, Math.min(15500, freq * Math.pow(2, (Math.random() * 2 - 1) * rand * 0.95)));
  }
  const edgeL = (l - g.pL) * 2.2, edgeR = (r - g.pR) * 2.2, thornAmp = sigOn ? Math.min(1.45, g.env * 5.2 + 0.38) : 0; g.pL = l; g.pR = r;
  let outL = l, outR = r, excL = 0, excR = 0;
  if (g.dropLeft > 0) {
    const isEdge = g.dropLeft === g.dropTot || g.dropLeft === 1, midThorn = sigOn && Math.random() < (0.014 + rand * 0.055);
    if (isEdge || midThorn) { const pk = (midThorn ? (Math.random() < 0.5 ? 1 : -1) * 0.95 : g.prick) * thornAmp; if (g.chMask & 1) g.spkL += pk + edgeL * 0.45; if (g.chMask & 2) g.spkR += -pk * (0.8 + rand * 0.35) + edgeR * 0.45; }
    if (g.chMask & 1) { excL = l + g.spkL; outL = midThorn ? -l * 0.85 : 0; }
    if (g.chMask & 2) { excR = r + g.spkR; outR = midThorn ? -r * 0.85 : 0; }
    g.dropLeft--;
  } else if (sigOn && rand > 0.35 && Math.random() < rand * 0.008) { const n = (Math.random() < 0.5 ? 1 : -1) * thornAmp * 0.8; g.spkL += n; g.spkR -= n; }
  outL += g.spkL; outR += g.spkR;
  const dec = -(0.52 + Math.min(0.28, (freq / 14000) * 0.22));
  g.spkL = Math.abs(g.spkL) > 0.001 ? Math.max(-1.6, Math.min(1.6, g.spkL * dec)) : 0;
  g.spkR = Math.abs(g.spkR) > 0.001 ? Math.max(-1.6, Math.min(1.6, g.spkR * dec)) : 0;
  const tCurve = tone > 0.005 ? Math.pow(tone, 0.55) : 0;
  if (tCurve > 0.01) {
    const f = Math.min(0.95, 2 * Math.sin(Math.PI * Math.min(sr * 0.42, g.fCur) / sr)), q = Math.max(0.045, 0.48 - tCurve * 0.43);
    g.bpL = Math.max(-2, Math.min(2, g.bpL + f * ((excL + g.spkL * 1.1) - g.lpL - q * g.bpL))); g.lpL += f * g.bpL;
    g.bpR = Math.max(-2, Math.min(2, g.bpR + f * ((excR + g.spkR * 1.1) - g.lpR - q * g.bpR))); g.lpR += f * g.bpR;
    g.ph = (g.ph + g.fCur / sr) % 1; const ring = 1 - tCurve * 0.32 + Math.sin(g.ph * 6.2832) * (tCurve * 0.32);
    outL = outL * ring + g.bpL * tCurve * 0.92; outR = outR * ring + g.bpR * tCurve * 0.92;
  } else { g.bpL *= 0.75; g.lpL *= 0.75; g.bpR *= 0.75; g.lpR *= 0.75; }
  return [outL, outR];
}

export function applyPcDac(l, r, d, p, sr) {
  const rate = Math.max(400, Math.min(sr, p.sampleRateHz)), bits = Math.max(1, Math.min(16, p.bits));
  const ct = Math.max(0, Math.min(1, p.codecTone)), dirt = Math.max(0, Math.min(1, p.dirt)), mode = p.mode;
  const mono = (l + r) * 0.5; d.env = d.env * 0.992 + Math.abs(mono) * 0.008;
  const activeSig = d.env > 0.0025 || Math.abs(l) + Math.abs(r) > 0.004;
  if (mode === 'tonegen') { d.zc++; const sg = mono >= 0 ? 1 : -1; if (sg !== d.sgn && d.zc > 6) { d.freq = d.freq * 0.72 + Math.min(3400, Math.max(55, sr / (d.zc * 2))) * 0.28; d.zc = 0; d.sgn = sg; } d.osc = (d.osc + d.freq / sr) % 1; }
  if (dirt > 0.01) {
    const lpA = Math.min(0.95, 0.06 + (1 - dirt) * 0.85), hpA = 0.008 + dirt * 0.065;
    d.hpL += (l - d.hpL) * hpA; d.hpR += (r - d.hpR) * hpA;
    d.lpL += ((l - d.hpL * dirt * 0.85) - d.lpL) * lpA; d.lpR += ((r - d.hpR * dirt * 0.85) - d.lpR) * lpA;
    d.bus = (d.bus + 1950 / sr) % 1;
    const wh = activeSig ? (Math.sin(d.bus * 6.2832) * 0.45 + (Math.random() * 2 - 1) * 0.55) * dirt * dirt * 0.038 : 0;
    l = Math.max(-1, Math.min(1, (l * (1 - dirt) + d.lpL * dirt) * (1 + dirt * 2.2) + wh));
    r = Math.max(-1, Math.min(1, (r * (1 - dirt) + d.lpR * dirt) * (1 + dirt * 2.2) - wh));
  }
  const step = Math.max(1, sr / rate), levels = Math.pow(2, bits - 1);
  if ((d.ph += 1) >= step) {
    d.ph -= step; const quant = (x) => Math.max(-1, Math.min(1, Math.round(x * levels) / levels)); let oL = l, oR = r;
    if (mode === 'sb8') { const dt = activeSig ? (Math.random() - 0.5) * ct * (1.6 / levels) : 0; oL = quant(l * (1 + ct * 0.55) + dt); oR = quant(r * (1 + ct * 0.55) + dt); }
    else if (mode === 'win95') { const mu = 12 + ct * 244, lnM = Math.log(1 + mu), sl = 0.035 + (1 - ct) * 0.965, cmp = (x, pr) => { const c = Math.sign(x) * Math.log(1 + mu * Math.min(1, Math.abs(x))) / lnM, q = Math.round(c * levels) / levels, e = Math.sign(q) * (Math.exp(Math.abs(q) * lnM) - 1) / mu; return pr + Math.max(-sl, Math.min(sl, e - pr)); }; oL = cmp(l, d.pL); oR = cmp(r, d.pR); d.pL = oL; d.pR = oR; }
    else if (mode === 'tonegen') { const sq = d.osc < 0.5 - ct * 0.34 ? 1 : -1, tri = d.osc < 0.5 ? d.osc * 4 - 1 : 3 - d.osc * 4, gen = (sq * (0.45 + ct * 0.55) + tri * (0.55 - ct * 0.45)) * Math.min(1, d.env * 3.6); oL = quant(l * (1 - ct * 0.88) + gen * (0.2 + ct * 0.8)); oR = quant(r * (1 - ct * 0.88) + gen * (0.2 + ct * 0.8)); }
    else if (mode === 'beep1') { if (!activeSig) { oL = 0; oR = 0; d.eL = 0; d.eR = 0; } else { const fb = 0.55 + (1 - ct) * 0.45; d.eL = Math.max(-2, Math.min(2, d.eL + l)); const bL = d.eL >= 0 ? 0.72 : -0.72; d.eL -= bL * fb; d.eR = Math.max(-2, Math.min(2, d.eR + r)); const bR = d.eR >= 0 ? 0.72 : -0.72; d.eR -= bR * fb; const m1 = 0.35 + ct * 0.65; oL = quant(l * (1 - m1) + bL * m1); oR = quant(r * (1 - m1) + bR * m1); } }
    d.hL = oL; d.hR = oR;
  }
  return [d.hL, d.hR];
}
