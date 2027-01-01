import { fileToSrc } from "../../lib/media.js";
import { hexToRgb01 } from "../locations/lighting.js";
import {
  buildEyeSkinTextureCanvas,
  createBlinkState,
  mapEyesToPaddedUv,
  normalizeLookEyes,
  stepBlinkState
} from "../personas/blink.js";

const ANALYSIS_CACHE = new Map();
const MAX_CACHE_ENTRIES = 24;

// Shared state across all live portraits on stage.
const activeInstances = new Set();
let rafId = null;
let lastFrameTs = 0;
let sharedElapsed = 0;

const mouseState = { x: 0, y: 0, tx: 0, ty: 0, bound: false };
let lightingState = {
  active: false,
  leftRgb: [0, 0, 0],
  rightRgb: [0, 0, 0],
  intensity: 0,
  siren: false
};
let stageMotionConfig = {
  breathingEnabled: true,
  depthMode: "auto", // "auto" | "mouse" | "off"
  blinkEnabled: true
};

function cacheAnalysis(key, value) {
  if (ANALYSIS_CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldest = ANALYSIS_CACHE.keys().next().value;
    if (oldest !== undefined) ANALYSIS_CACHE.delete(oldest);
  }
  ANALYSIS_CACHE.set(key, value);
}

