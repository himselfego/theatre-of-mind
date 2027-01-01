// Pure pixel-level solid/gradient background cutout engine (zero external dependencies).
// Uses edge-seeded BFS flood fill, local magic-wand seeds for enclosed gaps,
// smooth edge feathering, color decontamination (despill), and bottom-flush auto-trim.

function clampByte(v) {
  return v <= 0 ? 0 : (v >= 255 ? 255 : Math.round(v));
}

// Perceptual redmean RGB distance normalized to 0..255.
export function colorDistance(r1, g1, b1, r2, g2, b2) {
  const rMean = (r1 + r2) * 0.5;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(
    (2 + rMean / 256) * dr * dr +
    4 * dg * dg +
    (2 + (255 - rMean) / 256) * db * db
  ) / 3;
}

// Estimate the dominant background color from top & upper-side borders
// (avoids bust portraits touching the bottom edge).
export function sampleBackgroundColor(rgba, width, height) {
  const samples = [];
  const pushPixel = (x, y) => {
    const cx = Math.max(0, Math.min(width - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(height - 1, Math.round(y)));
    const idx = (cy * width + cx) * 4;
    if (rgba[idx + 3] < 128) return;
    samples.push([rgba[idx], rgba[idx + 1], rgba[idx + 2]]);
  };

  const inset = Math.min(4, Math.floor(Math.min(width, height) * 0.02));
  // 4 upper corner clusters + top/upper-side edge samples
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    pushPixel(inset + t * (width - 1 - inset * 2), inset);
  }
  for (let i = 1; i <= 6; i++) {
    const t = (i / 10);
    pushPixel(inset, inset + t * (height - 1 - inset * 2));
    pushPixel(width - 1 - inset, inset + t * (height - 1 - inset * 2));
  }

  if (!samples.length) return { r: 255, g: 255, b: 255, hasOpaqueBorder: false };

  // Find the tightest medoid sample (robust if hair or props touch part of an edge).
  let bestIdx = 0;
  let bestScore = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const [r1, g1, b1] = samples[i];
    let score = 0;
    for (let j = 0; j < samples.length; j++) {
      const [r2, g2, b2] = samples[j];
      score += colorDistance(r1, g1, b1, r2, g2, b2);
    }
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  // Average the inlier cluster around the medoid for a clean sub-channel estimate.
  const [mr, mg, mb] = samples[bestIdx];
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  for (const [r, g, b] of samples) {
    if (colorDistance(r, g, b, mr, mg, mb) <= 22) {
      sumR += r;
      sumG += g;
      sumB += b;
      count++;
    }
  }
  return {
    r: Math.round(sumR / Math.max(1, count)),
    g: Math.round(sumG / Math.max(1, count)),
    b: Math.round(sumB / Math.max(1, count)),
    hasOpaqueBorder: true
  };
}

// Compute tight bounding box of non-transparent pixels.
// Keeps padBottom = 0 by default so half-body portraits sit flush on the stage bottom.
export function computeTrimBounds(rgba, width, height, { padX = 4, padTop = 4, padBottom = 0, alphaThreshold = 8 } = {}) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (rgba[rowOffset + x * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { x: 0, y: 0, width, height, empty: true };
  }

  const x0 = Math.max(0, minX - padX);
  const y0 = Math.max(0, minY - padTop);
  const x1 = Math.min(width - 1, maxX + padX);
  const y1 = Math.min(height - 1, maxY + padBottom);
  return {
    x: x0,
    y: y0,
    width: x1 - x0 + 1,
    height: y1 - y0 + 1,
    empty: false
  };
}

/**
 * Remove a solid or gentle-gradient background from an RGBA pixel buffer.
 * Returns { data: Uint8ClampedArray, width, height, bgColor, bounds }.
 */
