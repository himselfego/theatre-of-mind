import { EVENTS, MODULE_ID } from "../../core/constants.js";
import { getStageState } from "../../core/stageState.js";
import { getTheatreScene } from "../ensureTheatreScene.js";
import { getLocation, LOCATIONS_CHANGED } from "./store.js";

// Simple Timekeeping keeps writing the scene weather. A region only hides it indoors,
// so going back outdoors shows the current weather at once.
const REGION_NAME = "Theatre of Mind: weather";
const REGION_MARGIN = 1000;
const REGION_SIZE = 20000;

let syncQueue = Promise.resolve();

async function syncStageWeather() {
  if (game.user !== game.users?.activeGM) return;
  const scene = getTheatreScene();
  if (!scene) return;

  const locationId = getStageState(scene).locationId;
  const location = locationId ? getLocation(locationId) : null;
  const indoors = !!location && !location.outdoors;

  const region = scene.regions.getName(REGION_NAME);
  if (!region) {
    if (!indoors) return;
    await scene.createEmbeddedDocuments("Region", [{
      name: REGION_NAME,
      locked: true,
      shapes: [{ type: "rectangle", x: -REGION_MARGIN, y: -REGION_MARGIN, width: REGION_SIZE, height: REGION_SIZE }],
      behaviors: [{ type: "suppressWeather" }]
    }]);
    return;
  }

  const behavior = region.behaviors.find(item => item.type === "suppressWeather");
  if (behavior && behavior.disabled === indoors) await behavior.update({ disabled: !indoors });
}

export function requestStageWeatherSync() {
  syncQueue = syncQueue
    .then(syncStageWeather)
    .catch(error => console.error(`[${MODULE_ID}] stage weather update failed`, error));
}

export function bindStageWeatherHooks() {
  requestStageWeatherSync();
  Hooks.on(EVENTS.STAGE_CHANGED, requestStageWeatherSync);
  Hooks.on(LOCATIONS_CHANGED, requestStageWeatherSync);
  Hooks.on("canvasReady", requestStageWeatherSync);
}
