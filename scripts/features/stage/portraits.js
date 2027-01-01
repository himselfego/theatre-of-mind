import {
  EVENTS,
  PLAYER_DIM_BTN_ID,
  STAGE_LAYER_ID
} from "../../core/constants.js";
import { getSidebarWidth } from "../../core/layout.js";
import { getStageState } from "../../core/stageState.js";
import { getSetting } from "../../settings.js";
import { isTheatreStage } from "../ensureTheatreScene.js";
import {
  getPersona,
  getPersonaLook,
  getPersonaMedia,
  getPersonaPublicName,
  getPersonaScale,
  isPersonaUnknownToPlayers,
  PERSONAS_CHANGED,
  togglePersonaNameRevealed
} from "../personas/store.js";
import {
  hidePersona,
  reorderCast,
  setCastLook,
  setFocusedPersona,
  toggleCastBackstage,
  toggleCastCloseup,
  toggleCastSilhouette,
  toggleFocusedPersona
} from "../personas/stage.js";
import { PersonaEditorApp } from "../personas/editor.js";
import { eyesSignature } from "../personas/blink.js";
import { getLocation } from "../locations/store.js";
import {
  extractLightingFromMedia,
  hexToRgba,
  resolveLocationLighting
} from "../locations/lighting.js";
import {
  createLivingPortraitElement,
  disposeLivingPortrait,
  resizeAllLivingPortraits,
  setLivingPortraitConfig,
  setLivingPortraitLighting
} from "./livingPortrait.js";
import {
  createStageMediaElement,
  disposeVideo,
  fileToSrc,
  isVideoPath,
  preloadMedia
} from "../../lib/media.js";
import { escapeHTML } from "../../lib/sharedUi.js";

const ICONS = {
  focus: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`,
  looks: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 12.5-8.97 4.08a2 2 0 0 1-1.66 0L2 12.5"/><path d="m22 17.5-8.97 4.08a2 2 0 0 1-1.66 0L2 17.5"/></svg>`,
  closeup: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/></svg>`,
  backstage: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>`,
  silhouette: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
  reveal: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  sheet: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M16 13H8M16 17H8"/></svg>`,
  edit: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>`,
  remove: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
  eyeOff: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`
};

const slotsById = new Map();
const mediaTokens = new Map();
const lightingPendingPaths = new Set();
let playerDimmed = false;
let dragSourceId = null;
let dragJustFinished = false;
let openLooksPersonaId = "";
let syncFrame = null;

function prefersReducedMotion() {
  return !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
}

function isTextEntryElement(element) {
  if (!(element instanceof Element)) return false;
  return element.matches(
    "input:not([type='button']):not([type='checkbox']):not([type='radio']):not([type='range']), textarea, [contenteditable]:not([contenteditable='false']), .ProseMirror"
  );
}

function syncTextEntryPause() {
  document.body?.classList.toggle("tom-text-entry-active", isTextEntryElement(document.activeElement));
}

function t(key, data) {
  const path = `TOM.Stage.${key}`;
  return data ? game.i18n.format(path, data) : game.i18n.localize(path);
}

function ensureStageLayer() {
  let layer = document.getElementById(STAGE_LAYER_ID);
  if (layer) return layer;
  const host = document.getElementById("interface");
  if (!host) return null;

  layer = document.createElement("div");
  layer.id = STAGE_LAYER_ID;
  layer.classList.toggle("is-gm", !!game.user?.isGM);
  layer.innerHTML = `
    <div class="tom-stage-backdrop"></div>
    <div class="tom-stage-rail" id="tom-stage-rail"></div>
    <div class="tom-stage-ambient-light"></div>
  `;
  host.appendChild(layer);
  return layer;
}

function ensurePlayerDimButton() {
  let btn = document.getElementById(PLAYER_DIM_BTN_ID);
  if (btn) return btn;
  const host = document.getElementById("interface");
  if (!host) return null;

  btn = document.createElement("button");
  btn.id = PLAYER_DIM_BTN_ID;
  btn.type = "button";
  btn.hidden = true;
  btn.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    playerDimmed = !playerDimmed;
    applyStageClasses();
  });
  host.appendChild(btn);
  return btn;
}

