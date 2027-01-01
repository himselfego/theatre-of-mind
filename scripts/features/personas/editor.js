import { MODULE_ID } from "../../core/constants.js";
import { getSetting } from "../../settings.js";
import {
  escapeHTML,
  fileToSrc,
  formatTags,
  isVideoPath,
  nameFromPath,
  parseTags,
  pickFile,
  t
} from "./shared.js";
import {
  createPersona,
  folderSelectOptions,
  getLibrary,
  getPersona,
  updatePersona
} from "./store.js";
import { normalizeLookEyes } from "./blink.js";
import { PortraitBlinkApp } from "./blinkEditor.js";
import { disposeVideo } from "../../lib/media.js";

const ApplicationV2 = foundry.applications.api.ApplicationV2;
const HandlebarsApplicationMixin = foundry.applications.api.HandlebarsApplicationMixin;

export class PersonaEditorApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["tom-persona-editor"],
    position: { width: 720, height: "auto" },
    window: { resizable: true }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/personas/editor.hbs` }
  };

  constructor({ personaId = null, folderId = "" } = {}, options = {}) {
    super(foundry.utils.mergeObject({
      id: personaId ? `tom-persona-editor-${personaId}` : "tom-persona-editor-new",
      window: { title: personaId ? t("editorTitle") : t("editorTitleCreate") }
    }, options, { inplace: false }));
    this.personaId = personaId;
    this.folderId = folderId || "";
    this.previewMedia = "";
    this.lookEyesById = new Map();
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const library = getLibrary();
    const persona = this.personaId ? getPersona(this.personaId) : null;
    const folderId = persona ? (persona.folder || "") : this.folderId;
    const actorUuid = persona?.actorUuid || "";
    const actors = (game.actors?.contents ?? []).map(actor => ({
      uuid: actor.uuid,
      name: actor.name,
      selected: actor.uuid === actorUuid
    })).sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang || undefined, { sensitivity: "base" }));
    const boundFound = actors.some(actor => actor.uuid === actorUuid);

    const blinkSettingEnabled = !!getSetting("portraitBlinkEnabled", true);
    this.lookEyesById.clear();

    const looks = persona?.looks?.length
      ? persona.looks.map(look => {
        const eyes = normalizeLookEyes(look.eyes);
        if (eyes) this.lookEyesById.set(look.id, foundry.utils.duplicate(eyes));
        return {
          id: look.id,
          label: look.label || "",
          media: look.media || "",
          scale: look.scale ?? "",
          hasEyes: !!eyes,
          isDefault: look.id === persona.defaultLookId
        };
      })
      : [{
        id: foundry.utils.randomID(),
        label: "",
        media: "",
        scale: "",
        hasEyes: false,
        isDefault: true
      }];

    this.previewMedia = looks.find(l => l.isDefault)?.media || looks[0]?.media || "";

    const isPlayer = persona?.role === "player";
    const defaultRevealed = persona
      ? (isPlayer || !!persona.nameRevealed)
      : !getSetting("newPersonasUnknown", true);

    return {
      ...context,
      name: persona?.name ?? "",
      alias: persona?.alias ?? "",
      nameRevealed: defaultRevealed,
      isPlayer,
      actorUuid,
      brokenBind: !!(actorUuid && !boundFound),
      folders: folderSelectOptions(library, folderId),
      actors,
      scale: persona?.scale ?? 1,
      breathing: persona ? persona.breathing !== false : true,
      tags: formatTags(persona?.tags),
      blinkSettingEnabled,
      looks
    };
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    const root = this.element;

    root.querySelector("form")?.addEventListener("submit", event => {
      event.preventDefault();
      this._save(root);
    });

    const actorSelect = root.querySelector("[data-field='actorUuid']");
    const openSheetBtn = root.querySelector("[data-tom='open-sheet']");
    const isPlayerInput = root.querySelector("[data-field='isPlayer']");
    const nameRevealedInput = root.querySelector("[data-field='nameRevealed']");

    const syncPlayerRevealState = () => {
      if (!isPlayerInput || !nameRevealedInput) return;
      if (isPlayerInput.checked) {
        nameRevealedInput.checked = true;
        nameRevealedInput.disabled = true;
      } else {
        nameRevealedInput.disabled = false;
      }
    };
    isPlayerInput?.addEventListener("change", syncPlayerRevealState);
    syncPlayerRevealState();

    const syncSheetBtn = () => {
      if (!openSheetBtn || !actorSelect) return;
      const uuid = actorSelect.value;
      const isBroken = !!actorSelect.selectedOptions?.[0]?.dataset?.broken;
      openSheetBtn.hidden = !uuid;
      openSheetBtn.disabled = !uuid || isBroken;
    };
    actorSelect?.addEventListener("change", () => {
      syncSheetBtn();
      const uuid = actorSelect.value;
      if (!uuid) return;
      const actor = (game.actors?.contents ?? []).find(item => item.uuid === uuid);
      if (!actor) return;

      const nameInput = root.querySelector("[data-field='name']");
      if (nameInput && !nameInput.value.trim() && actor.name) {
        nameInput.value = actor.name;
      }

      const actorImg = String(actor.img || "").trim();
      const isDefaultIcon = !actorImg || actorImg.endsWith("mystery-man.svg");
      if (!isDefaultIcon) {
        const firstMediaInput = root.querySelector("[data-look-row] [data-look-field='media']");
        if (firstMediaInput && !firstMediaInput.value.trim()) {
          firstMediaInput.value = actorImg;
          this._syncPreview(root, actorImg);
        }
      }
    });
    syncSheetBtn();

    root.querySelector("[data-tom='clear-bind']")?.addEventListener("click", event => {
      event.preventDefault();
      if (actorSelect) {
        actorSelect.value = "";
        syncSheetBtn();
      }
    });

    openSheetBtn?.addEventListener("click", async event => {
      event.preventDefault();
      const uuid = actorSelect?.value;
      if (!uuid) return;
      const actor = await fromUuid(uuid);
      actor?.sheet?.render(true);
    });

    const range = root.querySelector("input[type='range'][data-field='scale']");
    const num = root.querySelector("input[data-sync='scale']");
    range?.addEventListener("input", () => { if (num) num.value = range.value; });
    num?.addEventListener("input", () => { if (range) range.value = num.value; });

    // Looks list delegation
    const looksList = root.querySelector("[data-looks-list]");
    looksList?.addEventListener("click", event => {
      const row = event.target.closest("[data-look-row]");
      if (!row) return;

      if (event.target.closest("[data-tom='pick-look-media']")) {
        event.preventDefault();
        const input = row.querySelector("[data-look-field='media']");
        pickFile({
          type: "imagevideo",
          current: input.value,
          callback: path => {
            const prev = input.value.trim();
            input.value = path;
            if (prev && prev !== path) this.lookEyesById.delete(row.dataset.lookRow);
            this._syncPreview(root, path);
            this._syncLookButtons(looksList);
            const nameInput = root.querySelector("[data-field='name']");
            if (path && !nameInput.value.trim()) nameInput.value = nameFromPath(path);
          }
        });
        return;
      }

      if (event.target.closest("[data-tom='blink-look']")) {
        event.preventDefault();
        const media = row.querySelector("[data-look-field='media']")?.value.trim() || "";
        if (!media) return ui.notifications.warn(t("needImage"));
        if (isVideoPath(media)) return ui.notifications.warn(t("blinkImagesOnly"));
        const lookId = row.dataset.lookRow;
        new PortraitBlinkApp({
          media,
          eyes: this.lookEyesById.get(lookId) || null,
          onApply: nextEyes => {
            if (nextEyes) this.lookEyesById.set(lookId, nextEyes);
            else this.lookEyesById.delete(lookId);
            this._syncLookButtons(looksList);
          }
        }).render({ force: true });
        return;
      }

      if (event.target.closest("[data-tom='remove-look']")) {
        event.preventDefault();
        const rows = looksList.querySelectorAll("[data-look-row]");
        if (rows.length <= 1) return;
        const wasDefault = row.querySelector("[data-look-default]")?.checked;
        this.lookEyesById.delete(row.dataset.lookRow);
        row.remove();
        if (wasDefault) {
          const firstRadio = looksList.querySelector("[data-look-default]");
          if (firstRadio) firstRadio.checked = true;
        }
        this._syncLookButtons(looksList);
        const activeMedia = looksList.querySelector("[data-look-default]:checked")
          ?.closest("[data-look-row]")
          ?.querySelector("[data-look-field='media']")?.value || "";
        this._syncPreview(root, activeMedia);
        return;
      }

      if (event.target.closest("[data-look-default]") || event.target.closest("[data-tom='preview-look']")) {
        const media = row.querySelector("[data-look-field='media']")?.value.trim() || "";
        this._syncPreview(root, media);
      }
    });

    looksList?.addEventListener("change", event => {
      const input = event.target.closest("[data-look-field='media']");
      if (input) {
        this._syncPreview(root, input.value.trim());
        this._syncLookButtons(looksList);
      }
    });

    root.querySelector("[data-tom='add-look']")?.addEventListener("click", event => {
      event.preventDefault();
      if (!looksList) return;
      const id = foundry.utils.randomID();
      const row = document.createElement("div");
      row.className = "tom-look-row";
      row.dataset.lookRow = id;
      row.innerHTML = this._lookRowHTML(id);
      looksList.appendChild(row);
      this._syncLookButtons(looksList);
      row.querySelector("[data-look-field='label']")?.focus();
    });

    this._syncLookButtons(looksList);
    this._syncPreview(root, this.previewMedia);
  }

  async close(options) {
    disposeVideo(this.element);
    return super.close(options);
  }

  _lookRowHTML(id) {
    const blinkBtn = getSetting("portraitBlinkEnabled", true)
      ? `<button type="button" class="tom-look-blink" data-tom="blink-look" title="${escapeHTML(t("blinkConfigure"))}"><i class="fas fa-eye"></i></button>`
      : "";
    return `
      <label class="tom-look-default" title="${escapeHTML(t("lookDefault"))}">
        <input type="radio" name="defaultLook" value="${escapeHTML(id)}" data-look-default>
      </label>
      <input type="text" data-look-field="label" placeholder="${escapeHTML(t("lookLabelPlaceholder"))}" value="">
      <div class="tom-persona-file tom-look-media">
        <input type="text" data-look-field="media" placeholder="${escapeHTML(t("mediaPlaceholder"))}" value="">
        <button type="button" data-tom="pick-look-media" title="${escapeHTML(t("image"))}">
          <i class="fas fa-file-image"></i>
        </button>
        ${blinkBtn}
      </div>
      <input type="number" class="tom-look-scale" data-look-field="scale" min="0.4" max="1.6" step="0.05" placeholder="1.0" title="${escapeHTML(t("lookScaleHint"))}" value="">
      <button type="button" class="tom-look-remove" data-tom="remove-look" title="${escapeHTML(t("delete"))}">
        <i class="fas fa-times"></i>
      </button>
    `;
  }

  _syncLookButtons(looksList) {
    if (!looksList) return;
    const rows = looksList.querySelectorAll("[data-look-row]");
    const single = rows.length <= 1;
    rows.forEach(row => {
      const btn = row.querySelector("[data-tom='remove-look']");
      if (btn) btn.disabled = single;
      const blinkBtn = row.querySelector("[data-tom='blink-look']");
      if (blinkBtn) {
        const media = row.querySelector("[data-look-field='media']")?.value.trim() || "";
        const disabled = !media || isVideoPath(media);
        const hasEyes = !disabled && this.lookEyesById.has(row.dataset.lookRow);
        blinkBtn.disabled = disabled;
        blinkBtn.classList.toggle("is-active", hasEyes);
      }
    });
  }

  _syncPreview(root, path) {
    const preview = root.querySelector("[data-preview]");
    const empty = root.querySelector("[data-preview-empty]");
    if (!preview) return;
    disposeVideo(preview);
    preview.querySelectorAll("img, video").forEach(el => el.remove());

    const trimmed = String(path || "").trim();
    if (!trimmed) {
      if (empty) empty.hidden = false;
      return;
    }

    if (empty) empty.hidden = true;
    const src = fileToSrc(trimmed);
    if (isVideoPath(trimmed)) {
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
    if (!name) return ui.notifications.warn(t("needName"));

    const lookRows = Array.from(root.querySelectorAll("[data-look-row]"));
    let defaultLookId = "";
    const looks = [];
    for (const row of lookRows) {
      const id = row.dataset.lookRow || foundry.utils.randomID();
      const label = row.querySelector("[data-look-field='label']")?.value.trim() || "";
      const media = row.querySelector("[data-look-field='media']")?.value.trim() || "";
      const scaleText = row.querySelector("[data-look-field='scale']")?.value.trim() || "";
      const scaleNum = scaleText ? Number(scaleText) : null;
      const isDefault = !!row.querySelector("[data-look-default]")?.checked;
      if (!media) continue;
      if (isDefault) defaultLookId = id;
      looks.push({
        id,
        label,
        media,
        scale: Number.isFinite(scaleNum) && scaleNum > 0 ? scaleNum : null,
        eyes: isVideoPath(media) ? null : normalizeLookEyes(this.lookEyesById.get(id))
      });
    }

    if (!looks.length) return ui.notifications.warn(t("needImage"));
    if (!defaultLookId || !looks.some(l => l.id === defaultLookId)) {
      defaultLookId = looks[0].id;
    }

    const scaleInput = Number(root.querySelector("input[data-sync='scale']")?.value ?? 1);
    const payload = {
      name,
      alias: root.querySelector("[data-field='alias']")?.value.trim() || "",
      nameRevealed: !!root.querySelector("[data-field='nameRevealed']")?.checked,
      folder: root.querySelector("[data-field='folder']")?.value || "",
      role: root.querySelector("[data-field='isPlayer']")?.checked ? "player" : "npc",
      actorUuid: root.querySelector("[data-field='actorUuid']")?.value || "",
      scale: Number.isFinite(scaleInput) && scaleInput > 0 ? scaleInput : 1,
      breathing: !!root.querySelector("[data-field='breathing']")?.checked,
      tags: parseTags(root.querySelector("[data-field='tags']")?.value || ""),
      defaultLookId,
      looks
    };

    if (this.personaId) {
      await updatePersona(this.personaId, payload);
      ui.notifications.info(t("saved"));
    } else {
      await createPersona(payload);
      ui.notifications.info(t("created"));
    }
    this.close();
  }
}