export function removeBackground(sourceRgba, width, height, {
  tolerance = 28,
  softness = 35,
  decontaminate = true,
  edgeSeed = true,
  extraSeeds = [],
  bgColor = null,
  trim = false
} = {}) {
  const total = width * height;
  const out = new Uint8ClampedArray(sourceRgba);
  const refColor = bgColor || sampleBackgroundColor(sourceRgba, width, height);

  // Map 0..100 sliders onto perceptual distance thresholds (0..255).
  const tolDist = Math.max(1, Math.min(180, tolerance * 1.35));
  const stepTol = Math.max(5, Math.min(26, 5 + tolerance * 0.22));
  const gradCap = Math.min(205, tolDist * 1.55);
  const featherDist = Math.max(0, softness * 1.15);

  // 0 = foreground, 1 = definite background
  const bgMask = new Uint8Array(total);
  // Per-pixel background reference RGB (stores the seed color that reached each region)
  const bgRefR = new Uint8Array(total);
  const bgRefG = new Uint8Array(total);
  const bgRefB = new Uint8Array(total);

  const queue = new Int32Array(total);

  function floodFromSeeds(seedIndices, seedR, seedG, seedB) {
    let head = 0;
    let tail = 0;

    for (const pIdx of seedIndices) {
      if (pIdx < 0 || pIdx >= total || bgMask[pIdx]) continue;
      const o = pIdx * 4;
      const a = sourceRgba[o + 3];
      if (a > 0 && colorDistance(sourceRgba[o], sourceRgba[o + 1], sourceRgba[o + 2], seedR, seedG, seedB) > tolDist) {
        continue;
      }
      bgMask[pIdx] = 1;
      bgRefR[pIdx] = seedR;
      bgRefG[pIdx] = seedG;
      bgRefB[pIdx] = seedB;
      queue[tail++] = pIdx;
    }

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % width;
      const cy = (cur - cx) / width;
      const co = cur * 4;
      const cr = sourceRgba[co];
      const cg = sourceRgba[co + 1];
      const cb = sourceRgba[co + 2];
      const ca = sourceRgba[co + 3];

      const tryNeighbor = nIdx => {
        if (bgMask[nIdx]) return;
        const no = nIdx * 4;
        const na = sourceRgba[no + 3];
        if (na === 0) {
          bgMask[nIdx] = 1;
          bgRefR[nIdx] = seedR;
          bgRefG[nIdx] = seedG;
          bgRefB[nIdx] = seedB;
          queue[tail++] = nIdx;
          return;
        }
        const nr = sourceRgba[no];
        const ng = sourceRgba[no + 1];
        const nb = sourceRgba[no + 2];
        const distSeed = colorDistance(nr, ng, nb, seedR, seedG, seedB);
        const match = distSeed <= tolDist || (
          ca > 0 &&
          distSeed <= gradCap &&
          colorDistance(nr, ng, nb, cr, cg, cb) <= stepTol
        );
        if (!match) return;
        bgMask[nIdx] = 1;
        bgRefR[nIdx] = seedR;
        bgRefG[nIdx] = seedG;
        bgRefB[nIdx] = seedB;
        queue[tail++] = nIdx;
      };

      if (cx > 0) tryNeighbor(cur - 1);
      if (cx + 1 < width) tryNeighbor(cur + 1);
      if (cy > 0) tryNeighbor(cur - width);
      if (cy + 1 < height) tryNeighbor(cur + width);
    }
  }

  // 1. Edge-seeded flood fill across all 4 image borders
  if (edgeSeed && refColor.hasOpaqueBorder !== false) {
    const borderSeeds = [];
    for (let x = 0; x < width; x++) {
      borderSeeds.push(x);
      if (height > 1) borderSeeds.push((height - 1) * width + x);
    }
    for (let y = 1; y < height - 1; y++) {
      borderSeeds.push(y * width);
      if (width > 1) borderSeeds.push(y * width + (width - 1));
    }
    floodFromSeeds(borderSeeds, refColor.r, refColor.g, refColor.b);
  }

  // 2. Extra user click seeds (magic wand for enclosed gaps like arm-waist holes)
  for (const seed of extraSeeds || []) {
    const sx = Math.max(0, Math.min(width - 1, Math.round(Number(seed.x) * (width - 1))));
    const sy = Math.max(0, Math.min(height - 1, Math.round(Number(seed.y) * (height - 1))));
    const idx = sy * width + sx;
    const o = idx * 4;
    if (sourceRgba[o + 3] === 0) continue;
    const sr = sourceRgba[o];
    const sg = sourceRgba[o + 1];
    const sb = sourceRgba[o + 2];
    floodFromSeeds([idx], sr, sg, sb);
  }

  // Clear alpha on all definite background pixels
  for (let i = 0; i < total; i++) {
    if (bgMask[i]) out[i * 4 + 3] = 0;
  }

  // 3. Soft fringe + color decontamination on a 2-pixel band strictly around the cutout edge
  if (featherDist > 0) {
    const fringeBand = new Uint8Array(total);
    const localR = new Uint8Array(total);
    const localG = new Uint8Array(total);
    const localB = new Uint8Array(total);

    // Pass 1 (distance 1 from bgMask) & Pass 2 (distance 2 from bgMask)
    for (let pass = 1; pass <= 2; pass++) {
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const i = row + x;
          if (bgMask[i] || fringeBand[i]) continue;
          let src = -1;
          const isMatch = n => (pass === 1 ? bgMask[n] === 1 : fringeBand[n] === 1);
          if (x > 0 && isMatch(i - 1)) src = i - 1;
          else if (x + 1 < width && isMatch(i + 1)) src = i + 1;
          else if (y > 0 && isMatch(i - width)) src = i - width;
          else if (y + 1 < height && isMatch(i + width)) src = i + width;
          if (src === -1) continue;
          fringeBand[i] = pass;
          localR[i] = pass === 1 ? bgRefR[src] : localR[src];
          localG[i] = pass === 1 ? bgRefG[src] : localG[src];
          localB[i] = pass === 1 ? bgRefB[src] : localB[src];
        }
      }
    }

    for (let i = 0; i < total; i++) {
      const band = fringeBand[i];
      if (!band) continue;
      const o = i * 4;
      const origA = out[o + 3];
      if (origA === 0) continue;

      const r = out[o];
      const g = out[o + 1];
      const b = out[o + 2];
      const br = localR[i];
      const bg = localG[i];
      const bb = localB[i];
      const d = colorDistance(r, g, b, br, bg, bb);

      // On pass 2, only soften pixels that are noticeably close to background color
      const effectiveFeather = band === 1 ? featherDist : featherDist * 0.55;
      if (d <= tolDist) {
        out[o + 3] = 0;
        continue;
      }
      if (d < tolDist + effectiveFeather) {
        const t = (d - tolDist) / effectiveFeather;
        const smooth = t * t * (3 - 2 * t);
        const nextA = Math.round(origA * smooth);
        out[o + 3] = nextA;

        if (decontaminate && nextA > 0 && nextA < 255) {
          // Reverse alpha-compositing to strip background color bleed from anti-aliased edge
          const a = Math.max(0.2, nextA / 255);
          out[o] = clampByte((r - (1 - a) * br) / a);
          out[o + 1] = clampByte((g - (1 - a) * bg) / a);
          out[o + 2] = clampByte((b - (1 - a) * bb) / a);
        }
      }
    }
  }

  const bounds = trim
    ? computeTrimBounds(out, width, height)
    : { x: 0, y: 0, width, height, empty: false };

  if (!trim || bounds.empty || (bounds.x === 0 && bounds.y === 0 && bounds.width === width && bounds.height === height)) {
    return { data: out, width, height, bgColor: refColor, bounds };
  }

  const trimmed = new Uint8ClampedArray(bounds.width * bounds.height * 4);
  for (let row = 0; row < bounds.height; row++) {
    const srcStart = ((bounds.y + row) * width + bounds.x) * 4;
    const dstStart = row * bounds.width * 4;
    trimmed.set(out.subarray(srcStart, srcStart + bounds.width * 4), dstStart);
  }
  return {
    data: trimmed,
    width: bounds.width,
    height: bounds.height,
    bgColor: refColor,
    bounds
  };
}

