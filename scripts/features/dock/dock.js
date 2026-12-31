import { DOCK_ID, EVENTS, MODULE_ID } from "../../core/constants.js";
import { canUndoStage, getStageState } from "../../core/stageState.js";
import { getSetting, setSetting } from "../../settings.js";
import { isTheatreStage, openTheatreScene } from "../ensureTheatreScene.js";
import {
  folderPathLabel,
  getLibrary as getPersonaLibrary,
  getPersona,
  getPersonaMedia,
  isPersonaUnknownToPlayers,
  PERSONAS_CHANGED,
  sortPersonas,
  toggleFavorite as togglePersonaFavorite
} from "../personas/store.js";
import {
  hideAllPersonas,
  hidePersona,
  showPersona,
  toggleFocusedPersona,
  togglePersona
} from "../personas/stage.js";
import { PersonaEditorApp } from "../personas/editor.js";
import {
  getLibrary as getLocationLibrary,
  LOCATIONS_CHANGED,
  sortLocations,
  toggleFavorite as toggleLocationFavorite
} from "../locations/store.js";
import {
  clearLocation,
  toggleLocation,
  undoStageChange
} from "../locations/stage.js";
import { LocationEditorApp } from "../locations/editor.js";
import { toggleCurtain } from "../stage/curtain.js";
import { descendantFolderIds } from "../../lib/folderLibrary.js";
import { openLibraryTab } from "../../lib/libraryPicker.js";
import {
  bindHoverVideos,
  createThumbElement,
  disposeVideo
} from "../../lib/media.js";
import { escapeHTML } from "../../lib/sharedUi.js";

const COLLAPSED_KEY = "dockCollapsed";
const TAB_KEY = "dockTab";
const PERSONA_FOLDER_KEY = "dockPersonaFolder";
const LOCATION_FOLDER_KEY = "dockLocationFolder";
const KEEP_CAST_KEY = "dockKeepCast";

const searchText = {
  personas: "",
  locations: ""
};

let renderTimer = null;

function t(key, data) {
  const path = `TOM.Dock.${key}`;
  return data ? game.i18n.format(path, data) : game.i18n.localize(path);
}

function tStage(key, data) {
  const path = `TOM.Stage.${key}`;
  return data ? game.i18n.format(path, data) : game.i18n.localize(path);
}

export function registerDockSettings() {
  const reg = (key, type, def) => game.settings.register(MODULE_ID, key, {
    scope: "client",
    config: false,
    type,
    default: def
  });
  reg(COLLAPSED_KEY, Boolean, true);
  reg(TAB_KEY, String, "personas");
  reg(PERSONA_FOLDER_KEY, String, "all");
  reg(LOCATION_FOLDER_KEY, String, "all");
  reg(KEEP_CAST_KEY, Boolean, false);

  game.keybindings.register(MODULE_ID, "toggle-dock", {
    name: game.i18n.localize("TOM.Dock.keybinding"),
    editable: [],
    restricted: true,
    onDown: () => {
      toggleDockFromControl();
      return true;
    }
  });
}

export async function toggleDockFromControl() {
  if (!game.user?.isGM) return;
  closeLaunchMenu();
  if (!isTheatreStage()) {
    await setSetting(COLLAPSED_KEY, false);
    renderDock();
    await openTheatreScene();
    return;
  }
  await setSetting(COLLAPSED_KEY, !isCollapsed());
  renderDock();
}

export function registerDockSceneControl() {
  Hooks.on("getSceneControlButtons", controls => {
    if (!game.user?.isGM) return;
    const tokenControl = Array.isArray(controls)
      ? controls.find(c => c?.name === "token" || c?.name === "tokens")
      : (controls?.tokens ?? controls?.token);
    if (!tokenControl) return;

    const tool = {
      name: "theatreOfMind",
      title: game.i18n.localize("TOM.Dock.controlButton"),
      icon: "fa-solid fa-masks-theater",
      order: 100,
      button: true,
      visible: true,
      onChange: () => {
        toggleDockFromControl();
      }
    };

    if (Array.isArray(tokenControl.tools)) {
      if (!tokenControl.tools.some(item => item?.name === tool.name)) {
        tokenControl.tools.push(tool);
      }
    } else if (tokenControl.tools && typeof tokenControl.tools === "object") {
      tokenControl.tools.theatreOfMind = tool;
    }
  });
}

