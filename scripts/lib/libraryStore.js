import { MODULE_ID, SCHEMA_VERSION } from "../core/constants.js";
import {
  deleteFolderCascadeInLibrary,
  emptyFolder,
  unwrapFolderInLibrary
} from "./folderLibrary.js";

// Shared versioned world-setting library store with serialized writes,
// immutable snapshots, cross-client hooks, and JSON export/import.
export function createLibraryStore({ settingKey, eventName, type, normalizeItem }) {
  let cache = null;
  let writeQueue = Promise.resolve();

  function emptyLibrary() {
    return { version: SCHEMA_VERSION, folders: [], items: [] };
  }

  function normalizeFolder(raw = {}) {
    return {
      id: String(raw?.id || foundry.utils.randomID()),
      name: String(raw?.name || "").trim() || "Folder",
      parent: String(raw?.parent || "")
    };
  }

  function normalizeLibrary(raw) {
    if (!raw || typeof raw !== "object") return emptyLibrary();
    const folders = Array.isArray(raw.folders) ? raw.folders.map(normalizeFolder) : [];
    const folderIds = new Set(folders.map(f => f.id));
    for (const folder of folders) {
      if (folder.parent && !folderIds.has(folder.parent)) folder.parent = "";
    }
    const rawItems = Array.isArray(raw.items) ? raw.items : [];
    const seen = new Set();
    const items = [];
    for (const entry of rawItems) {
      const item = normalizeItem(entry);
      if (!item?.id || seen.has(item.id)) continue;
      if (item.folder && !folderIds.has(item.folder)) item.folder = "";
      seen.add(item.id);
      items.push(item);
    }
    return {
      version: SCHEMA_VERSION,
      folders,
      items
    };
  }

  function readCached() {
    if (cache) return cache;
    try {
      const data = game.settings.get(MODULE_ID, settingKey);
      if (data && typeof data === "object" && (Array.isArray(data.items) || Array.isArray(data.folders))) {
        cache = normalizeLibrary(data);
        return cache;
      }
    } catch {}
    return emptyLibrary();
  }

  function invalidateCache() {
    cache = null;
  }

  function getLibrary() {
    return foundry.utils.duplicate(readCached());
  }

  function getItem(id) {
    if (!id) return null;
    const found = readCached().items.find(item => item.id === id);
    return found ? foundry.utils.duplicate(found) : null;
  }

  function registerSetting() {
    game.settings.register(MODULE_ID, settingKey, {
      scope: "world",
      config: false,
      type: Object,
      default: emptyLibrary()
    });
  }

  function onSettingChange(setting) {
    if (setting?.key !== `${MODULE_ID}.${settingKey}`) return;
    invalidateCache();
    Hooks.callAll(eventName);
  }

  Hooks.on("createSetting", onSettingChange);
  Hooks.on("updateSetting", onSettingChange);

  function enqueue(task) {
    const next = writeQueue.then(task, () => task());
    writeQueue = next.catch(error => {
      console.error(`[${MODULE_ID}] ${settingKey} write failed`, error);
    });
    return next;
  }

  async function saveLibrary(nextLibrary) {
    const normalized = normalizeLibrary(nextLibrary);
    invalidateCache();
    await game.settings.set(MODULE_ID, settingKey, normalized);
    invalidateCache();
    return normalized;
  }

  const ABORT = Symbol("abort");

  function mutate(fn) {
    return enqueue(async () => {
      if (!game.user?.isGM) return null;
      const draft = getLibrary();
      const result = await fn(draft, ABORT);
      if (result === ABORT) return null;
      await saveLibrary(draft);
      return result;
    });
  }

  function createFolder({ name, parent = "" }) {
    return mutate(draft => {
      const folder = emptyFolder({ name: String(name || "").trim(), parent });
      draft.folders.push(folder);
      return folder;
    });
  }

  function renameFolder(folderId, name) {
    return mutate((draft, abort) => {
      const folder = draft.folders.find(item => item.id === folderId);
      if (!folder) return abort;
      folder.name = String(name || "").trim();
      return folder;
    });
  }

  function unwrapFolder(folderId) {
    return mutate((draft, abort) => (unwrapFolderInLibrary(draft, folderId) ? true : abort));
  }

  function deleteFolderCascade(folderId) {
    return mutate(draft => deleteFolderCascadeInLibrary(draft, folderId));
  }

  function createItem(data) {
    return mutate(draft => {
      const item = normalizeItem({ ...data, id: foundry.utils.randomID() });
      draft.items.push(item);
      return item;
    });
  }

  function updateItem(itemId, patch) {
    return mutate((draft, abort) => {
      const idx = draft.items.findIndex(item => item.id === itemId);
      if (idx === -1) return abort;
      const next = normalizeItem({ ...draft.items[idx], ...patch, id: itemId });
      draft.items[idx] = next;
      return next;
    });
  }

  function deleteItem(itemId) {
    return mutate((draft, abort) => {
      const before = draft.items.length;
      draft.items = draft.items.filter(item => item.id !== itemId);
      return draft.items.length !== before ? true : abort;
    });
  }

  function moveItem(itemId, folderId) {
    return updateItem(itemId, { folder: folderId || "" });
  }

  function toggleFavorite(itemId) {
    return mutate((draft, abort) => {
      const item = draft.items.find(entry => entry.id === itemId);
      if (!item) return abort;
      item.favorite = !item.favorite;
      return item.favorite;
    });
  }

  function createMany({ folders = [], items = [] }) {
    return mutate(draft => {
      const existingFolderIds = new Set(draft.folders.map(f => f.id));
      for (const folder of folders) {
        if (!existingFolderIds.has(folder.id)) {
          draft.folders.push(normalizeFolder(folder));
          existingFolderIds.add(folder.id);
        }
      }
      for (const raw of items) {
        draft.items.push(normalizeItem({ ...raw, id: raw.id || foundry.utils.randomID() }));
      }
      return true;
    });
  }

  function exportJSON() {
    const lib = getLibrary();
    return {
      module: MODULE_ID,
      type,
      version: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      folders: lib.folders,
      items: lib.items
    };
  }

  function importJSON(payload) {
    return mutate((draft, abort) => {
      if (!payload || typeof payload !== "object") return abort;
      if (payload.type && payload.type !== type) return abort;
      const incomingFolders = Array.isArray(payload.folders) ? payload.folders.map(normalizeFolder) : [];
      const incomingItems = Array.isArray(payload.items) ? payload.items : [];

      const byId = Object.fromEntries(incomingFolders.map(f => [f.id, f]));
      const folderMap = {};
      const resolveFolder = oldId => {
        if (!oldId || !byId[oldId]) return "";
        if (folderMap[oldId]) return folderMap[oldId];
        const src = byId[oldId];
        const parentId = src.parent ? resolveFolder(src.parent) : "";
        const existing = draft.folders.find(f => f.name === src.name && (f.parent || "") === parentId);
        if (existing) {
          folderMap[oldId] = existing.id;
          return existing.id;
        }
        const created = { id: foundry.utils.randomID(), name: src.name, parent: parentId };
        draft.folders.push(created);
        folderMap[oldId] = created.id;
        return created.id;
      };

      for (const folder of incomingFolders) resolveFolder(folder.id);

      const existingIds = new Set(draft.items.map(item => item.id));
      let added = 0;
      let updated = 0;
      for (const raw of incomingItems) {
        const mappedFolder = raw.folder ? resolveFolder(raw.folder) : "";
        const normalized = normalizeItem({
          ...raw,
          folder: mappedFolder
        });
        if (existingIds.has(normalized.id)) {
          const idx = draft.items.findIndex(item => item.id === normalized.id);
          if (idx !== -1) draft.items[idx] = normalized;
          updated += 1;
        } else {
          draft.items.push(normalized);
          existingIds.add(normalized.id);
          added += 1;
        }
      }
      return { added, updated };
    });
  }

  return {
    settingKey,
    eventName,
    emptyLibrary,
    registerSetting,
    getLibrary,
    getItem,
    saveLibrary,
    mutate,
    createFolder,
    renameFolder,
    unwrapFolder,
    deleteFolderCascade,
    createItem,
    updateItem,
    deleteItem,
    moveItem,
    toggleFavorite,
    createMany,
    exportJSON,
    importJSON,
    invalidateCache
  };
}
