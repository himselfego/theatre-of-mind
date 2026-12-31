import { MODULE_ID } from "../../core/constants.js";
import {
  FilePickerClass,
  fileToSrc,
  isVideoPath,
  t
} from "./shared.js";
import {
  removeBackground,
  resolveCutoutUploadTarget
} from "../../lib/bgCutout.js";

const ApplicationV2 = foundry.applications.api.ApplicationV2;
const HandlebarsApplicationMixin = foundry.applications.api.HandlebarsApplicationMixin;
const PREVIEW_MAX_SIDE = 760;

function loadImageForCanvas(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image load failed"));
    img.src = src;
  });
}

function canvasToBlob(canvas, type, quality) {
  return new Promise(resolve => {
    try {
      canvas.toBlob(blob => resolve(blob || null), type, quality);
    } catch {
      resolve(null);
    }
  });
}

async function ensureDirectory(Picker, dir) {
  if (!dir) return;
  const parts = dir.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    try {
      await Picker.createDirectory("data", cur);
    } catch {}
  }
}

export class PortraitCutoutApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "tom-portrait-cutout",
    classes: ["tom-portrait-cutout"],
    position: { width: 660, height: "auto" },
    window: { resizable: true }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/personas/cutout.hbs` }
  };

  constructor({ mediaPath = "", onApplied = null } = {}, options = {}) {
    super(foundry.utils.mergeObject({
      window: { title: t("cutoutTitle") }
    }, options, { inplace: false }));
    this.mediaPath = String(mediaPath || "").trim();
    this.onApplied = typeof onApplied === "function" ? onApplied : null;

    this.tolerance = 28;
    this.softness = 35;
    this.decontaminate = true;
    this.edgeSeed = true;
    this.trim = true;
    this.bgStyle = "checker"; // checker | dark | light
    this.showOriginal = false;
    this.extraSeeds = [];

    this.fullWidth = 0;
    this.fullHeight = 0;
    this.fullRgba = null;

    this.previewWidth = 0;
    this.previewHeight = 0;
    this.previewRgba = null;
    this.previewFrame = null;
    this.saving = false;
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    return {
      ...context,
      tolerance: this.tolerance,
      softness: this.softness,
      decontaminate: this.decontaminate,
      edgeSeed: this.edgeSeed,
      trim: this.trim
    };
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    const root = this.element;
    this._bindControls(root);
    await this._loadSource(root);
  }

  _bindControls(root) {
    const tolSlider = root.querySelector("[data-cutout-field='tolerance']");
    const tolVal = root.querySelector("[data-cutout-val='tolerance']");
    const softSlider = root.querySelector("[data-cutout-field='softness']");
    const softVal = root.querySelector("[data-cutout-val='softness']");

    tolSlider?.addEventListener("input", () => {
      this.tolerance = Number(tolSlider.value);
      if (tolVal) tolVal.textContent = String(this.tolerance);
      this._schedulePreview(root);
    });

    softSlider?.addEventListener("input", () => {
      this.softness = Number(softSlider.value);
      if (softVal) softVal.textContent = String(this.softness);
      this._schedulePreview(root);
    });

    root.querySelector("[data-cutout-field='decontaminate']")?.addEventListener("change", ev => {
      this.decontaminate = !!ev.target.checked;
      this._schedulePreview(root);
    });

    root.querySelector("[data-cutout-field='edgeSeed']")?.addEventListener("change", ev => {
      this.edgeSeed = !!ev.target.checked;
      this._schedulePreview(root);
    });

    root.querySelector("[data-cutout-field='trim']")?.addEventListener("change", ev => {
      this.trim = !!ev.target.checked;
    });

    root.querySelectorAll("[data-cutout-bg]").forEach(btn => {
      btn.addEventListener("click", ev => {
        ev.preventDefault();
        this.bgStyle = btn.dataset.cutoutBg || "checker";
        this._syncToolbar(root);
      });
    });

    root.querySelector("[data-cutout-act='compare']")?.addEventListener("click", ev => {
      ev.preventDefault();
      this.showOriginal = !this.showOriginal;
      this._syncToolbar(root);
      this._schedulePreview(root);
    });

    root.querySelector("[data-cutout-act='undo-seed']")?.addEventListener("click", ev => {
      ev.preventDefault();
      if (!this.extraSeeds.length) return;
      this.extraSeeds.pop();
      this._syncToolbar(root);
      this._schedulePreview(root);
    });

    root.querySelector("[data-cutout-act='clear-seeds']")?.addEventListener("click", ev => {
      ev.preventDefault();
      if (!this.extraSeeds.length) return;
      this.extraSeeds = [];
      this._syncToolbar(root);
      this._schedulePreview(root);
    });

    const canvas = root.querySelector("[data-cutout-canvas]");
    canvas?.addEventListener("click", ev => {
      if (!this.previewRgba || this.showOriginal || this.saving) return;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
      this.extraSeeds.push({ x: nx, y: ny });
      this._syncToolbar(root);
      this._schedulePreview(root);
    });

    root.querySelector("[data-cutout-act='cancel']")?.addEventListener("click", ev => {
      ev.preventDefault();
      this.close();
    });

    root.querySelector("[data-cutout-act='save']")?.addEventListener("click", ev => {
      ev.preventDefault();
      this._save(root);
    });

    this._syncToolbar(root);
  }

  _syncToolbar(root) {
    const stage = root.querySelector("[data-cutout-stage]");
    if (stage) {
      stage.dataset.bg = this.bgStyle;
      stage.classList.toggle("is-comparing", this.showOriginal);
    }

    root.querySelectorAll("[data-cutout-bg]").forEach(btn => {
      btn.classList.toggle("is-active", btn.dataset.cutoutBg === this.bgStyle);
    });

    const cmpBtn = root.querySelector("[data-cutout-act='compare']");
    cmpBtn?.classList.toggle("is-active", this.showOriginal);

    const undoBtn = root.querySelector("[data-cutout-act='undo-seed']");
    const clearBtn = root.querySelector("[data-cutout-act='clear-seeds']");
    const count = this.extraSeeds.length;
    if (undoBtn) undoBtn.disabled = count === 0;
    if (clearBtn) {
      clearBtn.disabled = count === 0;
      clearBtn.textContent = count
        ? game.i18n.format("TOM.Personas.cutoutClearSeedsCount", { count })
        : t("cutoutClearSeeds");
    }

    this._renderPins(root);
  }

  _renderPins(root) {
    const pinsLayer = root.querySelector("[data-cutout-pins]");
    const canvas = root.querySelector("[data-cutout-canvas]");
    if (!pinsLayer || !canvas) return;
    pinsLayer.innerHTML = "";
    if (this.showOriginal || !this.extraSeeds.length) return;

    const stageRect = pinsLayer.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    if (!canvasRect.width || !canvasRect.height) return;

    for (const seed of this.extraSeeds) {
      const dot = document.createElement("span");
      dot.className = "tom-cutout-pin";
      const left = (canvasRect.left - stageRect.left) + seed.x * canvasRect.width;
      const top = (canvasRect.top - stageRect.top) + seed.y * canvasRect.height;
      dot.style.left = `${left.toFixed(1)}px`;
      dot.style.top = `${top.toFixed(1)}px`;
      pinsLayer.appendChild(dot);
    }
  }

  async _loadSource(root) {
    const status = root.querySelector("[data-cutout-status]");
    const saveBtn = root.querySelector("[data-cutout-act='save']");
    if (saveBtn) saveBtn.disabled = true;

    if (!this.mediaPath || isVideoPath(this.mediaPath)) {
      if (status) {
        status.hidden = false;
        status.textContent = t("cutoutOnlyImages");
      }
      return;
    }

    try {
      const src = fileToSrc(this.mediaPath);
      const img = await loadImageForCanvas(src);
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!(w > 0 && h > 0)) throw new Error("Empty image");

      // Capture full-resolution pixels for final lossless save.
      const fullCanvas = document.createElement("canvas");
      fullCanvas.width = w;
      fullCanvas.height = h;
      const fullCtx = fullCanvas.getContext("2d", { willReadFrequently: true });
      fullCtx.drawImage(img, 0, 0, w, h);
      const fullData = fullCtx.getImageData(0, 0, w, h);
      this.fullWidth = w;
      this.fullHeight = h;
      this.fullRgba = fullData.data;

      // Build fast downscaled buffer for 60fps interactive slider preview.
      const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(w, h));
      const pw = Math.max(1, Math.round(w * scale));
      const ph = Math.max(1, Math.round(h * scale));
      if (scale < 1) {
        const pvCanvas = document.createElement("canvas");
        pvCanvas.width = pw;
        pvCanvas.height = ph;
        const pvCtx = pvCanvas.getContext("2d", { willReadFrequently: true });
        pvCtx.drawImage(img, 0, 0, pw, ph);
        this.previewRgba = pvCtx.getImageData(0, 0, pw, ph).data;
      } else {
        this.previewRgba = this.fullRgba;
      }
      this.previewWidth = pw;
      this.previewHeight = ph;

      if (status) status.hidden = true;
      if (saveBtn) saveBtn.disabled = false;
      this._paintPreview(root);
    } catch (error) {
      console.error(`[${MODULE_ID}] cutout image load failed`, error);
      if (status) {
        status.hidden = false;
        status.textContent = t("cutoutLoadError");
      }
    }
  }

  _schedulePreview(root) {
    if (this.previewFrame !== null) return;
    this.previewFrame = requestAnimationFrame(() => {
      this.previewFrame = null;
      this._paintPreview(root);
    });
  }

  _paintPreview(root) {
    const canvas = root.querySelector("[data-cutout-canvas]");
    if (!canvas || !this.previewRgba) return;

    const w = this.previewWidth;
    const h = this.previewHeight;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext("2d");

    if (this.showOriginal) {
      const imgData = new ImageData(new Uint8ClampedArray(this.previewRgba), w, h);
      ctx.putImageData(imgData, 0, 0);
      this._renderPins(root);
      return;
    }

    const res = removeBackground(this.previewRgba, w, h, {
      tolerance: this.tolerance,
      softness: this.softness,
      decontaminate: this.decontaminate,
      edgeSeed: this.edgeSeed,
      extraSeeds: this.extraSeeds,
      trim: false
    });
    const imgData = new ImageData(res.data, res.width, res.height);
    ctx.putImageData(imgData, 0, 0);
    requestAnimationFrame(() => this._renderPins(root));
  }

  async _save(root) {
    if (this.saving || !this.fullRgba) return;
    this.saving = true;

    const saveBtn = root.querySelector("[data-cutout-act='save']");
    const origLabel = saveBtn?.innerHTML || "";
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> ${t("cutoutSaving")}`;
    }

    try {
      const res = removeBackground(this.fullRgba, this.fullWidth, this.fullHeight, {
        tolerance: this.tolerance,
        softness: this.softness,
        decontaminate: this.decontaminate,
        edgeSeed: this.edgeSeed,
        extraSeeds: this.extraSeeds,
        trim: this.trim
      });

      const outCanvas = document.createElement("canvas");
      outCanvas.width = res.width;
      outCanvas.height = res.height;
      const outCtx = outCanvas.getContext("2d");
      outCtx.putImageData(new ImageData(res.data, res.width, res.height), 0, 0);

      let blob = await canvasToBlob(outCanvas, "image/webp", 0.92);
      let ext = "webp";
      if (!blob || blob.type !== "image/webp") {
        blob = await canvasToBlob(outCanvas, "image/png");
        ext = "png";
      }
      if (!blob) throw new Error("Failed to encode image blob");

      const target = resolveCutoutUploadTarget(this.mediaPath, game.world?.id);
      const filename = ext === "webp" ? target.filename : target.filename.replace(/\.webp$/i, ".png");
      const file = new File([blob], filename, { type: blob.type });
      const Picker = FilePickerClass();

      let uploadDir = target.dir;
      if (target.needsCreateDir) await ensureDirectory(Picker, uploadDir);

      let uploadResult = null;
      try {
        uploadResult = await Picker.upload("data", uploadDir, file, {}, { notify: false });
      } catch {
        // Fallback to dedicated world cutouts directory if source directory isn't writable.
        const safeWorld = String(game.world?.id || "world").replace(/[^a-zA-Z0-9_-]+/g, "-") || "world";
        uploadDir = `worlds/${safeWorld}/theatre-of-mind-cutouts`;
        await ensureDirectory(Picker, uploadDir);
        uploadResult = await Picker.upload("data", uploadDir, file, {}, { notify: false });
      }

      const uploadedPath = uploadResult?.path || `${uploadDir}/${filename}`;
      if (this.onApplied) this.onApplied(uploadedPath);
      ui.notifications.info(t("cutoutSaved"));
      this.close();
    } catch (error) {
      console.error(`[${MODULE_ID}] cutout save failed`, error);
      ui.notifications.error(t("cutoutSaveError"));
      this.saving = false;
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = origLabel;
      }
    }
  }
}