function isCollapsed() {
  return !!getSetting(COLLAPSED_KEY, true);
}

function getActiveTab() {
  const raw = String(getSetting(TAB_KEY, "personas") || "personas");
  return raw === "locations" ? "locations" : "personas";
}

function getFolderFilter(tab) {
  const key = tab === "locations" ? LOCATION_FOLDER_KEY : PERSONA_FOLDER_KEY;
  return String(getSetting(key, "all") || "all");
}

function setFolderFilter(tab, value) {
  const key = tab === "locations" ? LOCATION_FOLDER_KEY : PERSONA_FOLDER_KEY;
  return setSetting(key, value || "all");
}

function getKeepCast() {
  return !!getSetting(KEEP_CAST_KEY, false);
}

function ensureDockRoot() {
  if (!game.user?.isGM) return null;
  let root = document.getElementById(DOCK_ID);
  if (root) return root;

  root = document.createElement("div");
  root.id = DOCK_ID;
  root.innerHTML = `
    <div class="tom-dock-cast" data-dock-cast></div>
    <div class="tom-dock-panel" data-dock-panel>
      <div class="tom-dock-header">
        <div class="tom-dock-tabs" role="tablist">
          <button type="button" class="tom-dock-tab" data-tab="personas" role="tab">${escapeHTML(t("tabPersonas"))}</button>
          <button type="button" class="tom-dock-tab" data-tab="locations" role="tab">${escapeHTML(t("tabLocations"))}</button>
        </div>

        <div class="tom-dock-tools">
          <input type="text" class="tom-dock-search" data-dock-search placeholder="${escapeHTML(t("search"))}">
          <select class="tom-dock-select" data-dock-folder></select>

          <label class="tom-dock-keep-cast" data-dock-keep-wrap title="${escapeHTML(t("keepCastHint"))}" hidden>
            <input type="checkbox" data-dock-keep-cast>
            <span>${escapeHTML(t("keepCast"))}</span>
          </label>

          <button type="button" class="tom-dock-curtain-btn" data-dock-curtain title="${escapeHTML(game.i18n.localize("TOM.Curtain.buttonHint"))}">
            <i class="fas fa-person-booth"></i>
            <span>${escapeHTML(game.i18n.localize("TOM.Curtain.label"))}</span>
          </button>

          <button type="button" class="tom-dock-icon-btn" data-dock-library title="${escapeHTML(t("openLibrary"))}">
            <i class="fas fa-book-open"></i>
          </button>
          <button type="button" class="tom-dock-icon-btn tom-dock-undo-btn" data-dock-undo title="${escapeHTML(t("undo"))}" hidden>
            <i class="fas fa-undo"></i>
          </button>
          <button type="button" class="tom-dock-icon-btn tom-dock-clear-btn" data-dock-clear>
            <i class="fas fa-trash-alt"></i>
          </button>
          <button type="button" class="tom-dock-icon-btn" data-dock-collapse title="${escapeHTML(t("collapse"))}">
            <i class="fas fa-chevron-down"></i>
          </button>
        </div>
      </div>

      <div class="tom-dock-body" data-dock-body></div>
    </div>
  `;

  bindDockEvents(root);
  bindHoverVideos(root);
  document.body.appendChild(root);
  return root;
}

