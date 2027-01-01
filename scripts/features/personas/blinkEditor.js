import { MODULE_ID } from "../../core/constants.js";
import { fileToSrc, t } from "./shared.js";
import { detectPortraitAnatomy } from "../stage/livingPortrait.js";
import {
  buildEyeSkinProfiles,
  defaultEyesFromAnatomy,
  normalizeLookEyes,
  renderBlink2D
} from "./blink.js";

const ApplicationV2 = foundry.applications.api.ApplicationV2;
const HandlebarsApplicationMixin = foundry.applications.api.HandlebarsApplicationMixin;

export class PortraitBlinkApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["tom-blink-dialog"],
    position: { width: 640, height: "auto" },
    window: { resizable: true }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/personas/blink.hbs` }
  };

  constructor({ media = "", eyes = null, onApply = null } = {}, options = {}) {
    super(foundry.utils.mergeObject({
      id: `tom-blink-editor-${foundry.utils.randomID()}`,
      window: { title: t("blinkEditorTitle") }
    }, options, { inplace: false }));
    this.media = String(media || "").trim();
    this.initialEyes = normalizeLookEyes(eyes);
    this.eyes = this.initialEyes ? foundry.utils.duplicate(this.initialEyes) : null;
    this.defaultEyes = null;
    this.onApply = typeof onApply === "function" ? onApply : null;

    this.editMode = true;
    this.zoom = 4.0;
    this.panX = 0;
    this.panY = 0;
    this.focusX = 0.5;
    this.focusY = 0.24;
    this.manualBlink = 0;
    this.ready = false;
    this.imgW = 0;
    this.imgH = 0;
    this.baseCanvas = null;
    this.baseData = null;
    this.skinProfiles = [];
    this.dragState = null;
    this.panDrag = null;
    this.blinkQueue = [];
    this.rafId = null;
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    const root = this.element;
    this._root = root;
    this._stageEl = root.querySelector("[data-blink-stage]");
    this._wrapEl = root.querySelector("[data-blink-wrap]");
    this._canvas = root.querySelector("[data-blink-canvas]");
    this._ctx = this._canvas?.getContext("2d", { willReadFrequently: true });
    this._svg = root.querySelector("[data-blink-overlay]");
    this._loadingEl = root.querySelector("[data-blink-loading]");
    this._tipEl = root.querySelector("[data-blink-tip]");

    root.querySelector("[data-tom='mode-edit']")?.addEventListener("click", () => {
      this._centerOnEyes();
      this._setEditMode(true);
    });
    root.querySelector("[data-tom='mode-stage']")?.addEventListener("click", () => this._setEditMode(false));
    root.querySelector("[data-tom='test-blink']")?.addEventListener("click", () => this._triggerBlink());
    root.querySelector("[data-tom='reset-ovals']")?.addEventListener("click", () => {
      if (!this.defaultEyes) return;
      this.eyes = foundry.utils.duplicate(this.defaultEyes);
      this._centerOnEyes();
      this._rebuildProfiles();
      this._applyZoomTransform();
      this._renderOverlay();
      this._triggerBlink();
    });

    const zoomInput = root.querySelector("[data-blink-zoom]");
    zoomInput?.addEventListener("input", () => {
      this.zoom = Math.max(1.5, Math.min(7, Number(zoomInput.value) || 4));
      if (!this.editMode) this._setEditMode(true);
      this._syncZoomControls();
      this._applyZoomTransform();
      this._renderOverlay();
    });

    // Smooth mouse-wheel zoom directly over the face editor stage
    this._stageEl?.addEventListener("wheel", event => {
      if (!this.ready) return;
      event.preventDefault();
      if (!this.editMode) this._setEditMode(true);
      const step = event.deltaY < 0 ? 0.5 : -0.5;
      this.zoom = Math.max(1.5, Math.min(7, Math.round((this.zoom + step) * 4) / 4));
      this._syncZoomControls();
      this._applyZoomTransform();
      this._renderOverlay();
    }, { passive: false });

    const manualInput = root.querySelector("[data-blink-manual]");
    const manualLabel = root.querySelector("[data-blink-manual-label]");
    manualInput?.addEventListener("input", () => {
      this.manualBlink = Number(manualInput.value) || 0;
      if (manualLabel) manualLabel.textContent = `${Math.round(this.manualBlink * 100)}%`;
      if (this.ready) renderBlink2D(this._ctx, this.baseCanvas, this.imgW, this.imgH, this.eyes, this.skinProfiles, this.manualBlink);
    });

    root.querySelector("[data-tom='clear-blink']")?.addEventListener("click", () => {
      this.onApply?.(null);
      this.close();
    });

    root.querySelector("[data-tom='save-blink']")?.addEventListener("click", () => {
      this.onApply?.(normalizeLookEyes(this.eyes));
      this.close();
    });

    this._bindOvalDrag();
    this._loadPortrait();
  }

  async close(options) {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.dragState = null;
    return super.close(options);
  }

  _centerOnEyes() {
    if (!this.eyes || this.eyes.length !== 2) return;
    this.focusX = (this.eyes[0].x + this.eyes[1].x) * 0.5;
    this.focusY = (this.eyes[0].y + this.eyes[1].y) * 0.5;
    this.panX = 0;
    this.panY = 0;
  }

  _syncZoomControls() {
    const input = this._root?.querySelector("[data-blink-zoom]");
    const label = this._root?.querySelector("[data-blink-zoom-label]");
    const row = this._root?.querySelector("[data-blink-zoom-row]");
    if (input) input.value = String(this.zoom);
    if (label) label.textContent = `${this.zoom.toFixed(1)}×`;
    if (row) row.hidden = !this.editMode;
  }

  _applyZoomTransform() {
    if (!this._wrapEl) return;
    if (!this.editMode) {
      this._wrapEl.style.transformOrigin = "50% 50%";
      this._wrapEl.style.transform = "none";
      return;
    }
    const ox = this.focusX * 100;
    const oy = this.focusY * 100;
    const tx = (0.5 - this.focusX) * 100;
    const ty = (0.5 - this.focusY) * 100;
    this._wrapEl.style.transformOrigin = `${ox.toFixed(2)}% ${oy.toFixed(2)}%`;
    this._wrapEl.style.transform = `translate(calc(${tx.toFixed(2)}% + ${this.panX.toFixed(1)}px), calc(${ty.toFixed(2)}% + ${this.panY.toFixed(1)}px)) scale(${this.zoom.toFixed(2)})`;
  }

  _setEditMode(on) {
    this.editMode = !!on;
    this._stageEl?.classList.toggle("is-zoomed", this.editMode);
    this._root?.querySelector("[data-tom='mode-edit']")?.classList.toggle("is-active", this.editMode);
    this._root?.querySelector("[data-tom='mode-stage']")?.classList.toggle("is-active", !this.editMode);
    if (this._tipEl) this._tipEl.hidden = !this.editMode;
    this._syncZoomControls();
    this._applyZoomTransform();
    this._renderOverlay();
    if (!this.editMode) this._triggerBlink();
  }

  _triggerBlink() {
    const now = performance.now();
    this.blinkQueue = [{ start: now, close: 62, hold: 30, open: 118 }];
    if (this.manualBlink > 0) {
      this.manualBlink = 0;
      const input = this._root?.querySelector("[data-blink-manual]");
      const label = this._root?.querySelector("[data-blink-manual-label]");
      if (input) input.value = "0";
      if (label) label.textContent = "0%";
    }
  }

  _loadPortrait() {
    const src = fileToSrc(this.media);
    if (!src) {
      if (this._loadingEl) this._loadingEl.textContent = t("needImage");
      return;
    }

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (!this._canvas?.isConnected) return;
      const nw = Math.max(2, img.naturalWidth || img.width);
      const nh = Math.max(2, img.naturalHeight || img.height);
      const scale = Math.min(1, 1024 / Math.max(nw, nh));
      this.imgW = Math.max(4, Math.round(nw * scale));
      this.imgH = Math.max(4, Math.round(nh * scale));

      this._canvas.width = this.imgW;
      this._canvas.height = this.imgH;
      if (this._wrapEl) this._wrapEl.style.aspectRatio = String(this.imgW / this.imgH);
      this._svg?.setAttribute("viewBox", `0 0 ${this.imgW} ${this.imgH}`);

      this.baseCanvas = document.createElement("canvas");
      this.baseCanvas.width = this.imgW;
      this.baseCanvas.height = this.imgH;
      const bCtx = this.baseCanvas.getContext("2d", { willReadFrequently: true });
      bCtx.drawImage(img, 0, 0, this.imgW, this.imgH);

      try {
        this.baseData = bCtx.getImageData(0, 0, this.imgW, this.imgH).data;
      } catch {
        if (this._loadingEl) this._loadingEl.textContent = t("blinkCorsError");
        return;
      }

      // Detect portrait face center so the zoomed modal opens directly on the eyes!
      const probeW = 120;
      const probeH = Math.max(60, Math.round(probeW * (this.imgH / this.imgW)));
      const pC = document.createElement("canvas");
      pC.width = probeW;
      pC.height = probeH;
      const pCtx = pC.getContext("2d", { willReadFrequently: true });
      pCtx.drawImage(this.baseCanvas, 0, 0, probeW, probeH);
      const anatomy = detectPortraitAnatomy(pCtx.getImageData(0, 0, probeW, probeH).data, probeW, probeH);
      this.defaultEyes = defaultEyesFromAnatomy(anatomy, this.imgW / this.imgH);
      if (!this.eyes) this.eyes = foundry.utils.duplicate(this.defaultEyes);

      // Auto-pick a generous macro zoom based on inter-eye distance so tall 3/4 portraits zoom right onto the eyes!
      const eyeDist = Math.max(0.06, Math.hypot(this.eyes[1].x - this.eyes[0].x, this.eyes[1].y - this.eyes[0].y));
      this.zoom = Math.max(2.5, Math.min(5.5, Math.round((0.40 / eyeDist) * 4) / 4));
      this._centerOnEyes();

      this.ready = true;
      if (this._loadingEl) this._loadingEl.hidden = true;
      this._syncZoomControls();
      this._applyZoomTransform();
      this._rebuildProfiles();
      this._renderOverlay();
      this._triggerBlink();
      this._startLoop();
    };
    img.onerror = () => {
      if (this._loadingEl) this._loadingEl.textContent = t("blinkLoadError");
    };
    img.src = src;
  }

  _rebuildProfiles() {
    if (!this.ready || !this.baseData || !this.eyes) return;
    this.skinProfiles = buildEyeSkinProfiles(this.baseData, this.imgW, this.imgH, this.eyes, 32);
  }

  _renderOverlay() {
    if (!this._svg) return;
    this._svg.classList.toggle("is-editable", this.editMode);
    if (!this.editMode || !this.ready || !this.eyes) {
      this._svg.innerHTML = "";
      return;
    }

    // Keep handles & strokes visually crisp and constant on screen at any zoom (1.5x..7x)!
    const zoomScale = this.editMode ? Math.max(1, this.zoom) : 1;
    const baseUnit = this.imgW / 180;
    const handleR = Math.max(1.1, (baseUnit * 2.1) / zoomScale);
    const ovalStroke = Math.max(0.35, (baseUnit * 0.65) / zoomScale);
    const axisStroke = Math.max(0.25, (baseUnit * 0.42) / zoomScale);
    const handleStroke = Math.max(0.3, (baseUnit * 0.48) / zoomScale);
    const dashLen = Math.max(0.8, (baseUnit * 1.1) / zoomScale);

    this._svg.innerHTML = this.eyes.map((eye, idx) => {
      const cx = eye.x * this.imgW;
      const cy = eye.y * this.imgH;
      const rx = eye.rx * this.imgW;
      const ry = eye.ry * this.imgH;
      const deg = (eye.angle * 180) / Math.PI;
      return `
        <g transform="translate(${cx.toFixed(2)}, ${cy.toFixed(2)}) rotate(${deg.toFixed(2)})">
          <ellipse class="tom-eye-oval" cx="0" cy="0" rx="${rx.toFixed(2)}" ry="${ry.toFixed(2)}" style="stroke-width:${ovalStroke.toFixed(2)}" data-eye="${idx}" data-handle="move" />
          <line class="tom-eye-axis" x1="${(-rx).toFixed(2)}" y1="0" x2="${rx.toFixed(2)}" y2="0" style="stroke-width:${axisStroke.toFixed(2)};stroke-dasharray:${dashLen.toFixed(2)} ${dashLen.toFixed(2)}" />
          <line class="tom-eye-axis" x1="0" y1="${(-ry).toFixed(2)}" x2="0" y2="${ry.toFixed(2)}" style="stroke-width:${axisStroke.toFixed(2)};stroke-dasharray:${dashLen.toFixed(2)} ${dashLen.toFixed(2)}" />
          <circle class="tom-eye-handle is-rot" cx="${rx.toFixed(2)}" cy="0" r="${handleR.toFixed(2)}" style="stroke-width:${handleStroke.toFixed(2)}" data-eye="${idx}" data-handle="rx-right" />
          <circle class="tom-eye-handle is-rot" cx="${(-rx).toFixed(2)}" cy="0" r="${handleR.toFixed(2)}" style="stroke-width:${handleStroke.toFixed(2)}" data-eye="${idx}" data-handle="rx-left" />
          <circle class="tom-eye-handle is-ry" cx="0" cy="${(-ry).toFixed(2)}" r="${handleR.toFixed(2)}" style="stroke-width:${handleStroke.toFixed(2)}" data-eye="${idx}" data-handle="ry-top" />
          <circle class="tom-eye-handle is-ry" cx="0" cy="${ry.toFixed(2)}" r="${handleR.toFixed(2)}" style="stroke-width:${handleStroke.toFixed(2)}" data-eye="${idx}" data-handle="ry-bot" />
        </g>
      `;
    }).join("");
  }

  _clientToImageXY(clientX, clientY) {
    const rect = this._svg.getBoundingClientRect();
    return {
      ix: ((clientX - rect.left) / Math.max(1, rect.width)) * this.imgW,
      iy: ((clientY - rect.top) / Math.max(1, rect.height)) * this.imgH
    };
  }

  _bindOvalDrag() {
    if (!this._svg) return;
    this._svg.addEventListener("pointerdown", event => {
      if (!this.editMode || !this.ready || !this.eyes) return;
      const target = event.target.closest("[data-handle]");
      if (!target) {
        // Dragging empty background pans the zoomed view smoothly!
        event.preventDefault();
        this._svg.setPointerCapture?.(event.pointerId);
        this.panDrag = {
          startX: event.clientX,
          startY: event.clientY,
          origPanX: this.panX,
          origPanY: this.panY
        };
        this._wrapEl?.classList.add("is-panning");
        return;
      }
      event.preventDefault();
      this._svg.setPointerCapture?.(event.pointerId);
      const eyeIdx = Number(target.dataset.eye);
      const handle = target.dataset.handle;
      const pt = this._clientToImageXY(event.clientX, event.clientY);
      this.dragState = {
        eyeIdx,
        handle,
        startIx: pt.ix,
        startIy: pt.iy,
        orig: { ...this.eyes[eyeIdx] }
      };
    });

    this._svg.addEventListener("pointermove", event => {
      if (this.panDrag) {
        event.preventDefault();
        this.panX = this.panDrag.origPanX + (event.clientX - this.panDrag.startX);
        this.panY = this.panDrag.origPanY + (event.clientY - this.panDrag.startY);
        this._applyZoomTransform();
        return;
      }
      if (!this.dragState) return;
      event.preventDefault();
      const pt = this._clientToImageXY(event.clientX, event.clientY);
      const eye = this.eyes[this.dragState.eyeIdx];
      const o = this.dragState.orig;
      const cx = o.x * this.imgW;
      const cy = o.y * this.imgH;

      if (this.dragState.handle === "move") {
        eye.x = Math.max(0.04, Math.min(0.96, o.x + (pt.ix - this.dragState.startIx) / this.imgW));
        eye.y = Math.max(0.04, Math.min(0.96, o.y + (pt.iy - this.dragState.startIy) / this.imgH));
      } else if (this.dragState.handle === "rx-right" || this.dragState.handle === "rx-left") {
        const dx = pt.ix - cx;
        const dy = pt.iy - cy;
        const dist = Math.max(5, Math.hypot(dx, dy));
        eye.rx = Math.max(0.01, Math.min(0.14, dist / this.imgW));
        let ang = Math.atan2(dy, dx);
        if (this.dragState.handle === "rx-left") ang += Math.PI;
        while (ang > Math.PI / 2) ang -= Math.PI;
        while (ang < -Math.PI / 2) ang += Math.PI;
        eye.angle = Math.max(-0.6, Math.min(0.6, ang));
      } else if (this.dragState.handle === "ry-top" || this.dragState.handle === "ry-bot") {
        const dx = pt.ix - cx;
        const dy = pt.iy - cy;
        const perp = Math.abs(-dx * Math.sin(eye.angle) + dy * Math.cos(eye.angle));
        eye.ry = Math.max(0.004, Math.min(0.08, perp / this.imgH));
      }

      this._renderOverlay();
    });

    const finish = () => {
      if (this.panDrag) {
        this.panDrag = null;
        this._wrapEl?.classList.remove("is-panning");
        return;
      }
      if (!this.dragState) return;
      this.dragState = null;
      this._rebuildProfiles();
      if (this.manualBlink > 0) {
        renderBlink2D(this._ctx, this.baseCanvas, this.imgW, this.imgH, this.eyes, this.skinProfiles, this.manualBlink);
      } else {
        this._triggerBlink();
      }
    };
    this._svg.addEventListener("pointerup", finish);
    this._svg.addEventListener("pointercancel", finish);
  }

  _evalQueue(now) {
    if (this.manualBlink > 0.001) return this.manualBlink;
    let val = 0;
    this.blinkQueue = this.blinkQueue.filter(b => now <= b.start + b.close + b.hold + b.open + 20);
    for (const b of this.blinkQueue) {
      const dt = now - b.start;
      if (dt < 0) continue;
      if (dt < b.close) {
        const u = dt / b.close;
        val = Math.max(val, u * u * (3 - 2 * u));
      } else if (dt < b.close + b.hold) {
        val = 1.0;
      } else {
        const u = Math.min(1, (dt - b.close - b.hold) / b.open);
        val = Math.max(val, 1.0 - (1 - Math.pow(1 - u, 2.2)));
      }
    }
    return val;
  }

  _startLoop() {
    if (this.rafId !== null) return;
    let nextAuto = performance.now() + 2600;
    const step = now => {
      this.rafId = null;
      if (!this._canvas?.isConnected) return;
      if (this.ready && !this.dragState) {
        if (this.manualBlink === 0 && !this.blinkQueue.length && now >= nextAuto) {
          this._triggerBlink();
          nextAuto = now + 2600 + Math.random() * 2600;
        }
        renderBlink2D(this._ctx, this.baseCanvas, this.imgW, this.imgH, this.eyes, this.skinProfiles, this._evalQueue(now));
      }
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }
}
