// Shared procedural eyelid blinking engine (clean brow-rejecting skin sampler + curved lash arc)
// Used by both the GPU WebGL stage renderer and the Canvas 2D interactive oval editor modal.

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

export function normalizeEyeOval(raw) {
  if (!raw || typeof raw !== "object") return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const rx = Number(raw.rx);
  const ry = Number(raw.ry);
  const angle = Number(raw.angle ?? 0);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(rx) || !Number.isFinite(ry)) return null;
  return {
    x: round4(clamp(x, 0.02, 0.98)),
    y: round4(clamp(y, 0.02, 0.98)),
    rx: round4(clamp(rx, 0.008, 0.14)),
    ry: round4(clamp(ry, 0.004, 0.08)),
    angle: round4(clamp(Number.isFinite(angle) ? angle : 0, -0.65, 0.65))
  };
}

export function normalizeLookEyes(raw) {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const a = normalizeEyeOval(raw[0]);
  const b = normalizeEyeOval(raw[1]);
  if (!a || !b) return null;
  return [a, b];
}

export function eyesSignature(eyes) {
  if (!Array.isArray(eyes) || eyes.length !== 2) return "";
  return eyes.map(e => `${e.x},${e.y},${e.rx},${e.ry},${e.angle}`).join("|");
}

// Suggest smart initial eye ovals from detected head center & shoulder width so editing starts right on the face.
export function defaultEyesFromAnatomy(anatomy, aspect = 0.75) {
  const cx = clamp(anatomy?.headCenterX ?? 0.5, 0.2, 0.8);
  const cy = clamp(anatomy?.headCenterY ?? 0.24, 0.08, 0.55);
  const headSpan = clamp((anatomy?.shoulderW ?? 0.58) * 0.34, 0.09, 0.24);
  const halfSep = headSpan * 0.42;
  const rx = clamp(headSpan * 0.26, 0.02, 0.055);
  const ry = clamp(rx * 0.44 * Math.max(0.55, Math.min(1.3, aspect)), 0.009, 0.026);
  return [
    { x: round4(clamp(cx - halfSep, 0.08, 0.90)), y: round4(cy), rx: round4(rx), ry: round4(ry), angle: 0 },
    { x: round4(clamp(cx + halfSep, 0.10, 0.92)), y: round4(cy), rx: round4(rx), ry: round4(ry), angle: 0 }
  ];
}

// Map eye ovals from original image coordinates [0..1] into padded WebGL texture coordinates.
export function mapEyesToPaddedUv(eyes, padX = 0, padTop = 0) {
  if (!Array.isArray(eyes) || eyes.length !== 2) return null;
  const sx = 1 - padX * 2;
  const sy = 1 - padTop;
  return eyes.map(e => ({
    x: padX + e.x * sx,
    y: padTop + e.y * sy,
    rx: e.rx * sx,
    ry: e.ry * sy,
    angle: e.angle
  }));
}

function sampleBilinear(data, w, h, sx, sy, out) {
  const cx = clamp(sx, 0, w - 2);
  const cy = clamp(sy, 0, h - 2);
  const ix = cx | 0;
  const iy = cy | 0;
  const fx = cx - ix;
  const fy = cy - iy;
  const i00 = (iy * w + ix) << 2;
  const i10 = i00 + 4;
  const i01 = i00 + (w << 2);
  const i11 = i01 + 4;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  out[0] = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
  out[1] = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
  out[2] = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
  out[3] = data[i00 + 3] * w00 + data[i10 + 3] * w10 + data[i01 + 3] * w01 + data[i11 + 3] * w11;
}

