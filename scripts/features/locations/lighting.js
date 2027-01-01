import { fileToSrc, isVideoPath, disposeVideo } from "../../lib/media.js";

export const LIGHTING_PRESET_IDS = Object.freeze([
  "auto",
  "none",
  "neon",
  "bar",
  "street",
  "crimson",
  "sirens",
  "custom"
]);

export const LIGHTING_PRESETS = Object.freeze({
  none: {
    id: "none",
    leftColor: "#000000",
    rightColor: "#000000",
    siren: false,
    filter: ""
  },
  neon: {
    id: "neon",
    leftColor: "#ff248c",
    rightColor: "#2ae8e0",
    siren: false,
    filter: "contrast(1.05) saturate(1.06) brightness(0.95)"
  },
  bar: {
    id: "bar",
    leftColor: "#ffaa44",
    rightColor: "#8c3a1c",
    siren: false,
    filter: "sepia(0.14) contrast(1.05) saturate(1.06) brightness(0.95)"
  },
  street: {
    id: "street",
    leftColor: "#2c4b82",
    rightColor: "#86bfff",
    siren: false,
    filter: "saturate(0.82) contrast(1.07) brightness(0.90)"
  },
  crimson: {
    id: "crimson",
    leftColor: "#e01a3c",
    rightColor: "#6e1426",
    siren: false,
    filter: "contrast(1.10) saturate(0.96) brightness(0.90)"
  },
  sirens: {
    id: "sirens",
    leftColor: "#ff1c38",
    rightColor: "#2484ff",
    siren: true,
    filter: "contrast(1.08) saturate(0.94) brightness(0.90)"
  },
  custom: {
    id: "custom",
    leftColor: "#ff248c",
    rightColor: "#2ae8e0",
    siren: false,
    filter: "contrast(1.04) brightness(0.95)"
  }
});

const DEFAULT_FALLBACK_COLORS = Object.freeze({
  leftColor: "#d9a86c",
  rightColor: "#6ea4dc",
  suggestedPreset: "custom"
});

const HEX_RE = /^#[0-9a-f]{6}$/i;

export function normalizeHexColor(value, fallback = "#ffffff") {
  const raw = String(value || "").trim();
  if (HEX_RE.test(raw)) return raw.toLowerCase();
  return fallback;
}

export function clampIntensity(value, fallback = 0.72) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, Math.round(num * 100) / 100));
}

export function normalizeLocationLighting(raw) {
  if (!raw || typeof raw !== "object") {
    return {
      preset: "auto",
      leftColor: "",
      rightColor: "",
      intensity: 0.72
    };
  }
  const presetRaw = String(raw.preset || "auto").trim();
  const preset = LIGHTING_PRESET_IDS.includes(presetRaw) ? presetRaw : "auto";
  const leftColor = HEX_RE.test(String(raw.leftColor || "").trim()) ? String(raw.leftColor).trim().toLowerCase() : "";
  const rightColor = HEX_RE.test(String(raw.rightColor || "").trim()) ? String(raw.rightColor).trim().toLowerCase() : "";
  return {
    preset,
    leftColor,
    rightColor,
    intensity: clampIntensity(raw.intensity, 0.72)
  };
}

export function hexToRgb(hex) {
  const clean = normalizeHexColor(hex, "#ffffff").slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ];
}

export function hexToRgb01(hex) {
  const [r, g, b] = hexToRgb(hex);
  return [r / 255, g / 255, b / 255];
}

export function hexToRgba(hex, alpha = 1) {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, Number(alpha) || 0));
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 1e-5) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max > 1e-5 ? d / max : 0;
  return { h, s, v: max };
}

function hsvToRgb(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (h < 60) [rn, gn, bn] = [c, x, 0];
  else if (h < 120) [rn, gn, bn] = [x, c, 0];
  else if (h < 180) [rn, gn, bn] = [0, c, x];
  else if (h < 240) [rn, gn, bn] = [0, x, c];
  else if (h < 300) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];
  return [
    Math.round((rn + m) * 255),
    Math.round((gn + m) * 255),
    Math.round((bn + m) * 255)
  ];
}