function bindDockEvents(root) {
  root.querySelector("[data-dock-collapse]")?.addEventListener("click", async event => {
    event.preventDefault();
    closeLaunchMenu();
    await setSetting(COLLAPSED_KEY, true);
    renderDock();
  });

  root.querySelector(".tom-dock-tabs")?.addEventListener("click", async event => {
    const tabBtn = event.target.closest("[data-tab]");
    if (!tabBtn) return;
    event.preventDefault();
    const next = tabBtn.dataset.tab;
    if (next === getActiveTab()) return;
    await setSetting(TAB_KEY, next);
    renderDock();
  });

  let searchDebounce = null;
  root.querySelector("[data-dock-search]")?.addEventListener("input", event => {
    const tab = getActiveTab();
    searchText[tab] = event.target.value || "";
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => renderBody(root), 120);
  });

  root.querySelector("[data-dock-folder]")?.addEventListener("change", async event => {
    const tab = getActiveTab();
    await setFolderFilter(tab, event.target.value || "all");
    renderBody(root);
  });

  root.querySelector("[data-dock-keep-cast]")?.addEventListener("change", async event => {
    await setSetting(KEEP_CAST_KEY, !!event.target.checked);
  });

  root.querySelector("[data-dock-curtain]")?.addEventListener("click", async event => {
    event.preventDefault();
    await toggleCurtain();
  });

  root.querySelector("[data-dock-library]")?.addEventListener("click", event => {
    event.preventDefault();
    openLibraryTab(getActiveTab() === "locations" ? "locations" : "personas");
  });

  root.querySelector("[data-dock-undo]")?.addEventListener("click", async event => {
    event.preventDefault();
    await undoStageChange();
    renderDock();
  });

  root.querySelector("[data-dock-clear]")?.addEventListener("click", async event => {
    event.preventDefault();
    const tab = getActiveTab();
    if (tab === "locations") {
      await clearLocation({ keepCast: getKeepCast() || event.shiftKey });
    } else {
      await hideAllPersonas({ recordUndo: true });
    }
    renderDock();
  });

  // Single clean wheel listener: horizontal scroll for main rail, vertical for players/favs columns.
  root.querySelector("[data-dock-body]")?.addEventListener("wheel", event => {
    let delta = event.deltaY || 0;
    if (event.deltaMode === 1) delta *= 16;
    else if (event.deltaMode === 2) delta *= window.innerHeight;
    if (!delta) return;

    const verticalCol = event.target.closest(".tom-dock-players, .tom-dock-favs");
    if (verticalCol) {
      if (verticalCol.scrollHeight > verticalCol.clientHeight) {
        event.preventDefault();
        event.stopPropagation();
        verticalCol.scrollTop += delta;
      }
      return;
    }

    const rail = event.target.closest(".tom-dock-rail") || root.querySelector(".tom-dock-rail");
    if (rail && rail.scrollWidth > rail.clientWidth) {
      event.preventDefault();
      event.stopPropagation();
      rail.scrollLeft += delta;
    }
  }, { passive: false });

  root.addEventListener("contextmenu", event => {
    if (event.target instanceof HTMLElement && event.target.closest(".tom-dock-card")) {
      event.preventDefault();
    }
  });
}

function renderActiveCast(root, state) {
  const wrap = root.querySelector("[data-dock-cast]");
  if (!wrap) return;
  disposeVideo(wrap);
  wrap.innerHTML = "";

  if (!isTheatreStage() || isCollapsed() || !state.cast.length) {
    wrap.hidden = true;
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const entry of state.cast) {
    const persona = getPersona(entry.personaId);
    if (!persona) continue;

    const chip = document.createElement("div");
    chip.className = "tom-cast-chip";
    chip.classList.toggle("is-focused", !entry.backstage && state.focusedId === persona.id);
    chip.classList.toggle("is-silhouette", !!entry.silhouette);
    chip.classList.toggle("is-backstage", !!entry.backstage);
    chip.title = t("castChipHint");

    const thumb = document.createElement("span");
    thumb.className = "tom-cast-chip-thumb";
    thumb.appendChild(createThumbElement(getPersonaMedia(persona, entry.lookId), { alt: persona.name, badge: false }));
    chip.appendChild(thumb);

    const name = document.createElement("span");
    name.className = "tom-cast-chip-name";
    const prefix = entry.silhouette ? "??? · " : (entry.backstage ? "↓ " : "");
    name.textContent = `${prefix}${persona.name}`;
    chip.appendChild(name);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "tom-cast-chip-remove";
    closeBtn.title = t("removeFromStage");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      hidePersona(persona.id);
    });
    chip.appendChild(closeBtn);

    chip.addEventListener("click", event => {
      event.preventDefault();
      toggleFocusedPersona(persona.id);
    });

    fragment.appendChild(chip);
  }

  wrap.appendChild(fragment);
  wrap.hidden = !wrap.childElementCount;
}