function updatePlayerDimButton(visible) {
  const btn = ensurePlayerDimButton();
  if (!btn) return;
  btn.hidden = !visible;
  if (!visible) return;
  btn.classList.toggle("is-dimmed", playerDimmed);
  btn.setAttribute("aria-pressed", playerDimmed ? "true" : "false");
  const label = playerDimmed ? t("showPortraits") : t("dimPortraits");
  btn.title = label;
  btn.innerHTML = `${playerDimmed ? ICONS.reveal : ICONS.eyeOff}<span>${escapeHTML(label)}</span>`;
}

function applyCameraFocus(focusedId = "") {
  const onStage = isTheatreStage();
  const zoomSetting = !!getSetting("cameraFocusZoom", true);
  const hideAll = !!getSetting("hidePortraits", false);
  const allowZoom = onStage && zoomSetting && !hideAll && !prefersReducedMotion();

  document.body?.classList.toggle("tom-camera-zoom", allowZoom);

  const board = document.getElementById("board");
  const rail = document.getElementById("tom-stage-rail");
  if (!allowZoom || !focusedId || !slotsById.has(focusedId)) {
    if (board) board.style.transform = "";
    if (rail) rail.style.transform = "";
    return;
  }

  const liveSlots = rail ? Array.from(rail.querySelectorAll(".tom-portrait-slot:not(.is-closing)")) : [];
  const idx = liveSlots.findIndex(slot => slot.dataset.personaId === focusedId);
  const count = liveSlots.length;
  const normPos = count > 1 && idx >= 0
    ? ((idx / (count - 1)) * 2 - 1) // -1 (left) .. 0 (center) .. +1 (right)
    : 0;

  const boardScale = 1.045;
  const railScale = 1.015;
  // Subtle lens push on background + gentle parallax shift on rail (never balloons the speaker).
  const maxPanX = Math.min(24, Math.floor(window.innerWidth * 0.015));
  const tx = Math.round(-normPos * maxPanX);
  const tyBoard = Math.min(7, Math.floor(window.innerHeight * 0.007));

  if (board) board.style.transform = `scale(${boardScale}) translate3d(${tx}px, ${tyBoard}px, 0)`;
  if (rail) rail.style.transform = `scale(${railScale}) translate3d(${Math.round(tx * 0.65)}px, 0px, 0)`;
}

function shouldUseLivingGl(hasEyes = false) {
  if (getSetting("performanceMode", false)) return false;
  if (prefersReducedMotion()) return false;
  const breathingOn = !!getSetting("portraitBreathingEnabled", true);
  const depthMode = String(getSetting("portraitDepthMode", "auto") || "auto");
  const blinkOn = !!getSetting("portraitBlinkEnabled", true);
  return breathingOn || depthMode !== "off" || (blinkOn && hasEyes);
}

