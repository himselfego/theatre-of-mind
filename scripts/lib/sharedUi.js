export {
  IMAGE_EXT,
  VIDEO_EXT,
  MEDIA_EXT,
  isVideoPath,
  normPath,
  fileToSrc,
  nameFromPath,
  safeDecodeSegment,
  readMediaSize,
  preloadMedia,
  disposeVideo,
  thumbHTML,
  createThumbElement,
  bindHoverVideos
} from "./media.js";
import { MEDIA_EXT } from "./media.js";

export function localizeNs(ns) {
  return function t(key, data) {
    const loc = `${ns}.${key}`;
    return data ? game.i18n.format(loc, data) : game.i18n.localize(loc);
  };
}

export function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}

export function FilePickerClass() {
  return foundry.applications?.apps?.FilePicker?.implementation
    ?? foundry.applications?.apps?.FilePicker
    ?? globalThis.FilePicker;
}

export function pickFile({ type = "imagevideo", current = "", callback }) {
  const Picker = FilePickerClass();
  const open = (pickerType, onPath) => {
    const fp = new Picker({
      type: pickerType,
      current: current || "",
      callback: path => onPath(path, fp)
    });
    fp.render(true);
    return fp;
  };

  try {
    return open(type, callback);
  } catch {
    if (type === "folder") {
      return open("imagevideo", (path, fp) => {
        const dir = MEDIA_EXT.test(path) && path.includes("/")
          ? path.slice(0, path.lastIndexOf("/"))
          : path;
        callback(dir, fp);
      });
    }
    if (type === "imagevideo") {
      return open("image", callback);
    }
    throw new Error("FilePicker failed");
  }
}

export async function confirmDialog(content, title) {
  const DialogV2 = foundry.applications?.api?.DialogV2;
  return DialogV2.confirm({ window: { title }, content });
}

export async function promptText({ title, label, value = "" }) {
  const content = `<div class="form-group"><label>${escapeHTML(label)}</label><input type="text" name="value" value="${escapeHTML(value)}" autofocus></div>`;
  const DialogV2 = foundry.applications?.api?.DialogV2;
  const result = await DialogV2.prompt({
    window: { title },
    content,
    ok: {
      callback: (_event, button) => String(button.form.elements.value?.value ?? "").trim()
    }
  });
  return result == null ? null : String(result).trim();
}

export function contextMenu(element, selector, items) {
  const CM = foundry.applications?.ux?.ContextMenu?.implementation
    ?? foundry.applications?.ux?.ContextMenu
    ?? globalThis.ContextMenu;
  const root = element?.jquery ? element[0] : element;
  return new CM(root, selector, items, { jQuery: false, fixed: true });
}

export function menuItem({ label, icon, onClick, visible }) {
  const entry = { label, icon, onClick };
  if (visible !== undefined) entry.visible = visible;
  return entry;
}

export function parseTags(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map(t => String(t || "").trim()).filter(Boolean))];
  }
  return [...new Set(String(raw || "").split(/[,;]/).map(t => t.trim()).filter(Boolean))];
}

export function formatTags(tags) {
  return Array.isArray(tags) ? tags.join(", ") : "";
}

export function downloadJSON(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function pickJSONFile() {
  return new Promise(resolve => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      try {
        const text = await file.text();
        resolve(JSON.parse(text));
      } catch {
        resolve(false);
      }
    }, { once: true });
    input.click();
  });
}