function rgbToHex(r, g, b) {
  const clamp = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

// Extract the most photogenic dominant light color from a horizontal region of an RGBA buffer.
function extractZoneLightColor(data, width, height, xStart, xEnd, fallbackHex) {
  const BUCKETS = 12;
  const bucketWeight = new Float32Array(BUCKETS);
  const bucketR = new Float32Array(BUCKETS);
  const bucketG = new Float32Array(BUCKETS);
  const bucketB = new Float32Array(BUCKETS);

  let avgW = 0;
  let avgR = 0;
  let avgG = 0;
  let avgB = 0;

  const yStart = Math.floor(height * 0.06);
  const yEnd = Math.floor(height * 0.84);

  for (let y = yStart; y < yEnd; y++) {
    // Slightly prefer upper/middle rows where lamps, neon signs, sky, and windows sit.
    const yBias = 1.15 - (y / height) * 0.35;
    for (let x = xStart; x < xEnd; x++) {
      const i = (y * width + x) * 4;
      const a = data[i + 3];
      if (a < 128) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const { h, s, v } = rgbToHsv(r, g, b);
      if (v < 0.07) continue;

      const brightW = 0.35 + 0.65 * Math.min(1, v * 1.25);
      const baseW = yBias * brightW;
      avgW += baseW;
      avgR += r * baseW;
      avgG += g * baseW;
      avgB += b * baseW;

      // Prefer vivid light sources (neon, warm lamps, blue moonlight) over flat neutral shadows.
      if (s > 0.14) {
        const satW = baseW * (0.25 + s * s * 3.2) * (v > 0.94 && s < 0.25 ? 0.35 : 1.0);
        const bi = Math.min(BUCKETS - 1, Math.floor((h % 360) / (360 / BUCKETS)));
        bucketWeight[bi] += satW;
        bucketR[bi] += r * satW;
        bucketG[bi] += g * satW;
        bucketB[bi] += b * satW;
      }
    }
  }

  let bestIdx = -1;
  let bestW = 0;
  for (let i = 0; i < BUCKETS; i++) {
    if (bucketWeight[i] > bestW) {
      bestW = bucketWeight[i];
      bestIdx = i;
    }
  }

  let r;
  let g;
  let b;
  if (bestIdx >= 0 && bestW > avgW * 0.08) {
    r = bucketR[bestIdx] / bestW;
    g = bucketG[bestIdx] / bestW;
    b = bucketB[bestIdx] / bestW;
  } else if (avgW > 0) {
    r = avgR / avgW;
    g = avgG / avgW;
    b = avgB / avgW;
  } else {
    return fallbackHex;
  }

  // Lift dark night colors into a clean cinema rim-light range while keeping hue faithful.
  const hsv = rgbToHsv(r, g, b);
  const tunedV = Math.max(0.56, Math.min(0.96, hsv.v * 1.22 + 0.18));
  const tunedS = hsv.s < 0.12
    ? hsv.s * 0.9
    : Math.max(0.32, Math.min(0.88, hsv.s * 1.08));
  const [tr, tg, tb] = hsvToRgb(hsv.h, tunedS, tunedV);
  return rgbToHex(tr, tg, tb);
}

// Classify extracted left/right colors to suggest an optional named mood preset.
export function classifyLightingSuggestion(leftColor, rightColor) {
  const l = rgbToHsv(...hexToRgb(leftColor));
  const r = rgbToHsv(...hexToRgb(rightColor));
  const isPinkPurple = h => h >= 275 || h <= 345 ? (h >= 275 && h <= 345) : false;
  const isCyan = h => h >= 165 && h <= 210;
  const isWarm = h => h >= 16 && h <= 56;
  const isRed = h => h <= 16 || h >= 342;
  const isBlue = h => h >= 200 && h <= 255;

  if ((isPinkPurple(l.h) && isCyan(r.h)) || (isCyan(l.h) && isPinkPurple(r.h))) {
    if (l.s > 0.45 && r.s > 0.45) return "neon";
  }
  if (isRed(l.h) && isRed(r.h) && l.s > 0.45 && r.s > 0.45) return "crimson";
  if (isWarm(l.h) && isWarm(r.h) && (l.s > 0.35 || r.s > 0.35)) return "bar";
  if (isBlue(l.h) && isBlue(r.h) && (l.s > 0.32 || r.s > 0.32)) return "street";
  return "custom";
}

export function extractLightingFromPixelData(data, width, height) {
  const leftColor = extractZoneLightColor(
    data,
    width,
    height,
    0,
    Math.max(1, Math.floor(width * 0.46)),
    DEFAULT_FALLBACK_COLORS.leftColor
  );
  const rightColor = extractZoneLightColor(
    data,
    width,
    height,
    Math.min(width - 1, Math.floor(width * 0.54)),
    width,
    DEFAULT_FALLBACK_COLORS.rightColor
  );
  return {
    leftColor,
    rightColor,
    suggestedPreset: classifyLightingSuggestion(leftColor, rightColor)
  };
}

const extractionCache = new Map();
const MAX_CACHE = 48;

function putCache(key, value) {
  if (extractionCache.size >= MAX_CACHE) {
    const oldest = extractionCache.keys().next().value;
    if (oldest !== undefined) extractionCache.delete(oldest);
  }
  extractionCache.set(key, value);
}

function sampleDrawableToLighting(drawable) {
  const W = 64;
  const H = 36;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { ...DEFAULT_FALLBACK_COLORS };
  ctx.drawImage(drawable, 0, 0, W, H);
  const { data } = ctx.getImageData(0, 0, W, H);
  return extractLightingFromPixelData(data, W, H);
}

export function getCachedAutoLighting(path) {
  const src = fileToSrc(path);
  return src ? (extractionCache.get(src) || null) : null;
}

export async function extractLightingFromMedia(path) {
  const src = fileToSrc(path);
  if (!src) return { ...DEFAULT_FALLBACK_COLORS };
  if (extractionCache.has(src)) return extractionCache.get(src);

  if (typeof document === "undefined") return { ...DEFAULT_FALLBACK_COLORS };

  const result = await new Promise(resolve => {
    let done = false;
    const finish = val => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => finish({ ...DEFAULT_FALLBACK_COLORS }), 6000);

    if (isVideoPath(path)) {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.crossOrigin = "anonymous";
      video.preload = "auto";
      const capture = () => {
        try {
          finish(sampleDrawableToLighting(video));
        } catch {
          finish({ ...DEFAULT_FALLBACK_COLORS });
        } finally {
          disposeVideo(video);
        }
      };
      video.onloadeddata = () => {
        if (video.readyState >= 2) capture();
      };
      video.onerror = () => {
        disposeVideo(video);
        finish({ ...DEFAULT_FALLBACK_COLORS });
      };
      video.src = src;
      return;
    }

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        finish(sampleDrawableToLighting(img));
      } catch {
        finish({ ...DEFAULT_FALLBACK_COLORS });
      }
    };
    img.onerror = () => finish({ ...DEFAULT_FALLBACK_COLORS });
    img.src = src;
  });

  putCache(src, result);
  return result;
}