function populateFolderSelect(select, tab) {
  const library = tab === "locations" ? getLocationLibrary() : getPersonaLibrary();
  const current = getFolderFilter(tab);
  const allLabel = tab === "locations" ? game.i18n.localize("TOM.Locations.allLocations") : game.i18n.localize("TOM.Personas.allPersonas");
  const rootLabel = tab === "locations" ? game.i18n.localize("TOM.Locations.rootFolder") : game.i18n.localize("TOM.Personas.rootFolder");

  const folders = [...library.folders].sort((a, b) =>
    (folderPathLabel(library, a.id) || a.name).localeCompare(
      folderPathLabel(library, b.id) || b.name,
      game.i18n.lang || undefined,
      { sensitivity: "base" }
    )
  );

  select.innerHTML = `
    <option value="all">${escapeHTML(allLabel)}</option>
    <option value="root">${escapeHTML(rootLabel)}</option>
    ${folders.map(folder => {
      const path = folderPathLabel(library, folder.id) || folder.name;
      return `<option value="${escapeHTML(folder.id)}">${escapeHTML(path)}</option>`;
    }).join("")}
  `;

  select.value = current;
  if (select.value !== current) {
    select.value = "all";
    setFolderFilter(tab, "all");
  }
}

function renderHeader(root, state) {
  const tab = getActiveTab();
  const isLocations = tab === "locations";

  root.dataset.tab = tab;
  root.querySelectorAll("[data-tab]").forEach(btn => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });

  const searchInput = root.querySelector("[data-dock-search]");
  if (searchInput) {
    const expected = searchText[tab] || "";
    if (searchInput.value !== expected) searchInput.value = expected;
  }

  const folderSelect = root.querySelector("[data-dock-folder]");
  if (folderSelect) populateFolderSelect(folderSelect, tab);

  const keepWrap = root.querySelector("[data-dock-keep-wrap]");
  const keepChk = root.querySelector("[data-dock-keep-cast]");
  if (keepWrap) keepWrap.hidden = !isLocations;
  if (keepChk) keepChk.checked = getKeepCast();

  const curtainBtn = root.querySelector("[data-dock-curtain]");
  if (curtainBtn) {
    curtainBtn.classList.toggle("is-closed", !!state.curtain);
    curtainBtn.setAttribute("aria-pressed", state.curtain ? "true" : "false");
  }

  const undoBtn = root.querySelector("[data-dock-undo]");
  if (undoBtn) undoBtn.hidden = !canUndoStage();

  const clearBtn = root.querySelector("[data-dock-clear]");
  if (clearBtn) {
    clearBtn.title = isLocations
      ? game.i18n.localize("TOM.Locations.clearLocation")
      : game.i18n.localize("TOM.Personas.clearCast");
  }
}

function matchesFilter(item, library, folderFilter, query) {
  if (folderFilter === "root") {
    if (item.folder) return false;
  } else if (folderFilter !== "all") {
    const allowed = descendantFolderIds(library, folderFilter);
    if (!allowed.has(item.folder || "")) return false;
  }
  if (!query) return true;
  const folder = folderPathLabel(library, item.folder) || "";
  const tags = Array.isArray(item.tags) ? item.tags.join(" ") : "";
  const hay = `${item.name || ""} ${item.alias || ""} ${item.subtitle || ""} ${folder} ${tags}`.toLowerCase();
  return hay.includes(query);
}