function boxBlurFloat(src, w, h, radius) {
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  const inv = 1 / (radius * 2 + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += src[row + Math.max(0, Math.min(w - 1, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum * inv;
      sum += src[row + Math.min(w - 1, x + radius + 1)] - src[row + Math.max(0, x - radius)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += tmp[Math.max(0, Math.min(h - 1, k)) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum * inv;
      sum += tmp[Math.min(h - 1, y + radius + 1) * w + x] - tmp[Math.max(0, y - radius) * w + x];
    }
  }
  return dst;
}

// Automatically locate head, shoulders, chest, and waist pin on ANY portrait framing
// (bust, waist-up, 3/4-body, or full-body — both transparent cutouts and opaque backgrounds).
export function detectPortraitAnatomy(data, w, h) {
  let cornerAlphaSum = 0;
  let cornerCnt = 0;
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  const topRows = Math.max(4, Math.floor(h * 0.08));

  for (let y = 0; y < topRows; y++) {
    for (let x = 0; x < w; x++) {
      if (x < w * 0.12 || x > w * 0.88) {
        const i = (y * w + x) * 4;
        cornerAlphaSum += data[i + 3];
        bgR += data[i];
        bgG += data[i + 1];
        bgB += data[i + 2];
        cornerCnt++;
      }
    }
  }

  const isCutout = cornerCnt > 0 && (cornerAlphaSum / cornerCnt) < 40;
  if (cornerCnt > 0) {
    bgR /= cornerCnt;
    bgG /= cornerCnt;
    bgB /= cornerCnt;
  }

  const isFg = (x, y) => {
    const i = (y * w + x) * 4;
    if (isCutout) return data[i + 3] > 28;
    const dr = data[i] - bgR;
    const dg = data[i + 1] - bgG;
    const db = data[i + 2] - bgB;
    return Math.sqrt(dr * dr + dg * dg + db * db) > 42;
  };

  const span = new Float32Array(h);
  const centerX = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let left = w;
    let right = -1;
    let sumX = 0;
    let cnt = 0;
    for (let x = 0; x < w; x++) {
      if (isFg(x, y)) {
        if (x < left) left = x;
        if (x > right) right = x;
        sumX += x;
        cnt++;
      }
    }
    if (cnt > w * 0.05) {
      span[y] = (right - left + 1) / w;
      centerX[y] = (sumX / cnt) / w;
    }
  }

  const smSpan = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    let c = 0;
    for (let k = -2; k <= 2; k++) {
      const yy = Math.max(0, Math.min(h - 1, y + k));
      s += span[yy];
      c++;
    }
    smSpan[y] = s / c;
  }

  let yTop = 0.05;
  for (let y = 0; y < h; y++) {
    if (smSpan[y] > 0.08) {
      yTop = y / h;
      break;
    }
  }

  let maxSpan = 0;
  const upperLimit = Math.floor(h * 0.72);
  for (let y = Math.floor(h * yTop); y < upperLimit; y++) {
    if (smSpan[y] > maxSpan) maxSpan = smSpan[y];
  }

  // Locate the shoulder expansion jump right below the head/neck silhouette.
  const scanStart = Math.min(h - 8, Math.floor((yTop + 0.12) * h));
  const scanEnd = Math.min(h - 6, Math.floor(0.64 * h));
  let bestScore = -1;
  let yShoulderIdx = Math.floor(0.42 * h);
  for (let y = scanStart; y < scanEnd; y++) {
    const before = smSpan[Math.max(0, y - 5)];
    const after = smSpan[Math.min(h - 1, y + 5)];
    const jump = after - before;
    if (after >= maxSpan * 0.50 && jump > 0.035) {
      const score = jump * (1.2 - y / h);
      if (score > bestScore) {
        bestScore = score;
        yShoulderIdx = y;
      }
    }
  }

  const yShoulder = Math.max(yTop + 0.14, Math.min(0.68, yShoulderIdx / h));
  const shoulderW = Math.max(0.32, smSpan[Math.min(h - 1, yShoulderIdx + Math.floor(h * 0.08))] || maxSpan || 0.55);

  // Ribcage vertical span scales proportionally with pixel shoulder width, regardless of crop height.
  const aspect = w / Math.max(1, h);
  const chestHeightNorm = Math.max(0.18, Math.min(0.42, shoulderW * aspect * 0.65));
  const yChestEnd = Math.min(0.94, yShoulder + chestHeightNorm);
  const yWaistPin = Math.min(0.99, yChestEnd + chestHeightNorm * 0.42);
  const headCenterY = yTop + (yShoulder - yTop) * 0.54;
  const headCenterX = centerX[Math.min(h - 1, Math.floor(headCenterY * h))] || 0.5;
  const chestCenterX = centerX[Math.min(h - 1, Math.floor(((yShoulder + yChestEnd) * 0.5) * h))] || 0.5;

  return {
    isCutout,
    bgR,
    bgG,
    bgB,
    yTop,
    headCenterX,
    headCenterY,
    yShoulder,
    yChestEnd,
    yWaistPin,
    chestCenterX,
    shoulderW
  };
}

// Build padded portrait texture + smooth 3D relief depth map canvas (cached by image src).
function buildPortraitAnalysis(img) {
  const nw = Math.max(2, img.naturalWidth || img.width || 512);
  const nh = Math.max(2, img.naturalHeight || img.height || 512);

  // Quick alpha check at tiny scale first so we know whether to add transparent side/top breathing room.
  const probeW = 140;
  const probeH = Math.max(80, Math.min(260, Math.round(probeW * (nh / nw))));
  const probeC = document.createElement("canvas");
  probeC.width = probeW;
  probeC.height = probeH;
  const pCtx = probeC.getContext("2d", { willReadFrequently: true });
  pCtx.drawImage(img, 0, 0, probeW, probeH);
  const probePixels = pCtx.getImageData(0, 0, probeW, probeH).data;
  const rawAnatomy = detectPortraitAnatomy(probePixels, probeW, probeH);

  // Add subtle transparent margin on left/right/top for cutouts so 2.5D parallax never clips silhouette hair/shoulders.
  const padX = rawAnatomy.isCutout ? 0.05 : 0.0;
  const padTop = rawAnatomy.isCutout ? 0.035 : 0.0;

  // Create crisp texture canvas (capped cleanly at 1024px height for fast GPU uploads & low VRAM).
  const maxTexH = 1024;
  const scale = Math.min(1, maxTexH / (nh / (1 - padTop)));
  const texW = Math.max(4, Math.round((nw / (1 - padX * 2)) * scale));
  const texH = Math.max(4, Math.round((nh / (1 - padTop)) * scale));
  const texCanvas = document.createElement("canvas");
  texCanvas.width = texW;
  texCanvas.height = texH;
  const tCtx = texCanvas.getContext("2d");
  const drawW = texW * (1 - padX * 2);
  const drawH = texH * (1 - padTop);
  tCtx.drawImage(img, texW * padX, texH * padTop, drawW, drawH);

  // Build smooth depth map matching padded coordinates (220px wide is plenty for silky blurred relief).
  const DW = 220;
  const DH = Math.max(120, Math.min(360, Math.round(DW * (texH / texW))));
  const dSrcC = document.createElement("canvas");
  dSrcC.width = DW;
  dSrcC.height = DH;
  const dSrcCtx = dSrcC.getContext("2d", { willReadFrequently: true });
  dSrcCtx.drawImage(texCanvas, 0, 0, DW, DH);
  const pixels = dSrcCtx.getImageData(0, 0, DW, DH).data;
  const anatomy = detectPortraitAnatomy(pixels, DW, DH);

  const rawDepth = new Float32Array(DW * DH);
  const headRx = Math.max(0.11, anatomy.shoulderW * 0.28);
  const headRy = Math.max(0.09, (anatomy.yShoulder - anatomy.yTop) * 0.52);
  const chestCy = (anatomy.yShoulder + anatomy.yChestEnd) * 0.54;
  const chestRx = Math.max(0.18, anatomy.shoulderW * 0.48);
  const chestRy = Math.max(0.15, (anatomy.yWaistPin - anatomy.yShoulder) * 0.65);

  if (anatomy.isCutout) {
    // 2-pass Manhattan distance transform inward from transparent silhouette -> smooth 3D bas-relief!
    const dist = new Float32Array(DW * DH);
    const MAX_D = 42;
    for (let i = 0; i < DW * DH; i++) dist[i] = pixels[i * 4 + 3] > 20 ? MAX_D : 0;
    for (let y = 1; y < DH; y++) {
      for (let x = 1; x < DW; x++) {
        const i = y * DW + x;
        if (dist[i] > 0) {
          const m = Math.min(dist[i - 1], dist[i - DW]) + 1;
          if (m < dist[i]) dist[i] = m;
        }
      }
    }
    for (let y = DH - 2; y >= 0; y--) {
      for (let x = DW - 2; x >= 0; x--) {
        const i = y * DW + x;
        if (dist[i] > 0) {
          const m = Math.min(dist[i + 1], dist[i + DW]) + 1;
          if (m < dist[i]) dist[i] = m;
        }
      }
    }

    for (let y = 0; y < DH; y++) {
      const ny = y / DH;
      for (let x = 0; x < DW; x++) {
        const nx = x / DW;
        const i = y * DW + x;
        if (pixels[i * 4 + 3] < 16) {
          rawDepth[i] = 0;
          continue;
        }
        const edgeVol = Math.pow(Math.min(1, dist[i] / 30), 0.62);
        const faceDome = Math.exp(-(((nx - anatomy.headCenterX) / headRx) ** 2 + ((ny - anatomy.headCenterY) / headRy) ** 2));
        const torsoDome = Math.exp(-(((nx - anatomy.chestCenterX) / chestRx) ** 2 + ((ny - chestCy) / chestRy) ** 2));
        const lum = (pixels[i * 4] * 0.299 + pixels[i * 4 + 1] * 0.587 + pixels[i * 4 + 2] * 0.114) / 255;
        rawDepth[i] = Math.min(1.0, Math.max(0.10, 0.26 + edgeVol * 0.42 + faceDome * 0.26 + torsoDome * 0.14 + lum * 0.05));
      }
    }
  } else {
    // Opaque portrait with background: separate subject from corner backdrop color + face/torso dome!
    for (let y = 0; y < DH; y++) {
      const ny = y / DH;
      for (let x = 0; x < DW; x++) {
        const nx = x / DW;
        const i = y * DW + x;
        const dr = pixels[i * 4] - anatomy.bgR;
        const dg = pixels[i * 4 + 1] - anatomy.bgG;
        const db = pixels[i * 4 + 2] - anatomy.bgB;
        const colDist = Math.sqrt(dr * dr + dg * dg + db * db) / 135;
        const faceDome = Math.exp(-(((nx - anatomy.headCenterX) / (headRx * 1.15)) ** 2 + ((ny - anatomy.headCenterY) / (headRy * 1.15)) ** 2));
        const torsoDome = Math.exp(-(((nx - anatomy.chestCenterX) / (chestRx * 1.15)) ** 2 + ((ny - chestCy) / (chestRy * 1.35)) ** 2));
        const prior = Math.max(faceDome, torsoDome);
        const fg = Math.max(0, Math.min(1, colDist * 0.92 + (prior > 0.16 ? 0.34 : -0.34)));
        rawDepth[i] = Math.min(0.99, Math.max(0.04, 0.06 + fg * (0.58 + 0.24 * faceDome + 0.16 * torsoDome)));
      }
    }
  }

  let smoothDepth = boxBlurFloat(boxBlurFloat(rawDepth, DW, DH, 4), DW, DH, 4);

  // Dilate depth outward for cutouts so outward 2.5D parallax shifts cleanly pull foreground hair/shoulders.
  let dilated = smoothDepth;
  if (anatomy.isCutout) {
    const tmpMax = new Float32Array(DW * DH);
    dilated = new Float32Array(DW * DH);
    const R = 14;
    for (let y = 0; y < DH; y++) {
      const row = y * DW;
      for (let x = 0; x < DW; x++) {
        let m = 0;
        const x0 = Math.max(0, x - R);
        const x1 = Math.min(DW - 1, x + R);
        for (let k = x0; k <= x1; k++) {
          const v = smoothDepth[row + k];
          if (v > m) m = v;
        }
        tmpMax[row + x] = m;
      }
    }
    for (let x = 0; x < DW; x++) {
      for (let y = 0; y < DH; y++) {
        let m = 0;
        const y0 = Math.max(0, y - R);
        const y1 = Math.min(DH - 1, y + R);
        for (let k = y0; k <= y1; k++) {
          const v = tmpMax[k * DW + x];
          if (v > m) m = v;
        }
        dilated[y * DW + x] = m;
      }
    }
    dilated = boxBlurFloat(dilated, DW, DH, 3);
  }

  // Pack R = dilated depth (for parallax UV lookup), G = clean interior depth (for surface normals).
  const depthCanvas = document.createElement("canvas");
  depthCanvas.width = DW;
  depthCanvas.height = DH;
  const dCtx = depthCanvas.getContext("2d");
  const dImg = dCtx.createImageData(DW, DH);
  for (let i = 0; i < DW * DH; i++) {
    const p4 = i * 4;
    dImg.data[p4] = Math.round(Math.max(0, Math.min(1, dilated[i])) * 255);
    dImg.data[p4 + 1] = Math.round(Math.max(0, Math.min(1, smoothDepth[i])) * 255);
    dImg.data[p4 + 2] = 0;
    dImg.data[p4 + 3] = 255;
  }
  dCtx.putImageData(dImg, 0, 0);

  return {
    texCanvas,
    depthCanvas,
    aspect: texW / texH,
    padX,
    padTop,
    anatomy
  };
}

function loadCorsImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image load failed"));
    img.src = src;
  });
}