function applyLocationLighting(layer, state) {
  const lightingEnabled = !!getSetting("locationLightingEnabled", true);
  const activeLocation = state?.locationId ? getLocation(state.locationId) : null;
  const resolved = resolveLocationLighting(activeLocation, { enabled: lightingEnabled });

  if (resolved.needsExtract && activeLocation?.image && !lightingPendingPaths.has(activeLocation.image)) {
    const imgPath = activeLocation.image;
    lightingPendingPaths.add(imgPath);
    extractLightingFromMedia(imgPath)
      .catch(() => {})
      .finally(() => {
        lightingPendingPaths.delete(imgPath);
        scheduleStageSync();
      });
  }

  setLivingPortraitLighting(resolved);

  if (!layer) return;
  const active = !!resolved.active;
  layer.classList.toggle("has-location-light", active);
  layer.classList.toggle("is-siren-light", active && !!resolved.siren);

  const ambientEl = layer.querySelector(".tom-stage-ambient-light");
  if (!active) {
    layer.style.removeProperty("--tom-light-left-rim");
    layer.style.removeProperty("--tom-light-right-rim");
    layer.style.removeProperty("--tom-light-tint");
    layer.style.removeProperty("--tom-light-amt");
    if (ambientEl) {
      ambientEl.innerHTML = "";
      ambientEl.style.background = "";
    }
    return;
  }

  const amt = resolved.intensity;
  layer.style.setProperty("--tom-light-amt", String(amt));
  layer.style.setProperty("--tom-light-left-rim", hexToRgba(resolved.leftColor, Math.min(0.85, 0.72 * amt)));
  layer.style.setProperty("--tom-light-right-rim", hexToRgba(resolved.rightColor, Math.min(0.85, 0.68 * amt)));
  layer.style.setProperty(
    "--tom-light-tint",
    `linear-gradient(96deg, ${hexToRgba(resolved.leftColor, 0.50)} 0%, ${hexToRgba(resolved.leftColor, 0.12)} 28%, transparent 50%, ${hexToRgba(resolved.rightColor, 0.12)} 72%, ${hexToRgba(resolved.rightColor, 0.48)} 100%)`
  );

  if (ambientEl) {
    if (resolved.siren) {
      ambientEl.style.background = "";
      if (!ambientEl.querySelector(".tom-siren-left")) {
        ambientEl.innerHTML = `<div class="tom-siren-left"></div><div class="tom-siren-right"></div>`;
      }
    } else {
      ambientEl.innerHTML = "";
      ambientEl.style.background =
        `radial-gradient(ellipse at 2% 44%, ${hexToRgba(resolved.leftColor, 0.24 * amt)}, transparent 46%), ` +
        `radial-gradient(ellipse at 98% 44%, ${hexToRgba(resolved.rightColor, 0.22 * amt)}, transparent 46%)`;
    }
  }
}

function applyStageClasses() {
  const layer = document.getElementById(STAGE_LAYER_ID);
  const onStage = isTheatreStage();
  const hideAll = !!getSetting("hidePortraits", false);
  const hasPortraits = slotsById.size > 0;
  const state = getStageState();
  const hasFocus = !!state.focusedId && slotsById.has(state.focusedId);
  const namesMode = String(getSetting("portraitNamesMode", "hover") || "hover");
  const nameSize = Math.max(12, Math.min(44, Number(getSetting("portraitNameFontSize", 22)) || 22));
  const breathingOn = !!getSetting("portraitBreathingEnabled", true);
  const depthMode = String(getSetting("portraitDepthMode", "auto") || "auto");
  const blinkOn = !!getSetting("portraitBlinkEnabled", true);
  const focusBlurOn = !!getSetting("portraitFocusBlur", true);
  const backdropDim = Math.max(0, Math.min(0.7, Number(getSetting("stageBackdropDim", 0.25)) || 0));
  const groundingOn = !!getSetting("portraitGrounding", true);
  const showDimBtn = onStage && !hideAll && hasPortraits && !game.user?.isGM && !!getSetting("playerDimButton", true);

  setLivingPortraitConfig({ breathingEnabled: breathingOn, depthMode, blinkEnabled: blinkOn });

  if (layer) {
    layer.hidden = !onStage || hideAll;
    layer.classList.toggle("is-gm", !!game.user?.isGM);
    layer.classList.toggle("has-portraits", hasPortraits);
    layer.classList.toggle("has-focus", hasFocus);
    layer.classList.toggle("use-focus-blur", focusBlurOn);
    layer.classList.toggle("use-grounding", groundingOn);
    layer.classList.toggle("is-breathing", breathingOn);
    layer.classList.toggle("is-player-dimmed", !game.user?.isGM && playerDimmed);
    layer.classList.toggle("names-always", namesMode === "always");
    layer.classList.toggle("names-none", namesMode === "none");
    layer.style.setProperty("--tom-name-size", `${nameSize}px`);
    layer.style.setProperty("--tom-backdrop-dim", String(backdropDim));
    applyLocationLighting(layer, state);
  }

  applyCameraFocus(hasFocus ? state.focusedId : "");
  updatePlayerDimButton(showDimBtn);
}

