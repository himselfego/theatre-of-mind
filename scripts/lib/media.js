export const IMAGE_EXT = /\.(webp|png|jpe?g|avif)$/i;
export const VIDEO_EXT = /\.(webm|mp4)$/i;
export const MEDIA_EXT = /\.(webp|png|jpe?g|avif|webm|mp4)$/i;

function stripQuery(path) {
  return String(path || "").split("?")[0];
}

export function isVideoPath(path) {
  return VIDEO_EXT.test(stripQuery(path));
}

export function normPath(path) {
  try {
    return decodeURI(String(path || ""));
  } catch {
    return String(path || "");
  }
}

export function fileToSrc(path) {
  const raw = String(path || "").trim();
  if (!raw) return "";
  return encodeURI(normPath(raw)).replace(/#/g, "%23");
}

export function safeDecodeSegment(segment) {
  const str = String(segment || "");
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

export function nameFromPath(path) {
  const base = safeDecodeSegment(stripQuery(path).split("/").pop() || "");
  return base.replace(/\.[^.]+$/, "");
}

export function disposeVideo(el) {
  if (!el) return;
  const videos = el instanceof HTMLVideoElement
    ? [el]
    : (typeof el.querySelectorAll === "function" ? Array.from(el.querySelectorAll("video")) : []);
  for (const video of videos) {
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
    } catch {}
  }
}

export function readMediaSize(path, fallbackWidth = 1920, fallbackHeight = 1080) {
  const src = fileToSrc(path);
  if (!src) return Promise.resolve({ width: fallbackWidth, height: fallbackHeight });

  if (isVideoPath(path)) {
    return new Promise(resolve => {
      const video = document.createElement("video");
      let done = false;
      const finish = (width, height) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.onloadedmetadata = video.onerror = null;
        disposeVideo(video);
        resolve({
          width: Math.max(1, Number(width) || fallbackWidth),
          height: Math.max(1, Number(height) || fallbackHeight)
        });
      };
      const timer = setTimeout(() => finish(fallbackWidth, fallbackHeight), 8000);
      video.muted = true;
      video.playsInline = true;
      video.preload = "metadata";
      video.onloadedmetadata = () => finish(video.videoWidth, video.videoHeight);
      video.onerror = () => finish(fallbackWidth, fallbackHeight);
      video.src = src;
    });
  }

  return new Promise(resolve => {
    const img = new Image();
    let done = false;
    const finish = (width, height) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      img.onload = img.onerror = null;
      resolve({
        width: Math.max(1, Number(width) || fallbackWidth),
        height: Math.max(1, Number(height) || fallbackHeight)
      });
    };
    const timer = setTimeout(() => finish(fallbackWidth, fallbackHeight), 12000);
    img.onload = () => finish(img.naturalWidth, img.naturalHeight);
    img.onerror = () => finish(fallbackWidth, fallbackHeight);
    img.src = src;
  });
}

function loadImage(src, timeoutMs, useCors) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let done = false;
    const finish = err => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      img.onload = img.onerror = null;
      if (err) reject(err);
      else resolve(src);
    };
    const timer = setTimeout(() => finish(new Error("Image preload timeout")), timeoutMs);
    if (useCors) {
      try { img.crossOrigin = "anonymous"; } catch {}
    }
    try { img.decoding = "async"; } catch {}
    img.onload = () => {
      if (typeof img.decode === "function") {
        img.decode().catch(() => {}).then(() => finish(null));
      } else {
        finish(null);
      }
    };
    img.onerror = () => finish(new Error("Image preload error"));
    img.src = src;
    if (img.complete) {
      Promise.resolve().then(() => {
        if (done) return;
        if (img.naturalWidth || img.naturalHeight) img.onload?.();
        else finish(new Error("Image preload error"));
      });
    }
  });
}

