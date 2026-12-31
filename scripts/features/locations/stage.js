import { EVENTS, LOCATION_TRANSITIONS, MODULE_ID, SOCKET_NAME } from "../../core/constants.js";
import {
  clearUndoSnapshot,
  getStageState,
  getUndoSnapshot,
  saveUndoSnapshot,
  updateStageState
} from "../../core/stageState.js";
import { getSetting } from "../../settings.js";
import { readMediaSize } from "../../lib/media.js";
import { t } from "./shared.js";
import { getLocation } from "./store.js";
import { hideAllPersonas } from "../personas/stage.js";
import { revealLocationTitle, suppressLocationTitle } from "./title.js";
import {
  ensureTheatreSceneDocument,
  getTheatreScene,
  isTheatreStage,
  openTheatreScene,
  SCENE_HEIGHT,
  SCENE_NAME,
  SCENE_WIDTH
} from "../ensureTheatreScene.js";

const LOCATION_TRANSITION_SOCKET = "locationTransition";
const CAPTURE_WAIT_MS = 220;
const BACKGROUND_WAIT_MS = 8000;

let locationChangeQueue = Promise.resolve();
let remoteTransitionQueue = Promise.resolve();

function resolveTransitionType(override = "") {
  if (override && LOCATION_TRANSITIONS.includes(override)) return override;
  const globalType = String(getSetting("locationTransition", "wind") || "wind");
  return LOCATION_TRANSITIONS.includes(globalType) ? globalType : "wind";
}

async function resolveTheatreScene() {
  if (game.user?.isGM) {
    try {
      const scene = await ensureTheatreSceneDocument();
      if (scene) return scene;
    } catch (error) {
      console.error(`[${MODULE_ID}] ensure theatre scene failed`, error);
    }
  }
  if (isTheatreStage(canvas?.scene)) return canvas.scene;
  return getTheatreScene();
}

function isLevelDocument(level) {
  return !!(level && typeof level.update === "function");
}

function theatreLevel(scene) {
  if (!scene) return null;
  const viewed = canvas?.level;
  if (isLevelDocument(viewed) && viewed.parent?.id === scene.id) return viewed;
  const fromGetter = [scene.initialLevel, scene.firstLevel].find(isLevelDocument);
  if (fromGetter) return fromGetter;
  const levels = scene.levels;
  if (!levels) return null;
  const initialId = typeof scene.initialLevel === "string" ? scene.initialLevel : "";
  if (initialId && typeof levels.get === "function") {
    const byId = levels.get(initialId);
    if (byId) return byId;
  }
  if (Array.isArray(levels.contents) && levels.contents.length) return levels.contents[0];
  if (typeof levels[Symbol.iterator] === "function") {
    const first = levels[Symbol.iterator]().next().value;
    if (first) return first;
  }
  return null;
}

function normalizeSrc(src) {
  return String(src || "").trim();
}

function backgroundSrcOf(scene) {
  const level = theatreLevel(scene);
  if (level) return normalizeSrc(level.background?.src);
  return normalizeSrc(scene?.background?.src ?? scene?.img);
}

function srcMatches(scene, src) {
  return backgroundSrcOf(scene) === normalizeSrc(src);
}

async function setLevelBackgroundSrc(level, path) {
  try {
    await level.update({ "background.src": path });
  } catch {
    await level.update({ background: { src: path } });
  }
}

async function writeLevelBackground(scene, src) {
  const path = src || null;
  const level = theatreLevel(scene);
  if (level) {
    await setLevelBackgroundSrc(level, path);
    return;
  }
  await scene.createEmbeddedDocuments("Level", [{
    name: SCENE_NAME,
    background: { src: path }
  }]);
}

async function writeSceneSize(scene, width, height) {
  const patch = {};
  if (scene.width !== width) patch.width = width;
  if (scene.height !== height) patch.height = height;
  if (Object.keys(patch).length) await scene.update(patch);
}