// Resolve effective runtime lighting state for a location (synchronous; uses cache or saved colors for "auto").
export function resolveLocationLighting(location, { enabled = true } = {}) {
  const off = {
    active: false,
    preset: "none",
    leftColor: "#000000",
    rightColor: "#000000",
    intensity: 0,
    siren: false,
    filter: ""
  };
  if (!enabled || !location) return off;

  const cfg = normalizeLocationLighting(location.lighting);
  if (cfg.preset === "none" || cfg.intensity <= 0.01) return off;

  if (cfg.preset === "auto") {
    const cached = getCachedAutoLighting(location.image);
    const leftColor = cfg.leftColor || cached?.leftColor || "";
    const rightColor = cfg.rightColor || cached?.rightColor || "";
    if (!leftColor || !rightColor) {
      return {
        ...off,
        needsExtract: !!location.image
      };
    }
    return {
      active: true,
      preset: "auto",
      leftColor,
      rightColor,
      intensity: cfg.intensity,
      siren: false,
      filter: LIGHTING_PRESETS.custom.filter
    };
  }

  if (cfg.preset === "custom") {
    return {
      active: true,
      preset: "custom",
      leftColor: cfg.leftColor || LIGHTING_PRESETS.custom.leftColor,
      rightColor: cfg.rightColor || LIGHTING_PRESETS.custom.rightColor,
      intensity: cfg.intensity,
      siren: false,
      filter: LIGHTING_PRESETS.custom.filter
    };
  }

  const presetDef = LIGHTING_PRESETS[cfg.preset];
  if (!presetDef) return off;
  return {
    active: true,
    preset: presetDef.id,
    leftColor: presetDef.leftColor,
    rightColor: presetDef.rightColor,
    intensity: cfg.intensity,
    siren: !!presetDef.siren,
    filter: presetDef.filter
  };
}
