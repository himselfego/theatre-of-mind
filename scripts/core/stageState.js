import { EVENTS, MODULE_ID, STAGE_FLAG_KEY } from "./constants.js";
import { getTheatreScene } from "../features/ensureTheatreScene.js";

export function emptyStageState() {
  return {
    locationId: "",
    cast: [],
    focusedId: "",
    curtain: false
  };
}

export function normalizeCastEntry(raw) {
  const personaId = String(raw?.personaId || "").trim();
  if (!personaId) return null;
  const backstage = !!raw?.backstage;
  return {
    personaId,
    lookId: String(raw?.lookId || "").trim(),
    silhouette: !!raw?.silhouette,
    closeup: backstage ? false : !!raw?.closeup,
    backstage
  };
}

export function normalizeStageState(raw) {
  if (!raw || typeof raw !== "object") return emptyStageState();
  const seen = new Set();
  const cast = [];
  if (Array.isArray(raw.cast)) {
    for (const item of raw.cast) {
      const normalized = normalizeCastEntry(item);
      if (!normalized || seen.has(normalized.personaId)) continue;
      seen.add(normalized.personaId);
      cast.push(normalized);
    }
  }
  const focusedId = String(raw.focusedId || "").trim();
  const focusedEntry = focusedId ? cast.find(item => item.personaId === focusedId) : null;
  const curtain = raw.curtain !== undefined ? !!raw.curtain : !!raw.effects?.curtain;
  return {
    locationId: String(raw.locationId || "").trim(),
    cast,
    focusedId: focusedEntry && !focusedEntry.backstage ? focusedId : "",
    curtain
  };
}

export function getStageState(scene = getTheatreScene()) {
  if (!scene) return emptyStageState();
  try {
    const raw = scene.getFlag?.(MODULE_ID, STAGE_FLAG_KEY);
    if (raw && typeof raw === "object") return normalizeStageState(raw);
    // Graceful fallback while migration has not yet run.
    const legacyCast = scene.getFlag?.(MODULE_ID, "cast");
    const legacyFocus = scene.getFlag?.(MODULE_ID, "focusedPersonaId");
    const legacyEffects = scene.getFlag?.(MODULE_ID, "effects");
    if (legacyCast || legacyFocus || legacyEffects) {
      return normalizeStageState({
        locationId: "",
        cast: legacyCast,
        focusedId: legacyFocus,
        curtain: !!legacyEffects?.curtain
      });
    }
  } catch {}
  return emptyStageState();
}

let writeQueue = Promise.resolve();
let undoSnapshot = null;

export function saveUndoSnapshot(snapshot = null) {
  const state = snapshot || getStageState();
  undoSnapshot = {
    locationId: state.locationId || "",
    cast: foundry.utils.duplicate(state.cast || []),
    focusedId: state.focusedId || ""
  };
}

export function clearUndoSnapshot() {
  undoSnapshot = null;
}

export function getUndoSnapshot() {
  return undoSnapshot ? foundry.utils.duplicate(undoSnapshot) : null;
}

export function canUndoStage() {
  return !!undoSnapshot;
}

function stateEquals(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function updateStageState(updater, { scene = null } = {}) {
  const task = async () => {
    if (!game.user?.isGM) return false;
    const targetScene = scene || getTheatreScene();
    if (!targetScene) return false;
    const current = getStageState(targetScene);
    const draft = foundry.utils.duplicate(current);
    const res = await updater(draft, targetScene);
    if (res === false) return false;
    const next = normalizeStageState(draft);
    if (stateEquals(current, next)) return true;
    await targetScene.update({ [`flags.${MODULE_ID}.${STAGE_FLAG_KEY}`]: next });
    return true;
  };
  const run = writeQueue.then(task, () => task());
  writeQueue = run.catch(error => {
    console.error(`[${MODULE_ID}] stage state update failed`, error);
  });
  return run;
}

export function bindStageStateHooks() {
  Hooks.on("updateScene", (scene, diff) => {
    const theatre = getTheatreScene();
    if (!theatre || scene.id !== theatre.id) return;
    const modFlags = diff?.flags?.[MODULE_ID];
    const changed = !!(
      (modFlags && (
        Object.prototype.hasOwnProperty.call(modFlags, STAGE_FLAG_KEY) ||
        Object.prototype.hasOwnProperty.call(modFlags, "cast") ||
        Object.prototype.hasOwnProperty.call(modFlags, "focusedPersonaId") ||
        Object.prototype.hasOwnProperty.call(modFlags, "effects")
      )) ||
      foundry.utils.hasProperty(diff, `flags.${MODULE_ID}.${STAGE_FLAG_KEY}`)
    );
    if (!changed) return;
    Hooks.callAll(EVENTS.STAGE_CHANGED, getStageState(scene), scene);
  });
}
