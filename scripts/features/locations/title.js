import { EVENTS, TITLE_ID } from "../../core/constants.js";
import { getStageState } from "../../core/stageState.js";
import { getSetting } from "../../settings.js";
import { isTheatreStage } from "../ensureTheatreScene.js";
import { getLocation, LOCATIONS_CHANGED } from "./store.js";

const TOP_OFFSET_DEFAULT = 32;
const AUTO_HIDE_MS = 6000;

let suppressed = false;
let autoHideTimer = null;
let lastLocationKey = "";

function titleTopOffsetPx() {
  const value = Number(getSetting("locationTitleTopOffset", TOP_OFFSET_DEFAULT));
  return Number.isFinite(value) ? Math.max(0, Math.min(400, value)) : TOP_OFFSET_DEFAULT;
}

function titleMode() {
  const raw = String(getSetting("locationTitleMode", "always") || "always");
  return raw === "autoHide" || raw === "hidden" ? raw : "always";
}

function applyTitleTopOffset(el = document.getElementById(TITLE_ID)) {
  const px = `${titleTopOffsetPx()}px`;
  document.documentElement.style.setProperty("--tom-location-title-top", px);
  if (el) el.style.top = px;
}

function titleHost() {
  return document.getElementById("interface") || document.body;
}

function ensureTitleEl() {
  const host = titleHost();
  let el = document.getElementById(TITLE_ID);
  if (el && el.parentElement !== host) {
    host.appendChild(el);
    return el;
  }
  if (el) return el;

  el = document.createElement("div");
  el.id = TITLE_ID;
  el.hidden = true;
  el.setAttribute("aria-live", "polite");
  host.appendChild(el);
  return el;
}

function activeLocation() {
  if (!isTheatreStage(canvas?.scene)) return null;
  const locationId = getStageState().locationId;
  return locationId ? getLocation(locationId) : null;
}

function cancelAutoHide() {
  clearTimeout(autoHideTimer);
  autoHideTimer = null;
}

function scheduleAutoHide(el) {
  cancelAutoHide();
  el.classList.remove("is-auto-hidden");
  autoHideTimer = setTimeout(() => {
    autoHideTimer = null;
    if (titleMode() === "autoHide") el.classList.add("is-auto-hidden");
  }, AUTO_HIDE_MS);
}

function updateTitleContent(el, { forceRestartAutoHide = false } = {}) {
  const mode = titleMode();
  const loc = activeLocation();
  const name = String(loc?.name || "").trim();
  const subtitle = String(loc?.subtitle || "").trim();
  const allowed = mode !== "hidden" && !!loc && loc.showTitle !== false && !!name;

  el.innerHTML = "";
  if (!allowed) {
    cancelAutoHide();
    lastLocationKey = "";
    el.hidden = true;
    el.classList.add("is-hidden");
    el.classList.remove("is-auto-hidden");
    return;
  }

  const main = document.createElement("div");
  main.className = "tom-location-title-main";
  main.textContent = name;
  el.appendChild(main);

  if (subtitle) {
    const sub = document.createElement("div");
    sub.className = "tom-location-title-sub";
    sub.textContent = subtitle;
    el.appendChild(sub);
  }

  el.hidden = false;
  el.classList.remove("is-hidden");

  const key = `${loc.id}:${name}:${subtitle}`;
  if (mode === "autoHide") {
    if (forceRestartAutoHide || key !== lastLocationKey) {
      lastLocationKey = key;
      scheduleAutoHide(el);
    }
  } else {
    cancelAutoHide();
    lastLocationKey = key;
    el.classList.remove("is-auto-hidden");
  }
}

export function suppressLocationTitle() {
  suppressed = true;
  cancelAutoHide();
  const el = ensureTitleEl();
  applyTitleTopOffset(el);
  el.classList.add("is-suppressed");
}

export function revealLocationTitle() {
  const wasSuppressed = suppressed;
  suppressed = false;
  const el = ensureTitleEl();
  applyTitleTopOffset(el);
  updateTitleContent(el, { forceRestartAutoHide: true });
  if (!wasSuppressed) {
    el.classList.remove("is-suppressed");
    return;
  }
  el.classList.add("is-suppressed");
  requestAnimationFrame(() => {
    if (!suppressed) el.classList.remove("is-suppressed");
  });
}

export function refreshLocationTitle({ forceRestartAutoHide = false } = {}) {
  const el = ensureTitleEl();
  applyTitleTopOffset(el);
  if (suppressed) {
    el.classList.add("is-suppressed");
    return;
  }
  updateTitleContent(el, { forceRestartAutoHide });
  el.classList.remove("is-suppressed");
}

export function bindLocationTitleHooks() {
  refreshLocationTitle({ forceRestartAutoHide: true });
  Hooks.on(LOCATIONS_CHANGED, () => refreshLocationTitle());
  Hooks.on(EVENTS.STAGE_CHANGED, () => refreshLocationTitle());
  Hooks.on(EVENTS.SETTINGS_CHANGED, key => {
    if (key === "locationTitleTopOffset") refreshLocationTitle();
    if (key === "locationTitleMode") refreshLocationTitle({ forceRestartAutoHide: true });
  });
  Hooks.on("canvasReady", () => refreshLocationTitle({ forceRestartAutoHide: true }));
}
