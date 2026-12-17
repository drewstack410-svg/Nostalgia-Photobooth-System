// Nostalgia Photobooth — public gallery viewer
// ---------------------------------------------
// Vanilla JS, no framework, no build step.
//
// New QRs are short:  ?s=<6-char-code>
// The page loads a JSON manifest from Cloudflare R2 (see config.js),
// then the photos and video listed in that file. Image/video URLs are
// NOT taken from the scanned link.
//
// Older printed QRs still work:
//   ?base=<r2_public_url>&ids=<key1,key2>&print=<key>&vids=<key1,key2>
//   ?cloud=<cloudinary_name>&ids=...   (pre-R2)
//
// UI is Template / Grid / GIF tabs. Template is the printed still,
// GIF plays the framed strip video on a loop.

(async function () {
  "use strict";

  const params = new URLSearchParams(window.location.search);

  // ─── DOM refs ───────────────────────────────────────────────────
  const titleEl = document.getElementById("title");
  const stageEl = document.getElementById("stage");
  const stageInner = document.getElementById("stageInner");
  const loadingEl = document.getElementById("loading");
  const errorEl = document.getElementById("error");
  const tabsEl = document.getElementById("tabs");
  const saveBtn = document.getElementById("saveBtn");
  const saveBtnLabel = document.getElementById("saveBtnLabel");
  const shareBtn = document.getElementById("shareBtn");
  const individualToggle = document.getElementById("individualToggle");
  const individualPanel = document.getElementById("individualPanel");
  const footnoteEl = document.getElementById("footnote");
  const filmstripEl = document.getElementById("filmstrip");
  const lightboxEl = document.getElementById("hlLightbox");
  const lightboxStage = document.getElementById("hlLightboxStage");
  const lightboxClose = document.getElementById("hlLightboxClose");
  let lightboxCleanup = null;
  let stripResizeCleanup = null;
  let videoSrcCleanup = null;

  if (loadingEl) loadingEl.hidden = false;

  const shortCode = resolveShortCode(params);
  const session = await resolveGallerySession(params, shortCode);
  if (!session) {
    showFatal(
      shortCode
        ? "Couldn't load this session. Check your connection and try scanning again."
        : "Scan the QR code on your printed strip to open your photos.",
    );
    return;
  }

  const r2Base = session.r2Base;
  const r2Proxy = session.r2Proxy || "/r2";
  const cloud = session.cloud;
  const tag = session.tag;
  const ids = session.ids;
  const fullIds =
    session.fullIds && session.fullIds.length ? session.fullIds : ids;
  const printId = session.printId;
  const vids = session.vids;
  const fullVids = session.fullVids || [];
  const layoutSlots = session.layoutSlots;
  const printAspect = session.printAspect;
  const gridRows = session.rows;
  const gridCols = session.cols;
  const title = session.title;

  titleEl.textContent = title;
  document.title = title;
  if (loadingEl) loadingEl.hidden = true;

  // ─── Build the view list ────────────────────────────────────────
  // Each view: { key, label, kind: 'image' | 'grid' | 'gif', ... }
  // Order sets tab order AND which one is active by default.
  const views = [];

  if (printId) {
    views.push({
      key: "template",
      label: "Strips",
      kind: "image",
      url: imageUrl(printId),
      downloadUrl: imageUrl(printId, {
        download: true,
        name: "nostalgia_template",
      }),
      downloadName: "nostalgia_template.png",
    });
  }

  if (ids.length > 0) {
    views.push({
      key: "grid",
      label: "Grid",
      kind: "grid",
      ids,
      downloadName: "nostalgia_grid.jpg",
    });
  }

  const gifId = session.gif || "";
  const highlightUrls = vids.map((id) => imageUrl(id));
  const fullHighlightUrls = fullVids.map((id) => imageUrl(id));

  function framedStripUrl() {
    // Prefer the composed strip video (new hlstrip key or legacy highlight-strip).
    const named = highlightUrls.find((u) =>
      /hlstrip|highlight-strip|highlight_strip/i.test(u),
    );
    if (named) return named;
    const mp4 = highlightUrls.find((u) => /\.mp4(\?|$)/i.test(u));
    if (mp4) return mp4;
    if (highlightUrls.length === 1) return highlightUrls[0];
    return "";
  }

  function inAppBrowserName() {
    const ua = navigator.userAgent || "";
    if (/Instagram/i.test(ua)) return "Instagram";
    if (/FBAN|FBAV|FB_IAB|FBOS/i.test(ua)) return "Facebook";
    if (/Line\//i.test(ua)) return "LINE";
    if (/MicroMessenger/i.test(ua)) return "WeChat";
    if (/Snapchat/i.test(ua)) return "Snapchat";
    if (/TikTok|musical_ly|Bytedance/i.test(ua)) return "TikTok";
    return "";
  }

  // iPhone / iPad (incl. desktop-mode iPadOS). <a download> does not put
  // files in Photos — Web Share with File objects is the reliable path.
  function isIosLike() {
    const ua = navigator.userAgent || "";
    if (/iPad|iPhone|iPod/i.test(ua)) return true;
    return (
      navigator.platform === "MacIntel" &&
      typeof navigator.maxTouchPoints === "number" &&
      navigator.maxTouchPoints > 1
    );
  }

  function canShareFiles(files) {
    try {
      return !!(
        navigator.share &&
        navigator.canShare &&
        navigator.canShare({ files })
      );
    } catch (_) {
      return false;
    }
  }

  if (footnoteEl) {
    const appName = inAppBrowserName();
    if (appName) {
      footnoteEl.hidden = false;
      footnoteEl.textContent =
        "Video may not play inside " +
        appName +
        ". Tap ⋯ and choose Open in Safari or Chrome.";
    }
  }

  // GIF tab looks like the highlight strip (looping photostrip video).
  // Hold-to-save and Save to Camera Roll store that strip MP4.
  // Prefer a real highlight-strip key — never a mistyped / missing object
  // that 404s and leaves guests on "Couldn't load this video".
  const gifImageUrl = gifId ? imageUrl(gifId) : "";
  let gifVideoUrl = framedStripUrl() || "";
  if (!gifVideoUrl && highlightUrls.length === 1) {
    gifVideoUrl = highlightUrls[0];
  }
  if (gifVideoUrl) {
    views.push({
      key: "gif",
      label: "GIF",
      kind: "gif",
      url: gifVideoUrl,
      downloadUrl: gifVideoUrl,
      downloadName: "highlight-strip.mp4",
    });
  } else if (gifImageUrl) {
    views.push({
      key: "gif",
      label: "GIF",
      kind: "gif",
      asImage: true,
      url: gifImageUrl,
      downloadUrl: imageUrl(gifId, {
        download: true,
        name: "nostalgia",
      }),
      downloadName: "nostalgia.gif",
    });
  } else if (printId) {
    // No strip video on R2 — still offer a GIF tab with the printed strip.
    views.push({
      key: "gif",
      label: "GIF",
      kind: "gif",
      asImage: true,
      url: imageUrl(printId),
      downloadUrl: imageUrl(printId, {
        download: true,
        name: "nostalgia_strip",
      }),
      downloadName: "nostalgia_strip.png",
    });
  }

  if (views.length === 0 && highlightUrls.length > 0) {
    views.push({
      key: "template",
      label: "Strips",
      kind: "image",
      url: "",
      downloadUrl: highlightUrls[0],
      downloadName: highlightDownloadName(vids[0]),
    });
  }

  if (views.length === 0) {
    showFatal("This link doesn't have anything to show yet.");
    return;
  }

  // â”€â”€â”€ State â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  let activeKey = views[0].key;

  // â”€â”€â”€ Render tabs (hidden entirely if there's only one view) â”€â”€â”€â”€â”€â”€
  if (views.length > 1) {
    views.forEach((view) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tab-btn";
      btn.textContent = view.label;
      btn.setAttribute("role", "tab");
      btn.dataset.key = view.key;
      btn.addEventListener("click", () => setActive(view.key));
      tabsEl.appendChild(btn);
    });
  }

  if (
    individualToggle &&
    (highlightUrls.length || fullHighlightUrls.length)
  ) {
    individualToggle.innerHTML =
      '<span aria-hidden="true">✂</span> save photos & videos';
  }
  let individualPanelBuilt = false;
  if (individualToggle && individualPanel) individualToggle.addEventListener("click", () => {
    const willShow = individualPanel.hidden;
    individualPanel.hidden = !willShow;
    individualToggle.classList.toggle("open", willShow);
    if (willShow && !individualPanelBuilt) buildIndividualPanel();
  });

  function buildIndividualPanel() {
    individualPanelBuilt = true;
    fullIds.forEach((id, i) => {
      const url = imageUrl(id);
      const downloadUrl = imageUrl(id, {
        download: true,
        name: `nostalgia_${i + 1}`,
      });
      const downloadName = `nostalgia_${i + 1}.jpg`;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "individual-thumb";
      btn.setAttribute("aria-label", `Save capture ${i + 1}`);

      const img = document.createElement("img");
      img.alt = `Capture ${i + 1}`;
      img.decoding = "async";
      btn.appendChild(img);
      void loadDisplayImage(img, url).catch(() => {
        img.alt = `Capture ${i + 1} unavailable`;
      });

      const check = document.createElement("span");
      check.className = "individual-thumb-check";
      check.textContent = "Saved";
      btn.appendChild(check);

      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await saveMediaUrl(downloadUrl, downloadName, "image/jpeg");
          btn.classList.add("saved");
        } catch (_) {
          alert("Couldn't save that photo. Try again.");
        } finally {
          btn.disabled = false;
        }
      });

      individualPanel.appendChild(btn);
    });

    const shotUrls = fullHighlightUrls.length ? fullHighlightUrls : [];
    const stripUrl = framedStripUrl();
    const videoItems = [];
    shotUrls.forEach((url, i) => {
      videoItems.push({
        url,
        downloadName: highlightDownloadName(url, i + 1),
        label: "Save highlight " + (i + 1),
      });
    });
    if (stripUrl && !shotUrls.includes(stripUrl)) {
      videoItems.push({
        url: stripUrl,
        downloadName: "nostalgia_strip.mp4",
        label: "Save strip highlight",
      });
    }
    if (!videoItems.length) {
      highlightUrls.forEach((url, i) => {
        const isStrip =
          /hlstrip|highlight-strip|highlight_strip/i.test(url) ||
          highlightUrls.length === 1;
        videoItems.push({
          url,
          downloadName: isStrip
            ? "nostalgia_strip.mp4"
            : highlightDownloadName(url, i + 1),
          label: "Save highlight " + (i + 1),
        });
      });
    }

    videoItems.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "individual-thumb is-video";
      btn.setAttribute("aria-label", item.label);

      const vid = document.createElement("video");
      const videoUrls = orderedMediaUrls(item.url);
      vid.src = videoUrls[0] || item.url;
      bindR2SrcFallback(vid);
      vid.muted = true;
      vid.playsInline = true;
      vid.setAttribute("playsinline", "");
      vid.preload = "metadata";
      btn.appendChild(vid);

      const badge = document.createElement("span");
      badge.className = "individual-thumb-play";
      badge.setAttribute("aria-hidden", "true");
      badge.innerHTML =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><polygon points="7,4 21,12 7,20"/></svg>';
      btn.appendChild(badge);

      const check = document.createElement("span");
      check.className = "individual-thumb-check";
      check.textContent = "Saved";
      btn.appendChild(check);

      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await saveMediaUrl(item.url, item.downloadName, "video/mp4");
          btn.classList.add("saved");
        } catch (_) {
          alert("Couldn't save that video. Try again.");
        } finally {
          btn.disabled = false;
        }
      });

      individualPanel.appendChild(btn);
    });
  }

  // â”€â”€â”€ Footnote â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  footnoteEl.textContent = `${ids.length} ${ids.length === 1 ? "memory" : "memories"} from your session`;

  if (errorEl) {
    errorEl.addEventListener("click", () => {
      const view = getView(activeKey);
      if (view) renderStage(view);
    });
  }

  // â”€â”€â”€ Initial render â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  setActive(activeKey);

  // â”€â”€â”€ Functions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  function getView(key) {
    return views.find((v) => v.key === key);
  }

  function isPngView(view) {
    if (!view) return false;
    if (view.kind === "image") return true;
    const name = `${view.downloadName || ""} ${view.url || ""}`;
    return /\.png(\?|$)/i.test(name);
  }

  function setActive(key) {
    activeKey = key;
    Array.from(tabsEl.children).forEach((el) => {
      const isActive = el.dataset.key === key;
      el.classList.toggle("active", isActive);
      el.setAttribute("aria-selected", isActive ? "true" : "false");
    });
    const view = getView(key);
    const isGifImage = view && view.kind === "gif" && view.asImage;
    const isGifVideo = view && view.kind === "gif" && !view.asImage;
    stageEl.classList.toggle("is-video", !!isGifVideo);
    stageEl.classList.toggle("is-gif-image", !!isGifImage);
    stageEl.classList.toggle("is-highlight-strip", false);
    stageEl.classList.toggle("is-png", isPngView(view));
    stageEl.classList.toggle("is-grid", !!(view && view.kind === "grid"));
    stageEl.style.removeProperty("--strip-ar");
    if (!(view && view.kind === "grid")) {
      stageEl.style.removeProperty("aspect-ratio");
    }
    if (stripResizeCleanup) {
      stripResizeCleanup();
      stripResizeCleanup = null;
    }
    if (filmstripEl) filmstripEl.hidden = true;
    if (filmstripEl) filmstripEl.innerHTML = "";
    closeHighlightLightbox();
    revokeVideoSrc();
    renderStage(view);
    updateGifHoldHint(view);
  }

  // iOS WebKit will not decode an image taller than 4096px or larger
  // than ~16 megapixels. A3 prints are 3508×4961, so <img> fires
  // error and the guest only sees "Couldn't load this". When that
  // happens, inflate the PNG here and draw a phone-sized copy.
  const IOS_MAX_EDGE = 2048;

  function candidateMediaUrls(url) {
    const list = [];
    const add = (next) => {
      const value = String(next || "");
      if (value && list.indexOf(value) < 0) list.push(value);
    };
    add(url);
    const key = mediaKey(url);
    const origins = [].concat((window.NOSTALGIA_GALLERY || {}).origins || []);
    origins.forEach((origin) => {
      const proxy = String(origin.proxy || "").replace(/\/+$/, "");
      if (proxy && key) add(proxy + "/" + key);
    });
    if (r2Proxy && key) add(r2Proxy + "/" + key);
    origins.forEach((origin) => {
      const base = String(origin.base || "").replace(/\/+$/, "");
      if (base && key) add(base + "/" + key);
    });
    return list;
  }

  function rasterTooLarge(img) {
    const w = img.naturalWidth || 0;
    const h = img.naturalHeight || 0;
    if (!w || !h) return true;
    // WebKit, Firefox, and many Android GPUs refuse images past
    // 4096px or ~16 megapixels. The stage is only a few hundred
    // pixels wide, so a smaller copy is the one every device can paint.
    if (Math.max(w, h) > 4096) return true;
    return w * h > 16 * 1024 * 1024;
  }

  function waitForImage(img, src) {
    return new Promise((resolve, reject) => {
      let settled = false;
      function finish(ok) {
        if (settled) return;
        settled = true;
        img.removeEventListener("load", onLoad);
        img.removeEventListener("error", onError);
        if (ok && rasterTooLarge(img)) ok = false;
        if (ok) resolve();
        else reject(new Error("img"));
      }
      function onLoad() {
        finish(img.naturalWidth > 0);
      }
      function onError() {
        finish(false);
      }
      img.addEventListener("load", onLoad);
      img.addEventListener("error", onError);
      img.src = src;
      // A cached file can finish inside the src assignment, before
      // the load event is delivered. complete is only trustworthy
      // after src is set.
      if (img.complete) finish(img.naturalWidth > 0);
    });
  }

  function pngU32(bytes, offset) {
    return (
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0
    );
  }

  function pngPaeth(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Same-origin /r2 first on every browser. A direct r2.dev request
  // needs CORS, which several mobile browsers drop.
  function orderedMediaUrls(url) {
    const local = [];
    const remote = [];
    candidateMediaUrls(url).forEach((item) => {
      if (item.charAt(0) === "/" || item.indexOf(location.origin) === 0) local.push(item);
      else remote.push(item);
    });
    return local.concat(remote);
  }

  async function fetchBytes(url) {
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        return new Uint8Array(await res.arrayBuffer());
      } catch (err) {
        lastError = err;
        await sleep(280 * (attempt + 1));
      }
    }
    console.warn("[Gallery] photo fetch failed:", url, lastError);
    return null;
  }

  function imageHasTransparency(imageData) {
    const data = imageData.data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 250) return true;
    }
    return false;
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(null);
      }, 8000);
      try {
        const done = (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(result || null);
        };
        if (type === "image/jpeg") canvas.toBlob(done, type, quality);
        else canvas.toBlob(done, type);
      } catch (_) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      }
    });
  }

  async function canvasObjectUrl(canvas, mime) {
    const type = mime || "image/jpeg";
    let blob = await canvasToBlob(canvas, type, 0.86);
    // PNG encode is slow or unsupported in some mobile browsers.
    // A JPEG still shows the strip; a failed encode shows nothing.
    if (!blob && type !== "image/jpeg") blob = await canvasToBlob(canvas, "image/jpeg", 0.86);
    if (blob) return URL.createObjectURL(blob);
    try {
      return type === "image/png" ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.86);
    } catch (_) {
      try {
        return canvas.toDataURL("image/jpeg", 0.86);
      } catch (_) {
        return "";
      }
    }
  }

  // Read inflated PNG rows without holding the whole bitmap. An A3 print
  // is ~70MB uncompressed; iOS jetsam kills that allocation at random.
  async function openInflateReader(bytes) {
    if (typeof DecompressionStream !== "function") return null;
    const modes = [
      { format: "deflate", data: bytes },
      {
        format: "deflate-raw",
        data: bytes.length > 6 ? bytes.subarray(2, bytes.length - 4) : bytes,
      },
    ];
    for (let i = 0; i < modes.length; i++) {
      try {
        const stream = new Blob([modes[i].data])
          .stream()
          .pipeThrough(new DecompressionStream(modes[i].format));
        const reader = stream.getReader();
        const first = await reader.read();
        if (first.done || !first.value || !first.value.length) {
          try {
            reader.cancel();
          } catch (_) {
            /* ignore */
          }
          continue;
        }
        return { reader, pending: first.value };
      } catch (_) {
        /* try the other wrapper */
      }
    }
    return null;
  }

  function inflateRawSync(bytes, expected) {
    const inflate = window.tinf_uncompress;
    if (typeof inflate !== "function" || bytes.length < 8 || !expected) return null;
    const raw = bytes.subarray(2, bytes.length - 4);
    try {
      return inflate(raw, new Uint8Array(expected));
    } catch (_) {
      return null;
    }
  }

  async function downscalePngBytes(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < 8; i++) {
      if (bytes[i] !== sig[i]) return "";
    }
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idats = [];
    let offset = 8;
    while (offset + 8 <= bytes.length) {
      const length = pngU32(bytes, offset);
      const type = String.fromCharCode(
        bytes[offset + 4],
        bytes[offset + 5],
        bytes[offset + 6],
        bytes[offset + 7],
      );
      const start = offset + 8;
      const end = start + length;
      if (end + 4 > bytes.length) return "";
      const data = bytes.subarray(start, end);
      if (type === "IHDR") {
        width = pngU32(data, 0);
        height = pngU32(data, 4);
        bitDepth = data[8];
        colorType = data[9];
        interlace = data[12];
      } else if (type === "IDAT") {
        idats.push(data);
      } else if (type === "IEND") {
        break;
      }
      offset = end + 4;
    }
    const channels =
      colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : colorType === 4 ? 2 : 0;
    if (
      !width ||
      !height ||
      bitDepth !== 8 ||
      interlace !== 0 ||
      !channels ||
      !idats.length
    ) {
      return "";
    }
    let total = 0;
    idats.forEach((part) => {
      total += part.length;
    });
    const idat = new Uint8Array(total);
    let written = 0;
    idats.forEach((part) => {
      idat.set(part, written);
      written += part.length;
    });
    const stride = width * channels;
    const rowBytes = stride + 1;
    const step = Math.max(1, Math.ceil(Math.max(width, height) / IOS_MAX_EDGE));
    const outW = Math.ceil(width / step);
    const outH = Math.ceil(height / step);
    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    const image = ctx.createImageData(outW, outH);
    const prev = new Uint8Array(stride);
    const cur = new Uint8Array(stride);

    function paintRow(y) {
      if (y % step !== 0) return;
      const oy = y / step;
      for (let x = 0, ox = 0; x < width; x += step, ox++) {
        const si = x * channels;
        const di = (oy * outW + ox) * 4;
        if (channels === 4) {
          image.data[di] = cur[si];
          image.data[di + 1] = cur[si + 1];
          image.data[di + 2] = cur[si + 2];
          image.data[di + 3] = cur[si + 3];
        } else if (channels === 3) {
          image.data[di] = cur[si];
          image.data[di + 1] = cur[si + 1];
          image.data[di + 2] = cur[si + 2];
          image.data[di + 3] = 255;
        } else if (channels === 2) {
          image.data[di] = image.data[di + 1] = image.data[di + 2] = cur[si];
          image.data[di + 3] = cur[si + 1];
        } else {
          image.data[di] = image.data[di + 1] = image.data[di + 2] = cur[si];
          image.data[di + 3] = 255;
        }
      }
    }

    function unfilter(raw, filter) {
      if (filter === 0) cur.set(raw);
      else if (filter === 1) {
        for (let i = 0; i < stride; i++) {
          const left = i >= channels ? cur[i - channels] : 0;
          cur[i] = (raw[i] + left) & 255;
        }
      } else if (filter === 2) {
        for (let i = 0; i < stride; i++) cur[i] = (raw[i] + prev[i]) & 255;
      } else if (filter === 3) {
        for (let i = 0; i < stride; i++) {
          const left = i >= channels ? cur[i - channels] : 0;
          cur[i] = (raw[i] + ((left + prev[i]) >> 1)) & 255;
        }
      } else if (filter === 4) {
        for (let i = 0; i < stride; i++) {
          const left = i >= channels ? cur[i - channels] : 0;
          const up = prev[i];
          const upLeft = i >= channels ? prev[i - channels] : 0;
          cur[i] = (raw[i] + pngPaeth(left, up, upLeft)) & 255;
        }
      } else {
        return false;
      }
      return true;
    }

    const readerState = await openInflateReader(idat);
    let decoded = false;
    if (readerState) {
      const reader = readerState.reader;
      let pending = readerState.pending;
      let pendingAt = 0;
      const rowBuf = new Uint8Array(rowBytes);
      let filled = 0;
      let y = 0;
      let failed = false;
      try {
        while (y < height && !failed) {
          while (filled < rowBytes) {
            if (pendingAt >= pending.length) {
              const next = await reader.read();
              if (next.done || !next.value || !next.value.length) {
                failed = true;
                break;
              }
              pending = next.value;
              pendingAt = 0;
            }
            const take = Math.min(rowBytes - filled, pending.length - pendingAt);
            rowBuf.set(pending.subarray(pendingAt, pendingAt + take), filled);
            pendingAt += take;
            filled += take;
          }
          if (failed) break;
          if (!unfilter(rowBuf.subarray(1), rowBuf[0])) {
            failed = true;
            break;
          }
          paintRow(y);
          prev.set(cur);
          filled = 0;
          y += 1;
        }
        decoded = !failed && y === height;
      } catch (_) {
        decoded = false;
      }
      try {
        reader.cancel();
      } catch (_) {
        /* ignore */
      }
    }
    if (!decoded) {
      prev.fill(0);
      const inflated = inflateRawSync(idat, rowBytes * height);
      if (!inflated || inflated.length < rowBytes * height) return "";
      for (let y = 0; y < height; y++) {
        const rowStart = y * rowBytes;
        if (!unfilter(inflated.subarray(rowStart + 1, rowStart + rowBytes), inflated[rowStart])) {
          return "";
        }
        paintRow(y);
        prev.set(cur);
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvasObjectUrl(canvas, imageHasTransparency(image) ? "image/png" : "image/jpeg");
  }

  async function downscaleImageUrl(url) {
    const buf = await fetchBytes(url);
    if (!buf) return "";
    const isPng =
      buf.length > 8 &&
      buf[0] === 137 &&
      buf[1] === 80 &&
      buf[2] === 78 &&
      buf[3] === 71;
    if (isPng) return downscalePngBytes(buf);
    if (typeof createImageBitmap !== "function") return "";
    try {
      const bitmap = await createImageBitmap(new Blob([buf]));
      const edge = Math.max(bitmap.width, bitmap.height);
      const scale = edge > IOS_MAX_EDGE ? IOS_MAX_EDGE / edge : 1;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        if (bitmap.close) bitmap.close();
        return "";
      }
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      if (bitmap.close) bitmap.close();
      return canvasObjectUrl(canvas);
    } catch (_) {
      return "";
    }
  }

  async function loadDisplayImage(img, url) {
    const urls = orderedMediaUrls(url);
    for (let i = 0; i < urls.length; i++) {
      try {
        await waitForImage(img, urls[i]);
        return;
      } catch (_) {
        /* next host, or the file is too large to paint */
      }
    }
    for (let i = 0; i < urls.length; i++) {
      try {
        const blobUrl = await downscaleImageUrl(urls[i]);
        if (!blobUrl) continue;
        await waitForImage(img, blobUrl);
        return;
      } catch (_) {
        /* next host */
      }
    }
    throw new Error("image");
  }

  async function renderStage(view) {
    errorEl.hidden = true;
    stageInner.innerHTML = "";

    if (view.kind === "grid") {
      loadingEl.hidden = true; // CSS grid renders instantly; each <img> loads on its own
      const grid = document.createElement("div");
      grid.className = "stage-grid";
      const layout = resolveShotGrid(view.ids.length);
      grid.style.gridTemplateColumns = `repeat(${layout.cols}, 1fr)`;
      grid.style.gridTemplateRows = `repeat(${layout.rows}, 1fr)`;
      stageEl.style.aspectRatio = `${layout.cols} / ${layout.rows}`;
      const cellCount = layout.cols * layout.rows;
      for (let i = 0; i < cellCount; i++) {
        if (i < view.ids.length) {
          const img = document.createElement("img");
          img.alt = `Capture ${i + 1}`;
          img.decoding = "async";
          grid.appendChild(img);
          void loadDisplayImage(img, imageUrl(view.ids[i])).catch(() => {
            img.alt = `Capture ${i + 1} unavailable`;
          });
        } else {
          const empty = document.createElement("div");
          empty.className = "stage-grid-empty";
          empty.setAttribute("aria-hidden", "true");
          grid.appendChild(empty);
        }
      }
      stageInner.appendChild(grid);
      updateSaveLabel(view);
      return;
    }

    if (view.kind === "gif" && view.asImage) {
      renderGifImage(view);
      return;
    }

    if (view.kind === "gif") {
      renderGifVideo(view);
      return;
    }

    // Strips tab: still print only (video lives on the GIF tab).
    // The image has to be in the document before src is set — a detached
    // Image() fails at random on iPhone.
    loadingEl.hidden = false;
    const img = document.createElement("img");
    img.className = "stage-img";
    img.alt = view.label;
    img.decoding = "async";
    stageInner.appendChild(img);
    updateSaveLabel(view);
    try {
      await loadDisplayImage(img, view.url);
      if (activeKey !== view.key || !stageInner.contains(img)) return;
      loadingEl.hidden = true;
    } catch (_) {
      if (activeKey !== view.key || !stageInner.contains(img)) return;
      loadingEl.hidden = true;
      errorEl.hidden = false;
    }
  }

  async function renderGifImage(view) {
    loadingEl.hidden = false;
    errorEl.hidden = true;
    updateSaveLabel(view);
    const img = document.createElement("img");
    img.className = "stage-img stage-gif";
    img.alt = "GIF";
    img.decoding = "async";
    stageInner.appendChild(img);
    bindHoldToSave(img);
    try {
      await loadDisplayImage(img, view.url);
      if (activeKey !== view.key || !stageInner.contains(img)) return;
      loadingEl.hidden = true;
    } catch (_) {
      if (activeKey !== view.key || !stageInner.contains(img)) return;
      loadingEl.hidden = true;
      errorEl.hidden = false;
    }
  }

  function gifSaveTarget(view) {
    if (!view || view.kind !== "gif") return null;
    const url = view.url || view.downloadUrl || framedStripUrl();
    if (!url) return null;
    const name = view.downloadName || "highlight-strip.mp4";
    const type = /\.gif(\?|$)/i.test(`${name} ${url}`)
      ? "image/gif"
      : "video/mp4";
    return { url, name, type };
  }

  function bindHoldToSave(el, suppressRef) {
    const HOLD_MS = 520;
    let timer = 0;
    let startX = 0;
    let startY = 0;

    function clearTimer() {
      if (!timer) return;
      clearTimeout(timer);
      timer = 0;
    }

    function onDown(e) {
      if (typeof e.button === "number" && e.button !== 0) return;
      const pt = e.touches ? e.touches[0] : e;
      startX = pt.clientX;
      startY = pt.clientY;
      clearTimer();
      if (el.setPointerCapture && e.pointerId != null) {
        try {
          el.setPointerCapture(e.pointerId);
        } catch (_) {
          /* ignore */
        }
      }
      timer = setTimeout(() => {
        timer = 0;
        if (suppressRef) suppressRef();
        if (navigator.vibrate) navigator.vibrate(12);
        void saveActiveView();
      }, HOLD_MS);
    }

    function onMove(e) {
      const pt = e.touches ? e.touches[0] : e;
      if (!pt) return;
      if (Math.hypot(pt.clientX - startX, pt.clientY - startY) > 14) {
        clearTimer();
      }
    }

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", clearTimer);
    el.addEventListener("pointercancel", clearTimer);
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  function updateGifHoldHint(view) {
    if (!footnoteEl) return;
    if (inAppBrowserName()) return;
    if (view && view.kind === "gif") {
      footnoteEl.hidden = false;
      footnoteEl.textContent = view.asImage
        ? "Press and hold the GIF to save it to Photos."
        : "Press and hold the strip to save the video.";
      return;
    }
    footnoteEl.hidden = true;
    footnoteEl.textContent = "";
  }

  function revokeVideoSrc() {
    if (!videoSrcCleanup) return;
    videoSrcCleanup();
    videoSrcCleanup = null;
  }

  function guessVideoMime(url, header) {
    const h = String(header || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (h.startsWith("video/")) return h;
    if (/\.webm(\?|$)/i.test(url)) return "video/webm";
    return "video/mp4";
  }

  // Phone cameras / in-app QR browsers often cannot stream MP4 through
  // the Vercel → R2 rewrite (no Range 206). Fetch the file, then play
  // a blob URL — same origin, explicit video/mp4, works in Safari.
  async function bindVideoSrc(video, url) {
    revokeVideoSrc();
    const probe = guessVideoMime(url, "");
    if (
      probe === "video/webm" &&
      video.canPlayType &&
      !video.canPlayType("video/webm")
    ) {
      throw new Error("webm-unsupported");
    }
    const urls = orderedMediaUrls(url);
    let lastError = null;
    for (let i = 0; i < urls.length; i++) {
      try {
        const res = await fetch(urls[i], { cache: "no-store" });
        if (!res.ok) throw new Error("video fetch " + res.status);
        const buf = await res.arrayBuffer();
        const type = sniffVideoMeta(buf).type || guessVideoMime(urls[i], res.headers.get("content-type"));
        const obj = URL.createObjectURL(new Blob([buf], { type }));
        videoSrcCleanup = () => URL.revokeObjectURL(obj);
        video.src = obj;
        return;
      } catch (err) {
        lastError = err;
      }
    }
    video.src = urls[0] || url;
    if (lastError) console.warn("[Gallery] video fetch failed:", lastError);
  }

  async function renderGifVideo(view) {
    loadingEl.hidden = false;
    errorEl.hidden = true;
    updateSaveLabel(view);
    const url = view.url || framedStripUrl() || highlightUrls[0];
    if (!url) {
      loadingEl.hidden = true;
      errorEl.hidden = false;
      return;
    }

    const wrap = document.createElement("div");
    wrap.className = "gif-video-wrap";

    const video = document.createElement("video");
    video.className = "stage-img stage-video-gif";
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.autoplay = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.preload = "auto";
    video.setAttribute("controlslist", "nodownload");
    video.setAttribute("aria-label", "Strip video");

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "video-play-btn";
    playBtn.hidden = true;
    playBtn.setAttribute("aria-label", "Play video");
    playBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="36" height="36" fill="currentColor"><polygon points="7,4 21,12 7,20"/></svg>';

    function showPlay() {
      playBtn.hidden = false;
    }
    function hidePlay() {
      playBtn.hidden = true;
    }

    video.addEventListener("playing", () => {
      if (activeKey !== view.key) return;
      loadingEl.hidden = true;
      errorEl.hidden = true;
      hidePlay();
    });
    video.addEventListener("pause", () => {
      if (activeKey !== view.key) return;
      showPlay();
    });
    video.addEventListener("error", () => {
      if (activeKey !== view.key) return;
      // Strip video missing on R2 (404) — show the printed still instead
      // of a dead player. Staff can Fix video from Admin Gallery.
      if (printId) {
        wrap.innerHTML = "";
        const img = document.createElement("img");
        img.className = "stage-img stage-gif";
        img.alt = "Photo strip";
        img.src = imageUrl(printId);
        bindR2SrcFallback(img);
        wrap.appendChild(img);
        loadingEl.hidden = true;
        errorEl.hidden = true;
        if (footnoteEl) {
          footnoteEl.hidden = false;
          footnoteEl.textContent =
            "Strip video isn't online yet — showing your printed strip. Ask staff to Fix video in Admin Gallery.";
        }
        return;
      }
      loadingEl.hidden = true;
      errorEl.hidden = false;
    });
    let suppressNextClick = false;
    playBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      video.play().catch(() => showPlay());
    });
    video.addEventListener("click", () => {
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      if (video.paused) video.play().catch(() => showPlay());
      else video.pause();
    });

    wrap.appendChild(video);
    wrap.appendChild(playBtn);
    stageInner.appendChild(wrap);
    bindHoldToSave(wrap, () => {
      suppressNextClick = true;
    });

    try {
      await bindVideoSrc(video, url);
    } catch (err) {
      if (activeKey !== view.key) return;
      loadingEl.hidden = true;
      errorEl.hidden = false;
      if (err && err.message === "webm-unsupported" && footnoteEl) {
        footnoteEl.hidden = false;
        footnoteEl.textContent =
          "This clip is WebM, which iPhone cannot play. Take a new session so the booth saves MP4.";
      }
      return;
    }

    const attempt = video.play();
    if (attempt && typeof attempt.then === "function") {
      attempt
        .then(() => {
          if (activeKey !== view.key) return;
          loadingEl.hidden = true;
          hidePlay();
        })
        .catch(() => {
          if (activeKey !== view.key) return;
          loadingEl.hidden = true;
          showPlay();
        });
    }
  }

  function updateSaveLabel(view) {
    saveBtnLabel.textContent = "Save all to Camera Roll";
    // Sharing a freshly-composited Grid/GIF would need the same async
    // build as saving it; keeping the share icon scoped to the
    // single-file Template view keeps this simple and fast.
    shareBtn.style.display =
      view.kind === "image" || view.kind === "gif" ? "flex" : "none";
  }

  function parseSlots(raw) {
    if (!raw) return [];
    return raw
      .split(",")
      .map((part) => {
        const n = part.split("_").map(Number);
        if (n.length < 4 || n.slice(0, 4).some((v) => !isFinite(v))) return null;
        return {
          x: n[0],
          y: n[1],
          w: n[2],
          h: n[3],
          r: n.length >= 5 && isFinite(n[4]) ? n[4] : 0,
          // Same shot index the booth printed — required so Fix video
          // (and any client compose) matches the strip poses.
          shot: n.length >= 6 && isFinite(n[5]) ? n[5] : undefined,
        };
      })
      .filter(Boolean);
  }

  function parsePrintAspect(raw) {
    const m = String(raw || "").match(/^(\d+)x(\d+)$/i);
    if (!m) return null;
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (w < 1 || h < 1) return null;
    return { w, h };
  }

  function parseGridAxis(raw) {
    const n = Math.floor(Number(raw));
    return Number.isFinite(n) && n >= 1 && n <= 16 ? n : 0;
  }

  function uniqueNear(values, eps) {
    const sorted = values.slice().sort((a, b) => a - b);
    const out = [];
    sorted.forEach((v) => {
      if (!out.length || Math.abs(v - out[out.length - 1]) > eps) out.push(v);
    });
    return out;
  }

  function inferGridFromSlots(slots) {
    if (!slots || slots.length < 1) return null;
    const cols = uniqueNear(
      slots.map((s) => s.x),
      0.04,
    ).length;
    const rows = uniqueNear(
      slots.map((s) => s.y),
      0.04,
    ).length;
    if (cols < 1 || rows < 1) return null;
    return { cols, rows };
  }

  // Grid tab: tight rows/cols for the photos that exist.
  // 4 → 2×2, 6 → 3×2, 8 → 4×2. No extra empty row.
  function resolveShotGrid(shotCount) {
    const n = Math.max(1, shotCount);
    if (n === 1) return { cols: 1, rows: 1 };
    if (n === 2) return { cols: 2, rows: 1 };
    if (n === 3) return { cols: 3, rows: 1 };
    if (n === 4) return { cols: 2, rows: 2 };
    if (n <= 6) return { cols: 3, rows: Math.ceil(n / 3) };
    if (n <= 8) return { cols: 4, rows: Math.ceil(n / 4) };
    const cols = Math.min(4, Math.ceil(Math.sqrt(n)));
    return { cols, rows: Math.ceil(n / cols) };
  }

  function defaultSlots(n, portrait) {
    const count = Math.max(1, n);
    let cols = 1;
    let rows = count;
    if (count === 2) {
      cols = portrait ? 1 : 2;
      rows = portrait ? 2 : 1;
    } else if (count === 3) {
      cols = portrait ? 1 : 3;
      rows = portrait ? 3 : 1;
    } else if (count === 4) {
      cols = 2;
      rows = 2;
    } else if (count <= 6) {
      cols = portrait ? 2 : 3;
      rows = Math.ceil(count / cols);
    } else {
      cols = 2;
      rows = Math.ceil(count / cols);
    }
    const padX = 0.055;
    const padY = 0.07;
    const gapX = 0.035;
    const gapY = 0.055;
    const cw = (1 - padX * 2 - gapX * (cols - 1)) / cols;
    const ch = (1 - padY * 2 - gapY * (rows - 1)) / rows;
    return Array.from({ length: count }, (_, i) => {
      const c = i % cols;
      const r = Math.floor(i / cols);
      return {
        x: padX + c * (cw + gapX),
        y: padY + r * (ch + gapY),
        w: cw,
        h: ch,
        r: 0,
      };
    });
  }

  // When the QR has no slot list, read photo windows off the printed
  // PNG (black film frames with photos already in the holes).
  function detectSlotsFromPrint(img) {
    try {
      const srcW = img.naturalWidth;
      const srcH = img.naturalHeight;
      if (!srcW || !srcH) return [];
      const maxW = 280;
      const scale = Math.min(1, maxW / srcW);
      const w = Math.max(1, Math.round(srcW * scale));
      const h = Math.max(1, Math.round(srcH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return [];
      ctx.drawImage(img, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      const seen = new Uint8Array(w * h);
      const isContent = (idx) => {
        const o = idx * 4;
        return 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2] > 38;
      };
      const rects = [];
      const minArea = w * h * 0.012;
      const stack = new Int32Array(w * h);
      for (let start = 0; start < w * h; start++) {
        if (seen[start] || !isContent(start)) continue;
        let sp = 0;
        stack[sp++] = start;
        seen[start] = 1;
        let minX = w;
        let maxX = 0;
        let minY = h;
        let maxY = 0;
        let area = 0;
        while (sp > 0) {
          const p = stack[--sp];
          const x = p % w;
          const y = (p / w) | 0;
          area++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          const nbs = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
          for (let k = 0; k < 4; k++) {
            const next = nbs[k];
            if (next < 0 || seen[next] || !isContent(next)) continue;
            seen[next] = 1;
            stack[sp++] = next;
          }
        }
        if (area < minArea) continue;
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        if (bw / w < 0.12 || bh / h < 0.12) continue;
        rects.push({
          x: minX / w,
          y: minY / h,
          w: bw / w,
          h: bh / h,
          r: 0,
        });
      }
      rects.sort((a, b) => a.y - b.y || a.x - b.x);
      const rows = [];
      rects.forEach((r) => {
        const row = rows.find(
          (grp) => Math.abs(grp[0].y - r.y) < Math.min(grp[0].h, r.h) * 0.5,
        );
        if (row) row.push(r);
        else rows.push([r]);
      });
      rows.forEach((row) => row.sort((a, b) => a.x - b.x));
      return rows.flat();
    } catch (err) {
      return [];
    }
  }

  function formatPlayerTime(secs) {
    if (!isFinite(secs) || secs < 0) return "0:00";
    const s = Math.floor(secs);
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }

  function closeHighlightLightbox() {
    if (lightboxCleanup) {
      lightboxCleanup();
      lightboxCleanup = null;
    }
    if (lightboxStage) lightboxStage.innerHTML = "";
    if (lightboxEl) lightboxEl.hidden = true;
    document.body.classList.remove("hl-lightbox-open");
  }

  if (lightboxClose) {
    lightboxClose.addEventListener("click", closeHighlightLightbox);
  }
  if (lightboxEl) {
    lightboxEl.addEventListener("click", (e) => {
      if (e.target === lightboxEl) closeHighlightLightbox();
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeHighlightLightbox();
  });

  function openHighlightLightbox(urls, startIndex) {
    closeHighlightLightbox();
    if (!lightboxEl || !lightboxStage || !urls.length) return;
    lightboxEl.hidden = false;
    document.body.classList.add("hl-lightbox-open");
    lightboxCleanup = mountHighlightPlayer(lightboxStage, urls, startIndex);
  }

  function mountHighlightPlayer(host, urls, startIndex) {
    const player = document.createElement("div");
    player.className = "player player-lightbox";

    const video = document.createElement("video");
    video.className = "stage-video";
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.muted = false;
    video.preload = "auto";
    video.setAttribute("controlslist", "nodownload");

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "player-nav player-prev";
    prevBtn.setAttribute("aria-label", "Previous clip");
    prevBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>';

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "player-nav player-next";
    nextBtn.setAttribute("aria-label", "Next clip");
    nextBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>';

    const bar = document.createElement("div");
    bar.className = "player-bar";

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "player-btn";
    playBtn.setAttribute("aria-label", "Play");

    const muteBtn = document.createElement("button");
    muteBtn.type = "button";
    muteBtn.className = "player-btn";
    muteBtn.setAttribute("aria-label", "Mute");

    const timeEl = document.createElement("span");
    timeEl.className = "player-time";
    timeEl.textContent = "0:00 / 0:00";

    const seek = document.createElement("input");
    seek.type = "range";
    seek.className = "player-seek";
    seek.min = "0";
    seek.max = "1000";
    seek.value = "0";
    seek.setAttribute("aria-label", "Seek");

    bar.appendChild(playBtn);
    bar.appendChild(muteBtn);
    bar.appendChild(timeEl);
    bar.appendChild(seek);

    player.appendChild(video);
    player.appendChild(prevBtn);
    player.appendChild(nextBtn);
    player.appendChild(bar);
    host.appendChild(player);

    let clipIndex = startIndex || 0;
    let seeking = false;
    const playIcon =
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><polygon points="6,4 20,12 6,20"/></svg>';
    const pauseIcon =
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
    const muteIcon =
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';
    const unmuteIcon =
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19 5a8 8 0 0 1 0 14"/></svg>';

    function setPlayUi() {
      const paused = video.paused;
      playBtn.innerHTML = paused ? playIcon : pauseIcon;
      playBtn.setAttribute("aria-label", paused ? "Play" : "Pause");
    }
    function setMuteUi() {
      muteBtn.innerHTML = video.muted ? muteIcon : unmuteIcon;
      muteBtn.setAttribute("aria-label", video.muted ? "Unmute" : "Mute");
    }
    function updateTime() {
      const dur = video.duration || 0;
      timeEl.textContent =
        formatPlayerTime(video.currentTime) + " / " + formatPlayerTime(dur);
      if (!seeking && dur > 0) {
        seek.value = String(Math.round((video.currentTime / dur) * 1000));
      }
      const pct = Number(seek.value) / 10;
      seek.style.background =
        "linear-gradient(90deg, #d2917a " +
        pct +
        "%, rgba(242, 212, 196, 0.28) " +
        pct +
        "%)";
    }
    function playClip(i) {
      clipIndex = ((i % urls.length) + urls.length) % urls.length;
      video.src = urls[clipIndex];
      video.play().catch(() => setPlayUi());
      setPlayUi();
      prevBtn.hidden = urls.length < 2;
      nextBtn.hidden = urls.length < 2;
    }

    playBtn.addEventListener("click", () => {
      if (video.paused) video.play().catch(() => {});
      else video.pause();
    });
    muteBtn.addEventListener("click", () => {
      video.muted = !video.muted;
      setMuteUi();
    });
    prevBtn.addEventListener("click", () => playClip(clipIndex - 1));
    nextBtn.addEventListener("click", () => playClip(clipIndex + 1));
    video.addEventListener("ended", () => playClip(clipIndex + 1));
    video.addEventListener("play", setPlayUi);
    video.addEventListener("pause", setPlayUi);
    video.addEventListener("timeupdate", updateTime);
    video.addEventListener("loadedmetadata", updateTime);
    seek.addEventListener("input", () => {
      seeking = true;
      const dur = video.duration || 0;
      if (dur) video.currentTime = (Number(seek.value) / 1000) * dur;
    });
    seek.addEventListener("change", () => {
      seeking = false;
    });

    setMuteUi();
    setPlayUi();
    playClip(clipIndex);

    return function cleanup() {
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }

  // Builds (once) and caches the client-side GIF Blob for a view, so
  // switching tabs back and forth or hitting Save doesn't re-encode.
  function getGifBlob(view) {
    if (!view._blobPromise) view._blobPromise = buildGifBlob(view.ids);
    return view._blobPromise;
  }

  saveBtn.addEventListener("click", () => saveActiveView());
  shareBtn.addEventListener("click", () => shareActiveView());

  async function fetchAsFile(url, filename, fallbackType) {
    async function once(target) {
      const res = await fetch(target);
      if (!res.ok) throw new Error("fetch failed");
      const blob = await res.blob();
      return new File([blob], filename, {
        type: blob.type || fallbackType || "application/octet-stream",
      });
    }
    const viaSite = sameOriginMediaUrl(url);
    try {
      return await once(viaSite);
    } catch (err) {
      if (viaSite !== url) {
        try {
          return await once(url);
        } catch (_) {
          /* try the other bucket below */
        }
      }
      const alt = swapR2Proxy(url);
      if (alt && alt !== url && alt !== viaSite) return await once(alt);
      throw err;
    }
  }

  async function saveFiles(files) {
    const list = files.filter(Boolean);
    if (!list.length) return;

    // iOS / iPadOS: only the share sheet can land files in Photos.
    // Prefer one multi-file share ("Save X Items"); fall back to one-by-one.
    if (isIosLike() && typeof navigator.share === "function") {
      if (canShareFiles(list)) {
        try {
          await navigator.share({ files: list, title });
          return;
        } catch (err) {
          if (err && err.name === "AbortError") return;
        }
      }
      for (let i = 0; i < list.length; i++) {
        const one = [list[i]];
        if (!canShareFiles(one)) {
          await saveBlob(list[i], list[i].name, list[i].type);
          continue;
        }
        try {
          await navigator.share({
            files: one,
            title: list[i].name || title,
          });
        } catch (err) {
          if (err && err.name === "AbortError") continue;
        }
      }
      return;
    }

    // Desktop / Android: silent <a download> for each file.
    for (let i = 0; i < list.length; i++) {
      await saveBlob(list[i], list[i].name, list[i].type);
      if (i < list.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }
  }

  async function fetchStripVideoFile() {
    const url = framedStripUrl();
    if (!url) return null;
    const raw = await fetchAsFile(url, "nostalgia_strip.mp4", "video/mp4");
    const buf = await raw.arrayBuffer();
    const meta = sniffVideoMeta(buf);
    return new File([buf], withVideoName("nostalgia_strip.mp4", meta.ext), {
      type: meta.type,
    });
  }

  async function fetchVideoFile(url, name) {
    const file = await fetchAsFile(url, name, "video/mp4");
    const buf = await file.arrayBuffer();
    const meta = sniffVideoMeta(buf);
    return new File([buf], withVideoName(name, meta.ext), { type: meta.type });
  }

  async function highlightFiles() {
    const files = [];
    const stripUrl = framedStripUrl();
    const shotUrls = fullHighlightUrls.length ? fullHighlightUrls : [];
    const urls = [];
    const names = [];

    shotUrls.forEach((url, i) => {
      urls.push(url);
      names.push(highlightDownloadName(url, i + 1));
    });
    if (stripUrl && !urls.includes(stripUrl)) {
      urls.push(stripUrl);
      names.push("nostalgia_strip.mp4");
    }
    if (!urls.length) {
      const fallback = stripUrl ? [stripUrl] : highlightUrls;
      fallback.forEach((url, i) => {
        urls.push(url);
        names.push(
          stripUrl && url === stripUrl
            ? "nostalgia_strip.mp4"
            : highlightDownloadName(
                url,
                fallback.length === 1 ? undefined : i + 1,
              ),
        );
      });
    }

    for (let i = 0; i < urls.length; i++) {
      try {
        files.push(await fetchVideoFile(urls[i], names[i]));
      } catch (_) {
        /* skip unreachable clip; others still save */
      }
    }
    return files;
  }

  async function saveHighlightClips() {
    const files = await highlightFiles();
    if (files.length) await saveFiles(files);
  }

  async function saveStripAndHighlights(view) {
    const files = [];
    if (highlightUrls.length || fullHighlightUrls.length) {
      files.push(...(await highlightFiles()));
    }
    if (view && view.downloadUrl) {
      try {
        files.push(
          await fetchAsFile(
            view.downloadUrl,
            view.downloadName || "nostalgia_template.png",
            "image/png",
          ),
        );
      } catch (_) {
        /* continue with videos */
      }
    }
    if (files.length) await saveFiles(files);
  }

  /** Every guest-facing asset for this session (photos + videos + strip). */
  async function collectAllSessionFiles(onProgress) {
    const files = [];
    const seen = new Set();

    function push(file) {
      if (!file) return;
      const key = `${file.name}|${file.size}|${file.type}`;
      if (seen.has(key)) return;
      seen.add(key);
      files.push(file);
    }

    function progress(msg) {
      if (typeof onProgress === "function") onProgress(msg);
    }

    progress("Saving strip…");
    if (printId) {
      try {
        push(
          await fetchAsFile(
            imageUrl(printId, {
              download: true,
              name: "nostalgia_template",
            }),
            "nostalgia_template.png",
            "image/png",
          ),
        );
      } catch (_) {
        /* optional */
      }
    }

    progress("Saving photos…");
    for (let i = 0; i < fullIds.length; i++) {
      try {
        push(
          await fetchAsFile(
            imageUrl(fullIds[i], {
              download: true,
              name: `nostalgia_${i + 1}`,
            }),
            `nostalgia_${i + 1}.jpg`,
            "image/jpeg",
          ),
        );
      } catch (_) {
        /* skip one photo */
      }
    }

    if (ids.length > 0) {
      try {
        progress("Saving grid…");
        const blob = await buildGridBlob(ids);
        push(new File([blob], "nostalgia_grid.jpg", { type: "image/jpeg" }));
      } catch (_) {
        /* grid is optional */
      }
    }

    progress("Saving videos…");
    try {
      const strip = await fetchStripVideoFile();
      push(strip);
    } catch (_) {
      /* no strip video */
    }
    const clips = await highlightFiles();
    clips.forEach(push);

    return files;
  }

  /** One photo/video — iOS share sheet or desktop download. */
  async function saveMediaUrl(url, filename, fallbackType) {
    const looksVideo =
      /^video\//i.test(fallbackType || "") ||
      /\.(mp4|webm|mov|m4v)(?:\?|$)/i.test(`${filename || ""} ${url}`);
    try {
      if (looksVideo) {
        const file = await fetchVideoFile(url, filename || "nostalgia.mp4");
        await saveFiles([file]);
        return;
      }
      const file = await fetchAsFile(
        url,
        filename || "nostalgia.jpg",
        fallbackType || "image/jpeg",
      );
      await saveFiles([file]);
    } catch (_) {
      await saveByUrl(url, filename);
    }
  }

  // iOS drops user-activation after long fetches; a second tap re-opens
  // the share sheet with files already prepared.
  let pendingIosSaveFiles = null;

  async function saveActiveView() {
    if (pendingIosSaveFiles && pendingIosSaveFiles.length) {
      const ready = pendingIosSaveFiles;
      pendingIosSaveFiles = null;
      setSaveBusy(true, "Choose Save Video / Save Image…");
      try {
        await saveFiles(ready);
      } catch (_) {
        alert("Couldn't save — try again.");
      } finally {
        setSaveBusy(false);
      }
      return;
    }

    setSaveBusy(true, "Preparing…");
    try {
      const files = await collectAllSessionFiles((msg) =>
        setSaveBusy(true, msg || "Preparing…"),
      );
      if (!files.length) {
        alert(
          "Couldn't find files to save — check your connection and try again.",
        );
        return;
      }

      if (isIosLike() && typeof navigator.share === "function") {
        // Try share in the same click first (works when prep is fast).
        if (canShareFiles(files)) {
          try {
            setSaveBusy(true, "Choose Save Video / Save Image…");
            await navigator.share({ files, title });
            return;
          } catch (err) {
            if (err && err.name === "AbortError") return;
            // NotAllowedError / other — need a fresh gesture.
          }
        }
        pendingIosSaveFiles = files;
        saveBtn.disabled = false;
        saveBtnLabel.textContent = `Tap again to save ${files.length} items`;
        return;
      }

      setSaveBusy(true, "Downloading…");
      await saveFiles(files);
    } catch (err) {
      alert(
        "Couldn't save that — check your connection and try again.",
      );
    } finally {
      if (!pendingIosSaveFiles) setSaveBusy(false);
    }
  }

  async function shareActiveView() {
    const view = getView(activeKey);
    if (!navigator.share || view.kind === "grid") return;
    try {
      const files = [];
      const gifSave = gifSaveTarget(view);
      if (gifSave) {
        try {
          files.push(
            await fetchAsFile(gifSave.url, gifSave.name, gifSave.type),
          );
        } catch (_) {
          /* fall through to URL share */
        }
      } else if (view.url) {
        try {
          files.push(
            await fetchAsFile(
              view.url,
              view.downloadName || "nostalgia_template.png",
              "image/png",
            ),
          );
        } catch (_) {
          /* skip strip if CORS blocks it */
        }
      }
      if (view.kind === "image" && framedStripUrl()) {
        try {
          const strip = await fetchStripVideoFile();
          if (strip) files.unshift(strip);
        } catch (_) {
          /* image-only share still works */
        }
      }
      if (files.length && navigator.canShare && navigator.canShare({ files })) {
        await navigator.share({ files, title });
        return;
      }
      if (view.url) await navigator.share({ url: view.url, title });
    } catch (err) {
      // User cancelled or the platform blocked.
    }
  }

  function setSaveBusy(busy, message) {
    saveBtn.disabled = busy;
    saveBtnLabel.textContent = busy
      ? message || "Preparing…"
      : "Save all to Camera Roll";
  }

  // Save a hosted asset by URL — Template / individual captures.
  // R2 has no attachment transform, so we fetch as a blob when CORS
  // allows (required for the gallery Grid/GIF canvas too).
  async function saveByUrl(url, filename) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const buf = await res.arrayBuffer();
        const looksVideo = /\.(mp4|webm|mov|m4v)(?:\?|$)/i.test(
          `${filename || ""} ${url}`,
        );
        if (looksVideo) {
          const meta = sniffVideoMeta(buf);
          const name = withVideoName(
            filename || "nostalgia_highlight.mp4",
            meta.ext,
          );
          const file = new File([buf], name, { type: meta.type });
          await saveFiles([file]);
          return;
        }
        const type = res.headers.get("content-type") || "image/jpeg";
        const file = new File([buf], filename || "nostalgia.jpg", { type });
        await saveFiles([file]);
        return;
      }
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }

    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.rel = "noopener";
      a.target = "_blank";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  // Desktop / Android download path. On iOS, prefer saveFiles() so the
  // share sheet can write into Photos; this remains the fallback.
  async function saveBlob(blob, filename, mimeType) {
    if (isIosLike() && typeof navigator.share === "function") {
      const file =
        blob instanceof File
          ? blob
          : new File([blob], filename || "nostalgia.bin", {
              type: mimeType || blob.type || "application/octet-stream",
            });
      if (canShareFiles([file])) {
        try {
          await navigator.share({ files: [file], title: file.name || title });
          return;
        } catch (err) {
          if (err && err.name === "AbortError") return;
        }
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // Composite every capture into one grid image, client-side. Cloudinary's
  // `multi` endpoint only stitches ANIMATED assets, not a static collage,
  // so this mirrors the same cover-fit-into-cell math the kiosk app uses
  // when building templates (see PrintingView.vue / SettingsView.vue).
  async function buildGridBlob(photoIds) {
    const imgs = await Promise.all(
      photoIds.map((id) => loadCorsImage(imageUrl(id))),
    );
    const layout = resolveShotGrid(imgs.length);
    const cols = layout.cols;
    const rows = layout.rows;
    const cell = 600;
    const gap = 10;
    const W = cols * cell + (cols - 1) * gap;
    const H = rows * cell + (rows - 1) * gap;

    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#2e4029";
    ctx.fillRect(0, 0, W, H);

    imgs.forEach((img, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = col * (cell + gap);
      const y = row * (cell + gap);
      drawCoverFit(ctx, img, x, y, cell, cell);
    });

    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("toBlob failed"))),
        "image/jpeg",
        0.92,
      );
    });
  }

  // Build an animated GIF client-side from every capture, using the
  // bundled gif.js (vendored locally as gif.js / gif.worker.js â€” no
  // CDN dependency, works offline once the page itself has loaded).
  // Frames are downscaled to keep encode time and file size
  // reasonable on a phone's CPU/data plan.
  const GIF_FRAME_MAX = 480;
  const GIF_FRAME_DELAY_MS = 800;

  function buildGifBlob(photoIds) {
    return new Promise((resolve, reject) => {
      Promise.all(photoIds.map((id) => loadCorsImage(imageUrl(id))))
        .then((imgs) => {
          if (typeof GIF === "undefined") {
            reject(new Error("GIF encoder failed to load"));
            return;
          }
          // All captures share the same aspect ratio (same camera/crop),
          // so size the shared canvas off the first frame.
          const first = imgs[0];
          const scale = Math.min(1, GIF_FRAME_MAX / first.naturalWidth);
          const w = Math.round(first.naturalWidth * scale);
          const h = Math.round(first.naturalHeight * scale);

          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");

          const gif = new GIF({
            workers: 2,
            quality: 10,
            width: w,
            height: h,
            workerScript: "gif.worker.js",
          });

          imgs.forEach((img) => {
            ctx.clearRect(0, 0, w, h);
            drawCoverFit(ctx, img, 0, 0, w, h);
            gif.addFrame(ctx, { copy: true, delay: GIF_FRAME_DELAY_MS });
          });

          gif.on("finished", (blob) => resolve(blob));
          gif.on("abort", () => reject(new Error("GIF encoding aborted")));
          gif.render();
        })
        .catch(reject);
    });
  }

  function loadCorsImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      // R2 public URLs need bucket CORS (GET from the gallery origin)
      // so this doesn't taint the canvas â€” required for toBlob().
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  function drawCoverFit(ctx, img, x, y, w, h) {
    const iw = img.naturalWidth || img.videoWidth || 0;
    const ih = img.naturalHeight || img.videoHeight || 0;
    if (!iw || !ih || w <= 0 || h <= 0) return;
    const imgAspect = iw / ih;
    const cellAspect = w / h;
    let sx = 0,
      sy = 0,
      sw = iw,
      sh = ih;
    if (imgAspect > cellAspect) {
      sw = ih * cellAspect;
      sx = (iw - sw) / 2;
    } else {
      sh = iw / cellAspect;
      sy = (ih - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  }

  function showFatal(message) {
    document.querySelector(".page").innerHTML =
      `<div class="stage" style="aspect-ratio:auto;padding:48px 24px;text-align:center;"><p>${escapeHtml(message)}</p></div>`;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function sniffVideoMeta(buf) {
    const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (
      b.length >= 8 &&
      b[4] === 0x66 &&
      b[5] === 0x74 &&
      b[6] === 0x79 &&
      b[7] === 0x70
    ) {
      return { ext: "mp4", type: "video/mp4" };
    }
    if (
      b.length >= 4 &&
      b[0] === 0x1a &&
      b[1] === 0x45 &&
      b[2] === 0xdf &&
      b[3] === 0xa3
    ) {
      return { ext: "webm", type: "video/webm" };
    }
    return { ext: "mp4", type: "video/mp4" };
  }

  function withVideoName(name, ext) {
    const base = String(name || "nostalgia_highlight").replace(
      /\.(mp4|webm|mov|m4v)$/i,
      "",
    );
    return `${base}.${ext}`;
  }

  function highlightDownloadName(idOrUrl, index) {
    const src = String(idOrUrl || "");
    const extMatch = src.match(/\.(mp4|webm|mov)(?:\?|$)/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : "mp4";
    const n = typeof index === "number" ? `_${index}` : "";
    return `nostalgia_highlight${n}.${ext}`;
  }

  function mediaKey(publicId) {
    const raw = String(publicId || "").trim();
    if (/^https?:\/\//i.test(raw)) {
      try {
        return new URL(raw).pathname.replace(/^\/+/, "");
      } catch {
        /* fall through */
      }
    }
    return raw.replace(/^\/+/, "");
  }

  function swapR2Proxy(url) {
    const current = String(url || "");
    const key = current
      .replace(/^https?:\/\/[^/]+/i, "")
      .replace(/^\/r2-2\//, "")
      .replace(/^\/r2\//, "")
      .replace(/^\/+/, "");
    if (!key) return "";
    const bases = []
      .concat((window.NOSTALGIA_GALLERY || {}).origins || [])
      .map((origin) => String(origin.base || "").replace(/\/+$/, ""))
      .filter(Boolean);
    const other = bases.find((base) => current.indexOf(base) !== 0);
    return other ? `${other}/${key}` : "";
  }

  function bindR2SrcFallback(el) {
    if (!el) return;
    el.addEventListener("error", () => {
      const tried = Number(el.dataset.r2Tried || "0");
      const current = el.currentSrc || el.src || "";
      const key = String(current)
        .replace(/^https?:\/\/[^/]+/i, "")
        .replace(/^\/r2-2\//, "")
        .replace(/^\/r2\//, "")
        .replace(/^\/+/, "");
      if (!key || tried > 1) return;
      const bases = []
        .concat((window.NOSTALGIA_GALLERY || {}).origins || [])
        .map((origin) => String(origin.base || "").replace(/\/+$/, ""))
        .filter(Boolean);
      const other = bases.find((base) => current.indexOf(base) !== 0);
      if (tried === 0 && other) {
        el.dataset.r2Tried = "1";
        el.src = `${other}/${key}`;
        return;
      }
      // Direct r2.dev failed in this browser. Load through the site
      // so the image is same-origin.
      if (r2Proxy) {
        el.dataset.r2Tried = "2";
        el.src = `${r2Proxy}/${key}`;
      }
    });
  }

  // On-screen images load from Cloudflare. Saving uses fetch(), which
  // phones block on r2.dev unless the file comes from this same site.
  function sameOriginMediaUrl(url) {
    const current = String(url || "");
    if (!r2Proxy || !current) return current;
    if (current.indexOf(r2Proxy + "/") === 0) return current;
    const bases = []
      .concat((window.NOSTALGIA_GALLERY || {}).origins || [])
      .map((origin) => String(origin.base || "").replace(/\/+$/, ""))
      .filter(Boolean);
    if (r2Base) bases.push(r2Base);
    for (let i = 0; i < bases.length; i++) {
      const base = bases[i];
      if (current.indexOf(base + "/") === 0) {
        return `${r2Proxy}/${current.slice(base.length + 1)}`;
      }
    }
    return current;
  }

  function imageUrl(publicId, options = {}) {
    const key = mediaKey(publicId);
    if (options.download && r2Proxy) {
      return `${r2Proxy}/${key}`;
    }
    if (r2Base) {
      return `${r2Base}/${key}`;
    }
    if (r2Proxy) {
      return `${r2Proxy}/${key}`;
    }
    return cloudinaryImageUrl(cloud, publicId, options);
  }

  function resolveShortCode(searchParams) {
    const fromQuery = (searchParams.get("s") || searchParams.get("code") || "")
      .trim();
    if (fromQuery) return fromQuery.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12);
    const path = (window.location.pathname || "").replace(/\/+$/, "");
    const match = path.match(/\/s\/([a-zA-Z0-9]{4,12})$/i);
    return match ? match[1] : "";
  }

  function splitKeys(raw) {
    return String(raw || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  async function resolveGallerySession(searchParams, code) {
    const shortCode = code || resolveShortCode(searchParams);
    if (shortCode) return loadManifestSession(shortCode);
    return loadLegacySession(searchParams);
  }

  async function loadManifestSession(code) {
    const cfg = window.NOSTALGIA_GALLERY || {};
    const folder = String(cfg.r2Folder || "nostalgia-photobooth")
      .replace(/^\/+|\/+$/g, "");
    const origins = Array.isArray(cfg.origins) ? cfg.origins.slice() : [];
    const primary = String(cfg.r2Base || "").trim().replace(/\/+$/, "");
    if (
      primary &&
      !origins.some(
        (o) => String(o.base || "").replace(/\/+$/, "") === primary,
      )
    ) {
      origins.push({ proxy: "/r2", session: "/session", base: primary });
    }
    const candidates = [];
    const seen = new Set();
    function add(url, origin) {
      if (!url || seen.has(url)) return;
      seen.add(url);
      candidates.push({ url, origin });
    }
    origins.forEach((origin) => {
      const base = String(origin.base || "").trim().replace(/\/+$/, "");
      if (base && folder) {
        add(`${base}/${folder}/s/${encodeURIComponent(code)}.json`, origin);
      }
    });
    origins.forEach((origin) => {
      const sessionPath = String(origin.session || "/session").replace(/\/+$/, "");
      add(`${sessionPath}/${encodeURIComponent(code)}.json`, origin);
    });
    if (!candidates.length) return null;

    for (let i = 0; i < candidates.length; i++) {
      const item = candidates[i];
      try {
        const res = await fetch(item.url, { cache: "no-cache" });
        if (!res.ok) continue;
        const data = await res.json();
        const sessionIds = [].concat(data.ids || []).map(String).filter(Boolean);
        const sessionFullIds = [].concat(data.fullIds || []).map(String).filter(Boolean);
        const sessionVids = [].concat(data.vids || []).map(String).filter(Boolean);
        const sessionFullVids = [].concat(data.fullVids || []).map(String).filter(Boolean);
        const sessionPrint = String(data.print || "").trim();
        const sessionGif = String(data.gif || "").trim();
        if (
          !sessionIds.length &&
          !sessionFullIds.length &&
          !sessionPrint &&
          !sessionGif &&
          !sessionVids.length &&
          !sessionFullVids.length
        ) {
          continue;
        }
        const origin = item.origin || {};
        return {
          r2Base: String(origin.base || primary || "").replace(/\/+$/, ""),
          r2Proxy: String(origin.proxy || "/r2").replace(/\/+$/, "") || "/r2",
          cloud: "",
          tag: code,
          ids: sessionIds,
          fullIds: sessionFullIds,
          printId: sessionPrint,
          gif: sessionGif,
          vids: sessionVids,
          fullVids: sessionFullVids,
          layoutSlots: parseSlots(String(data.slots || "")),
          printAspect: parsePrintAspect(String(data.par || "")),
          rows: parseGridAxis(data.rows),
          cols: parseGridAxis(data.cols),
          shots: parseGridAxis(data.shots),
          title: String(data.title || "Nostalgia Photobooth").trim(),
        };
      } catch (err) {
        console.warn("[Gallery] Manifest fetch failed:", item.url, err);
      }
    }
    return null;
  }

  function loadLegacySession(searchParams) {
    const legacyBase = (searchParams.get("base") || "")
      .trim()
      .replace(/\/+$/, "");
    const legacyCloud = (searchParams.get("cloud") || "").trim();
    const sessionIds = splitKeys(searchParams.get("ids"));
    const sessionPrint = (searchParams.get("print") || "").trim();
    const sessionVids = splitKeys(searchParams.get("vids"));
    if (
      (!legacyBase && !legacyCloud) ||
      (sessionIds.length === 0 && !sessionPrint && sessionVids.length === 0)
    ) {
      return null;
    }
    return {
      r2Base: legacyBase,
      r2Proxy: "/r2",
      cloud: legacyCloud,
      tag: (searchParams.get("tag") || "").trim(),
      ids: sessionIds,
      fullIds: [],
      printId: sessionPrint,
      gif: "",
      vids: sessionVids,
      fullVids: [],
      layoutSlots: parseSlots((searchParams.get("slots") || "").trim()),
      printAspect: parsePrintAspect((searchParams.get("par") || "").trim()),
      rows: parseGridAxis(searchParams.get("rows")),
      cols: parseGridAxis(searchParams.get("cols")),
      shots: parseGridAxis(searchParams.get("shots")),
      title: (searchParams.get("title") || "Nostalgia Photobooth").trim(),
    };
  }

  // Legacy Cloudinary delivery URL for QR codes printed before R2.
  function cloudinaryImageUrl(cloud, publicId, options = {}) {
    const transforms = [];
    if (options.download) {
      transforms.push(
        options.name ? `fl_attachment:${options.name}` : "fl_attachment",
      );
    } else {
      transforms.push("q_auto", "f_auto");
    }
    const transformPath = transforms.join(",");
    return `https://res.cloudinary.com/${cloud}/image/upload/${transformPath}/${publicId}`;
  }
})();
