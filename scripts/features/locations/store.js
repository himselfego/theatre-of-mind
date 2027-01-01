import { EVENTS, LOCATION_TRANSITIONS } from "../../core/constants.js";
import { SETTING_KEY, parseTags, t } from "./shared.js";
import { normalizeLocationLighting } from "./lighting.js";
import { createLibraryStore } from "../../lib/libraryStore.js";
import {
  folderSelectOptions as folderSelectOptionsFrom,
  sortByName
} from "../../lib/folderLibrary.js";

export { folderPathLabel } from "../../lib/folderLibrary.js";
export const LOCATIONS_CHANGED = EVENTS.LOCATIONS_CHANGED;

function normalizeTransition(value) {
  const raw = String(value || "").trim();
  return LOCATION_TRANSITIONS.includes(raw) ? raw : "";
}

function normalizeLocation(raw = {}) {
  return {
    id: String(raw.id || foundry.utils.randomID()),
    name: String(raw.name || "").trim(),
    subtitle: String(raw.subtitle || "").trim(),
    image: String(raw.image || raw.media || "").trim(),
    folder: String(raw.folder || ""),
    outdoors: !!raw.outdoors,
    showTitle: raw.showTitle !== false,
    transition: normalizeTransition(raw.transition),
    lighting: normalizeLocationLighting(raw.lighting),
    favorite: !!raw.favorite,
    tags: parseTags(raw.tags)
  };
}

const store = createLibraryStore({
  settingKey: SETTING_KEY,
  eventName: LOCATIONS_CHANGED,
  type: "locations",
  normalizeItem: normalizeLocation
});

export const emptyLibrary = store.emptyLibrary;
export const registerLocationStore = store.registerSetting;
export const getLibrary = store.getLibrary;
export const getLocation = store.getItem;
export const createFolder = store.createFolder;
export const renameFolder = store.renameFolder;
export const unwrapFolder = store.unwrapFolder;
export const deleteFolderCascade = store.deleteFolderCascade;
export const createLocation = store.createItem;
export const updateLocation = store.updateItem;
export const deleteLocation = store.deleteItem;
export const moveLocation = store.moveItem;
export const toggleFavorite = store.toggleFavorite;
export const exportLocationsJSON = store.exportJSON;
export const importLocationsJSON = store.importJSON;

export function createMany({ folders = [], locations = [] }) {
  return store.createMany({ folders, items: locations });
}

export function folderSelectOptions(library, selectedId = "") {
  return folderSelectOptionsFrom(library, selectedId, t("rootFolder"));
}

export function sortLocations(locations) {
  return sortByName(locations);
}
