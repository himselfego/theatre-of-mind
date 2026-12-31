// Tracks Foundry's right sidebar width and exposes it via --tom-sidebar-w
// so portraits, location title, player button, and GM dock stay centered automatically.
let currentSidebarWidth = 0;
let observer = null;
let rafId = null;

function measureSidebarWidth() {
  const sidebar = document.getElementById("sidebar");
  if (!sidebar) return 0;
  const rect = sidebar.getBoundingClientRect();
  return Math.max(0, Math.round(rect.width || 0));
}

export function getSidebarWidth() {
  return currentSidebarWidth;
}

export function syncSidebarLayout() {
  rafId = null;
  const width = measureSidebarWidth();
  if (width === currentSidebarWidth && document.documentElement.style.getPropertyValue("--tom-sidebar-w")) {
    return;
  }
  currentSidebarWidth = width;
  document.documentElement.style.setProperty("--tom-sidebar-w", `${width}px`);
  Hooks.callAll("theatre-of-mind.layoutChanged", width);
}

function scheduleSync() {
  if (rafId !== null) return;
  rafId = requestAnimationFrame(syncSidebarLayout);
}

export function bindSidebarLayoutTracking() {
  const attach = () => {
    const sidebar = document.getElementById("sidebar");
    if (sidebar && !observer) {
      observer = new ResizeObserver(scheduleSync);
      observer.observe(sidebar);
    }
    syncSidebarLayout();
  };

  attach();
  setTimeout(attach, 300);
  window.addEventListener("resize", scheduleSync, { passive: true });
  Hooks.on("collapseSidebar", () => {
    scheduleSync();
    setTimeout(scheduleSync, 320);
  });
}
