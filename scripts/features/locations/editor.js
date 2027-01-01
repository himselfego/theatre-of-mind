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
import {
  LIGHTING_PRESETS,
  LIGHTING_PRESET_IDS,
  extractLightingFromMedia,
  hexToRgba,
  normalizeLocationLighting
} from "./lighting.js";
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
    const lighting = normalizeLocationLighting(location?.lighting);
    const lightingLeft = lighting.leftColor || LIGHTING_PRESETS.neon.leftColor;
    const lightingRight = lighting.rightColor || LIGHTING_PRESETS.neon.rightColor;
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
      ],
      lightingPresets: LIGHTING_PRESET_IDS.map(id => ({
        id,
        label: t(`lightingPreset_${id}`),
        selected: lighting.preset === id
      })),
      lightingLeft,
      lightingRight,
      lightingIntensity: lighting.intensity,
      lightingIntensityPct: Math.round(lighting.intensity * 100),
      showCustomColors: lighting.preset === "auto" || lighting.preset === "custom",
      lightingDisabled: lighting.preset === "none",
      lightingSuggestion: ""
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
          if (path) this._autoSuggestLighting(root, { silent: true });
        }
      });
    });

    root.querySelector("[data-field='image']")?.addEventListener("change", () => {
      this._syncPreview(root);
      this._autoSuggestLighting(root, { silent: true });
    });

    root.querySelector("[data-field='lightingPreset']")?.addEventListener("change", () => {
      const preset = root.querySelector("[data-field='lightingPreset']")?.value || "auto";
      this._syncLightingControls(root);
      if (preset === "auto") this._autoSuggestLighting(root, { silent: true, force: true });
    });

    root.querySelector("[data-field='lightingLeft']")?.addEventListener("input", () => {
      const sel = root.querySelector("[data-field='lightingPreset']");
      if (sel && sel.value === "auto") sel.value = "custom";
      this._syncLightingControls(root);
    });

    root.querySelector("[data-field='lightingRight']")?.addEventListener("input", () => {
      const sel = root.querySelector("[data-field='lightingPreset']");
      if (sel && sel.value === "auto") sel.value = "custom";
      this._syncLightingControls(root);
    });

    root.querySelector("[data-field='lightingIntensity']")?.addEventListener("input", () => {
      this._syncLightingControls(root);
    });

    root.querySelector("[data-tom='detect-lighting']")?.addEventListener("click", event => {
      event.preventDefault();
      this._autoSuggestLighting(root, { silent: false, force: true });
    });

    this._syncPreview(root);
    this._syncLightingControls(root);
    // Auto-fill suggested palette once when opening an "auto" location with an image and no cached colors.
    const curPreset = root.querySelector("[data-field='lightingPreset']")?.value;
    const curImg = root.querySelector("[data-field='image']")?.value.trim();
    if (curPreset === "auto" && curImg && !getLocation(this.locationId)?.lighting?.leftColor) {
      this._autoSuggestLighting(root, { silent: true });
    }
  }

  _syncLightingControls(root) {
    const preset = root.querySelector("[data-field='lightingPreset']")?.value || "auto";
    const leftInput = root.querySelector("[data-field='lightingLeft']");
    const rightInput = root.querySelector("[data-field='lightingRight']");
    const intensityInput = root.querySelector("[data-field='lightingIntensity']");
    const intensityLabel = root.querySelector("[data-light-intensity-label]");
    const colorsRow = root.querySelector("[data-light-colors]");
    const intensityRow = root.querySelector("[data-light-intensity]");
    const intensity = Math.max(0, Math.min(1, Number(intensityInput?.value) || 0));

    if (colorsRow) colorsRow.hidden = !(preset === "auto" || preset === "custom");
    if (intensityRow) intensityRow.hidden = preset === "none";
    if (intensityLabel) intensityLabel.textContent = `${Math.round(intensity * 100)}%`;

    // Live edge glow preview right on top of the location thumbnail!
    const preview = root.querySelector("[data-preview]");
    if (!preview) return;
    let glow = preview.querySelector(".tom-loc-preview-glow");
    if (!glow) {
      glow = document.createElement("div");
      glow.className = "tom-loc-preview-glow";
      preview.appendChild(glow);
    }

    if (preset === "none" || intensity <= 0.01) {
      glow.style.opacity = "0";
      return;
    }

    const def = LIGHTING_PRESETS[preset];
    const leftCol = (preset === "auto" || preset === "custom") ? (leftInput?.value || "#ff248c") : (def?.leftColor || "#ff248c");
    const rightCol = (preset === "auto" || preset === "custom") ? (rightInput?.value || "#2ae8e0") : (def?.rightColor || "#2ae8e0");
    glow.style.opacity = String(Math.min(1, intensity * 0.95));
    glow.style.background =
      `radial-gradient(ellipse at 0% 50%, ${hexToRgba(leftCol, 0.55)}, transparent 52%), ` +
      `radial-gradient(ellipse at 100% 50%, ${hexToRgba(rightCol, 0.55)}, transparent 52%)`;
  }

  async _autoSuggestLighting(root, { silent = false, force = false } = {}) {
    const path = root.querySelector("[data-field='image']")?.value.trim() || "";
    if (!path) {
      if (!silent) ui.notifications.warn(t("needImage"));
      return;
    }
    const sel = root.querySelector("[data-field='lightingPreset']");
    if (!force && sel && sel.value !== "auto") return;

    const btn = root.querySelector("[data-tom='detect-lighting']");
    if (btn) btn.disabled = true;
    try {
      const extracted = await extractLightingFromMedia(path);
      if (!root.isConnected) return;
      const leftInput = root.querySelector("[data-field='lightingLeft']");
      const rightInput = root.querySelector("[data-field='lightingRight']");
      const hintEl = root.querySelector("[data-light-suggestion]");
      if (leftInput) leftInput.value = extracted.leftColor;
      if (rightInput) rightInput.value = extracted.rightColor;
      if (sel && force && sel.value !== "auto" && sel.value !== "custom") {
        sel.value = "auto";
      }
      if (hintEl) {
        const moodLabel = extracted.suggestedPreset && extracted.suggestedPreset !== "custom"
          ? t(`lightingPreset_${extracted.suggestedPreset}`)
          : "";
        hintEl.textContent = moodLabel
          ? t("lightingSuggestedMood", { mood: moodLabel })
          : t("lightingSuggestedAuto");
      }
      this._syncLightingControls(root);
    } finally {
      if (btn) btn.disabled = false;
    }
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

    const lightingPreset = root.querySelector("[data-field='lightingPreset']")?.value || "auto";
    const payload = {
      name,
      subtitle: root.querySelector("[data-field='subtitle']")?.value.trim() || "",
      image,
      folder: root.querySelector("[data-field='folder']")?.value || "",
      outdoors: !!root.querySelector("[data-field='outdoors']")?.checked,
      showTitle: !!root.querySelector("[data-field='showTitle']")?.checked,
      transition: root.querySelector("[data-field='transition']")?.value || "",
      lighting: {
        preset: lightingPreset,
        leftColor: (lightingPreset === "auto" || lightingPreset === "custom")
          ? (root.querySelector("[data-field='lightingLeft']")?.value || "")
          : "",
        rightColor: (lightingPreset === "auto" || lightingPreset === "custom")
          ? (root.querySelector("[data-field='lightingRight']")?.value || "")
          : "",
        intensity: Number(root.querySelector("[data-field='lightingIntensity']")?.value ?? 0.72)
      },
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