function computeLayout() {
  const n = slotsById.size;
  const heightFrac = Math.max(0.45, Math.min(0.95, Number(getSetting("portraitHeight", 0.82)) || 0.82));
  const sidebarW = getSidebarWidth();
  const availW = Math.max(300, window.innerWidth - sidebarW - 48);
  const slotH = Math.max(220, Math.round(window.innerHeight * heightFrac));

  // Scale portrait slot width proportionally with height so 4K screens don't bunch up at 520px.
  let slotW = Math.max(180, Math.min(Math.round(slotH * 0.62), Math.round(availW * 0.44)));
  let gap = 0;
  let overlap = 0;

  if (n > 1) {
    const idealGap = Math.floor((availW - n * slotW) / (n - 1));
    const maxOverlap = Math.floor(slotW * 0.52);
    if (idealGap >= 16) {
      gap = Math.min(idealGap, 32);
    } else if (idealGap >= -maxOverlap) {
      overlap = idealGap;
    } else {
      slotW = Math.max(120, Math.floor(availW / (1 + (n - 1) * 0.48)));
      overlap = -Math.floor(slotW * 0.52);
    }
  }

  return { slotW, slotH, gap, overlap };
}

function applyLayout() {
  const rail = document.getElementById("tom-stage-rail");
  if (!rail) return;
  const { slotW, slotH, gap, overlap } = computeLayout();
  rail.style.gap = `${gap}px`;

  const liveSlots = Array.from(rail.querySelectorAll(".tom-portrait-slot:not(.is-closing)"));
  liveSlots.forEach((slot, index) => {
    slot.style.width = `${slotW}px`;
    slot.style.height = `${slotH}px`;
    slot.style.marginLeft = index === 0 ? "0px" : `${overlap}px`;
    slot.style.setProperty("--tom-breath-delay", `-${(index * 1.45).toFixed(2)}s`);
  });

  const state = getStageState();
  applyCameraFocus(state.focusedId && slotsById.has(state.focusedId) ? state.focusedId : "");
  resizeAllLivingPortraits();
}

function captureRects(rail) {
  const rects = new Map();
  if (!rail) return rects;
  for (const slot of rail.querySelectorAll(".tom-portrait-slot:not(.is-closing)")) {
    rects.set(slot, slot.getBoundingClientRect());
  }
  return rects;
}

function animateFlip(rail, firstRects) {
  if (!rail || !firstRects?.size || prefersReducedMotion()) return;
  for (const slot of rail.querySelectorAll(".tom-portrait-slot:not(.is-closing)")) {
    const first = firstRects.get(slot);
    if (!first) continue;
    const last = slot.getBoundingClientRect();
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    try {
      slot.animate(
        [
          { translate: `${dx}px ${dy}px` },
          { translate: "0 0" }
        ],
        {
          duration: 360,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)"
        }
      );
    } catch {}
  }
}