async function getPortraitAnalysis(path) {
  const src = fileToSrc(path);
  if (!src) return null;
  if (ANALYSIS_CACHE.has(src)) return ANALYSIS_CACHE.get(src);
  try {
    const img = await loadCorsImage(src);
    const analysis = buildPortraitAnalysis(img);
    cacheAnalysis(src, analysis);
    return analysis;
  } catch {
    return null;
  }
}

const VS_SRC = `
  attribute vec2 aUv;
  uniform float uBreathPhase;
  uniform float uBreathAmp;
  uniform vec4 uAnatomyY; // x=yShoulder, y=yChestEnd, z=yWaistPin, w=yTop
  uniform vec2 uAnatomyX; // x=chestCenterX, y=shoulderW
  varying vec2 vUv;

  void main() {
    vec2 uv = aUv;
    vec2 pos = vec2(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);

    if (uBreathAmp > 0.001) {
      float b = 0.5 + 0.5 * sin(uBreathPhase);
      float sway = sin(uBreathPhase * 0.5);

      float yShoulder = uAnatomyY.x;
      float yChestEnd = uAnatomyY.y;
      float yWaistPin = uAnatomyY.z;
      float chestCx = uAnatomyX.x;
      float halfW = max(0.18, uAnatomyX.y * 0.52);

      // Smooth upward chest & shoulder lift:
      // - 0 below waist pin (hips, hands, trousers stay 100% grounded!)
      // - Peaks cleanly across chest & shoulders
      // - Flat rigid ride above shoulders (zero vertical rubber-stretching on the face!)
      float lowerMask = smoothstep(yWaistPin, yChestEnd, uv.y);
      float chestPeak = smoothstep(yWaistPin, yChestEnd * 0.88 + yShoulder * 0.12, uv.y)
                      * smoothstep(yShoulder - 0.05, yShoulder + 0.07, uv.y);
      float chestCenter = 1.0 - smoothstep(halfW * 0.25, halfW * 1.12, abs(uv.x - chestCx));
      float headRigid = smoothstep(yShoulder + 0.04, yShoulder - 0.05, uv.y);

      float lift = (0.015 * chestPeak + 0.009 * chestPeak * chestCenter + 0.0075 * headRigid) * lowerMask;
      pos.y += b * uBreathAmp * lift;

      // Subtle ribcage horizontal expansion confined strictly to torso chest zone
      pos.x += (uv.x - chestCx) * b * uBreathAmp * 0.022 * chestPeak * chestCenter;

      // Tiny organic head & upper-shoulder micro-sway
      float swayMask = smoothstep(yChestEnd, yShoulder - 0.16, uv.y);
      pos.x += sway * uBreathAmp * 0.0038 * swayMask;
    }

    vUv = uv;
    gl_Position = vec4(pos, 0.0, 1.0);
  }
`;

