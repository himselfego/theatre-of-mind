import { MODULE_ID } from "../../core/constants.js";
import { getSetting } from "../../settings.js";
import { t } from "./shared.js";
import { allPersonaMediaPaths, createMany, folderPathLabel, getLibrary } from "./store.js";
import {
  applyBulkListFlags,
  bindBulkChrome,
  browseImageTree,
  bulkLabels,
  collectCheckedStrips,
  collectImportFolders,
  countFiles,
  filterFolderSuggestions,
  paintBulkList,
  rebuildFolderSuggestions,
  resolveTargetFolder,
  setAllBulkIncluded,
  stripRowHTML,
  viewImportTree
} from "../../lib/libraryBulk.js";
import { disposeVideo, normPath } from "../../lib/sharedUi.js";

const ApplicationV2 = foundry.applications.api.ApplicationV2;
const HandlebarsApplicationMixin = foundry.applications.api.HandlebarsApplicationMixin;

export class BulkPersonaCreatorApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "tom-persona-bulk",
    classes: ["tom-persona-bulk"],
    position: { width: 640, height: 850 },
    window: { resizable: true }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/library/bulk.hbs` }
  };

  constructor(options = {}) {
    super(foundry.utils.mergeObject({
      window: { title: t("bulkTitle") }
    }, options, { inplace: false }));
    this.source = "data";
    this.folderPath = "";
    this.rawTree = null;
    this.importSubfolders = true;
    this.ignoreSourceFolder = true;
    this.showNames = false;
    this.showDuplicates = true;
    this.targetFolderText = "";
    this.targetFolderId = "";
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const library = getLibrary();
    return {
      ...context,
      folderPath: this.folderPath,
      importSubfolders: this.importSubfolders,
      ignoreSourceFolder: this.ignoreSourceFolder,
      showNames: this.showNames,
      showDuplicates: this.showDuplicates,
      targetFolderText: this.targetFolderText,
      showOutdoorsTools: false,
      labels: bulkLabels(t),
      folders: library.folders.map(folder => ({
        id: folder.id,
        name: folder.name,
        path: folderPathLabel(library, folder.id) || folder.name
      }))
    };
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    this.root = this.element;
    bindBulkChrome(this);
    this._paintList();
  }

  async close(options) {
    disposeVideo(this.element);
    return super.close(options);
  }

  _rebuildSuggestions() {
    rebuildFolderSuggestions(this.root, getLibrary());
  }

  _filterSuggestions(query) {
    filterFolderSuggestions(this.root, query);
  }

  async _loadTree() {
    try {
      this.rawTree = await browseImageTree(this.source, this.folderPath, {
        subfolders: this.importSubfolders,
        usedPaths: new Set(allPersonaMediaPaths().map(normPath))
      });
    } catch (error) {
      console.error(error);
      ui.notifications.error(t("browseFailed"));
      return;
    }
    if (!countFiles(this.rawTree)) ui.notifications.warn(t("noImages"));
    this.render({ force: true });
  }

  _applyListFlags() {
    applyBulkListFlags(this);
  }

  _paintList() {
    paintBulkList(this, {
      t,
      renderStrip: entity => stripRowHTML(entity, { duplicateLabel: t("duplicate") })
    });
  }

  _setIncluded(on) {
    setAllBulkIncluded(this.root, on);
  }

  async _commit() {
    const strips = collectCheckedStrips(this.root);
    if (!strips.length) return ui.notifications.warn(t("noneSelected"));

    const library = getLibrary();
    const dumpId = resolveTargetFolder(library, {
      targetFolderText: this.targetFolderText,
      targetFolderId: this.targetFolderId,
      t
    });
    if (dumpId === false) return;

    let folders = [];
    let folderMap = {};
    if (!dumpId) {
      ({ folders, folderMap } = collectImportFolders(this.root, this._viewTree(), library));
    }

    const defaultRevealed = !getSetting("newPersonasUnknown", true);
    const personas = strips.map(strip => {
      const lookId = foundry.utils.randomID();
      return {
        id: foundry.utils.randomID(),
        name: strip.dataset.name,
        nameRevealed: defaultRevealed,
        folder: dumpId || folderMap[strip.dataset.folderId] || "",
        defaultLookId: lookId,
        looks: [{ id: lookId, label: "", media: strip.dataset.file, scale: null }]
      };
    });

    await createMany({ folders, personas });
    this.close();
    ui.notifications.info(t("imported"));
  }

  _viewTree() {
    return viewImportTree(this.rawTree, this.ignoreSourceFolder);
  }
}