async function writeSceneBackground(src, width, height) {
  const scene = await resolveTheatreScene();
  if (!scene) {
    ui.notifications.error(t("noTheatreScene"));
    return false;
  }
  try {
    await writeLevelBackground(scene, src);
  } catch (error) {
    console.error(`[${MODULE_ID}] scene background update failed`, error);
    ui.notifications.error(t("applyFailed"));
    return false;
  }
  try {
    await writeSceneSize(scene, width, height);
  } catch (error) {
    console.error(`[${MODULE_ID}] scene size update failed`, error);
  }
  return true;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function otherUsersActive() {
  return (game.users?.contents ?? []).some(user => user.active && user.id !== game.user?.id);
}

function onTheatreStage() {
  return !!(canvas?.ready && isTheatreStage(canvas.scene));
}

function transitionDuration(type) {
  const fromType = Number(CONFIG.Canvas?.sceneTransitions?.[type]?.defaultDuration);
  if (Number.isFinite(fromType) && fromType > 0) return fromType;
  const fromContainer = Number(canvas?.transition?.defaultDuration);
  if (Number.isFinite(fromContainer) && fromContainer > 0) return fromContainer;
  return type === "fade" ? 900 : 1400;
}

function setViewTransition(type) {
  if (!canvas) return;
  if (type === "cut") {
    clearViewTransition();
    return;
  }
  const actualType = CONFIG.Canvas?.sceneTransitions?.[type] ? type : "fade";
  canvas._viewOptions = {
    ...(canvas._viewOptions ?? {}),
    transition: { type: actualType, duration: transitionDuration(actualType) }
  };
}

function clearViewTransition() {
  const options = canvas?._viewOptions;
  if (!options?.transition) return;
  const next = { ...options };
  delete next.transition;
  canvas._viewOptions = next;
}

function beginCanvasDrawCoalesce({ quietMs = 0 } = {}) {
  if (canvas?._tomCoalesce) return canvas._tomCoalesce;
  const origDraw = canvas?.draw;
  let latestScene;
  let sawDraw = false;
  let lastCall = 0;
  let restored = false;
  if (typeof origDraw === "function") {
    canvas.draw = async function coalescedDraw(scene) {
      if (scene && !isTheatreStage(scene)) {
        // Never delay switching to a non-theatre scene (e.g., battlemap).
        return origDraw.call(canvas, scene);
      }
      sawDraw = true;
      lastCall = Date.now();
      latestScene = scene;
      return canvas;
    };
  }
  const handle = {
    async flush({ expectDraw = true } = {}) {
      if (restored) return;
      if (quietMs && expectDraw) {
        const waitForDrawUntil = Date.now() + 1800;
        while (!sawDraw && Date.now() < waitForDrawUntil) await sleep(16);
        while (sawDraw && Date.now() - lastCall < quietMs) await sleep(16);
      }
      restored = true;
      delete canvas._tomCoalesce;
      if (typeof origDraw === "function") canvas.draw = origDraw;
      if (!sawDraw || typeof origDraw !== "function") return;
      await origDraw.call(canvas, latestScene);
      await awaitTransitionPlay();
    }
  };
  canvas._tomCoalesce = handle;
  return handle;
}

async function awaitTransitionPlay() {
  for (let i = 0; i < 45; i++) {
    const playing = canvas.transition?.promise;
    if (playing) {
      await playing;
      return;
    }
    await sleep(16);
  }
}

function waitForPaint() {
  return new Promise(resolve => {
    const renderer = canvas?.app?.renderer;
    if (!renderer?.once) {
      requestAnimationFrame(() => resolve());
      return;
    }
    const timer = setTimeout(resolve, 300);
    renderer.once("postrender", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function waitForBackgroundSrc(src, timeoutMs = BACKGROUND_WAIT_MS) {
  const matches = () => srcMatches(canvas?.scene, src);
  if (matches()) {
    await waitForPaint();
    return;
  }
  await new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      Hooks.off("updateLevel", onUpdate);
      Hooks.off("updateScene", onUpdate);
      clearTimeout(timer);
      resolve();
    };
    const onUpdate = () => {
      if (matches()) finish();
    };
    Hooks.on("updateLevel", onUpdate);
    Hooks.on("updateScene", onUpdate);
    const timer = setTimeout(finish, timeoutMs);
  });
  await waitForPaint();
}

async function waitForStageLocationId(locationId, timeoutMs = 2000) {
  const wanted = String(locationId || "");
  if (getStageState().locationId === wanted) return;
  await new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      Hooks.off(EVENTS.STAGE_CHANGED, onChange);
      clearTimeout(timer);
      resolve();
    };
    const onChange = state => {
      if ((state?.locationId || "") === wanted) finish();
    };
    Hooks.on(EVENTS.STAGE_CHANGED, onChange);
    const timer = setTimeout(finish, timeoutMs);
  });
}

async function preloadBackground(path) {
  if (!path) return;
  try {
    if (typeof foundry?.canvas?.loadTexture === "function") {
      await foundry.canvas.loadTexture(path);
      return;
    }
  } catch {}
  try {
    const loader = foundry?.canvas?.TextureLoader?.loader;
    if (typeof loader?.loadTexture === "function") {
      await loader.loadTexture(path);
      return;
    }
  } catch {}
  await readMediaSize(path);
}

function emitLocationTransition(src, activeId, transition) {
  try {
    game.socket?.emit(SOCKET_NAME, {
      type: LOCATION_TRANSITION_SOCKET,
      userId: game.user?.id,
      src: src || "",
      activeId: activeId || "",
      transition
    });
  } catch (error) {
    console.error(`[${MODULE_ID}] location transition socket failed`, error);
  }
}