const FS_SRC = `
  precision mediump float;
  varying vec2 vUv;
  uniform sampler2D uImage;
  uniform sampler2D uDepth;
  uniform sampler2D uLidSkin;
  uniform vec2 uParallax;
  uniform float uParallaxStrength;
  uniform float uIsCutout;
  uniform float uAspect;
  uniform float uTime;
  uniform float uHasEyes;
  uniform float uBlinkAmt;
  uniform vec4 uEye0;       // cx, cy, rx, ry in padded UV space
  uniform vec4 uEye1;
  uniform vec2 uEyeAngles;  // angle0, angle1 (radians)
  uniform vec3 uLightLeft;
  uniform vec3 uLightRight;
  uniform float uLightIntensity;
  uniform float uLightSiren;

  vec3 applySingleEyeBlink(vec3 baseCol, vec2 uv, vec4 eye, float angle, float skinRow, float creaseRow, float blinkAmt) {
    vec2 d = vec2((uv.x - eye.x) * uAspect, uv.y - eye.y);
    float cA = cos(-angle);
    float sA = sin(-angle);
    float lx = d.x * cA - d.y * sA;
    float ly = d.x * sA + d.y * cA;
    float rxA = max(0.004, eye.z * uAspect);
    float ryA = max(0.003, eye.w);
    float u = lx / rxA;
    float v = ly / ryA;

    float r2 = u * u + v * v;
    if (r2 > 2.6) return baseCol;

    float arch = sqrt(max(0.0, 1.0 - min(1.0, u * u)));
    if (arch < 0.02) return baseCol;

    float vTop = -arch * 1.08;
    float vClosed = arch * 0.72;
    float vBot = arch * (1.06 - 0.14 * blinkAmt);
    float vLid = mix(vTop, vClosed, blinkAmt);
    if (v < vTop - 0.62 || v > vBot + 0.25) return baseCol;

    float cornerFade = smoothstep(1.08, 0.76, abs(u));
    float ovalInside = smoothstep(1.14, 0.86, sqrt(r2));

    // Subtle elastic skin pull right above the upper lid so the upper crease flows naturally
    vec3 col = baseCol;
    if (v < vTop + 0.08 && v >= vTop - 0.60) {
      float pullW = smoothstep(vTop - 0.60, vTop - 0.05, v) * cornerFade * blinkAmt * 0.22;
      if (pullW > 0.004) {
        float pLy = ly - pullW * ryA;
        float icA = cos(angle);
        float isA = sin(angle);
        vec2 pUv = vec2(
          eye.x + (lx * icA - pLy * isA) / uAspect,
          eye.y + (lx * isA + pLy * icA)
        );
        vec3 pulled = texture2D(uImage, clamp(pUv, 0.002, 0.998)).rgb;
        col = mix(col, pulled * (1.0 - pullW * 0.10), smoothstep(0.0, 0.12, pullW));
      }
    }

    if (v < vTop - 0.24) return col;

    float uBin = clamp(u * 0.5 + 0.5, 0.02, 0.98);
    vec3 sCol = texture2D(uLidSkin, vec2(uBin, skinRow)).rgb;
    vec3 cCol = texture2D(uLidSkin, vec2(uBin, creaseRow)).rgb;
    float tone = 0.96;

    // 1. Descending upper eyelid with soft orbital fold & cylindrical shading
    if (v <= vLid + 0.14) {
      float topBlend = smoothstep(vTop - 0.22, vTop + 0.12, v);
      float lidEdge = smoothstep(vLid + 0.12, vLid - 0.10, v);
      float cover = topBlend * lidEdge * max(ovalInside, cornerFade * 0.92);
      if (cover > 0.004) {
        float span = max(0.25, vLid - vTop);
        float frac = clamp((v - vTop) / span, 0.0, 1.0);
        float foldBand = exp(-((frac - 0.22) * (frac - 0.22)) / 0.018) * 0.42 * smoothstep(0.35, 0.9, blinkAmt);
        float creaseMix = min(1.0, pow(1.0 - frac, 2.0) * 0.65 + foldBand);
        float dome = (0.93 + 0.12 * sin(frac * 3.14159) - 0.07 * frac) * tone;
        float grain = (fract(sin(dot(uv * 512.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.022;
        vec3 lidCol = mix(sCol, cCol, creaseMix) * dome + vec3(grain, grain * 0.9, grain * 0.8);
        col = mix(col, lidCol, cover);
      }
    }

    // 2. Gentle lower-lid rise covering bottom sclera sliver at full closure
    if (v > vLid - 0.06 && v <= vBot + 0.14 && blinkAmt > 0.65) {
      float closeFinish = smoothstep(0.65, 0.98, blinkAmt);
      float lowCover = smoothstep(vBot + 0.12, vClosed, v) * closeFinish * cornerFade;
      if (lowCover > 0.004) {
        col = mix(col, sCol * vec3(0.86, 0.84, 0.83) * tone, lowCover);
      }
    }

    // 3. Curved closed lash line along moving upper lid arc
    float distLid = abs(v - vLid);
    if (distLid < 0.30) {
      float lashW = 0.026 * (0.7 + 0.5 * arch);
      float lash = exp(-(distLid * distLid) / lashW) * cornerFade * smoothstep(0.10, 0.42, blinkAmt) * 0.72;
      col *= (1.0 - lash * 0.76);
    }

    // 4. Graduated lash shadow & catchlight dimming across exposed eyeball right below closing lid
    if (v > vLid && v < vBot && blinkAmt < 0.96) {
      float below = v - vLid;
      if (below < 0.72) {
        float sh = (1.0 - below / 0.72) * 0.46 * blinkAmt * cornerFade;
        col *= (1.0 - sh);
      }
    }

    return col;
  }

  void main() {
    vec2 uv = vUv;

    // Slight zoom for opaque rectangular portraits so 2.5D parallax never hits clamped borders.
    if (uIsCutout < 0.5 && uParallaxStrength > 0.001) {
      float zoom = 1.0 + uParallaxStrength * 0.055;
      uv = (uv - 0.5) / zoom + 0.5;
    }

    // 3-step iterative depth-guided parallax lookup
    if (uParallaxStrength > 0.001) {
      float scale = uParallaxStrength * 0.036;
      float d1 = texture2D(uDepth, uv).r;
      vec2 p1 = clamp(uv - uParallax * (d1 - 0.45) * scale, 0.002, 0.998);
      float d2 = texture2D(uDepth, p1).r;
      vec2 p2 = clamp(uv - uParallax * (mix(d1, d2, 0.65) - 0.45) * scale, 0.002, 0.998);
      float d3 = texture2D(uDepth, p2).r;
      uv = clamp(uv - uParallax * (mix(d2, d3, 0.55) - 0.45) * scale, 0.002, 0.998);
    }

    vec4 tex = texture2D(uImage, uv);
    if (tex.a < 0.01) {
      gl_FragColor = vec4(0.0);
      return;
    }

    vec3 col = tex.rgb;

    // Procedural oval eyelid blinking (locked to 2.5D UV & chest breathing, lit by Location Lighting below!)
    if (uHasEyes > 0.5 && uBlinkAmt > 0.005) {
      col = applySingleEyeBlink(col, uv, uEye0, uEyeAngles.x, 0.125, 0.375, uBlinkAmt);
      col = applySingleEyeBlink(col, uv, uEye1, uEyeAngles.y, 0.625, 0.875, uBlinkAmt);
    }

    // Silhouette-locked directional Location Lighting using real depth-derived normals
    if (uLightIntensity > 0.005) {
      float eps = 0.016;
      float dL = texture2D(uDepth, clamp(uv - vec2(eps, 0.0), 0.0, 1.0)).g;
      float dR = texture2D(uDepth, clamp(uv + vec2(eps, 0.0), 0.0, 1.0)).g;
      float dU = texture2D(uDepth, clamp(uv - vec2(0.0, eps), 0.0, 1.0)).g;
      float dD = texture2D(uDepth, clamp(uv + vec2(0.0, eps), 0.0, 1.0)).g;
      vec3 normal = normalize(vec3((dL - dR) * 4.4, (dU - dD) * 4.4, 0.58));

      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      float lumBoost = 0.42 + 0.58 * lum;
      float nL = max(0.0, dot(normal, normalize(vec3(-0.88, -0.14, 0.42))));
      float nR = max(0.0, dot(normal, normalize(vec3(0.88, 0.06, 0.42))));
      float edgeL = smoothstep(0.72, 0.05, uv.x);
      float edgeR = smoothstep(0.28, 0.95, uv.x);

      float pL = 1.0;
      float pR = 1.0;
      if (uLightSiren > 0.5) {
        pL = max(0.04, sin(uTime * 5.2));
        pR = max(0.04, sin(uTime * 5.2 + 3.14159));
      }

      float dim = 1.0 - uLightIntensity * 0.16;
      vec3 addL = uLightLeft * (nL * 0.52 + edgeL * 0.24) * pL;
      vec3 addR = uLightRight * (nR * 0.50 + edgeR * 0.22) * pR;
      col = col * dim + (addL + addR) * uLightIntensity * lumBoost * 0.72;
    }

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), tex.a);
  }
`;

function compileGlShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createGlTexture(gl, sourceCanvas) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
  return tex;
}

function buildGridGeometry() {
  const COLS = 20;
  const ROWS = 28;
  const verts = [];
  const indices = [];
  for (let r = 0; r <= ROWS; r++) {
    for (let c = 0; c <= COLS; c++) {
      verts.push(c / COLS, r / ROWS);
    }
  }
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i0 = r * (COLS + 1) + c;
      const i1 = i0 + 1;
      const i2 = i0 + (COLS + 1);
      const i3 = i2 + 1;
      indices.push(i0, i1, i2, i1, i3, i2);
    }
  }
  return {
    verts: new Float32Array(verts),
    indices: new Uint16Array(indices)
  };
}

const SHARED_GRID = buildGridGeometry();

function ensurePointerListener() {
  if (mouseState.bound || typeof window === "undefined") return;
  mouseState.bound = true;
  window.addEventListener("pointermove", event => {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    mouseState.tx = (event.clientX / w) * 2 - 1;
    mouseState.ty = (event.clientY / h) * 2 - 1;
  }, { passive: true });
}

class LivingPortraitInstance {
  constructor(canvas, slot, analysis, phaseOffset, eyes = null) {
    this.canvas = canvas;
    this.slot = slot;
    this.analysis = analysis;
    this.phaseOffset = phaseOffset;
    this.eyes = mapEyesToPaddedUv(normalizeLookEyes(eyes), analysis.padX, analysis.padTop);
    this.blinkState = createBlinkState(sharedElapsed + 1.2 + Math.abs(phaseOffset) * 0.45);
    this.disposed = false;
    this.gl = null;
    this.program = null;
    this.imgTex = null;
    this.depthTex = null;
    this.lidSkinTex = null;
    this.vbo = null;
    this.ibo = null;
    this.u = null;
    this.ready = this._initGl();
  }

