import "./settings.js";
import "./features/displayFont.js";
import "./features/personas.js";
import "./features/locations.js";

import { bindSidebarLayoutTracking } from "./core/layout.js";
import { bindStageStateHooks } from "./core/stageState.js";
import { runMigrations } from "./core/migrate.js";
import { bindTheatreSceneHooks, ensureTheatreSceneDocument } from "./features/ensureTheatreScene.js";
import { bindPortraitStageHooks } from "./features/stage/portraits.js";
import { bindCurtainHooks, registerCurtainKeybinding } from "./features/stage/curtain.js";
import { bindDockHooks, registerDockSceneControl, registerDockSettings } from "./features/dock/dock.js";
import { bindLocationTitleHooks } from "./features/locations/title.js";
import { bindStageWeatherHooks } from "./features/locations/weather.js";
import { bindRemoteLocationTransition } from "./features/locations/stage.js";

Hooks.once("init", () => {
  registerDockSettings();
  registerDockSceneControl();
  registerCurtainKeybinding();
});

Hooks.once("ready", async () => {
  bindSidebarLayoutTracking();

  if (game.user === game.users?.activeGM) {
    await ensureTheatreSceneDocument();
    await runMigrations();
  }

  bindTheatreSceneHooks();
  bindStageStateHooks();
  bindPortraitStageHooks();
  bindCurtainHooks();
  bindLocationTitleHooks();
  bindStageWeatherHooks();
  bindRemoteLocationTransition();
  bindDockHooks();
});