async function commitActiveLocationId(activeId) {
  await updateStageState(draft => {
    draft.locationId = activeId || "";
  });
}

async function changeLocationBackground({ src, width, height, activeId, keepCast = false, transition = "wind" }) {
  suppressLocationTitle();
  try {
    const current = getStageState();
    if (!keepCast && current.cast.length) {
      saveUndoSnapshot(current);
      await Promise.all([hideAllPersonas({ recordUndo: false }), sleep(200)]);
    }

    if (src) await preloadBackground(src);
    if (onTheatreStage()) setViewTransition(transition);
    emitLocationTransition(src, activeId, transition);
    if (onTheatreStage() && otherUsersActive() && transition !== "cut") {
      await sleep(CAPTURE_WAIT_MS);
    }

    const coalesce = onTheatreStage() ? beginCanvasDrawCoalesce() : null;
    try {
      const ok = await writeSceneBackground(src, width, height);
      if (ok) await commitActiveLocationId(activeId);
      if (!ok) return;
    } finally {
      try {
        await coalesce?.flush();
      } catch (error) {
        console.error(`[${MODULE_ID}] location transition draw failed`, error);
      }
    }
  } finally {
    clearViewTransition();
    revealLocationTitle();
  }
  await openTheatreScene();
}

function enqueueLocationChange(task) {
  const next = locationChangeQueue.then(task, () => task());
  locationChangeQueue = next.catch(error => {
    console.error(`[${MODULE_ID}] location change failed`, error);
  });
  return next;
}

export function bindRemoteLocationTransition() {
  if (!game.socket) return;
  game.socket.on(SOCKET_NAME, data => {
    if (data?.type !== LOCATION_TRANSITION_SOCKET) return;
    const sender = data.userId ? game.users?.get(data.userId) : null;
    if (sender && !sender.isGM) return;
    remoteTransitionQueue = remoteTransitionQueue
      .then(() => playRemoteLocationTransition(data))
      .catch(error => {
        console.error(`[${MODULE_ID}] remote location transition failed`, error);
        revealLocationTitle();
      });
  });
}

async function playRemoteLocationTransition(data) {
  if (!onTheatreStage()) return;
  const transition = resolveTransitionType(data?.transition);
  const alreadyMatches = srcMatches(canvas?.scene, data?.src);
  suppressLocationTitle();
  const coalesce = beginCanvasDrawCoalesce({ quietMs: 160 });
  try {
    setViewTransition(transition);
    await preloadBackground(data?.src);
    await waitForBackgroundSrc(data?.src);
    await sleep(60);
    await waitForStageLocationId(data?.activeId);
  } finally {
    try {
      await coalesce.flush({ expectDraw: !alreadyMatches });
    } catch (error) {
      console.error(`[${MODULE_ID}] remote location transition draw failed`, error);
    }
    clearViewTransition();
    revealLocationTitle();
  }
}

export function getActiveLocationId() {
  return getStageState().locationId;
}

export async function applyLocation(locationId, { keepCast = false } = {}) {
  if (!game.user?.isGM) return;
  return enqueueLocationChange(async () => {
    const location = getLocation(locationId);
    if (!location?.image) return ui.notifications.warn(t("needImage"));
    const size = await readMediaSize(location.image, SCENE_WIDTH, SCENE_HEIGHT);
    await changeLocationBackground({
      src: location.image,
      width: size.width,
      height: size.height,
      activeId: locationId,
      keepCast,
      transition: resolveTransitionType(location.transition)
    });
  });
}

export async function clearLocation({ keepCast = false } = {}) {
  if (!game.user?.isGM) return;
  return enqueueLocationChange(() => changeLocationBackground({
    src: "",
    width: SCENE_WIDTH,
    height: SCENE_HEIGHT,
    activeId: "",
    keepCast,
    transition: resolveTransitionType()
  }));
}

export async function toggleLocation(locationId, options = {}) {
  if (getActiveLocationId() === locationId) return clearLocation(options);
  return applyLocation(locationId, options);
}

export async function refreshActiveLocationMedia(locationId) {
  if (!game.user?.isGM) return;
  if (getActiveLocationId() !== locationId) return;
  return applyLocation(locationId, { keepCast: true });
}

export async function undoStageChange() {
  if (!game.user?.isGM) return false;
  const snapshot = getUndoSnapshot();
  if (!snapshot) return false;
  clearUndoSnapshot();

  const currentLocId = getActiveLocationId();
  if (snapshot.locationId !== currentLocId) {
    if (snapshot.locationId) {
      await applyLocation(snapshot.locationId, { keepCast: true });
    } else {
      await clearLocation({ keepCast: true });
    }
  }

  await updateStageState(draft => {
    draft.locationId = snapshot.locationId || "";
    draft.cast = snapshot.cast || [];
    draft.focusedId = snapshot.focusedId || "";
  });
  return true;
}
