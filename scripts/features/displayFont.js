import { MODULE_ID } from "../core/constants.js";

export const DISPLAY_FONT_DEFAULT = "cormorant";

export const DISPLAY_FONT_PRESETS = {
  cormorant: {
    family: '"Cormorant Garamond", serif',
    google: "Cormorant+Garamond:ital,wght@0,400;0,500;0,600;0,700;1,400;1,500"
  },
  prata: {
    family: '"Prata", serif',
    google: "Prata"
  },
  yeseva: {
    family: '"Yeseva One", cursive',
    google: "Yeseva+One"
  },
  forum: {
    family: '"Forum", serif',
    google: "Forum"
  },
  playfair: {
    family: '"Playfair Display", serif',
    google: "Playfair+Display:wght@400;500;600;700"
  },
  marck: {
    family: '"Marck Script", cursive',
    google: "Marck+Script"
  },
  pacifico: {
    family: '"Pacifico", cursive',
    google: "Pacifico"
  },
  modesto: {
    family: '"Modesto Condensed", serif',
    google: ""
  },
  custom: {
    family: "",
    google: ""
  }
};

const GOOGLE_FONTS_LINK_ID = "tom-display-fonts";

export function displayFontChoices() {
  return Object.fromEntries(
    Object.keys(DISPLAY_FONT_PRESETS).map(key => [
      key,
      game.i18n.localize(`TOM.Settings.displayFont.option.${key}`)
    ])
  );
}

function activeFontSpec() {
  let key = DISPLAY_FONT_DEFAULT;
  try {
    key = game.settings.get(MODULE_ID, "displayFont") || DISPLAY_FONT_DEFAULT;
  } catch {}

  if (key === "custom") {
    let custom = "";
    try {
      custom = String(game.settings.get(MODULE_ID, "displayFontCustom") || "").trim();
    } catch {}
    if (custom) return { family: custom, google: "" };
    return DISPLAY_FONT_PRESETS[DISPLAY_FONT_DEFAULT];
  }

  return DISPLAY_FONT_PRESETS[key] || DISPLAY_FONT_PRESETS[DISPLAY_FONT_DEFAULT];
}

function ensureGoogleFont(googleSpec) {
  const existing = document.getElementById(GOOGLE_FONTS_LINK_ID);
  if (!googleSpec) return;

  const href = `https://fonts.googleapis.com/css2?family=${googleSpec}&display=swap`;
  if (existing?.getAttribute("href") === href) return;

  if (!document.head.querySelector("link[data-tom-preconnect='gstatic']")) {
    const preconnect = document.createElement("link");
    preconnect.rel = "preconnect";
    preconnect.href = "https://fonts.gstatic.com";
    preconnect.crossOrigin = "anonymous";
    preconnect.dataset.tomPreconnect = "gstatic";
    document.head.appendChild(preconnect);
  }

  if (existing) {
    existing.href = href;
    return;
  }

  const link = document.createElement("link");
  link.id = GOOGLE_FONTS_LINK_ID;
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
}

export function applyDisplayFont() {
  const spec = activeFontSpec();
  ensureGoogleFont(spec.google);
  document.documentElement.style.setProperty("--tom-display-font", spec.family);
}

Hooks.once("ready", () => {
  applyDisplayFont();
});