let activeLaunchMenu = null;

function closeLaunchMenu() {
  if (!activeLaunchMenu) return;
  activeLaunchMenu.cleanup();
  activeLaunchMenu = null;
}

function openPersonaLaunchMenu(persona, onStage, anchorEl) {
  closeLaunchMenu();

  const items = [];
  const looks = persona.looks || [];

  if (looks.length > 1) {
    looks.forEach((look, idx) => {
      const label = look.label || tStage("lookNumber", { index: idx + 1 });
      items.push({
        label: t("launchLook", { look: label }),
        icon: "fa-layer-group",
        action: () => showPersona(persona.id, { lookId: look.id, updateIfPresent: true })
      });
    });
  }

  items.push({
    label: t("launchSilhouette"),
    icon: "fa-user-secret",
    action: () => showPersona(persona.id, { silhouette: true, updateIfPresent: true })
  });

  items.push({
    label: t("launchBackstage"),
    icon: "fa-arrow-down",
    action: () => showPersona(persona.id, { backstage: true, updateIfPresent: true })
  });

  if (onStage) {
    items.push({
      label: t("removeFromStage"),
      icon: "fa-times",
      danger: true,
      action: () => hidePersona(persona.id)
    });
  }

  const menu = document.createElement("div");
  menu.className = "tom-dock-launch-menu";
  for (const item of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `tom-dock-launch-item ${item.danger ? "is-danger" : ""}`;
    btn.innerHTML = `<i class="fas ${item.icon}"></i><span>${escapeHTML(item.label)}</span>`;
    btn.addEventListener("click", ev => {
      ev.preventDefault();
      ev.stopPropagation();
      closeLaunchMenu();
      item.action();
    });
    menu.appendChild(btn);
  }

  document.body.appendChild(menu);

  const rect = anchorEl.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - menuRect.width - 8, rect.left + rect.width / 2 - menuRect.width / 2));
  const top = Math.max(8, rect.top - menuRect.height - 8);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;

  const onPointerDown = ev => {
    if (!menu.contains(ev.target)) closeLaunchMenu();
  };
  const onKeyDown = ev => {
    if (ev.key === "Escape") closeLaunchMenu();
  };
  setTimeout(() => {
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
  }, 0);

  activeLaunchMenu = {
    cleanup() {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      menu.remove();
    }
  };
}

function buildPersonaCard(persona, { onStage, compact = false }) {
  const card = document.createElement("div");
  const isUnknown = isPersonaUnknownToPlayers(persona);
  card.className = `tom-dock-card tom-dock-persona ${compact ? "is-compact" : ""} ${onStage ? "is-on" : ""}`;
  card.dataset.personaId = persona.id;

  const titleParts = [persona.name];
  if (persona.alias) titleParts.push(`(${persona.alias})`);
  if (isUnknown) titleParts.push(`· ${t("unknownHint")}`);
  titleParts.push(`· ${t("cardQuickHint")}`);
  card.title = titleParts.join(" ");

  card.appendChild(createThumbElement(getPersonaMedia(persona), { alt: persona.name, badge: !compact }));

  if (persona.favorite) {
    const star = document.createElement("span");
    star.className = "tom-dock-star";
    star.textContent = "★";
    card.appendChild(star);
  }

  if (!compact && isUnknown) {
    const badge = document.createElement("span");
    badge.className = "tom-dock-unknown-badge";
    badge.title = t("unknownHint");
    badge.textContent = "?";
    card.appendChild(badge);
  }

  if (!compact && (persona.looks?.length || 0) > 1) {
    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "tom-dock-looks-badge";
    badge.title = t("looksLaunchHint");
    badge.textContent = String(persona.looks.length);
    badge.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      openPersonaLaunchMenu(persona, onStage, card, event);
    });
    card.appendChild(badge);
  }

  if (persona.actorUuid) {
    const dot = document.createElement("span");
    dot.className = "tom-dock-sheet-dot";
    dot.title = t("sheetBoundHint");
    card.appendChild(dot);
  }

  const label = document.createElement("div");
  label.className = "tom-dock-card-label";
  label.textContent = persona.name;
  card.appendChild(label);

  card.addEventListener("click", event => {
    event.preventDefault();
    if (event.shiftKey) {
      openPersonaLaunchMenu(persona, onStage, card, event);
      return;
    }
    if (event.altKey) {
      if (onStage) hidePersona(persona.id);
      else showPersona(persona.id, { silhouette: true });
      return;
    }
    togglePersona(persona.id);
  });

  card.addEventListener("contextmenu", async event => {
    event.preventDefault();
    event.stopPropagation();
    if (event.shiftKey && persona.actorUuid) {
      const actor = await fromUuid(persona.actorUuid);
      actor?.sheet?.render(true);
      return;
    }
    new PersonaEditorApp({ personaId: persona.id }).render({ force: true });
  });

  card.addEventListener("mousedown", event => {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    togglePersonaFavorite(persona.id);
  });

  card.addEventListener("auxclick", event => {
    if (event.button === 1) event.preventDefault();
  });

  return card;
}

