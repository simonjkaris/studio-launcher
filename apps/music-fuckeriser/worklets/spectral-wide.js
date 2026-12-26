export class SpectralWideProcessor {
  constructor() {
    this.sr = 0;
    this.dcR = 0.997; this.aSub = 0.015; this.aLow = 0.033; this.aBox = 0.14;
    this.aAir = 0.53; this.aShim = 0.7; this.aFast = 0.015; this.aSlow = 0.00045; this.dLen = 30;
    this.dcInL = 0; this.dcInR = 0; this.dcL = 0; this.dcRSt = 0;
    this.dFast = 0; this.wFast = 0; this.wSlow = 0;
    this.dSubE = 0; this.wSubE = 0; this.dHiE = 0; this.wHiE = 0;
    this.midE = 0; this.sideE = 0; this.inRms = 0; this.outRms = 0;
    this.ds1L = 0; this.ds2L = 0; this.ds1R = 0; this.ds2R = 0;
    this.ws1L = 0; this.ws2L = 0; this.ws1R = 0; this.ws2R = 0;
    this.wlL = 0; this.wlR = 0; this.wbL = 0; this.wbR = 0;
    this.dhL = 0; this.dhR = 0; this.whL = 0; this.whR = 0;
    this.pvL = 0; this.pvR = 0; this.shLpL = 0; this.shLpR = 0;
    this.olL = 0; this.olR = 0;
    this.hBuf = new Float32Array(128); this.hW = 0;
    this.ap1x = 0; this.ap1y = 0; this.ap2x = 0; this.ap2y = 0;
    this.outL = 0; this.outR = 0;
  }

  updateRate(sr) {
    this.sr = sr;
    const lp = (hz) => 1 - Math.exp((-2 * Math.PI * Math.min(sr * 0.44, hz)) / sr);
    this.dcR = Math.max(0.98, 1 - (2 * Math.PI * 22) / sr);
    this.aSub = lp(115);
    this.aLow = lp(260);
    this.aBox = lp(1150);
    this.aAir = lp(5800);
    this.aShim = lp(9200);
    this.aFast = 1 - Math.exp(-1 / (0.0014 * sr));
    this.aSlow = 1 - Math.exp(-1 / (0.046 * sr));
    this.dLen = Math.max(8, Math.min(96, Math.round(sr * 0.00062)));
  }

  process(dryL, dryR, wetL, wetR, sr) {
    if (sr !== this.sr) this.updateRate(sr);

    // 1. 22 Hz DC blocker so rail-sag bias never eats sub headroom
    const xL = wetL - this.dcInL + this.dcR * this.dcL;
    const xR = wetR - this.dcInR + this.dcR * this.dcRSt;
    this.dcInL = wetL; this.dcInR = wetR; this.dcL = xL; this.dcRSt = xR;

    const dAbs = 0.5 * (Math.abs(dryL) + Math.abs(dryR));
    const wAbs = 0.5 * (Math.abs(xL) + Math.abs(xR));
    this.dFast += (dAbs - this.dFast) * this.aFast;
    this.wFast += (wAbs - this.wFast) * this.aFast;
    this.wSlow += (wAbs - this.wSlow) * this.aSlow;

    // Gate locked to wet malfunction envelope so dead cable dropouts stay dead silent
    const gate = Math.min(1.25, this.wFast / (this.dFast + 0.0025));
    const trans = this.wFast > this.wSlow * 1.08 ? Math.min(1, (this.wFast - this.wSlow) / (this.wSlow + 0.018)) : 0;
    const crest = 0.94 + trans * 0.38;

    // 2. Envelope-locked sub recovery (22-115 Hz) + glitch sub-harmonic weight
    this.ds1L += (dryL - this.ds1L) * this.aSub; this.ds2L += (this.ds1L - this.ds2L) * this.aSub;
    this.ds1R += (dryR - this.ds1R) * this.aSub; this.ds2R += (this.ds1R - this.ds2R) * this.aSub;
    this.ws1L += (xL - this.ws1L) * this.aSub; this.ws2L += (this.ws1L - this.ws2L) * this.aSub;
    this.ws1R += (xR - this.ws1R) * this.aSub; this.ws2R += (this.ws1R - this.ws2R) * this.aSub;
    this.dSubE += (0.5 * (Math.abs(this.ds2L) + Math.abs(this.ds2R)) - this.dSubE) * this.aSlow;
    this.wSubE += (0.5 * (Math.abs(this.ws2L) + Math.abs(this.ws2R)) - this.wSubE) * this.aSlow;
    const subDef = Math.max(0, Math.min(1, 1 - this.wSubE / (this.dSubE * gate + 0.0018)));
    const subG = gate * (0.3 + 0.7 * subDef) * 0.88;

    // 3. Anti-boxy codec scoop (260-1150 Hz)
    this.wlL += (xL - this.wlL) * this.aLow; this.wlR += (xR - this.wlR) * this.aLow;
    this.wbL += (xL - this.wbL) * this.aBox; this.wbR += (xR - this.wbR) * this.aBox;
    const boxL = this.wbL - this.wlL, boxR = this.wbR - this.wlR;
    const subHarm = Math.tanh((this.wlL + this.wlR) * 1.3) * 0.11 * Math.min(1, this.wFast * 4);

    // 4. 6-20 kHz spectral air restoration + raw DAC staircase harmonic shimmer
    this.dhL += (dryL - this.dhL) * this.aAir; this.dhR += (dryR - this.dhR) * this.aAir;
    this.whL += (xL - this.whL) * this.aAir; this.whR += (xR - this.whR) * this.aAir;
    const dHiL = dryL - this.dhL, dHiR = dryR - this.dhR, wHiL = xL - this.whL, wHiR = xR - this.whR;
    this.dHiE += (0.5 * (Math.abs(dHiL) + Math.abs(dHiR)) - this.dHiE) * this.aSlow;
    this.wHiE += (0.5 * (Math.abs(wHiL) + Math.abs(wHiR)) - this.wHiE) * this.aSlow;
    const hiDef = Math.max(0, Math.min(1, 1 - this.wHiE / (this.dHiE * gate + 0.0012)));
    const airG = gate * (0.3 + 0.75 * hiDef) * 0.84;

    const slewL = xL - this.pvL, slewR = xR - this.pvR;
    this.pvL = xL; this.pvR = xR;
    const foldL = Math.sin(Math.max(-3.1, Math.min(3.1, (wHiL + slewL * 0.65) * 2.5)));
    const foldR = Math.sin(Math.max(-3.1, Math.min(3.1, (wHiR + slewR * 0.65) * 2.5)));
    this.shLpL += (foldL - this.shLpL) * this.aShim; this.shLpR += (foldR - this.shLpR) * this.aShim;
    const shimL = (foldL - this.shLpL) * 0.34, shimR = (foldR - this.shLpR) * 0.34;

    const fullL = xL * crest - boxL * 0.22 + this.ds2L * subG + subHarm + dHiL * airG + shimL;
    const fullR = xR * crest - boxR * 0.22 + this.ds2R * subG + subHarm + dHiR * airG + shimR;

    // 5. Bass-mono crossover (<260 Hz centered) + orthogonal M/S stereo dispersion (>260 Hz)
    this.olL += (fullL - this.olL) * this.aLow; this.olR += (fullR - this.olR) * this.aLow;
    const lowMono = 0.5 * (this.olL + this.olR);
    const lowL = this.olL * 0.65 + lowMono * 0.35, lowR = this.olR * 0.65 + lowMono * 0.35;
    const hiL = fullL - this.olL, hiR = fullR - this.olR;
    const mid = 0.5 * (hiL + hiR), side = 0.5 * (hiL - hiR);
    this.midE += (Math.abs(mid) - this.midE) * this.aSlow;
    this.sideE += (Math.abs(side) - this.sideE) * this.aSlow;

    const y1 = -0.44 * mid + this.ap1x + 0.44 * this.ap1y; this.ap1x = mid; this.ap1y = y1;
    const y2 = 0.36 * y1 + this.ap2x - 0.36 * this.ap2y; this.ap2x = y1; this.ap2y = y2;
    this.hBuf[this.hW] = y2;
    const delayed = this.hBuf[(this.hW - this.dLen) & 127];
    this.hW = (this.hW + 1) & 127;

    const monoNeed = 1 - Math.min(1, this.sideE / (this.midE + 0.0015));
    const sideOut = side * 1.28 + (y2 - delayed) * (0.22 + 0.38 * monoNeed);
    const rawL = lowL + mid + sideOut, rawR = lowR + mid - sideOut;

    this.inRms += (wAbs - this.inRms) * this.aSlow;
    this.outRms += (0.5 * (Math.abs(rawL) + Math.abs(rawR)) - this.outRms) * this.aSlow;
    const trim = this.outRms > 0.006 && this.inRms > 0.006 ? Math.max(0.8, Math.min(1.16, (this.inRms * 1.06) / this.outRms)) : 1;
    this.outL = rawL * trim;
    this.outR = rawR * trim;
  }
}