// Compute clean horizontal eyelid skin & crease profiles for both eyes, rejecting dark brow/mascara pixels.
export function buildEyeSkinProfiles(data, imgW, imgH, eyes, bins = 32) {
  if (!data || !Array.isArray(eyes) || eyes.length !== 2) return [];
  const tmp = [0, 0, 0, 0];

  return eyes.map(eye => {
    const cx = eye.x * imgW;
    const cy = eye.y * imgH;
    const rx = Math.max(4, eye.rx * imgW);
    const ry = Math.max(3, eye.ry * imgH);
    const cosA = Math.cos(eye.angle);
    const sinA = Math.sin(eye.angle);

    const colR = new Float32Array(bins);
    const colG = new Float32Array(bins);
    const colB = new Float32Array(bins);
    const creaseR = new Float32Array(bins);
    const creaseG = new Float32Array(bins);
    const creaseB = new Float32Array(bins);

    // Reference clean under-eye skin directly below the oval to filter out dark brow/lash pixels.
    const refList = [];
    for (let k = 0; k < 12; k++) {
      const u = -0.8 + (k / 11) * 1.6;
      const arch = Math.sqrt(Math.max(0.05, 1 - u * u));
      const lx = u * rx;
      const ly = (arch + 0.55) * ry;
      sampleBilinear(data, imgW, imgH, cx + lx * cosA - ly * sinA, cy + lx * sinA + ly * cosA, tmp);
      if (tmp[3] > 200) {
        refList.push([tmp[0], tmp[1], tmp[2], tmp[0] * 0.299 + tmp[1] * 0.587 + tmp[2] * 0.114]);
      }
    }
    refList.sort((a, b) => a[3] - b[3]);
    const refSkin = refList.length
      ? refList[Math.floor(refList.length * 0.55)]
      : [185, 145, 120, 155];

    for (let b = 0; b < bins; b++) {
      const u = -1.0 + (b / (bins - 1)) * 2.0;
      const arch = Math.sqrt(Math.max(0.02, 1.0 - Math.min(0.99, u * u)));
      const lx = u * rx;
      const cands = [];
      for (let s = 0; s < 8; s++) {
        const vOff = -arch - (0.22 + (s / 7) * 0.60);
        const ly = vOff * ry;
        const sx = cx + lx * cosA - ly * sinA;
        const sy = cy + lx * sinA + ly * cosA;
        sampleBilinear(data, imgW, imgH, sx, sy, tmp);
        if (tmp[3] < 200) continue;
        const lum = tmp[0] * 0.299 + tmp[1] * 0.587 + tmp[2] * 0.114;
        if (lum < refSkin[3] * 0.48) continue;
        cands.push([tmp[0], tmp[1], tmp[2], lum]);
      }
      if (cands.length >= 2) {
        cands.sort((a, b) => a[3] - b[3]);
        const mid = cands[Math.floor(cands.length * 0.65)];
        const deep = cands[Math.floor(cands.length * 0.25)];
        colR[b] = mid[0]; colG[b] = mid[1]; colB[b] = mid[2];
        creaseR[b] = deep[0]; creaseG[b] = deep[1]; creaseB[b] = deep[2];
      } else {
        colR[b] = refSkin[0] * 0.94; colG[b] = refSkin[1] * 0.92; colB[b] = refSkin[2] * 0.91;
        creaseR[b] = refSkin[0] * 0.74; creaseG[b] = refSkin[1] * 0.70; creaseB[b] = refSkin[2] * 0.70;
      }
    }

    const smooth = arr => {
      const out = new Float32Array(bins);
      for (let i = 0; i < bins; i++) {
        let s = 0;
        let c = 0;
        for (let k = -2; k <= 2; k++) {
          const j = Math.max(0, Math.min(bins - 1, i + k));
          const w = k === 0 ? 3 : (Math.abs(k) === 1 ? 2 : 1);
          s += arr[j] * w;
          c += w;
        }
        out[i] = s / c;
      }
      return out;
    };

    return {
      bins,
      colR: smooth(colR),
      colG: smooth(colG),
      colB: smooth(colB),
      creaseR: smooth(creaseR),
      creaseG: smooth(creaseG),
      creaseB: smooth(creaseB)
    };
  });
}

// Pack both eyes' 32-bin skin & crease gradients into a tiny 32x4 RGBA canvas for WebGL upload (512 bytes VRAM).
export function buildEyeSkinTextureCanvas(sourceCanvas, eyes) {
  const BINS = 32;
  const out = document.createElement("canvas");
  out.width = BINS;
  out.height = 4;
  const ctx = out.getContext("2d");
  const imgData = ctx.createImageData(BINS, 4);

  if (!sourceCanvas || !Array.isArray(eyes) || eyes.length !== 2) {
    ctx.putImageData(imgData, 0, 0);
    return out;
  }

  const sCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  const srcData = sCtx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height).data;
  const profiles = buildEyeSkinProfiles(srcData, sourceCanvas.width, sourceCanvas.height, eyes, BINS);

  const writeRow = (rowIdx, rArr, gArr, bArr) => {
    for (let x = 0; x < BINS; x++) {
      const p4 = (rowIdx * BINS + x) << 2;
      imgData.data[p4] = Math.round(clamp(rArr[x], 0, 255));
      imgData.data[p4 + 1] = Math.round(clamp(gArr[x], 0, 255));
      imgData.data[p4 + 2] = Math.round(clamp(bArr[x], 0, 255));
      imgData.data[p4 + 3] = 255;
    }
  };

  if (profiles.length === 2) {
    writeRow(0, profiles[0].colR, profiles[0].colG, profiles[0].colB);
    writeRow(1, profiles[0].creaseR, profiles[0].creaseG, profiles[0].creaseB);
    writeRow(2, profiles[1].colR, profiles[1].colG, profiles[1].colB);
    writeRow(3, profiles[1].creaseR, profiles[1].creaseG, profiles[1].creaseB);
  }
  ctx.putImageData(imgData, 0, 0);
  return out;
}

