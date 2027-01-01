import { EVENTS } from "../../core/constants.js";
import { SETTING_KEY, parseTags, t } from "./shared.js";
import { normalizeLookEyes } from "./blink.js";
import { createLibraryStore } from "../../lib/libraryStore.js";
import {
  folderSelectOptions as folderSelectOptionsFrom,
  sortByName
} from "../../lib/folderLibrary.js";

export { folderPathLabel } from "../../lib/folderLibrary.js";
export const PERSONAS_CHANGED = EVENTS.PERSONAS_CHANGED;

function clampScale(value, fallback = 1) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.max(0.4, Math.min(1.6, Math.round(num * 100) / 100));
}

function normalizeLook(raw = {}) {
  const scaleRaw = raw?.scale;
  const scaleNum = scaleRaw === "" || scaleRaw == null ? null : Number(scaleRaw);
  return {
    id: String(raw?.id || foundry.utils.randomID()),
    label: String(raw?.label || "").trim(),
    media: String(raw?.media || raw?.image || "").trim(),
    scale: Number.isFinite(scaleNum) && scaleNum > 0 ? clampScale(scaleNum) : null,
    eyes: normalizeLookEyes(raw?.eyes)
  };
}

function normalizePersona(raw = {}) {
  const rawLooks = Array.isArray(raw.looks) && raw.looks.length
    ? raw.looks.map(normalizeLook)
    : [normalizeLook({ id: raw.defaultLookId || foundry.utils.randomID(), label: "", media: raw.image || "" })];

  const looks = rawLooks.filter(look => look.media) || [];
  if (!looks.length) looks.push(rawLooks[0]);

  const defaultLookId = looks.some(look => look.id === raw.defaultLookId)
    ? raw.defaultLookId
    : looks[0].id;

  const role = raw.role === "player" || raw.isPlayer ? "player" : "npc";

  return {
    id: String(raw.id || foundry.utils.randomID()),
    name: String(raw.name || "").trim(),
    alias: String(raw.alias || "").trim(),
    nameRevealed: role === "player" ? true : !!raw.nameRevealed,
    folder: String(raw.folder || ""),
    role,
    actorUuid: String(raw.actorUuid || "").trim(),
    scale: clampScale(raw.scale, 1),
    breathing: raw.breathing !== false,
    favorite: !!raw.favorite,
    tags: parseTags(raw.tags),
    defaultLookId,
    looks
  };
}

const store = createLibraryStore({
  settingKey: SETTING_KEY,
  eventName: PERSONAS_CHANGED,
  type: "personas",
  normalizeItem: normalizePersona
});

export const emptyLibrary = store.emptyLibrary;
export const registerPersonaStore = store.registerSetting;
export const getLibrary = store.getLibrary;
export const getPersona = store.getItem;
export const createFolder = store.createFolder;
export const renameFolder = store.renameFolder;
export const unwrapFolder = store.unwrapFolder;
export const deleteFolderCascade = store.deleteFolderCascade;
export const createPersona = store.createItem;
export const updatePersona = store.updateItem;
export const deletePersona = store.deleteItem;
export const movePersona = store.moveItem;
export const toggleFavorite = store.toggleFavorite;
export const exportPersonasJSON = store.exportJSON;
export const importPersonasJSON = store.importJSON;

export function createMany({ folders = [], personas = [] }) {
  return store.createMany({ folders, items: personas });
}

export function folderSelectOptions(library, selectedId = "") {
  return folderSelectOptionsFrom(library, selectedId, t("rootFolder"));
}

export function sortPersonas(personas) {
  return sortByName(personas);
}

export function getPersonaLook(persona, lookId = "") {
  if (!persona?.looks?.length) return null;
  if (lookId) {
    const exact = persona.looks.find(look => look.id === lookId);
    if (exact) return exact;
  }
  return persona.looks.find(look => look.id === persona.defaultLookId) || persona.looks[0] || null;
}

export function getPersonaMedia(persona, lookId = "") {
  return getPersonaLook(persona, lookId)?.media || "";
}

export function getPersonaScale(persona, lookId = "") {
  const look = getPersonaLook(persona, lookId);
  if (look?.scale != null && Number.isFinite(look.scale) && look.scale > 0) return look.scale;
  return persona?.scale ?? 1;
}

export function isPersonaUnknownToPlayers(persona) {
  return !!persona && persona.role !== "player" && !persona.nameRevealed;
}

export function getPersonaPublicName(persona, { silhouette = false } = {}) {
  if (!persona) return "";
  if (silhouette) return "???";
  if (isPersonaUnknownToPlayers(persona)) return persona.alias || "???";
  return persona.name || "";
}

export function togglePersonaNameRevealed(personaId) {
  return store.mutate((draft, abort) => {
    const persona = draft.items.find(item => item.id === personaId);
    if (!persona || persona.role === "player") return abort;
    persona.nameRevealed = !persona.nameRevealed;
    return persona.nameRevealed;
  });
}

export function allPersonaMediaPaths(library = getLibrary()) {
  const paths = [];
  for (const persona of library.items) {
    for (const look of persona.looks || []) {
      if (look.media) paths.push(look.media);
    }
  }
  return paths;
}