function buildLocationCard(location, { active, compact = false }) {
  const card = document.createElement("div");
  card.className = `tom-dock-card tom-dock-location ${compact ? "is-compact" : ""} ${active ? "is-on" : ""}`;
  card.dataset.locationId = location.id;
  card.title = location.subtitle ? `${location.name} — ${location.subtitle}` : location.name;

  card.appendChild(createThumbElement(location.image, { alt: location.name, badge: !compact }));

  if (location.favorite) {
    const star = document.createElement("span");
    star.className = "tom-dock-star";
    star.textContent = "★";
    card.appendChild(star);
  }

  if (!compact) {
    const weatherBadge = document.createElement("span");
    weatherBadge.className = `tom-dock-weather-badge ${location.outdoors ? "is-outdoors" : ""}`;
    weatherBadge.innerHTML = `<i class="fas ${location.outdoors ? "fa-tree" : "fa-house"}"></i>`;
    card.appendChild(weatherBadge);
  }

  const label = document.createElement("div");
  label.className = "tom-dock-card-label";
  label.textContent = location.name;
  card.appendChild(label);

  card.addEventListener("click", event => {
    event.preventDefault();
    toggleLocation(location.id, { keepCast: getKeepCast() || event.shiftKey });
  });

  card.addEventListener("contextmenu", event => {
    event.preventDefault();
    event.stopPropagation();
    new LocationEditorApp({ locationId: location.id }).render({ force: true });
  });

  card.addEventListener("mousedown", event => {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    toggleLocationFavorite(location.id);
  });

  card.addEventListener("auxclick", event => {
    if (event.button === 1) event.preventDefault();
  });

  return card;
}

