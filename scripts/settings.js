import { EVENTS, MODULE_ID } from "./core/constants.js";
import { applyDisplayFont, displayFontChoices } from "./features/displayFont.js";

export function getSetting(key, fallback) {
  try {
    const value = game.settings.get(MODULE_ID, key);
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

export function setSetting(key, value) {
  try {
    return game.settings.set(MODULE_ID, key, value);
  } catch {
    return Promise.resolve();
  }
}

function emitSettingChange(key) {
  Hooks.callAll(EVENTS.SETTINGS_CHANGED, key);
}

export function applyPerformanceModeClass() {
  document.body?.classList.toggle("tom-performance-mode", !!getSetting("performanceMode", false));
}

const SETTINGS_GROUPS = [
  {
    id: "client",
    keys: [
      "hidePortraits",
      "performanceMode",
      "portraitNameFontSize",
      "locationTitleTopOffset"
    ]
  },
  {
    id: "stage",
    keys: [
      "portraitHeight",
      "portraitNamesMode",
      "newPersonasUnknown",
      "cameraFocusZoom",
      "stageBackdropDim",
      "portraitFocusBlur",
      "portraitBreathingEnabled",
      "portraitDepthMode",
      "portraitBlinkEnabled",
      "locationLightingEnabled",
      "portraitGrounding",
      "playerDimButton",
      "lockPlayerTheatreUi",
      "locationTransition",
      "locationTitleMode"
    ]
  },
  {
    id: "typography",
    keys: [
      "displayFont",
      "displayFontCustom"
    ]
  }
];

function escapeAttributeValue(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function getRenderedSettingsElement(app, htmlOrElement) {
  if (htmlOrElement?.jquery) return htmlOrElement[0];
  if (htmlOrElement instanceof HTMLElement) return htmlOrElement;
  if (app?.element?.jquery) return app.element[0];
  if (app?.element instanceof HTMLElement) return app.element;
  return null;
}

function findSettingsRow(root, key) {
  const fullKey = `${MODULE_ID}.${key}`;
  const escaped = escapeAttributeValue(fullKey);
  const target = root.querySelector([
    `[name="${escaped}"]`,
    `[id="${escaped}"]`,
    `[data-key="${escaped}"]`,
    `[data-setting="${escaped}"]`,
    `[data-setting-key="${escaped}"]`,
    `[data-setting-id="${escaped}"]`
  ].join(","));
  return target?.closest(".form-group, .form-group-stacked, li, .setting") ?? target?.parentElement ?? null;
}

function makeSettingsGroupHeader(groupId) {
  const header = document.createElement("div");
  header.className = "tom-settings-heading";
  header.dataset.groupId = groupId;

  const title = document.createElement("h3");
  title.textContent = game.i18n.localize(`TOM.SettingsGroups.${groupId}.title`);
  header.appendChild(title);

  const hintKey = `TOM.SettingsGroups.${groupId}.hint`;
  const hint = game.i18n.localize(hintKey);
  if (hint && hint !== hintKey) {
    const description = document.createElement("p");
    description.textContent = hint;
    header.appendChild(description);
  }
  return header;
}

function organizeSettingsConfig(app, htmlOrElement) {
  const root = getRenderedSettingsElement(app, htmlOrElement);
  if (!root) return;

  const anyRow = SETTINGS_GROUPS.flatMap(g => g.keys).some(k => !!findSettingsRow(root, k));
  if (!anyRow) return;

  root.querySelectorAll(".tom-settings-heading").forEach(el => el.remove());

  for (const group of SETTINGS_GROUPS) {
    const rows = group.keys.map(k => findSettingsRow(root, k)).filter(Boolean);
    if (!rows.length) continue;
    const container = rows[0].parentElement;
    if (!container) continue;

    const header = makeSettingsGroupHeader(group.id);
    container.insertBefore(header, rows[0]);

    let marker = header;
    for (const row of rows) {
      if (row.parentElement !== container) continue;
      marker.after(row);
      marker = row;
    }
  }
}

Hooks.once("init", () => {
  const reg = (key, data) => game.settings.register(MODULE_ID, key, {
    requiresReload: false,
    ...data
  });

  // === Client settings ===
  reg("hidePortraits", {
    name: game.i18n.localize("TOM.Settings.hidePortraits.name"),
    hint: game.i18n.localize("TOM.Settings.hidePortraits.hint"),
    scope: "client",
    config: true,
    type: Boolean,
    default: false,
    onChange: () => emitSettingChange("hidePortraits")
  });

  reg("performanceMode", {
    name: game.i18n.localize("TOM.Settings.performanceMode.name"),
    hint: game.i18n.localize("TOM.Settings.performanceMode.hint"),
    scope: "client",
    config: true,
    type: Boolean,
    default: false,
    onChange: () => {
      applyPerformanceModeClass();
      emitSettingChange("performanceMode");
    }
  });

  reg("portraitNameFontSize", {
    name: game.i18n.localize("TOM.Settings.portraitNameFontSize.name"),
    hint: game.i18n.localize("TOM.Settings.portraitNameFontSize.hint"),
    scope: "client",
    config: true,
    type: Number,
    default: 22,
    range: { min: 12, max: 44, step: 1 },
    onChange: () => emitSettingChange("portraitNameFontSize")
  });

  reg("locationTitleTopOffset", {
    name: game.i18n.localize("TOM.Settings.locationTitleTopOffset.name"),
    hint: game.i18n.localize("TOM.Settings.locationTitleTopOffset.hint"),
    scope: "client",
    config: true,
    type: Number,
    default: 32,
    range: { min: 0, max: 400, step: 2 },
    onChange: () => emitSettingChange("locationTitleTopOffset")
  });

  // === World stage settings ===
  reg("portraitHeight", {
    name: game.i18n.localize("TOM.Settings.portraitHeight.name"),
    hint: game.i18n.localize("TOM.Settings.portraitHeight.hint"),
    scope: "world",
    config: true,
    type: Number,
    default: 0.82,
    range: { min: 0.45, max: 0.95, step: 0.01 },
    onChange: () => emitSettingChange("portraitHeight")
  });

  reg("portraitNamesMode", {
    name: game.i18n.localize("TOM.Settings.portraitNamesMode.name"),
    hint: game.i18n.localize("TOM.Settings.portraitNamesMode.hint"),
    scope: "world",
    config: true,
    type: String,
    choices: {
      hover: game.i18n.localize("TOM.Settings.portraitNamesMode.hover"),
      always: game.i18n.localize("TOM.Settings.portraitNamesMode.always"),
      none: game.i18n.localize("TOM.Settings.portraitNamesMode.none")
    },
    default: "hover",
    onChange: () => emitSettingChange("portraitNamesMode")
  });

  reg("newPersonasUnknown", {
    name: game.i18n.localize("TOM.Settings.newPersonasUnknown.name"),
    hint: game.i18n.localize("TOM.Settings.newPersonasUnknown.hint"),
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => emitSettingChange("newPersonasUnknown")
  });

  reg("cameraFocusZoom", {
    name: game.i18n.localize("TOM.Settings.cameraFocusZoom.name"),
    hint: game.i18n.localize("TOM.Settings.cameraFocusZoom.hint"),
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => emitSettingChange("cameraFocusZoom")
  });

  reg("stageBackdropDim", {
    name: game.i18n.localize("TOM.Settings.stageBackdropDim.name"),
    hint: game.i18n.localize("TOM.Settings.stageBackdropDim.hint"),
    scope: "world",
    config: true,
    type: Number,
    default: 0.25,
    range: { min: 0, max: 0.7, step: 0.05 },
    onChange: () => emitSettingChange("stageBackdropDim")
  });

  reg("portraitFocusBlur", {
    name: game.i18n.localize("TOM.Settings.portraitFocusBlur.name"),
    hint: game.i18n.localize("TOM.Settings.portraitFocusBlur.hint"),
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => emitSettingChange("portraitFocusBlur")
  });

  reg("portraitBreathingEnabled", {
    name: game.i18n.localize("TOM.Settings.portraitBreathingEnabled.name"),
    hint: game.i18n.localize("TOM.Settings.portraitBreathingEnabled.hint"),
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => emitSettingChange("portraitBreathingEnabled")
  });

  reg("portraitDepthMode", {
    name: game.i18n.localize("TOM.Settings.portraitDepthMode.name"),
    hint: game.i18n.localize("TOM.Settings.portraitDepthMode.hint"),
    scope: "world",
    config: true,
    type: String,
    choices: {
      auto: game.i18n.localize("TOM.Settings.portraitDepthMode.auto"),
      mouse: game.i18n.localize("TOM.Settings.portraitDepthMode.mouse"),
      off: game.i18n.localize("TOM.Settings.portraitDepthMode.off")
    },
    default: "auto",
    onChange: () => emitSettingChange("portraitDepthMode")
  });

  reg("portraitBlinkEnabled", {
    name: game.i18n.localize("TOM.Settings.portraitBlinkEnabled.name"),
    hint: game.i18n.localize("TOM.Settings.portraitBlinkEnabled.hint"),
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => emitSettingChange("portraitBlinkEnabled")
  });

  reg("locationLightingEnabled", {
    name: game.i18n.localize("TOM.Settings.locationLightingEnabled.name"),
    hint: game.i18n.localize("TOM.Settings.locationLightingEnabled.hint"),
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => emitSettingChange("locationLightingEnabled")
  });

  reg("portraitGrounding", {
    name: game.i18n.localize("TOM.Settings.portraitGrounding.name"),
    hint: game.i18n.localize("TOM.Settings.portraitGrounding.hint"),
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => emitSettingChange("portraitGrounding")
  });

  reg("playerDimButton", {
    name: game.i18n.localize("TOM.Settings.playerDimButton.name"),
    hint: game.i18n.localize("TOM.Settings.playerDimButton.hint"),
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => emitSettingChange("playerDimButton")
  });

  reg("lockPlayerTheatreUi", {
    name: game.i18n.localize("TOM.Settings.lockPlayerTheatreUi.name"),
    hint: game.i18n.localize("TOM.Settings.lockPlayerTheatreUi.hint"),
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => emitSettingChange("lockPlayerTheatreUi")
  });

  reg("locationTransition", {
    name: game.i18n.localize("TOM.Settings.locationTransition.name"),
    hint: game.i18n.localize("TOM.Settings.locationTransition.hint"),
    scope: "world",
    config: true,
    type: String,
    choices: {
      wind: game.i18n.localize("TOM.Settings.locationTransition.wind"),
      fade: game.i18n.localize("TOM.Settings.locationTransition.fade"),
      cut: game.i18n.localize("TOM.Settings.locationTransition.cut")
    },
    default: "wind",
    onChange: () => emitSettingChange("locationTransition")
  });

  reg("locationTitleMode", {
    name: game.i18n.localize("TOM.Settings.locationTitleMode.name"),
    hint: game.i18n.localize("TOM.Settings.locationTitleMode.hint"),
    scope: "world",
    config: true,
    type: String,
    choices: {
      always: game.i18n.localize("TOM.Settings.locationTitleMode.always"),
      autoHide: game.i18n.localize("TOM.Settings.locationTitleMode.autoHide"),
      hidden: game.i18n.localize("TOM.Settings.locationTitleMode.hidden")
    },
    default: "always",
    onChange: () => emitSettingChange("locationTitleMode")
  });

  // === Typography ===
  reg("displayFont", {
    name: game.i18n.localize("TOM.Settings.displayFont.name"),
    hint: game.i18n.localize("TOM.Settings.displayFont.hint"),
    scope: "world",
    config: true,
    type: String,
    choices: displayFontChoices(),
    default: "cormorant",
    onChange: () => applyDisplayFont()
  });

  reg("displayFontCustom", {
    name: game.i18n.localize("TOM.Settings.displayFontCustom.name"),
    hint: game.i18n.localize("TOM.Settings.displayFontCustom.hint"),
    scope: "world",
    config: true,
    type: String,
    default: "",
    onChange: () => applyDisplayFont()
  });
});

Hooks.once("ready", () => {
  applyPerformanceModeClass();
});

Hooks.on("renderSettingsConfig", (app, html) => {
  setTimeout(() => organizeSettingsConfig(app, html), 0);
});
