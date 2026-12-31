import { MODULE_ID } from "../../core/constants.js";
import {
  fileToSrc,
  formatTags,
  isVideoPath,
  nameFromPath,
  parseTags,
  pickFile,
  t
} from "./shared.js";
import {
  createLocation,
  folderSelectOptions,
  getLibrary,
  getLocation,
  updateLocation
} from "./store.js";
import { refreshActiveLocationMedia } from "./stage.js";
import { disposeVideo } from "../../lib/media.js";

const ApplicationV2 = foundry.applications.api.ApplicationV2;
const HandlebarsApplicationMixin = foundry.applications.api.HandlebarsApplicationMixin;

export class LocationEditorApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["tom-location-editor"],
    position: { width: 580, height: "auto" },
    window: { resizable: true }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/locations/editor.hbs` }
  };

  constructor({ locationId = null, folderId = "" } = {}, options = {}) {
    super(foundry.utils.mergeObject({
      id: locationId ? `tom-location-editor-${locationId}` : "tom-location-editor-new",
      window: { title: locationId ? t("editorTitle") : t("editorTitleCreate") }
    }, options, { inplace: false }));
    this.locationId = locationId;
    this.folderId = folderId || "";
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const library = getLibrary();
    const location = this.locationId ? getLocation(this.locationId) : null;
    const folderId = location ? (location.folder || "") : this.folderId;
    const transition = location?.transition || "";
    return {
      ...context,
      name: location?.name ?? "",
      subtitle: location?.subtitle ?? "",
      image: location?.image ?? "",
      outdoors: !!location?.outdoors,
      showTitle: location ? location.showTitle !== false : true,
      tags: formatTags(location?.tags),
      folders: folderSelectOptions(library, folderId),
      transitions: [
        { id: "", label: t("transitionDefault"), selected: transition === "" },
        { id: "wind", label: game.i18n.localize("TOM.Settings.locationTransition.wind"), selected: transition === "wind" },
        { id: "fade", label: game.i18n.localize("TOM.Settings.locationTransition.fade"), selected: transition === "fade" },
        { id: "cut", label: game.i18n.localize("TOM.Settings.locationTransition.cut"), selected: transition === "cut" }
      ]
    };
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    const root = this.element;

    root.querySelector("form")?.addEventListener("submit", event => {
      event.preventDefault();
      this._save(root);
    });

    root.querySelector("[data-tom='pick-image']")?.addEventListener("click", event => {
      event.preventDefault();
      const imageInput = root.querySelector("[data-field='image']");
      pickFile({
        type: "imagevideo",
        current: imageInput.value,
        callback: path => {
          imageInput.value = path;
          this._syncPreview(root);
          const nameInput = root.querySelector("[data-field='name']");
          if (path && !nameInput.value.trim()) nameInput.value = nameFromPath(path);
        }
      });
    });

    root.querySelector("[data-field='image']")?.addEventListener("change", () => this._syncPreview(root));
    this._syncPreview(root);
  }

  async close(options) {
    disposeVideo(this.element);
    return super.close(options);
  }

  _syncPreview(root) {
    const path = root.querySelector("[data-field='image']")?.value.trim() || "";
    const preview = root.querySelector("[data-preview]");
    const empty = root.querySelector("[data-preview-empty]");
    if (!preview) return;
    disposeVideo(preview);
    preview.querySelectorAll("img, video").forEach(el => el.remove());

    if (!path) {
      if (empty) empty.hidden = false;
      return;
    }

    if (empty) empty.hidden = true;
    const src = fileToSrc(path);
    if (isVideoPath(path)) {
      const video = document.createElement("video");
      video.src = src;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.autoplay = true;
      video.disablePictureInPicture = true;
      preview.prepend(video);
      video.play().catch(() => {});
    } else {
      const img = document.createElement("img");
      img.src = src;
      img.alt = "";
      preview.prepend(img);
    }
  }

  async _save(root) {
    const name = root.querySelector("[data-field='name']")?.value.trim() || "";
    const image = root.querySelector("[data-field='image']")?.value.trim() || "";
    if (!name) return ui.notifications.warn(t("needName"));
    if (!image) return ui.notifications.warn(t("needImage"));

    const payload = {
      name,
      subtitle: root.querySelector("[data-field='subtitle']")?.value.trim() || "",
      image,
      folder: root.querySelector("[data-field='folder']")?.value || "",
      outdoors: !!root.querySelector("[data-field='outdoors']")?.checked,
      showTitle: !!root.querySelector("[data-field='showTitle']")?.checked,
      transition: root.querySelector("[data-field='transition']")?.value || "",
      tags: parseTags(root.querySelector("[data-field='tags']")?.value || "")
    };

    if (this.locationId) {
      const previous = getLocation(this.locationId);
      await updateLocation(this.locationId, payload);
      if (previous && previous.image !== image) {
        await refreshActiveLocationMedia(this.locationId);
      }
      ui.notifications.info(t("saved"));
    } else {
      await createLocation(payload);
      ui.notifications.info(t("created"));
    }
    this.close();
  }
}
