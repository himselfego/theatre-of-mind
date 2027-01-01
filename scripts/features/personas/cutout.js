import { MODULE_ID } from "../../core/constants.js";
import {
  FilePickerClass,
  fileToSrc,
  isVideoPath,
  t
} from "./shared.js";
import {
  applyAiMask,
  downsampleAlphaMask,
  removeBackground,
  resolveCutoutUploadTarget
} from "../../lib/bgCutout.js";
import { isAiModelReady, predictAiAlphaMask } from "../../lib/aiCutout.js";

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
    position: { width: 690, height: "auto" },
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

    // Mode: "ai" (RMBG-1.4 neural portrait matting) or "color" (instant solid-color flood fill)
    this.mode = "ai";

    // AI mode params
    this.edgeBias = 0;
    this.aiDecontaminate = true;
    this.brushTool = "view"; // view | erase | restore
    this.brushSize = 28; // px in preview terms (~4% of min dim)
    this.aiStrokes = [];
    this.activeStroke = null;

    // Color mode params
    this.tolerance = 28;
    this.softness = 35;
    this.decontaminate = true;
    this.edgeSeed = true;
    this.extraSeeds = [];

    // Shared UI state
    this.trim = true;
    this.bgStyle = "checker"; // checker | dark | light
    this.showOriginal = false;

    // Buffers
    this.fullCanvas = null;
    this.fullWidth = 0;
    this.fullHeight = 0;
    this.fullRgba = null;

    this.previewWidth = 0;
    this.previewHeight = 0;
    this.previewRgba = null;

    this.fullAiMask = null;
    this.previewAiMask = null;
    this.aiBusy = false;
    this.aiFailed = false;

    this.previewFrame = null;
    this.saving = false;
    this.closed = false;
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    return {
      ...context,
      edgeBias: this.edgeBias,
      brushSize: this.brushSize,
      aiDecontaminate: this.aiDecontaminate,
      tolerance: this.tolerance,
      softness: this.softness,
      decontaminate: this.decontaminate,
      edgeSeed: this.edgeSeed,
      trim: this.trim
    };
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    this.closed = false;
    const root = this.element;
    this._bindControls(root);
    await this._loadSource(root);
  }

  async close(options) {
    this.closed = true;
    return super.close(options);
  }

  _bindControls(root) {
    // Mode switcher (AI vs Color)
    root.querySelectorAll("[data-cutout-mode]").forEach(btn => {
      btn.addEventListener("click", ev => {
        ev.preventDefault();
        const next = btn.dataset.cutoutMode === "color" ? "color" : "ai";
        if (next === this.mode) return;
        this.mode = next;
        this.activeStroke = null;
        this._syncUI(root);
        if (this.mode === "ai" && !this.fullAiMask && !this.aiBusy && this.fullCanvas) {
          this._runAiSegmentation(root);
        } else {
          this._schedulePreview(root);
        }
      });
    });

    // Background preview selector
    root.querySelectorAll("[data-cutout-bg]").forEach(btn => {
      btn.addEventListener("click", ev => {
        ev.preventDefault();
        this.bgStyle = btn.dataset.cutoutBg || "checker";
        this._syncUI(root);
      });
    });

    // Original A/B compare
    root.querySelector("[data-cutout-act='compare']")?.addEventListener("click", ev => {
      ev.preventDefault();
      this.showOriginal = !this.showOriginal;
      this._syncUI(root);
      this._schedulePreview(root);
    });

    // AI controls
    const biasSlider = root.querySelector("[data-cutout-field='edgeBias']");
    const biasVal = root.querySelector("[data-cutout-val='edgeBias']");
    biasSlider?.addEventListener("input", () => {
      this.edgeBias = Number(biasSlider.value);
      if (biasVal) biasVal.textContent = this.edgeBias > 0 ? `+${this.edgeBias}` : String(this.edgeBias);
      this._schedulePreview(root);
    });

    const brushSlider = root.querySelector("[data-cutout-field='brushSize']");
    const brushVal = root.querySelector("[data-cutout-val='brushSize']");
    brushSlider?.addEventListener("input", () => {
      this.brushSize = Number(brushSlider.value);
      if (brushVal) brushVal.textContent = `${this.brushSize}`;
    });

    root.querySelectorAll("[data-cutout-brush]").forEach(btn => {
      btn.addEventListener("click", ev => {
        ev.preventDefault();
        this.brushTool = btn.dataset.cutoutBrush || "view";
        this._syncUI(root);
      });
    });

    root.querySelector("[data-cutout-act='undo-stroke']")?.addEventListener("click", ev => {
      ev.preventDefault();
      if (!this.aiStrokes.length) return;
      this.aiStrokes.pop();
      this._syncUI(root);
      this._schedulePreview(root);
    });

    root.querySelector("[data-cutout-act='clear-strokes']")?.addEventListener("click", ev => {
      ev.preventDefault();
      if (!this.aiStrokes.length) return;
      this.aiStrokes = [];
      this._syncUI(root);
      this._schedulePreview(root);
    });

    root.querySelector("[data-cutout-act='retry-ai']")?.addEventListener("click", ev => {
      ev.preventDefault();
      if (!this.aiBusy && this.fullCanvas) this._runAiSegmentation(root);
    });

    root.querySelector("[data-cutout-field='aiDecontaminate']")?.addEventListener("change", ev => {
      this.aiDecontaminate = !!ev.target.checked;
      this._schedulePreview(root);
    });

    // Color mode controls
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

    root.querySelector("[data-cutout-act='undo-seed']")?.addEventListener("click", ev => {
      ev.preventDefault();
      if (!this.extraSeeds.length) return;
      this.extraSeeds.pop();
      this._syncUI(root);
      this._schedulePreview(root);
    });

    root.querySelector("[data-cutout-act='clear-seeds']")?.addEventListener("click", ev => {
      ev.preventDefault();
      if (!this.extraSeeds.length) return;
      this.extraSeeds = [];
      this._syncUI(root);
      this._schedulePreview(root);
    });

    // Shared trim toggle
    root.querySelector("[data-cutout-field='trim']")?.addEventListener("change", ev => {
      this.trim = !!ev.target.checked;
    });

    // Canvas interaction (Color mode: click magic-wand; AI mode: drag erase/restore brush)
    const canvas = root.querySelector("[data-cutout-canvas]");
    const stage = root.querySelector("[data-cutout-stage]");
    const brushCursor = root.querySelector("[data-cutout-cursor]");

    const pointFromEvent = ev => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      return {
        x: Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
        y: Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)),
        rect
      };
    };

    const updateBrushCursor = ev => {
      if (!brushCursor || !stage) return;
      const show = this.mode === "ai" && this.brushTool !== "view" && !this.showOriginal && !this.aiBusy && !!this.previewAiMask;
      if (!show) {
        brushCursor.hidden = true;
        return;
      }
      const cRect = canvas.getBoundingClientRect();
      const sRect = stage.getBoundingClientRect();
      const minSide = Math.min(cRect.width, cRect.height);
      const pxDiameter = Math.max(6, (this.brushSize / 500) * minSide * 2);
      brushCursor.hidden = false;
      brushCursor.style.width = `${pxDiameter}px`;
      brushCursor.style.height = `${pxDiameter}px`;
      brushCursor.style.left = `${ev.clientX - sRect.left}px`;
      brushCursor.style.top = `${ev.clientY - sRect.top}px`;
      brushCursor.classList.toggle("is-restore", this.brushTool === "restore");
    };

    canvas?.addEventListener("pointerdown", ev => {
      if (ev.button !== 0 || !this.previewRgba || this.showOriginal || this.saving || this.aiBusy) return;
      const pt = pointFromEvent(ev);
      if (!pt) return;

      if (this.mode === "color") {
        this.extraSeeds.push({ x: pt.x, y: pt.y });
        this._syncUI(root);
        this._schedulePreview(root);
        return;
      }

      if (this.mode === "ai" && this.brushTool !== "view" && this.previewAiMask) {
        canvas.setPointerCapture?.(ev.pointerId);
        this.activeStroke = {
          mode: this.brushTool,
          radius: this.brushSize / 500,
          points: [{ x: pt.x, y: pt.y }]
        };
        this.aiStrokes.push(this.activeStroke);
        this._syncUI(root);
        this._schedulePreview(root);
      }
    });

    canvas?.addEventListener("pointermove", ev => {
      updateBrushCursor(ev);
      if (!this.activeStroke) return;
      const pt = pointFromEvent(ev);
      if (!pt) return;
      this.activeStroke.points.push({ x: pt.x, y: pt.y });
      this._schedulePreview(root);
    });

    const endStroke = () => {
      this.activeStroke = null;
    };
    canvas?.addEventListener("pointerup", endStroke);
    canvas?.addEventListener("pointercancel", endStroke);
    canvas?.addEventListener("pointerleave", () => {
      if (brushCursor) brushCursor.hidden = true;
    });

    root.querySelector("[data-cutout-act='cancel']")?.addEventListener("click", ev => {
      ev.preventDefault();
      this.close();
    });

    root.querySelector("[data-cutout-act='save']")?.addEventListener("click", ev => {
      ev.preventDefault();
      this._save(root);
    });

    this._syncUI(root);
  }

  _setStatus(root, { visible = false, text = "", percent = null, showRetry = false } = {}) {
    const status = root.querySelector("[data-cutout-status]");
    const label = root.querySelector("[data-cutout-status-text]");
    const barWrap = root.querySelector("[data-cutout-progress]");
    const barFill = root.querySelector("[data-cutout-progress-fill]");
    const retryBtn = root.querySelector("[data-cutout-act='retry-ai']");
    if (!status) return;

    status.hidden = !visible;
    if (label) label.textContent = text;
    if (barWrap) barWrap.hidden = percent === null;
    if (barFill && percent !== null) barFill.style.width = `${Math.max(4, Math.min(100, percent))}%`;
    if (retryBtn) retryBtn.hidden = !showRetry;
  }

  _syncUI(root) {
    const isAi = this.mode === "ai";
    const stage = root.querySelector("[data-cutout-stage]");
    if (stage) {
      stage.dataset.bg = this.bgStyle;
      stage.dataset.mode = this.mode;
      stage.dataset.brush = this.brushTool;
      stage.classList.toggle("is-comparing", this.showOriginal);
    }

    root.querySelectorAll("[data-cutout-mode]").forEach(btn => {
      btn.classList.toggle("is-active", btn.dataset.cutoutMode === this.mode);
    });

    root.querySelectorAll("[data-cutout-bg]").forEach(btn => {
      btn.classList.toggle("is-active", btn.dataset.cutoutBg === this.bgStyle);
    });

    root.querySelectorAll("[data-cutout-brush]").forEach(btn => {
      btn.classList.toggle("is-active", btn.dataset.cutoutBrush === this.brushTool);
    });

    root.querySelector("[data-cutout-act='compare']")?.classList.toggle("is-active", this.showOriginal);

    const aiPanel = root.querySelector("[data-cutout-panel='ai']");
    const colorPanel = root.querySelector("[data-cutout-panel='color']");
    if (aiPanel) aiPanel.hidden = !isAi;
    if (colorPanel) colorPanel.hidden = isAi;

    const hintEl = root.querySelector("[data-cutout-hint]");
    if (hintEl) {
      hintEl.textContent = isAi ? t("cutoutAiHint") : t("cutoutHint");
    }

    // AI brush undo/clear
    const strokeCount = this.aiStrokes.length;
    const undoStrokeBtn = root.querySelector("[data-cutout-act='undo-stroke']");
    const clearStrokeBtn = root.querySelector("[data-cutout-act='clear-strokes']");
    if (undoStrokeBtn) undoStrokeBtn.disabled = strokeCount === 0;
    if (clearStrokeBtn) {
      clearStrokeBtn.disabled = strokeCount === 0;
      clearStrokeBtn.textContent = strokeCount
        ? game.i18n.format("TOM.Personas.cutoutClearStrokesCount", { count: strokeCount })
        : t("cutoutClearStrokes");
    }

    // Color mode seed undo/clear
    const seedCount = this.extraSeeds.length;
    const undoSeedBtn = root.querySelector("[data-cutout-act='undo-seed']");
    const clearSeedBtn = root.querySelector("[data-cutout-act='clear-seeds']");
    if (undoSeedBtn) undoSeedBtn.disabled = seedCount === 0;
    if (clearSeedBtn) {
      clearSeedBtn.disabled = seedCount === 0;
      clearSeedBtn.textContent = seedCount
        ? game.i18n.format("TOM.Personas.cutoutClearSeedsCount", { count: seedCount })
        : t("cutoutClearSeeds");
    }

    // Hide busy status overlay when switching to color mode
    if (!isAi && this.fullRgba) {
      this._setStatus(root, { visible: false });
    }

    const saveBtn = root.querySelector("[data-cutout-act='save']");
    if (saveBtn && !this.saving) {
      saveBtn.disabled = !this.fullRgba || (isAi && (!this.fullAiMask || this.aiBusy));
    }

    this._renderPins(root);
  }

  _renderPins(root) {
    const pinsLayer = root.querySelector("[data-cutout-pins]");
    const canvas = root.querySelector("[data-cutout-canvas]");
    if (!pinsLayer || !canvas) return;
    pinsLayer.innerHTML = "";
    if (this.mode !== "color" || this.showOriginal || !this.extraSeeds.length) return;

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
    this._setStatus(root, { visible: true, text: t("cutoutLoading") });

    if (!this.mediaPath || isVideoPath(this.mediaPath)) {
      this._setStatus(root, { visible: true, text: t("cutoutOnlyImages") });
      return;
    }

    try {
      const src = fileToSrc(this.mediaPath);
      const img = await loadImageForCanvas(src);
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!(w > 0 && h > 0)) throw new Error("Empty image");

      const fullCanvas = document.createElement("canvas");
      fullCanvas.width = w;
      fullCanvas.height = h;
      const fullCtx = fullCanvas.getContext("2d", { willReadFrequently: true });
      fullCtx.drawImage(img, 0, 0, w, h);
      this.fullCanvas = fullCanvas;
      this.fullWidth = w;
      this.fullHeight = h;
      this.fullRgba = fullCtx.getImageData(0, 0, w, h).data;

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

      // Paint original immediately behind overlay so window size settles smoothly.
      this._paintOriginal(root);
      this._syncUI(root);

      if (this.mode === "ai") {
        await this._runAiSegmentation(root);
      } else {
        this._setStatus(root, { visible: false });
        this._paintPreview(root);
      }
    } catch (error) {
      console.error(`[${MODULE_ID}] cutout image load failed`, error);
      this._setStatus(root, { visible: true, text: t("cutoutLoadError") });
    }
  }

  async _runAiSegmentation(root) {
    if (!this.fullCanvas || this.aiBusy) return;
    this.aiBusy = true;
    this.aiFailed = false;
    this._syncUI(root);

    const cached = isAiModelReady();
    this._setStatus(root, {
      visible: true,
      text: cached ? t("cutoutAiInfer") : t("cutoutAiLoadingLib"),
      percent: cached ? null : 5
    });

    try {
      const mask = await predictAiAlphaMask(this.fullCanvas, {
        onProgress: info => {
          if (this.closed || this.mode !== "ai") return;
          if (info.stage === "library") {
            this._setStatus(root, { visible: true, text: t("cutoutAiLoadingLib"), percent: 5 });
          } else if (info.stage === "model") {
            this._setStatus(root, {
              visible: true,
              text: game.i18n.format("TOM.Personas.cutoutAiDownloading", { percent: info.percent }),
              percent: Math.max(8, info.percent)
            });
          } else if (info.stage === "infer") {
            this._setStatus(root, { visible: true, text: t("cutoutAiInfer"), percent: null });
          }
        }
      });

      if (this.closed) return;
      this.fullAiMask = mask;
      this.previewAiMask = downsampleAlphaMask(mask, this.fullWidth, this.fullHeight, this.previewWidth, this.previewHeight);
      this.aiBusy = false;
      this._setStatus(root, { visible: false });
      this._syncUI(root);
      this._paintPreview(root);
    } catch (error) {
      console.error(`[${MODULE_ID}] AI cutout failed`, error);
      if (this.closed) return;
      this.aiBusy = false;
      this.aiFailed = true;
      this._syncUI(root);
      if (this.mode === "ai") {
        this._setStatus(root, {
          visible: true,
          text: t("cutoutAiError"),
          showRetry: true
        });
      }
    }
  }

  _paintOriginal(root) {
    const canvas = root.querySelector("[data-cutout-canvas]");
    if (!canvas || !this.previewRgba) return;
    const w = this.previewWidth;
    const h = this.previewHeight;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(this.previewRgba), w, h), 0, 0);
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
      ctx.putImageData(new ImageData(new Uint8ClampedArray(this.previewRgba), w, h), 0, 0);
      this._renderPins(root);
      return;
    }

    if (this.mode === "ai") {
      if (!this.previewAiMask) {
        this._paintOriginal(root);
        return;
      }
      const res = applyAiMask(this.previewRgba, this.previewAiMask, w, h, {
        edgeBias: this.edgeBias,
        decontaminate: this.aiDecontaminate,
        strokes: this.aiStrokes,
        trim: false
      });
      ctx.putImageData(new ImageData(res.data, res.width, res.height), 0, 0);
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
    ctx.putImageData(new ImageData(res.data, res.width, res.height), 0, 0);
    requestAnimationFrame(() => this._renderPins(root));
  }

  async _save(root) {
    if (this.saving || !this.fullRgba) return;
    if (this.mode === "ai" && !this.fullAiMask) return;
    this.saving = true;

    const saveBtn = root.querySelector("[data-cutout-act='save']");
    const origLabel = saveBtn?.innerHTML || "";
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> ${t("cutoutSaving")}`;
    }

    try {
      const res = this.mode === "ai"
        ? applyAiMask(this.fullRgba, this.fullAiMask, this.fullWidth, this.fullHeight, {
          edgeBias: this.edgeBias,
          decontaminate: this.aiDecontaminate,
          strokes: this.aiStrokes,
          trim: this.trim
        })
        : removeBackground(this.fullRgba, this.fullWidth, this.fullHeight, {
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
      outCanvas.getContext("2d").putImageData(new ImageData(res.data, res.width, res.height), 0, 0);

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
