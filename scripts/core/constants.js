// Core constants shared across Theatre of Mind.
export const MODULE_ID = "theatre-of-mind";
export const SOCKET_NAME = `module.${MODULE_ID}`;
export const SCHEMA_VERSION = 2;

export const STAGE_FLAG_KEY = "state";
export const STAGE_LAYER_ID = "tom-stage-layer";
export const CURTAIN_LAYER_ID = "tom-curtain-layer";
export const CURTAIN_BANNER_ID = "tom-curtain-banner";
export const DOCK_ID = "tom-dock";
export const TITLE_ID = "tom-location-title";
export const PLAYER_DIM_BTN_ID = "tom-player-dim-btn";

export const EVENTS = Object.freeze({
  STAGE_CHANGED: `${MODULE_ID}.stageChanged`,
  PERSONAS_CHANGED: `${MODULE_ID}.personasChanged`,
  LOCATIONS_CHANGED: `${MODULE_ID}.locationsChanged`,
  SETTINGS_CHANGED: `${MODULE_ID}.settingsChanged`
});

export const LOCATION_TRANSITIONS = Object.freeze(["wind", "fade", "cut"]);