  _initGl() {
    const gl = this.canvas.getContext("webgl", {
      alpha: true,
      antialias: true,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: "default"
    });
    if (!gl) return false;

    const vs = compileGlShader(gl, gl.VERTEX_SHADER, VS_SRC);
    const fs = compileGlShader(gl, gl.FRAGMENT_SHADER, FS_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return false;
    }

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return false;
    }

    gl.useProgram(prog);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, SHARED_GRID.verts, gl.STATIC_DRAW);
    const aUv = gl.getAttribLocation(prog, "aUv");
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);

    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, SHARED_GRID.indices, gl.STATIC_DRAW);

    const imgTex = createGlTexture(gl, this.analysis.texCanvas);
    const depthTex = createGlTexture(gl, this.analysis.depthCanvas);
    const lidSkinCanvas = buildEyeSkinTextureCanvas(this.analysis.texCanvas, this.eyes);
    const lidSkinTex = createGlTexture(gl, lidSkinCanvas);

    this.gl = gl;
    this.program = prog;
    this.vbo = vbo;
    this.ibo = ibo;
    this.imgTex = imgTex;
    this.depthTex = depthTex;
    this.lidSkinTex = lidSkinTex;
    this.u = {
      uImage: gl.getUniformLocation(prog, "uImage"),
      uDepth: gl.getUniformLocation(prog, "uDepth"),
      uLidSkin: gl.getUniformLocation(prog, "uLidSkin"),
      uBreathPhase: gl.getUniformLocation(prog, "uBreathPhase"),
      uBreathAmp: gl.getUniformLocation(prog, "uBreathAmp"),
      uAnatomyY: gl.getUniformLocation(prog, "uAnatomyY"),
      uAnatomyX: gl.getUniformLocation(prog, "uAnatomyX"),
      uParallax: gl.getUniformLocation(prog, "uParallax"),
      uParallaxStrength: gl.getUniformLocation(prog, "uParallaxStrength"),
      uIsCutout: gl.getUniformLocation(prog, "uIsCutout"),
      uAspect: gl.getUniformLocation(prog, "uAspect"),
      uTime: gl.getUniformLocation(prog, "uTime"),
      uHasEyes: gl.getUniformLocation(prog, "uHasEyes"),
      uBlinkAmt: gl.getUniformLocation(prog, "uBlinkAmt"),
      uEye0: gl.getUniformLocation(prog, "uEye0"),
      uEye1: gl.getUniformLocation(prog, "uEye1"),
      uEyeAngles: gl.getUniformLocation(prog, "uEyeAngles"),
      uLightLeft: gl.getUniformLocation(prog, "uLightLeft"),
      uLightRight: gl.getUniformLocation(prog, "uLightRight"),
      uLightIntensity: gl.getUniformLocation(prog, "uLightIntensity"),
      uLightSiren: gl.getUniformLocation(prog, "uLightSiren")
    };

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, imgTex);
    gl.uniform1i(this.u.uImage, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, depthTex);
    gl.uniform1i(this.u.uDepth, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, lidSkinTex);
    gl.uniform1i(this.u.uLidSkin, 2);

    const a = this.analysis.anatomy;
    gl.uniform4f(this.u.uAnatomyY, a.yShoulder, a.yChestEnd, a.yWaistPin, a.yTop);
    gl.uniform2f(this.u.uAnatomyX, a.chestCenterX, a.shoulderW);
    gl.uniform1f(this.u.uIsCutout, a.isCutout ? 1.0 : 0.0);
    gl.uniform1f(this.u.uAspect, this.analysis.aspect);

    if (this.eyes) {
      const [e0, e1] = this.eyes;
      gl.uniform1f(this.u.uHasEyes, 1.0);
      gl.uniform4f(this.u.uEye0, e0.x, e0.y, e0.rx, e0.ry);
      gl.uniform4f(this.u.uEye1, e1.x, e1.y, e1.rx, e1.ry);
      gl.uniform2f(this.u.uEyeAngles, e0.angle, e1.angle);
    } else {
      gl.uniform1f(this.u.uHasEyes, 0.0);
      gl.uniform4f(this.u.uEye0, 0, 0, 0.02, 0.01);
      gl.uniform4f(this.u.uEye1, 0, 0, 0.02, 0.01);
      gl.uniform2f(this.u.uEyeAngles, 0, 0);
    }

    this.resize();
    return true;
  }

  resize() {
    if (!this.gl || this.disposed) return;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    const targetH = Math.max(64, Math.min(1200, Math.round((rect.height || 540) * dpr)));
    const targetW = Math.max(64, Math.round(targetH * this.analysis.aspect));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.gl.viewport(0, 0, targetW, targetH);
    }
  }

  draw(elapsed, px, py) {
    if (!this.gl || this.disposed || !this.canvas.isConnected) return;
    this.resize();

    const gl = this.gl;
    const slot = this.slot;
    const isSil = slot?.classList.contains("is-silhouette");
    const isDim = slot?.classList.contains("is-dimmed") || slot?.classList.contains("is-backstage");
    const allowBreath = stageMotionConfig.breathingEnabled && !slot?.classList.contains("no-breath");

    const breathAmp = allowBreath ? (isDim ? 0.55 : 0.92) : 0.0;
    const depthMode = stageMotionConfig.depthMode;
    const depthStrength = depthMode === "off" ? 0.0 : (isDim ? 0.42 : 0.72);

    const lightInt = (!lightingState.active || isSil)
      ? 0.0
      : lightingState.intensity * (isDim ? 0.30 : 1.0);
    const blinkAmt = (stageMotionConfig.blinkEnabled && this.eyes && !isSil)
      ? stepBlinkState(this.blinkState, elapsed)
      : 0.0;

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.uniform1f(this.u.uBreathPhase, elapsed * 1.05 + this.phaseOffset);
    gl.uniform1f(this.u.uBreathAmp, breathAmp);
    gl.uniform2f(this.u.uParallax, px, py);
    gl.uniform1f(this.u.uParallaxStrength, depthStrength);
    gl.uniform1f(this.u.uTime, elapsed);
    gl.uniform1f(this.u.uBlinkAmt, blinkAmt);
    gl.uniform3f(this.u.uLightLeft, lightingState.leftRgb[0], lightingState.leftRgb[1], lightingState.leftRgb[2]);
    gl.uniform3f(this.u.uLightRight, lightingState.rightRgb[0], lightingState.rightRgb[1], lightingState.rightRgb[2]);
    gl.uniform1f(this.u.uLightIntensity, lightInt);
    gl.uniform1f(this.u.uLightSiren, lightingState.siren ? 1.0 : 0.0);

    gl.drawElements(gl.TRIANGLES, SHARED_GRID.indices.length, gl.UNSIGNED_SHORT, 0);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    activeInstances.delete(this);
    const gl = this.gl;
    if (gl) {
      try {
        if (this.imgTex) gl.deleteTexture(this.imgTex);
        if (this.depthTex) gl.deleteTexture(this.depthTex);
        if (this.lidSkinTex) gl.deleteTexture(this.lidSkinTex);
        if (this.vbo) gl.deleteBuffer(this.vbo);
        if (this.ibo) gl.deleteBuffer(this.ibo);
        if (this.program) gl.deleteProgram(this.program);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {}
    }
    this.gl = null;
    if (!activeInstances.size) stopTicker();
  }
}