// Natural randomized blink timeline (asymmetric 62ms close / 30ms hold / 118ms open + 22% double-blink).
export function createBlinkState(initialDelaySec = 1.6) {
  return {
    nextAt: initialDelaySec + Math.random() * 2.4,
    queue: []
  };
}

export function stepBlinkState(blinkState, elapsedSec) {
  if (!blinkState) return 0;

  if (!blinkState.queue.length && elapsedSec >= blinkState.nextAt) {
    const isDouble = Math.random() < 0.22;
    blinkState.queue.push({ start: elapsedSec, close: 0.062, hold: 0.030, open: 0.118 });
    if (isDouble) {
      blinkState.queue.push({ start: elapsedSec + 0.275, close: 0.056, hold: 0.026, open: 0.112 });
    }
    blinkState.nextAt = elapsedSec + 2.8 + Math.random() * 3.8;
  }

  let val = 0;
  blinkState.queue = blinkState.queue.filter(b => elapsedSec <= b.start + b.close + b.hold + b.open + 0.02);
  for (const b of blinkState.queue) {
    const dt = elapsedSec - b.start;
    if (dt < 0) continue;
    if (dt < b.close) {
      const t = dt / b.close;
      val = Math.max(val, t * t * (3 - 2 * t));
    } else if (dt < b.close + b.hold) {
      val = 1.0;
    } else {
      const t = Math.min(1, (dt - b.close - b.hold) / b.open);
      val = Math.max(val, 1.0 - (1 - Math.pow(1 - t, 2.2)));
    }
  }
  return val;
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// Canvas 2D blink renderer used inside the interactive oval editor preview modal.
export function renderBlink2D(ctx, baseCanvas, imgW, imgH, eyes, profiles, blinkAmt) {
  ctx.clearRect(0, 0, imgW, imgH);
  ctx.drawImage(baseCanvas, 0, 0);
  if (blinkAmt <= 0.008 || !Array.isArray(eyes) || eyes.length !== 2) return;

  const tone = 0.96;
  const lashStrength = 0.72;

  for (let ei = 0; ei < eyes.length; ei++) {
    const eye = eyes[ei];
    const prof = profiles[ei];
    if (!prof) continue;

    const cx = eye.x * imgW;
    const cy = eye.y * imgH;
    const rx = Math.max(4, eye.rx * imgW);
    const ry = Math.max(3, eye.ry * imgH);
    const cosA = Math.cos(-eye.angle);
    const sinA = Math.sin(-eye.angle);

    const bound = Math.ceil(Math.max(rx, ry) * 1.45) + 4;
    const x0 = Math.max(0, Math.floor(cx - bound));
    const x1 = Math.min(imgW - 1, Math.ceil(cx + bound));
    const y0 = Math.max(0, Math.floor(cy - bound));
    const y1 = Math.min(imgH - 1, Math.ceil(cy + bound));
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    if (bw <= 1 || bh <= 1) continue;

    const patch = ctx.getImageData(x0, y0, bw, bh);
    const pData = patch.data;

    for (let py = 0; py < bh; py++) {
      const dy = (y0 + py) - cy;
      for (let px = 0; px < bw; px++) {
        const dx = (x0 + px) - cx;
        const lx = dx * cosA - dy * sinA;
        const ly = dx * sinA + dy * cosA;
        const u = lx / rx;
        const v = ly / ry;

        const r2 = u * u + v * v;
        if (r2 > 2.6) continue;

        const arch = Math.sqrt(Math.max(0, 1.0 - Math.min(1.0, u * u)));
        if (arch < 0.02) continue;

        const vTop = -arch * 1.08;
        const vClosedLine = arch * 0.72;
        const vBot = arch * (1.06 - 0.14 * blinkAmt);
        const vLid = vTop + (vClosedLine - vTop) * blinkAmt;
        if (v < vTop - 0.65 || v > vBot + 0.25) continue;

        const pIdx = (py * bw + px) << 2;
        if (pData[pIdx + 3] < 20) continue;

        const origR = pData[pIdx];
        const origG = pData[pIdx + 1];
        const origB = pData[pIdx + 2];

        const cornerFade = smoothstep(1.08, 0.76, Math.abs(u));
        const ovalInside = smoothstep(1.14, 0.86, Math.sqrt(r2));

        // 0. Subtle downward skin follow right above upper lid (eliminates hard top seam)
        if (v < vTop + 0.08 && v >= vTop - 0.62) {
          const pullW = smoothstep(vTop - 0.62, vTop - 0.06, v) * cornerFade * blinkAmt * 0.22;
          if (pullW > 0.005) {
            const pullDim = 1.0 - pullW * 0.14;
            pData[pIdx] = clamp(origR * pullDim, 0, 255);
            pData[pIdx + 1] = clamp(origG * pullDim, 0, 255);
            pData[pIdx + 2] = clamp(origB * pullDim, 0, 255);
          }
        }

        if (v < vTop - 0.25) continue;

        const bf = Math.max(0, Math.min(prof.bins - 1.001, ((u + 1) * 0.5) * (prof.bins - 1)));
        const bi = bf | 0;
        const bFrac = bf - bi;
        const sR = prof.colR[bi] + (prof.colR[bi + 1] - prof.colR[bi]) * bFrac;
        const sG = prof.colG[bi] + (prof.colG[bi + 1] - prof.colG[bi]) * bFrac;
        const sB = prof.colB[bi] + (prof.colB[bi + 1] - prof.colB[bi]) * bFrac;
        const cR = prof.creaseR[bi] + (prof.creaseR[bi + 1] - prof.creaseR[bi]) * bFrac;
        const cG = prof.creaseG[bi] + (prof.creaseG[bi + 1] - prof.creaseG[bi]) * bFrac;
        const cB = prof.creaseB[bi] + (prof.creaseB[bi + 1] - prof.creaseB[bi]) * bFrac;

        let r = origR;
        let g = origG;
        let b = origB;

        if (v <= vLid + 0.14) {
          const topBlend = smoothstep(vTop - 0.22, vTop + 0.12, v);
          const lidEdgeBlend = smoothstep(vLid + 0.12, vLid - 0.10, v);
          const cover = topBlend * lidEdgeBlend * Math.max(ovalInside, cornerFade * 0.92);
          if (cover > 0.005) {
            const span = Math.max(0.25, vLid - vTop);
            const frac = clamp((v - vTop) / span, 0, 1);
            // Soft anatomical orbital fold near upper quarter of closed lid
            const foldBand = Math.exp(-(((frac - 0.22) * (frac - 0.22)) / 0.018)) * 0.42 * smoothstep(0.35, 0.9, blinkAmt);
            const creaseMix = Math.min(1, Math.pow(1 - frac, 2.0) * 0.65 + foldBand);
            const domeLight = (0.93 + 0.12 * Math.sin(frac * Math.PI) - 0.07 * frac) * tone;
            const grain = (((((x0 + px) * 374761 + (y0 + py) * 668265) & 255) / 255) - 0.5) * 6.0;
            const lidR = (sR + (cR - sR) * creaseMix) * domeLight + grain;
            const lidG = (sG + (cG - sG) * creaseMix) * domeLight + grain * 0.9;
            const lidB = (sB + (cB - sB) * creaseMix) * domeLight + grain * 0.8;
            r = origR + (lidR - origR) * cover;
            g = origG + (lidG - origG) * cover;
            b = origB + (lidB - origB) * cover;
          }
        }

        if (v > vLid - 0.06 && v <= vBot + 0.14 && blinkAmt > 0.65) {
          const closeFinish = smoothstep(0.65, 0.98, blinkAmt);
          const lowCover = smoothstep(vBot + 0.12, vClosedLine, v) * closeFinish * cornerFade;
          if (lowCover > 0.005) {
            r = r + (sR * 0.86 * tone - r) * lowCover;
            g = g + (sG * 0.84 * tone - g) * lowCover;
            b = b + (sB * 0.83 * tone - b) * lowCover;
          }
        }

        const distLid = Math.abs(v - vLid);
        if (distLid < 0.30) {
          const lashW = 0.026 * (0.7 + 0.5 * arch);
          const lash = Math.exp(-(distLid * distLid) / lashW)
            * cornerFade
            * smoothstep(0.10, 0.42, blinkAmt)
            * lashStrength;
          const dark = 1.0 - lash * 0.76;
          r *= dark;
          g *= dark;
          b *= dark;
        }

        // Graduated lash shadow & catchlight dimming across exposed eyeball right below closing lid
        if (v > vLid && v < vBot && blinkAmt < 0.96) {
          const below = v - vLid;
          if (below < 0.72) {
            const sh = (1.0 - below / 0.72) * 0.46 * blinkAmt * cornerFade;
            r *= (1.0 - sh);
            g *= (1.0 - sh);
            b *= (1.0 - sh);
          }
        }

        pData[pIdx] = clamp(r, 0, 255);
        pData[pIdx + 1] = clamp(g, 0, 255);
        pData[pIdx + 2] = clamp(b, 0, 255);
      }
    }

    ctx.putImageData(patch, x0, y0);
  }
}