async function mountOrCrossfadeMedia(slot, persona, lookId, slotIndex = 0) {
  const figure = slot.querySelector(".tom-portrait-figure");
  if (!figure) return;

  const activeLook = getPersonaLook(persona, lookId);
  const nextMedia = activeLook?.media || "";
  if (!nextMedia) return;
  const lookEyes = activeLook?.eyes || null;
  const eyesSig = eyesSignature(lookEyes);
  const wantGl = !isVideoPath(nextMedia) && shouldUseLivingGl(!!lookEyes);
  const desiredMode = wantGl ? "gl" : "std";
  if (
    slot.dataset.media === nextMedia &&
    slot.dataset.renderMode === desiredMode &&
    slot.dataset.eyesSig === eyesSig
  ) return;

  const personaId = persona.id;
  const token = (mediaTokens.get(personaId) || 0) + 1;
  mediaTokens.set(personaId, token);

  let ok = true;
  try {
    await preloadMedia(nextMedia);
  } catch {
    ok = false;
  }
  if (mediaTokens.get(personaId) !== token || !slot.isConnected) return;

  const isVideo = ok && isVideoPath(nextMedia);
  const actualMedia = ok ? nextMedia : "icons/svg/mystery-man.svg";

  let el = null;
  let usingGl = false;
  if (ok && !isVideo && wantGl) {
    el = await createLivingPortraitElement(actualMedia, {
      slot,
      alt: persona.name,
      phaseOffset: slotIndex * 1.45,
      eyes: lookEyes
    });
    if (mediaTokens.get(personaId) !== token || !slot.isConnected) {
      if (el) disposeLivingPortrait(el);
      return;
    }
    usingGl = !!el;
  }

  if (!el) {
    el = createStageMediaElement(actualMedia, {
      alt: persona.name,
      paused: false
    });
  }

  slot.dataset.media = nextMedia;
  slot.dataset.renderMode = desiredMode;
  slot.dataset.eyesSig = eyesSig;
  slot.classList.toggle("is-video", isVideo);
  slot.classList.toggle("is-living-gl", usingGl);

  // For fallback static <img> (non-GL, non-video), keep a lightweight CSS silhouette-masked tint overlay.
  let maskEl = figure.querySelector(".tom-portrait-light-mask");
  if (!usingGl && !isVideo) {
    if (!maskEl) {
      maskEl = document.createElement("div");
      maskEl.className = "tom-portrait-light-mask";
      figure.appendChild(maskEl);
    }
    const maskUrl = `url("${fileToSrc(actualMedia).replace(/"/g, '\\"')}")`;
    maskEl.style.maskImage = maskUrl;
    maskEl.style.webkitMaskImage = maskUrl;
  } else if (maskEl) {
    maskEl.remove();
  }

  const previous = Array.from(figure.querySelectorAll(".tom-portrait-media"));
  if (!previous.length) {
    figure.prepend(el);
    return;
  }

  // Smooth crossfade on look / image change without layout jump.
  el.classList.add("is-fading-in");
  figure.prepend(el);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      el.classList.remove("is-fading-in");
    });
  });

  setTimeout(() => {
    if (mediaTokens.get(personaId) !== token) {
      disposeVideo(el);
      disposeLivingPortrait(el);
      el.remove();
      return;
    }
    for (const old of previous) {
      disposeVideo(old);
      disposeLivingPortrait(old);
      old.remove();
    }
  }, 280);
}

function updateSlotVisuals(slot, persona, entry, focusedId) {
  const isBackstage = !!entry.backstage;
  const isFocused = !isBackstage && !!focusedId && focusedId === persona.id;
  const isDimmed = !isBackstage && !!focusedId && focusedId !== persona.id;
  const scale = getPersonaScale(persona, entry.lookId);
  const isGM = !!game.user?.isGM;

  slot.classList.toggle("is-focused", isFocused);
  slot.classList.toggle("is-dimmed", isDimmed);
  slot.classList.toggle("is-backstage", isBackstage);
  slot.classList.toggle("is-closeup", !isBackstage && !!entry.closeup);
  slot.classList.toggle("is-silhouette", !!entry.silhouette);
  slot.classList.toggle("no-breath", persona.breathing === false);
  slot.style.setProperty("--tom-scale", String(scale));

  // Name plate (top of portrait, centered cleanly)
  const nameEl = slot.querySelector(".tom-portrait-name");
  if (nameEl) {
    const publicName = getPersonaPublicName(persona, { silhouette: entry.silhouette });
    const isMystery = publicName === "???";
    const showGmHint = isGM && (entry.silhouette || isPersonaUnknownToPlayers(persona));
    nameEl.classList.toggle("is-mystery", isMystery);
    nameEl.classList.toggle("has-gm-hint", showGmHint);
    nameEl.innerHTML = showGmHint
      ? `<span class="tom-portrait-name-main">${escapeHTML(publicName)}</span><span class="tom-portrait-name-gm">${escapeHTML(persona.name)}</span>`
      : `<span class="tom-portrait-name-main">${escapeHTML(publicName)}</span>`;
  }

  // GM Hover Toolbar (stacked neatly right under the top name plate)
  if (isGM) {
    renderSlotToolbar(slot, persona, entry, isFocused);
  }
}

