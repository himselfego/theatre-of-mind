import {
  getStageState,
  saveUndoSnapshot,
  updateStageState
} from "../../core/stageState.js";
import { getTheatreScene, isTheatreStage } from "../ensureTheatreScene.js";
import { getLibrary, getPersona, getPersonaMedia } from "./store.js";

export function getCast(scene = getTheatreScene()) {
  return getStageState(scene).cast;
}

export function getFocusedPersonaId(scene = getTheatreScene()) {
  return getStageState(scene).focusedId;
}

export function getCastItem(personaId, scene = getTheatreScene()) {
  return getCast(scene).find(item => item.personaId === personaId) || null;
}

export function isOnStage(personaId, scene = getTheatreScene()) {
  return !!getCastItem(personaId, scene);
}

export function getShownPersonaIds(scene = getTheatreScene()) {
  const known = new Set(getLibrary().items.map(persona => persona.id));
  return getCast(scene).map(item => item.personaId).filter(id => known.has(id));
}

export function showPersona(personaId, {
  lookId = "",
  silhouette = false,
  backstage = false,
  updateIfPresent = false
} = {}) {
  return updateStageState(draft => {
    const persona = getPersona(personaId);
    if (!getPersonaMedia(persona, lookId)) {
      ui.notifications.warn(game.i18n.localize("TOM.Personas.needImage"));
      return false;
    }
    const existing = draft.cast.find(item => item.personaId === personaId);
    if (existing) {
      if (!updateIfPresent) return false;
      if (lookId) existing.lookId = lookId;
      existing.silhouette = !!silhouette;
      existing.backstage = !!backstage;
      if (existing.backstage) {
        existing.closeup = false;
        if (draft.focusedId === personaId) draft.focusedId = "";
      }
      return;
    }
    draft.cast.push({
      personaId,
      lookId: lookId || persona.defaultLookId || "",
      silhouette: !!silhouette,
      closeup: false,
      backstage: !!backstage
    });
  });
}

export function hidePersona(personaId) {
  return updateStageState(draft => {
    const before = draft.cast.length;
    draft.cast = draft.cast.filter(item => item.personaId !== personaId);
    if (draft.focusedId === personaId) draft.focusedId = "";
    return draft.cast.length !== before;
  });
}

export function togglePersona(personaId, options = {}) {
  return isOnStage(personaId) ? hidePersona(personaId) : showPersona(personaId, options);
}

export function hideAllPersonas({ recordUndo = true } = {}) {
  return updateStageState(draft => {
    if (!draft.cast.length && !draft.focusedId) return false;
    if (recordUndo) saveUndoSnapshot(draft);
    draft.cast = [];
    draft.focusedId = "";
  });
}

export function removePersonasFromCast(personaIds) {
  const ids = new Set(personaIds || []);
  if (!ids.size) return Promise.resolve(false);
  return updateStageState(draft => {
    const before = draft.cast.length;
    draft.cast = draft.cast.filter(item => !ids.has(item.personaId));
    if (ids.has(draft.focusedId)) draft.focusedId = "";
    return draft.cast.length !== before;
  });
}

export function setFocusedPersona(personaId) {
  return updateStageState(draft => {
    const item = personaId ? draft.cast.find(entry => entry.personaId === personaId) : null;
    if (item && item.backstage) item.backstage = false;
    draft.focusedId = item ? personaId : "";
  });
}

export function toggleFocusedPersona(personaId) {
  return updateStageState(draft => {
    const item = draft.cast.find(entry => entry.personaId === personaId);
    if (!item) return false;
    if (draft.focusedId === personaId) {
      draft.focusedId = "";
      return;
    }
    item.backstage = false;
    draft.focusedId = personaId;
  });
}

export function setCastLook(personaId, lookId) {
  return updateStageState(draft => {
    const item = draft.cast.find(entry => entry.personaId === personaId);
    if (!item) return false;
    item.lookId = String(lookId || "");
  });
}

export function toggleCastSilhouette(personaId) {
  return updateStageState(draft => {
    const item = draft.cast.find(entry => entry.personaId === personaId);
    if (!item) return false;
    item.silhouette = !item.silhouette;
  });
}

export function toggleCastBackstage(personaId) {
  return updateStageState(draft => {
    const item = draft.cast.find(entry => entry.personaId === personaId);
    if (!item) return false;
    item.backstage = !item.backstage;
    if (item.backstage) {
      item.closeup = false;
      if (draft.focusedId === personaId) draft.focusedId = "";
    }
  });
}

export function toggleCastCloseup(personaId) {
  return updateStageState(draft => {
    const item = draft.cast.find(entry => entry.personaId === personaId);
    if (!item) return false;
    const next = !item.closeup;
    // Only one portrait holds closeup at a time for clarity.
    for (const entry of draft.cast) entry.closeup = false;
    item.closeup = next;
    if (next) {
      item.backstage = false;
      draft.focusedId = personaId;
    }
  });
}

export function reorderCast(personaIds) {
  return updateStageState(draft => {
    const byId = new Map(draft.cast.map(item => [item.personaId, item]));
    const next = [];
    const seen = new Set();
    for (const id of personaIds || []) {
      const item = byId.get(id);
      if (!item || seen.has(id)) continue;
      seen.add(id);
      next.push(item);
    }
    for (const item of draft.cast) {
      if (!seen.has(item.personaId)) next.push(item);
    }
    draft.cast = next;
  });
}

export { isTheatreStage };