function stopTicker() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function tickLivingPortraits(now) {
  rafId = null;
  if (!activeInstances.size) return;

  const paused = document.hidden || document.body?.classList.contains("tom-text-entry-active");
  const dt = lastFrameTs ? Math.min(0.05, (now - lastFrameTs) / 1000) : 0.016;
  lastFrameTs = now;

  if (!paused) {
    sharedElapsed += dt;
    mouseState.x += (mouseState.tx - mouseState.x) * 0.065;
    mouseState.y += (mouseState.ty - mouseState.y) * 0.065;

    const autoPx = Math.sin(sharedElapsed * 0.62) * 0.68;
    const autoPy = Math.sin(sharedElapsed * 1.24) * 0.22;
    const useMouse = stageMotionConfig.depthMode === "mouse";
    const px = useMouse ? (mouseState.x * 0.72 + autoPx * 0.28) : autoPx;
    const py = useMouse ? (mouseState.y * 0.48 + autoPy * 0.28) : autoPy;

    for (const inst of Array.from(activeInstances)) {
      if (!inst.canvas.isConnected) {
        inst.dispose();
        continue;
      }
      inst.draw(sharedElapsed, px, py);
    }
  }

  if (activeInstances.size) {
    rafId = requestAnimationFrame(tickLivingPortraits);
  }
}