function renderSlotToolbar(slot, persona, entry, isFocused) {
  const topWrap = slot.querySelector(".tom-portrait-top") || slot;
  let bar = topWrap.querySelector(".tom-portrait-toolbar");
  if (!bar) {
    bar = document.createElement("div");
    bar.className = "tom-portrait-toolbar";
    bar.addEventListener("click", handleToolbarClick);
    topWrap.appendChild(bar);
  }

  const looks = persona.looks || [];
  const activeLook = getPersonaLook(persona, entry.lookId);
  const hasMultipleLooks = looks.length > 1;
  const looksOpen = hasMultipleLooks && openLooksPersonaId === persona.id;
  const isNpc = persona.role !== "player";

  const looksRowHTML = looksOpen
    ? `<div class="tom-looks-popover">
        ${looks.map((look, idx) => {
          const isCurrent = activeLook?.id === look.id;
          const label = look.label || t("lookNumber", { index: idx + 1 });
          return `<button type="button" class="tom-look-pill ${isCurrent ? "is-active" : ""}" data-act="set-look" data-look-id="${escapeHTML(look.id)}">${escapeHTML(label)}</button>`;
        }).join("")}
      </div>`
    : "";

  bar.innerHTML = `
    <div class="tom-toolbar-row">
      <button type="button" class="tom-tb-btn ${isFocused ? "is-active" : ""}" data-act="focus" title="${escapeHTML(t("focus"))}">${ICONS.focus}</button>
      ${hasMultipleLooks ? `<button type="button" class="tom-tb-btn ${looksOpen ? "is-active" : ""}" data-act="toggle-looks" title="${escapeHTML(t("looks"))}">${ICONS.looks}</button>` : ""}
      <button type="button" class="tom-tb-btn ${entry.closeup ? "is-active" : ""}" data-act="closeup" title="${escapeHTML(t("closeup"))}">${ICONS.closeup}</button>
      <button type="button" class="tom-tb-btn ${entry.backstage ? "is-active" : ""}" data-act="backstage" title="${escapeHTML(t("backstage"))}">${ICONS.backstage}</button>
      <button type="button" class="tom-tb-btn ${entry.silhouette ? "is-active" : ""}" data-act="silhouette" title="${escapeHTML(t("silhouette"))}">${ICONS.silhouette}</button>
      ${isNpc ? `<button type="button" class="tom-tb-btn ${persona.nameRevealed ? "is-active" : ""}" data-act="reveal" title="${escapeHTML(persona.nameRevealed ? t("hideName") : t("revealName"))}">${persona.nameRevealed ? ICONS.reveal : ICONS.eyeOff}</button>` : ""}
      ${persona.actorUuid ? `<button type="button" class="tom-tb-btn" data-act="sheet" title="${escapeHTML(t("openSheet"))}">${ICONS.sheet}</button>` : ""}
      <button type="button" class="tom-tb-btn" data-act="edit" title="${escapeHTML(t("editPersona"))}">${ICONS.edit}</button>
      <button type="button" class="tom-tb-btn is-danger" data-act="remove" title="${escapeHTML(t("remove"))}">${ICONS.remove}</button>
    </div>
    ${looksRowHTML}
  `;
}