export function preloadMedia(path, timeoutMs = 20000) {
  const src = fileToSrc(path);
  if (!src) return Promise.reject(new Error("Empty media path"));

  if (isVideoPath(path)) {
    return new Promise((resolve, reject) => {
      const video = document.createElement("video");
      let done = false;
      const finish = err => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.onloadeddata = video.oncanplay = video.onerror = null;
        disposeVideo(video);
        if (err) reject(err);
        else resolve(src);
      };
      const timer = setTimeout(() => finish(new Error("Video preload timeout")), timeoutMs);
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.onloadeddata = () => finish(null);
      video.oncanplay = () => finish(null);
      video.onerror = () => finish(new Error("Video preload error"));
      video.src = src;
    });
  }

  return loadImage(src, timeoutMs, true).catch(() => loadImage(src, timeoutMs, false));
}

export function createStageMediaElement(path, { alt = "", paused = false } = {}) {
  const src = fileToSrc(path);
  if (isVideoPath(path)) {
    const video = document.createElement("video");
    video.className = "tom-portrait-media tom-portrait-video";
    video.src = src;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.autoplay = !paused;
    video.disablePictureInPicture = true;
    video.draggable = false;
    video.setAttribute("aria-label", alt || "Portrait");
    if (!paused) {
      video.play().catch(() => {});
    }
    return video;
  }

  const img = document.createElement("img");
  img.className = "tom-portrait-media tom-portrait-img";
  img.src = src || "icons/svg/mystery-man.svg";
  img.alt = alt || "Portrait";
  img.draggable = false;
  try { img.decoding = "async"; } catch {}
  return img;
}

function escapeAttr(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}

export function thumbHTML(path, { alt = "", badge = true } = {}) {
  const src = fileToSrc(path);
  if (isVideoPath(path)) {
    const label = String(stripQuery(path).split(".").pop() || "VIDEO").toUpperCase();
    return `
      <video class="tom-media-video" muted loop playsinline preload="metadata" disablepictureinpicture src="${escapeAttr(src)}"></video>
      ${badge ? `<span class="tom-media-badge">${escapeAttr(label)}</span>` : ""}
    `;
  }
  return `<img loading="lazy" src="${escapeAttr(src)}" alt="${escapeAttr(alt)}">`;
}

export function createThumbElement(path, { alt = "", badge = true } = {}) {
  const fragment = document.createDocumentFragment();
  const src = fileToSrc(path);
  if (isVideoPath(path)) {
    const video = document.createElement("video");
    video.className = "tom-media-video";
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.disablePictureInPicture = true;
    video.src = src;
    fragment.appendChild(video);
    if (badge) {
      const span = document.createElement("span");
      span.className = "tom-media-badge";
      span.textContent = String(stripQuery(path).split(".").pop() || "VIDEO").toUpperCase();
      fragment.appendChild(span);
    }
    return fragment;
  }

  const img = document.createElement("img");
  img.loading = "lazy";
  img.src = src;
  img.alt = alt;
  img.draggable = false;
  fragment.appendChild(img);
  return fragment;
}

const hoverVideoRoots = new WeakSet();

// Play video thumbnails only while hovered so 50+ cards in the dock/library never saturate the GPU decoder.
export function bindHoverVideos(root, cardSelector = ".tom-card-hover-media, .tom-dock-card, .tom-loc-card, .tom-persona-card, .tom-lib-strip") {
  if (!root || hoverVideoRoots.has(root)) return;
  hoverVideoRoots.add(root);

  const findVideo = target => {
    if (!(target instanceof Element)) return null;
    const card = target.closest(cardSelector);
    if (!card || !root.contains(card)) return null;
    return { card, video: card.querySelector("video.tom-media-video") };
  };

  root.addEventListener("pointerover", event => {
    const hit = findVideo(event.target);
    if (!hit?.video) return;
    if (event.relatedTarget instanceof Node && hit.card.contains(event.relatedTarget)) return;
    hit.video.play().catch(() => {});
  }, { passive: true });

  root.addEventListener("pointerout", event => {
    const hit = findVideo(event.target);
    if (!hit?.video) return;
    if (event.relatedTarget instanceof Node && hit.card.contains(event.relatedTarget)) return;
    try {
      hit.video.pause();
    } catch {}
  }, { passive: true });
}
