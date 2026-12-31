import { MODULE_ID } from "../../core/constants.js";
import { t } from "./shared.js";
import { createMany, folderPathLabel, getLibrary } from "./store.js";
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
import { disposeVideo, escapeHTML, normPath } from "../../lib/sharedUi.js";

const ApplicationV2 = foundry.applications.api.ApplicationV2;
const HandlebarsApplicationMixin = foundry.applications.api.HandlebarsApplicationMixin;

export class BulkLocationCreatorApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "tom-location-bulk",
    classes: ["tom-location-bulk"],
    position: { width: 540, height: 850 },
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
      showOutdoorsTools: true,
      labels: {
        ...bulkLabels(t),
        allOutdoors: t("allOutdoors"),
        allIndoors: t("allIndoors")
      },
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
    bindBulkChrome(this, {
      onListClick: event => {
        const outdoorsBtn = event.target.closest("[data-tom='toggle-outdoors']");
        if (!outdoorsBtn) return false;
        event.preventDefault();
        event.stopPropagation();
        this._setOutdoorsBtn(outdoorsBtn, outdoorsBtn.dataset.outdoors !== "1");
        return true;
      }
    });

    if (this._outdoorsToolsBoundEl !== this.element) {
      this._outdoorsToolsBoundEl = this.element;
      this.element.addEventListener("click", event => {
        if (event.target.closest("[data-tom='all-outdoors']")) {
          event.preventDefault();
          this.root.querySelectorAll("[data-tom='toggle-outdoors']").forEach(btn => this._setOutdoorsBtn(btn, true));
        } else if (event.target.closest("[data-tom='all-indoors']")) {
          event.preventDefault();
          this.root.querySelectorAll("[data-tom='toggle-outdoors']").forEach(btn => this._setOutdoorsBtn(btn, false));
        }
      });
    }

    this._paintList();
  }

  async close(options) {
    disposeVideo(this.element);
    this._outdoorsToolsBoundEl = null;
    return super.close(options);
  }

  _setOutdoorsBtn(btn, on) {
    btn.dataset.outdoors = on ? "1" : "0";
    btn.classList.toggle("is-outdoors", on);
    btn.title = on ? t("outdoor") : t("indoor");
    const icon = btn.querySelector("i");
    if (icon) icon.className = `fas ${on ? "fa-tree" : "fa-house"}`;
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
        usedPaths: new Set(getLibrary().items.map(location => normPath(location.image)))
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
      renderStrip: entity => {
        const on = !!entity.outdoors;
        return stripRowHTML(entity, {
          duplicateLabel: t("duplicate"),
          extra: `<div class="tom-loc-outdoors ${on ? "is-outdoors" : ""}" data-tom="toggle-outdoors" data-outdoors="${on ? "1" : "0"}" title="${escapeHTML(on ? t("outdoor") : t("indoor"))}" role="button"><i class="fas ${on ? "fa-tree" : "fa-house"}"></i></div>`
        });
      }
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

    const locations = strips.map(strip => ({
      id: foundry.utils.randomID(),
      name: strip.dataset.name,
      image: strip.dataset.file,
      folder: dumpId || folderMap[strip.dataset.folderId] || "",
      outdoors: strip.querySelector("[data-tom='toggle-outdoors']")?.dataset.outdoors === "1"
    }));

    await createMany({ folders, locations });
    this.close();
    ui.notifications.info(t("imported"));
  }

  _viewTree() {
    return viewImportTree(this.rawTree, this.ignoreSourceFolder);
  }
}
