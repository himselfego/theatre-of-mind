import { MODULE_ID, SCHEMA_VERSION, STAGE_FLAG_KEY } from "./constants.js";
import { getTheatreScene } from "../features/ensureTheatreScene.js";
import { SETTING_KEY as PERSONA_SETTING_KEY } from "../features/personas/shared.js";
import { SETTING_KEY as LOCATION_SETTING_KEY } from "../features/locations/shared.js";
import { normalizeStageState } from "./stageState.js";

function clampScale(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 1;
  return Math.max(0.4, Math.min(1.6, Math.round(num * 100) / 100));
}

function migratePersonasV1(raw) {
  const favorites = new Set(Array.isArray(raw.favorites) ? raw.favorites : []);
  const folders = Array.isArray(raw.folders) ? raw.folders.map(f => ({
    id: String(f.id || foundry.utils.randomID()),
    name: String(f.name || "Folder"),
    parent: String(f.parent || "")
  })) : [];

  const items = (raw.personas || []).map(p => {
    const mainLookId = foundry.utils.randomID();
    const looks = [{
      id: mainLookId,
      label: "",
      media: String(p.image || ""),
      scale: null
    }];

    // Preserve any legacy custom emotions that had their own alternate portrait image as looks.
    if (Array.isArray(p.customEmotions)) {
      for (const emo of p.customEmotions) {
        const media = typeof emo?.imagePath === "string" ? emo.imagePath.trim() : "";
        if (!media) continue;
        const emoScale = Number(emo.heightMultiplier);
        looks.push({
          id: foundry.utils.randomID(),
          label: String(emo.name || "").trim(),
          media,
          scale: Number.isFinite(emoScale) && emoScale > 0 && emoScale !== 1
            ? clampScale(emoScale * clampScale(p.portraitHeightMultiplier))
            : null
        });
      }
    }

    const breathingMult = Number(p.portraitBreathingMultiplier);
    return {
      id: String(p.id || foundry.utils.randomID()),
      name: String(p.name || ""),
      alias: String(p.displayName || "").trim(),
      nameRevealed: !!p.isPlayer,
      folder: String(p.folder || ""),
      role: p.isPlayer ? "player" : "npc",
      actorUuid: String(p.boundActorUuid || ""),
      scale: clampScale(p.portraitHeightMultiplier),
      breathing: Number.isFinite(breathingMult) ? breathingMult > 0 : true,
      favorite: favorites.has(p.id),
      tags: [],
      defaultLookId: mainLookId,
      looks
    };
  });

  return { version: SCHEMA_VERSION, folders, items };
}

function migrateLocationsV1(raw) {
  const favorites = new Set(Array.isArray(raw.favorites) ? raw.favorites : []);
  const folders = Array.isArray(raw.folders) ? raw.folders.map(f => ({
    id: String(f.id || foundry.utils.randomID()),
    name: String(f.name || "Folder"),
    parent: String(f.parent || "")
  })) : [];

  const items = (raw.locations || []).map(loc => ({
    id: String(loc.id || foundry.utils.randomID()),
    name: String(loc.name || ""),
    subtitle: "",
    image: String(loc.image || ""),
    folder: String(loc.folder || ""),
    outdoors: !!loc.outdoors,
    showTitle: true,
    transition: "",
    favorite: favorites.has(loc.id),
    tags: []
  }));

  return {
    library: { version: SCHEMA_VERSION, folders, items },
    legacyActiveId: typeof raw.activeId === "string" ? raw.activeId : ""
  };
}

export async function runMigrations() {
  if (game.user !== game.users?.activeGM) return;

  let legacyActiveLocationId = "";

  // 1. Migrate personaLibrary v1 -> v2
  try {
    const rawPersonas = game.settings.get(MODULE_ID, PERSONA_SETTING_KEY);
    if (rawPersonas && !Array.isArray(rawPersonas.items) && Array.isArray(rawPersonas.personas)) {
      const next = migratePersonasV1(rawPersonas);
      await game.settings.set(MODULE_ID, PERSONA_SETTING_KEY, next);
      console.info(`[${MODULE_ID}] Migrated personaLibrary to v${SCHEMA_VERSION} (${next.items.length} personas)`);
    }
  } catch (error) {
    console.error(`[${MODULE_ID}] Failed to migrate personaLibrary`, error);
  }

  // 2. Migrate locationLibrary v1 -> v2
  try {
    const rawLocations = game.settings.get(MODULE_ID, LOCATION_SETTING_KEY);
    if (rawLocations && !Array.isArray(rawLocations.items) && Array.isArray(rawLocations.locations)) {
      const { library, legacyActiveId } = migrateLocationsV1(rawLocations);
      legacyActiveLocationId = legacyActiveId;
      await game.settings.set(MODULE_ID, LOCATION_SETTING_KEY, library);
      console.info(`[${MODULE_ID}] Migrated locationLibrary to v${SCHEMA_VERSION} (${library.items.length} locations)`);
    }
  } catch (error) {
    console.error(`[${MODULE_ID}] Failed to migrate locationLibrary`, error);
  }

  // 3. Migrate Theatre Scene flags -> unified flags.theatre-of-mind.state
  try {
    const scene = getTheatreScene();
    if (!scene) return;
    const existing = scene.getFlag(MODULE_ID, STAGE_FLAG_KEY);
    const legacyCast = scene.getFlag(MODULE_ID, "cast");
    const legacyFocus = scene.getFlag(MODULE_ID, "focusedPersonaId");
    const legacyEffects = scene.getFlag(MODULE_ID, "effects");
    const hasLegacy = legacyCast !== undefined || legacyFocus !== undefined || legacyEffects !== undefined || !!legacyActiveLocationId;

    if (!existing && hasLegacy) {
      const state = normalizeStageState({
        locationId: legacyActiveLocationId,
        cast: Array.isArray(legacyCast) ? legacyCast : [],
        focusedId: legacyFocus || "",
        curtain: !!legacyEffects?.curtain
      });
      await scene.update({
        [`flags.${MODULE_ID}.${STAGE_FLAG_KEY}`]: state,
        [`flags.${MODULE_ID}.-=cast`]: null,
        [`flags.${MODULE_ID}.-=focusedPersonaId`]: null,
        [`flags.${MODULE_ID}.-=effects`]: null
      });
      console.info(`[${MODULE_ID}] Migrated Theatre Scene flags to unified state`);
    } else if (existing && legacyActiveLocationId && !existing.locationId) {
      await scene.update({
        [`flags.${MODULE_ID}.${STAGE_FLAG_KEY}`]: normalizeStageState({
          ...existing,
          locationId: legacyActiveLocationId
        })
      });
    }
  } catch (error) {
    console.error(`[${MODULE_ID}] Failed to migrate Theatre Scene state`, error);
  }
}