// Bilinear resize of a 1-channel alpha mask (used to keep interactive AI preview at 60fps).
export function downsampleAlphaMask(mask, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return new Uint8Array(mask);
  const out = new Uint8Array(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, (y + 0.5) * scaleY - 0.5);
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = Math.max(0, sy - y0);
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, (x + 0.5) * scaleX - 0.5);
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = Math.max(0, sx - x0);
      const v00 = mask[y0 * srcW + x0];
      const v10 = mask[y0 * srcW + x1];
      const v01 = mask[y1 * srcW + x0];
      const v11 = mask[y1 * srcW + x1];
      const top = v00 + (v10 - v00) * fx;
      const bot = v01 + (v11 - v01) * fx;
      out[y * dstW + x] = clampByte(top + (bot - top) * fy);
    }
  }
  return out;
}

// Paint normalized erase/restore brush strokes softly onto a working alpha matte.
function applyBrushStrokes(alpha, width, height, strokes) {
  if (!Array.isArray(strokes) || !strokes.length) return;
  const minDim = Math.min(width, height);

  const stamp = (cx, cy, radius, mode) => {
    const r = Math.max(1.5, radius);
    const rSq = r * r;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(width - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(height - 1, Math.ceil(cy + r));
    const isErase = mode === "erase";

    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const row = y * width;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dSq = dx * dx + dy * dy;
        if (dSq > rSq) continue;
        const dist = Math.sqrt(dSq) / r;
        // Soft circular brush: full strength inside 55% radius, smooth falloff to edge
        const strength = dist <= 0.55 ? 1 : (1 - (dist - 0.55) / 0.45);
        const soft = strength * strength * (3 - 2 * strength);
        const idx = row + x;
        if (isErase) {
          const cap = Math.round(255 * (1 - soft));
          if (alpha[idx] > cap) alpha[idx] = cap;
        } else {
          const floor = Math.round(255 * soft);
          if (alpha[idx] < floor) alpha[idx] = floor;
        }
      }
    }
  };

  for (const stroke of strokes) {
    const pts = stroke?.points;
    if (!Array.isArray(pts) || !pts.length) continue;
    const radius = Math.max(2, (Number(stroke.radius) || 0.04) * minDim);
    const step = Math.max(1, radius * 0.35);

    let prevX = pts[0].x * (width - 1);
    let prevY = pts[0].y * (height - 1);
    stamp(prevX, prevY, radius, stroke.mode);

    for (let i = 1; i < pts.length; i++) {
      const nx = pts[i].x * (width - 1);
      const ny = pts[i].y * (height - 1);
      const segLen = Math.hypot(nx - prevX, ny - prevY);
      const steps = Math.max(1, Math.ceil(segLen / step));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        stamp(prevX + (nx - prevX) * t, prevY + (ny - prevY) * t, radius, stroke.mode);
      }
      prevX = nx;
      prevY = ny;
    }
  }
}