async function handleToolbarClick(event) {
  const btn = event.target.closest("[data-act]");
  if (!btn) return;
  event.preventDefault();
  event.stopPropagation();

  const slot = btn.closest(".tom-portrait-slot");
  const personaId = slot?.dataset.personaId;
  if (!personaId) return;
  const act = btn.dataset.act;

  if (act === "focus") {
    await toggleFocusedPersona(personaId);
  } else if (act === "toggle-looks") {
    openLooksPersonaId = openLooksPersonaId === personaId ? "" : personaId;
    scheduleStageSync();
  } else if (act === "set-look") {
    const lookId = btn.dataset.lookId || "";
    openLooksPersonaId = "";
    await setCastLook(personaId, lookId);
  } else if (act === "closeup") {
    await toggleCastCloseup(personaId);
  } else if (act === "backstage") {
    await toggleCastBackstage(personaId);
  } else if (act === "silhouette") {
    await toggleCastSilhouette(personaId);
  } else if (act === "reveal") {
    await togglePersonaNameRevealed(personaId);
  } else if (act === "sheet") {
    const persona = getPersona(personaId);
    if (!persona?.actorUuid) return;
    const actor = await fromUuid(persona.actorUuid);
    actor?.sheet?.render(true);
  } else if (act === "edit") {
    new PersonaEditorApp({ personaId }).render({ force: true });
  } else if (act === "remove") {
    if (openLooksPersonaId === personaId) openLooksPersonaId = "";
    await hidePersona(personaId);
  }
}

