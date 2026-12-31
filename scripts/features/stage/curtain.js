import {
  CURTAIN_BANNER_ID,
  CURTAIN_LAYER_ID,
  EVENTS,
  MODULE_ID
} from "../../core/constants.js";
import { getStageState, updateStageState } from "../../core/stageState.js";
import { getTheatreScene, isTheatreStage } from "../ensureTheatreScene.js";

export function isCurtainClosed(scene = getTheatreScene()) {
  return !!getStageState(scene).curtain;
}

export async function setCurtain(closed) {
  if (!game.user?.isGM) return false;
  if (!isTheatreStage()) {
    ui.notifications.warn(game.i18n.localize("TOM.Curtain.notOnStage"));
    return false;
  }
  return updateStageState(draft => {
    draft.curtain = !!closed;
  });
}

export async function toggleCurtain() {
  return setCurtain(!isCurtainClosed());
}

function ensureCurtainLayer() {
  let layer = document.getElementById(CURTAIN_LAYER_ID);
  if (layer) return layer;
  const host = document.getElementById("interface");
  if (!host) return null;
  layer = document.createElement("div");
  layer.id = CURTAIN_LAYER_ID;
  host.appendChild(layer);
  return layer;
}

function ensureCurtainBanner() {
  if (!game.user?.isGM) return null;
  let banner = document.getElementById(CURTAIN_BANNER_ID);
  if (banner) return banner;
  const host = document.getElementById("interface");
  if (!host) return null;
  banner = document.createElement("button");
  banner.id = CURTAIN_BANNER_ID;
  banner.type = "button";
  banner.title = game.i18n.localize("TOM.Curtain.openHint");
  banner.innerHTML = `<i class="fas fa-eye-slash"></i><span>${game.i18n.localize("TOM.Curtain.banner")}</span>`;
  banner.hidden = true;
  banner.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    setCurtain(false);
  });
  host.appendChild(banner);
  return banner;
}

export function applyCurtain() {
  const layer = ensureCurtainLayer();
  if (!layer) return;
  const closed = isTheatreStage() && isCurtainClosed();
  layer.classList.toggle("is-closed", closed);
  layer.classList.toggle("is-gm", !!game.user?.isGM);

  const banner = ensureCurtainBanner();
  if (banner) banner.hidden = !closed;
}

export function registerCurtainKeybinding() {
  game.keybindings.register(MODULE_ID, "toggle-curtain", {
    name: game.i18n.localize("TOM.Curtain.keybinding"),
    editable: [],
    restricted: true,
    onDown: () => {
      toggleCurtain();
      return true;
    }
  });
}

export function bindCurtainHooks() {
  applyCurtain();
  Hooks.on(EVENTS.STAGE_CHANGED, applyCurtain);
  Hooks.on("canvasReady", applyCurtain);
}
