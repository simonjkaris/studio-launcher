const SQRT2 = Math.SQRT2;
const MIN_HZ = 20;
const MAX_HZ = 20000;

function calcCoeffs(hz, sr, out, off) {
  const f = Math.max(MIN_HZ, Math.min(sr * 0.45, hz));
  const g = Math.tan((Math.PI * f) / sr);
  const a1 = 1 / (1 + g * (g + SQRT2));
  const a2 = g * a1;
  out[off] = a1;
  out[off + 1] = a2;
  out[off + 2] = g * a2;
}

function svfStep(v0, st, idx, c, off, out, oOff) {
  const ic1 = st[idx], ic2 = st[idx + 1];
  const a1 = c[off], a2 = c[off + 1], a3 = c[off + 2];
  const v3 = v0 - ic2;
  const v1 = a1 * ic1 + a2 * v3;
  const v2 = ic2 + a2 * ic1 + a3 * v3;
  st[idx] = 2 * v1 - ic1;
  st[idx + 1] = 2 * v2 - ic2;
  out[oOff] = v2;
  out[oOff + 1] = v0 - SQRT2 * v1 - v2;
  out[oOff + 2] = v0 - 2 * SQRT2 * v1;
}

function lr4Split(x, st, base, c, cOff, tmp) {
  svfStep(x, st, base, c, cOff, tmp, 0);
  const lp1 = tmp[0], hp1 = tmp[1];
  svfStep(lp1, st, base + 2, c, cOff, tmp, 0);
  const low = tmp[0];
  svfStep(hp1, st, base + 4, c, cOff, tmp, 0);
  return [low, tmp[1]];
}

export class MixBandCrossover {
  constructor() {
    this.st = new Float64Array(2 * 26);
    this.c = new Float64Array(12);
    this.tmp = new Float64Array(3);
    this.curLo = MIN_HZ; this.curHi = MAX_HZ;
    this.curLo2 = 2400; this.curHi2 = 12000;
    this.active = false; this.band2 = false; this.invert = false;
    this.useLo = false; this.useHi = false; this.useLo2 = false; this.useHi2 = false;
    this.inBand = 0; this.outBand = 0;
  }

  prepare(master, sr) {
    const b2 = Boolean(master?.mixBand2Enabled);
    const rawLo = Number.isFinite(Number(master?.mixLowHz)) ? Number(master.mixLowHz) : MIN_HZ;
    const rawHi = Number.isFinite(Number(master?.mixHighHz)) ? Number(master.mixHighHz) : MAX_HZ;
    const rawLo2 = Number.isFinite(Number(master?.mixLow2Hz)) ? Number(master.mixLow2Hz) : 2400;
    const rawHi2 = Number.isFinite(Number(master?.mixHigh2Hz)) ? Number(master.mixHigh2Hz) : 12000;

    let lo = Math.max(MIN_HZ, Math.min(MAX_HZ - 30, rawLo));
    let hi = Math.max(lo + 10, Math.min(b2 ? MAX_HZ - 20 : MAX_HZ, rawHi));
    let lo2 = Math.max(hi + 5, Math.min(MAX_HZ - 10, rawLo2));
    let hi2 = Math.max(lo2 + 10, Math.min(MAX_HZ, rawHi2));

    const slew = (cur, tgt) => (Math.abs(tgt - cur) < 0.5 ? tgt : cur + (tgt - cur) * 0.35);
    this.curLo = slew(this.curLo, lo);
    this.curHi = slew(this.curHi, hi);
    this.curLo2 = slew(this.curLo2, lo2);
    this.curHi2 = slew(this.curHi2, hi2);

    this.band2 = b2;
    this.invert = Boolean(master?.mixInvert);
    this.useLo = this.curLo > 22;
    this.useHi = this.curHi < 19500;
    this.useLo2 = b2 && this.curLo2 > 22;
    this.useHi2 = b2 && this.curHi2 < 19500;
    this.active = this.band2 || this.useLo || this.useHi || this.invert;

    if (this.useLo) calcCoeffs(this.curLo, sr, this.c, 0);
    if (this.useHi || this.band2) calcCoeffs(Math.min(this.curHi, this.band2 ? this.curLo2 - 5 : MAX_HZ), sr, this.c, 3);
    if (this.useLo2) calcCoeffs(this.curLo2, sr, this.c, 6);
    if (this.useHi2) calcCoeffs(this.curHi2, sr, this.c, 9);
    return this.active;
  }

  split(ch, x) {
    const st = this.st, c = this.c, t = this.tmp, base = ch * 26;
    let inB = x, outB = 0;

    if (this.band2) {
      let low1 = 0, rem = x;
      if (this.useLo) { const p = lr4Split(x, st, base, c, 0, t); low1 = p[0]; rem = p[1]; }
      const p1 = lr4Split(rem, st, base + 6, c, 3, t);
      const b1 = p1[0]; rem = p1[1];
      const p2 = lr4Split(rem, st, base + 12, c, 6, t);
      const midGap = p2[0]; rem = p2[1];
      let b2 = rem, high2 = 0;
      if (this.useHi2) { const p3 = lr4Split(rem, st, base + 18, c, 9, t); b2 = p3[0]; high2 = p3[1]; }
      inB = b1 + b2;
      outB = low1 + midGap + high2;
    } else if (this.useLo && this.useHi) {
      const p0 = lr4Split(x, st, base, c, 0, t);
      const p1 = lr4Split(p0[1], st, base + 6, c, 3, t);
      svfStep(p0[0], st, base + 24, c, 3, t, 0);
      inB = p1[0];
      outB = t[2] + p1[1];
    } else if (this.useLo) {
      const p0 = lr4Split(x, st, base, c, 0, t);
      inB = p0[1]; outB = p0[0];
    } else if (this.useHi) {
      const p1 = lr4Split(x, st, base + 6, c, 3, t);
      inB = p1[0]; outB = p1[1];
    }

    this.inBand = this.invert ? outB : inB;
    this.outBand = this.invert ? inB : outB;
  }
}
