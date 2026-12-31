// Tracks Foundry's right sidebar width (--tom-sidebar-w) and bottom macro hotbar height
// (--tom-hotbar-h) so portraits, location title, curtain banner, and GM dock never overlap Foundry UI.
let currentSidebarWidth = 0;
let currentHotbarOffset = 0;
let sidebarObserver = null;
let hotbarObserver = null;
let rafId = null;

function measureSidebarWidth() {
  const sidebar = document.getElementById("sidebar");
  if (!sidebar) return 0;
  const rect = sidebar.getBoundingClientRect();
  return Math.max(0, Math.round(rect.width || 0));
}

function measureHotbarOffset() {
  const hotbar = document.getElementById("hotbar");
  if (!hotbar) return 0;
  const style = globalThis.getComputedStyle?.(hotbar);
  if (style && (style.display === "none" || style.visibility === "hidden")) return 0;
  const rect = hotbar.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return 0;
  return Math.max(0, Math.round(window.innerHeight - rect.top));
}

export function getSidebarWidth() {
  return currentSidebarWidth;
}

export function getHotbarOffset() {
  return currentHotbarOffset;
}

export function syncSidebarLayout() {
  rafId = null;
  const width = measureSidebarWidth();
  const hotbar = measureHotbarOffset();
  const sidebarChanged = width !== currentSidebarWidth || !document.documentElement.style.getPropertyValue("--tom-sidebar-w");
  const hotbarChanged = hotbar !== currentHotbarOffset || !document.documentElement.style.getPropertyValue("--tom-hotbar-h");

  if (!sidebarChanged && !hotbarChanged) return;

  currentSidebarWidth = width;
  currentHotbarOffset = hotbar;
  document.documentElement.style.setProperty("--tom-sidebar-w", `${width}px`);
  document.documentElement.style.setProperty("--tom-hotbar-h", `${hotbar}px`);

  if (sidebarChanged) {
    Hooks.callAll("theatre-of-mind.layoutChanged", width);
  }
}

function scheduleSync() {
  if (rafId !== null) return;
  rafId = requestAnimationFrame(syncSidebarLayout);
}

export function bindSidebarLayoutTracking() {
  const attach = () => {
    const sidebar = document.getElementById("sidebar");
    if (sidebar && !sidebarObserver) {
      sidebarObserver = new ResizeObserver(scheduleSync);
      sidebarObserver.observe(sidebar);
    }
    const hotbar = document.getElementById("hotbar");
    if (hotbar && !hotbarObserver) {
      hotbarObserver = new ResizeObserver(scheduleSync);
      hotbarObserver.observe(hotbar);
    }
    syncSidebarLayout();
  };

  attach();
  setTimeout(attach, 300);
  setTimeout(attach, 1000);
  window.addEventListener("resize", scheduleSync, { passive: true });
  Hooks.on("collapseSidebar", () => {
    scheduleSync();
    setTimeout(scheduleSync, 320);
  });
  Hooks.on("renderHotbar", () => {
    attach();
    setTimeout(scheduleSync, 100);
  });
}