function renderBody(root, state = getStageState()) {
  const body = root.querySelector("[data-dock-body]");
  if (!body) return;

  const prevRailScroll = body.querySelector(".tom-dock-rail")?.scrollLeft || 0;
  disposeVideo(body);
  body.innerHTML = "";

  const tab = getActiveTab();
  if (tab === "locations") {
    const library = getLocationLibrary();
    const activeId = state.locationId;
    const q = (searchText.locations || "").trim().toLowerCase();
    const folder = getFolderFilter("locations");
    const favs = sortLocations(library.items.filter(loc =>
      loc.favorite && (!q || matchesFilter(loc, library, "all", q))
    ));
    const rest = sortLocations(library.items.filter(loc =>
      !loc.favorite && matchesFilter(loc, library, folder, q)
    ));

    if (favs.length) {
      const favCol = document.createElement("div");
      favCol.className = "tom-dock-favs tom-dock-favs-locations";
      for (const loc of favs) favCol.appendChild(buildLocationCard(loc, { active: loc.id === activeId, compact: true }));
      body.appendChild(favCol);
    }

    const rail = document.createElement("div");
    rail.className = "tom-dock-rail";
    if (!library.items.length) {
      rail.innerHTML = `<div class="tom-dock-empty">${escapeHTML(game.i18n.localize("TOM.Locations.emptyGallery"))}</div>`;
    } else if (!rest.length && !favs.length) {
      rail.innerHTML = `<div class="tom-dock-empty">${escapeHTML(t("noMatches"))}</div>`;
    } else if (!rest.length) {
      rail.innerHTML = `<div class="tom-dock-empty">${escapeHTML(t("noMatches"))}</div>`;
    } else {
      const frag = document.createDocumentFragment();
      for (const loc of rest) frag.appendChild(buildLocationCard(loc, { active: loc.id === activeId }));
      rail.appendChild(frag);
    }
    body.appendChild(rail);
    rail.scrollLeft = prevRailScroll;
    return;
  }

  // Personas tab
  const library = getPersonaLibrary();
  const onStageSet = new Set(state.cast.map(item => item.personaId));
  const q = (searchText.personas || "").trim().toLowerCase();
  const folder = getFolderFilter("personas");
  const players = sortPersonas(library.items.filter(p =>
    p.role === "player" && (!q || matchesFilter(p, library, "all", q))
  ));
  const favs = sortPersonas(library.items.filter(p =>
    p.role !== "player" && p.favorite && (!q || matchesFilter(p, library, "all", q))
  ));
  const npcs = sortPersonas(library.items.filter(p =>
    p.role !== "player" && !p.favorite && matchesFilter(p, library, folder, q)
  ));

  if (players.length) {
    const playersCol = document.createElement("div");
    playersCol.className = "tom-dock-players";
    for (const p of players) playersCol.appendChild(buildPersonaCard(p, { onStage: onStageSet.has(p.id), compact: true }));
    body.appendChild(playersCol);
  }

  if (favs.length) {
    const favCol = document.createElement("div");
    favCol.className = "tom-dock-favs tom-dock-favs-personas";
    for (const p of favs) favCol.appendChild(buildPersonaCard(p, { onStage: onStageSet.has(p.id), compact: true }));
    body.appendChild(favCol);
  }

  const rail = document.createElement("div");
  rail.className = "tom-dock-rail";
  if (!library.items.length) {
    rail.innerHTML = `<div class="tom-dock-empty">${escapeHTML(game.i18n.localize("TOM.Personas.emptyGallery"))}</div>`;
  } else if (!npcs.length) {
    rail.innerHTML = `<div class="tom-dock-empty">${escapeHTML(t("noMatches"))}</div>`;
  } else {
    const frag = document.createDocumentFragment();
    for (const p of npcs) frag.appendChild(buildPersonaCard(p, { onStage: onStageSet.has(p.id) }));
    rail.appendChild(frag);
  }
  body.appendChild(rail);
  rail.scrollLeft = prevRailScroll;
}

export function renderDock() {
  if (!game.user?.isGM) return;
  const root = ensureDockRoot();
  if (!root) return;

  const state = getStageState();
  const collapsed = isCollapsed();
  root.classList.toggle("is-collapsed", collapsed);

  renderActiveCast(root, state);
  if (!collapsed) {
    renderHeader(root, state);
    renderBody(root, state);
  }
}

function scheduleDockRender(delay = 30) {
  if (!game.user?.isGM) return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(renderDock, delay);
}

export function bindDockHooks() {
  if (!game.user?.isGM) return;

  if (!isTheatreStage()) {
    setSetting(COLLAPSED_KEY, true);
  }
  renderDock();

  Hooks.on(EVENTS.STAGE_CHANGED, () => scheduleDockRender(0));
  Hooks.on(PERSONAS_CHANGED, () => scheduleDockRender(20));
  Hooks.on(LOCATIONS_CHANGED, () => scheduleDockRender(20));

  Hooks.on("canvasReady", () => {
    if (!isTheatreStage()) {
      setSetting(COLLAPSED_KEY, true).then(renderDock);
    } else {
      renderDock();
    }
  });
}