function createSlotElement(persona) {
  const slot = document.createElement("div");
  slot.className = "tom-portrait-slot is-entering";
  slot.dataset.personaId = persona.id;
  slot.innerHTML = `
    <div class="tom-portrait-halo"></div>
    <div class="tom-portrait-figure"></div>
    <div class="tom-portrait-top">
      <div class="tom-portrait-name"></div>
    </div>
  `;

  if (game.user?.isGM) {
    slot.draggable = true;

    slot.addEventListener("mousedown", event => {
      slot.draggable = event.button === 0 && !event.target.closest(".tom-portrait-toolbar");
    });

    // Left-click focuses speaker cleanly without fighting drag-to-swap.
    slot.addEventListener("click", event => {
      if (event.button !== 0 || event.target.closest(".tom-portrait-toolbar")) return;
      if (dragJustFinished) {
        dragJustFinished = false;
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      toggleFocusedPersona(persona.id);
    });

    slot.addEventListener("auxclick", event => {
      if (event.button !== 1) return;
      event.preventDefault();
      event.stopPropagation();
      toggleFocusedPersona(persona.id);
    });

    slot.addEventListener("mouseleave", () => {
      if (openLooksPersonaId === persona.id) {
        openLooksPersonaId = "";
        scheduleStageSync();
      }
    });

    slot.addEventListener("dragstart", event => {
      if (event.target.closest?.(".tom-portrait-toolbar")) {
        event.preventDefault();
        return;
      }
      dragSourceId = persona.id;
      dragJustFinished = true;
      slot.classList.add("is-dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", persona.id);
    });

    slot.addEventListener("dragend", () => {
      dragSourceId = null;
      setTimeout(() => { dragJustFinished = false; }, 60);
      const rail = document.getElementById("tom-stage-rail");
      rail?.querySelectorAll(".tom-portrait-slot").forEach(el => {
        el.classList.remove("is-dragging", "is-drag-over");
      });
    });

    slot.addEventListener("dragover", event => {
      if (!dragSourceId || dragSourceId === persona.id) return;
      event.preventDefault();
      slot.classList.add("is-drag-over");
    });

    slot.addEventListener("dragleave", () => {
      slot.classList.remove("is-drag-over");
    });

    slot.addEventListener("drop", async event => {
      event.preventDefault();
      slot.classList.remove("is-drag-over");
      const fromId = dragSourceId || event.dataTransfer.getData("text/plain");
      if (!fromId || fromId === persona.id) return;
      const order = getStageState().cast.map(item => item.personaId);
      const i = order.indexOf(fromId);
      const j = order.indexOf(persona.id);
      if (i === -1 || j === -1) return;
      [order[i], order[j]] = [order[j], order[i]];
      await reorderCast(order);
    });
  }

  requestAnimationFrame(() => {
    slot.classList.remove("is-entering");
  });

  return slot;
}

function fadeOutAndRemoveSlot(slot, layer) {
  const rect = slot.getBoundingClientRect();
  slot.classList.add("is-closing");
  slot.draggable = false;
  slot.style.position = "fixed";
  slot.style.left = `${rect.left}px`;
  slot.style.top = `${rect.top}px`;
  slot.style.width = `${rect.width}px`;
  slot.style.height = `${rect.height}px`;
  slot.style.margin = "0";
  slot.style.pointerEvents = "none";
  layer.appendChild(slot);

  requestAnimationFrame(() => {
    slot.classList.add("is-fading-out");
  });

  setTimeout(() => {
    disposeVideo(slot);
    disposeLivingPortrait(slot);
    slot.remove();
  }, 280);
}

function clearStageDOM() {
  const layer = document.getElementById(STAGE_LAYER_ID);
  for (const slot of slotsById.values()) {
    disposeVideo(slot);
    disposeLivingPortrait(slot);
    slot.remove();
  }
  slotsById.clear();
  mediaTokens.clear();
  openLooksPersonaId = "";
  if (layer) {
    layer.querySelectorAll(".tom-portrait-slot.is-closing").forEach(el => {
      disposeVideo(el);
      disposeLivingPortrait(el);
      el.remove();
    });
  }
  applyStageClasses();
}

export function syncPortraitStage() {
  syncFrame = null;
  if (!isTheatreStage() || getSetting("hidePortraits", false)) {
    clearStageDOM();
    return;
  }

  const layer = ensureStageLayer();
  if (!layer) return;
  const rail = layer.querySelector("#tom-stage-rail");
  if (!rail) return;

  const state = getStageState();
  const desiredEntries = state.cast
    .map(entry => ({ entry, persona: getPersona(entry.personaId) }))
    .filter(item => !!item.persona && !!getPersonaMedia(item.persona, item.entry.lookId));
  const desiredIds = new Set(desiredEntries.map(item => item.persona.id));

  const firstRects = captureRects(rail);

  // Remove departing portraits gracefully while immediately freeing their rail space for FLIP.
  for (const [id, slot] of Array.from(slotsById.entries())) {
    if (desiredIds.has(id)) continue;
    slotsById.delete(id);
    mediaTokens.delete(id);
    if (openLooksPersonaId === id) openLooksPersonaId = "";
    fadeOutAndRemoveSlot(slot, layer);
  }

  // Create or update active portraits in exact cast order.
  desiredEntries.forEach(({ entry, persona }, slotIndex) => {
    let slot = slotsById.get(persona.id);
    if (!slot) {
      slot = createSlotElement(persona);
      slotsById.set(persona.id, slot);
    }
    rail.appendChild(slot);
    updateSlotVisuals(slot, persona, entry, state.focusedId);
    mountOrCrossfadeMedia(slot, persona, entry.lookId, slotIndex);
  });

  applyStageClasses();
  applyLayout();
  animateFlip(rail, firstRects);
}

export function scheduleStageSync() {
  if (syncFrame !== null) return;
  syncFrame = requestAnimationFrame(syncPortraitStage);
}

export function bindPortraitStageHooks() {
  document.addEventListener("focusin", syncTextEntryPause, { passive: true });
  document.addEventListener("focusout", syncTextEntryPause, { passive: true });
  syncTextEntryPause();

  // Clicking empty background on the theatre stage clears focus cleanly for GM.
  if (game.user?.isGM) {
    document.addEventListener("click", event => {
      if (event.button !== 0 || event.target?.id !== "board") return;
      if (!isTheatreStage()) return;
      if (!getStageState().focusedId) return;
      setFocusedPersona("");
    });
  }

  scheduleStageSync();

  Hooks.on(EVENTS.STAGE_CHANGED, scheduleStageSync);
  Hooks.on(PERSONAS_CHANGED, scheduleStageSync);
  Hooks.on(EVENTS.LOCATIONS_CHANGED, scheduleStageSync);
  Hooks.on(EVENTS.SETTINGS_CHANGED, scheduleStageSync);
  Hooks.on("theatre-of-mind.layoutChanged", applyLayout);
  Hooks.on("canvasReady", scheduleStageSync);
}