function ensureTicker() {
  if (rafId !== null || !activeInstances.size) return;
  lastFrameTs = performance.now();
  rafId = requestAnimationFrame(tickLivingPortraits);
}

export function setLivingPortraitConfig({ breathingEnabled = true, depthMode = "auto", blinkEnabled = true } = {}) {
  stageMotionConfig = {
    breathingEnabled: !!breathingEnabled,
    depthMode: depthMode === "mouse" || depthMode === "off" ? depthMode : "auto",
    blinkEnabled: !!blinkEnabled
  };
  if (stageMotionConfig.depthMode === "mouse") ensurePointerListener();
}

export function setLivingPortraitLighting(resolved) {
  if (!resolved?.active) {
    lightingState = {
      active: false,
      leftRgb: [0, 0, 0],
      rightRgb: [0, 0, 0],
      intensity: 0,
      siren: false
    };
    return;
  }
  lightingState = {
    active: true,
    leftRgb: hexToRgb01(resolved.leftColor),
    rightRgb: hexToRgb01(resolved.rightColor),
    intensity: resolved.intensity,
    siren: !!resolved.siren
  };
}

export function resizeAllLivingPortraits() {
  for (const inst of activeInstances) inst.resize();
}

export function disposeLivingPortrait(el) {
  if (!el) return;
  const canvases = el instanceof HTMLCanvasElement
    ? [el]
    : (typeof el.querySelectorAll === "function" ? Array.from(el.querySelectorAll("canvas.tom-portrait-gl")) : []);
  for (const canvas of canvases) {
    canvas._tomLivingInstance?.dispose();
    canvas._tomLivingInstance = null;
  }
}

// Create a GPU WebGL living portrait canvas; returns null if unsupported/CORS-blocked so caller falls back to <img>.
export async function createLivingPortraitElement(path, { slot, alt = "", phaseOffset = 0, eyes = null } = {}) {
  if (typeof document === "undefined") return null;
  const analysis = await getPortraitAnalysis(path);
  if (!analysis) return null;

  const canvas = document.createElement("canvas");
  canvas.className = "tom-portrait-media tom-portrait-gl";
  canvas.style.aspectRatio = String(analysis.aspect);
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", alt || "Portrait");
  canvas.draggable = false;

  const inst = new LivingPortraitInstance(canvas, slot, analysis, phaseOffset, eyes);
  if (!inst.ready) return null;

  canvas._tomLivingInstance = inst;
  activeInstances.add(inst);
  if (stageMotionConfig.depthMode === "mouse") ensurePointerListener();
  ensureTicker();
  return canvas;
}