/**
 * Apply an AI alpha matte (0..255 per pixel) with edge refinement, optional touch-up brush strokes,
 * local painterly background color decontamination (despill), and bottom-flush auto-trim.
 */
export function applyAiMask(sourceRgba, aiMask, width, height, {
  edgeBias = 0,
  decontaminate = true,
  strokes = [],
  trim = false
} = {}) {
  const total = width * height;
  const out = new Uint8ClampedArray(sourceRgba);
  const alpha = new Uint8Array(total);

  // Shift soft matte gently (-50 tightens edges / removes stray haze, +50 expands wisps)
  const shift = Number(edgeBias) * 2.2;
  for (let i = 0; i < total; i++) {
    const origA = sourceRgba[i * 4 + 3];
    if (origA === 0) {
      alpha[i] = 0;
      continue;
    }
    const raw = aiMask[i];
    // Preserve clean 0 and 255 plateaus while shifting transitional values smoothly
    let a = raw;
    if (shift !== 0) {
      a = raw <= 2 && shift <= 0 ? 0 : (raw >= 253 && shift >= 0 ? 255 : clampByte(raw + shift));
    }
    alpha[i] = Math.round((a * origA) / 255);
  }

  applyBrushStrokes(alpha, width, height, strokes);

  // Local background color decontamination for semi-transparent edge pixels (works on painted/multi-color backgrounds!)
  if (decontaminate) {
    const bgKnown = new Uint8Array(total);
    const bgR = new Uint8Array(total);
    const bgG = new Uint8Array(total);
    const bgB = new Uint8Array(total);

    for (let i = 0; i < total; i++) {
      if (alpha[i] < 18 && sourceRgba[i * 4 + 3] > 128) {
        bgKnown[i] = 1;
        bgR[i] = sourceRgba[i * 4];
        bgG[i] = sourceRgba[i * 4 + 1];
        bgB[i] = sourceRgba[i * 4 + 2];
      }
    }

    // 4-pass local propagation carries each brushstroke's exact local bg color into the hair/fur edge fringe.
    for (let pass = 1; pass <= 4; pass++) {
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const i = row + x;
          if (bgKnown[i] || alpha[i] >= 248) continue;
          let sumR = 0, sumG = 0, sumB = 0, cnt = 0;
          if (x > 0 && bgKnown[i - 1] === pass) { sumR += bgR[i - 1]; sumG += bgG[i - 1]; sumB += bgB[i - 1]; cnt++; }
          if (x + 1 < width && bgKnown[i + 1] === pass) { sumR += bgR[i + 1]; sumG += bgG[i + 1]; sumB += bgB[i + 1]; cnt++; }
          if (y > 0 && bgKnown[i - width] === pass) { sumR += bgR[i - width]; sumG += bgG[i - width]; sumB += bgB[i - width]; cnt++; }
          if (y + 1 < height && bgKnown[i + width] === pass) { sumR += bgR[i + width]; sumG += bgG[i + width]; sumB += bgB[i + width]; cnt++; }
          if (cnt > 0) {
            bgKnown[i] = pass + 1;
            bgR[i] = Math.round(sumR / cnt);
            bgG[i] = Math.round(sumG / cnt);
            bgB[i] = Math.round(sumB / cnt);
          }
        }
      }
    }

    for (let i = 0; i < total; i++) {
      const aByte = alpha[i];
      const o = i * 4;
      out[o + 3] = aByte;
      if (aByte > 0 && aByte < 248 && bgKnown[i] > 1) {
        const a = Math.max(0.24, aByte / 255);
        out[o] = clampByte((out[o] - (1 - a) * bgR[i]) / a);
        out[o + 1] = clampByte((out[o + 1] - (1 - a) * bgG[i]) / a);
        out[o + 2] = clampByte((out[o + 2] - (1 - a) * bgB[i]) / a);
      }
    }
  } else {
    for (let i = 0; i < total; i++) {
      out[i * 4 + 3] = alpha[i];
    }
  }

  const bounds = trim
    ? computeTrimBounds(out, width, height)
    : { x: 0, y: 0, width, height, empty: false };

  if (!trim || bounds.empty || (bounds.x === 0 && bounds.y === 0 && bounds.width === width && bounds.height === height)) {
    return { data: out, width, height, bounds };
  }

  const trimmed = new Uint8ClampedArray(bounds.width * bounds.height * 4);
  for (let row = 0; row < bounds.height; row++) {
    const srcStart = ((bounds.y + row) * width + bounds.x) * 4;
    const dstStart = row * bounds.width * 4;
    trimmed.set(out.subarray(srcStart, srcStart + bounds.width * 4), dstStart);
  }
  return {
    data: trimmed,
    width: bounds.width,
    height: bounds.height,
    bounds
  };
}

// Compute a clean Foundry upload folder & filename next to the source image (or world fallback).
export function resolveCutoutUploadTarget(sourcePath, worldId = "world") {
  const clean = String(sourcePath || "").split("?")[0].trim();
  const isExternalOrReadOnly = /^(?:https?:|data:|blob:|systems\/|modules\/|icons\/)/i.test(clean);

  const rawName = clean.split("/").pop() || "portrait.png";
  let decodedName = rawName;
  try { decodedName = decodeURIComponent(rawName); } catch {}
  const stem = decodedName
    .replace(/\.[^.]+$/, "")
    .replace(/-cutout$/i, "")
    .replace(/[\\/:*?"<>|#%]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "portrait";

  const filename = `${stem}-cutout.webp`;

  if (!isExternalOrReadOnly && clean.includes("/")) {
    const dir = clean.slice(0, clean.lastIndexOf("/"));
    return { dir, filename, needsCreateDir: false };
  }

  const safeWorld = String(worldId || "world").replace(/[^a-zA-Z0-9_-]+/g, "-") || "world";
  return {
    dir: `worlds/${safeWorld}/theatre-of-mind-cutouts`,
    filename,
    needsCreateDir: true
  };
}
