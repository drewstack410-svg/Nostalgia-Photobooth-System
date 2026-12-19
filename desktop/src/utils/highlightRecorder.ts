/**
 * Session highlight clips: ~15s MP4 — last 10s of live view before the
 * shutter, then 5s of the frozen last frame. Encoded at the same
 * viewfinder crop as print stills (`highlightedViewRect`) so gallery
 * Strips and GIF cover-fit the same window. Clips also go to
 * Videos/NostalgiaPhotobooth.
 *
 * Packaged kiosks often lack a working hardware H.264 encoder (missing
 * GPU drivers, GPU blocklist, software canvas). VideoEncoder.configure()
 * can succeed then fail asynchronously — we probe, encode a test frame,
 * and fall back to MediaRecorder so other PCs still get a file.
 */

import { Muxer, ArrayBufferTarget } from "mp4-muxer";
import { isPlayableMp4 } from "./guestMp4";
import { objectUrlFromBlob } from "./mediaBytes";
import { highlightedViewRect } from "./viewfinderCrop";
import { flushEncoder, waitEncoderDrain } from "./videoEncoderGuard";

export const HIGHLIGHT_LEAD_MS = 10000;
export const HIGHLIGHT_PREVIEW_MS = 5000;

const MAX_WIDTH = 1280;
const FPS = 30;
const FRAME_MS = 1000 / FPS;
const TARGET_MS = HIGHLIGHT_LEAD_MS + HIGHLIGHT_PREVIEW_MS;

type AvcHwAccel = "no-preference" | "prefer-hardware" | "prefer-software";

export type HighlightCaptureOpts = {
  stream?: MediaStream | null;
  video?: HTMLVideoElement | null;
  /**
   * Latest still as a data-/blob-URL (Canon EVF). Prefer
   * `getStillImage` when the booth already paints an <img>.
   */
  getStillUrl?: () => string | null;
  /**
   * Live canvas source already decoding frames (Canon `.js-canon-evf`
   * <img>). Drawing this every pump tick avoids re-decoding the same
   * JPEG via `new Image()` — that path often froze the clip on frame 1.
   */
  getStillImage?: () => CanvasImageSource | null;
  getMirror?: () => boolean;
  /** Bake the booth filter onto each live frame (not the freeze blit). */
  applyLook?: (ctx: CanvasRenderingContext2D) => void;
  /** Same side-bar % CameraView crops into print stills. */
  cropBarPercent?: number;
  cropBarVerticalPercent?: number;
};

let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
let freezeCanvas: HTMLCanvasElement | null = null;
let recorder: MediaRecorder | null = null;
let chunks: Blob[] = [];
let pumping = false;
let recording = false;
let starting = false;
let frozen = false;
let sourceVideo: HTMLVideoElement | null = null;
let getStillUrl: (() => string | null) | null = null;
let getStillImage: (() => CanvasImageSource | null) | null = null;
let getMirror: (() => boolean) | null = null;
let applyLook: ((ctx: CanvasRenderingContext2D) => void) | null = null;
let cropBarPct = 0;
let cropBarVerticalPct = 0;
let stillImg: HTMLImageElement | null = null;
let stillBitmap: ImageBitmap | null = null;
let lastStillUrl = "";
let pendingStillUrl = "";
let stillLoading = false;
let mimeType = "video/mp4";
let startedAt = 0;
let encoder: VideoEncoder | null = null;
let muxer: Muxer<ArrayBufferTarget> | null = null;
let frameIndex = 0;
let lastTimestampUs = -1;
let lastKeyframeUs = -1;
let encodeError: string | null = null;
/** True while stopHighlightCapture is padding/muxing/remuxing. */
let finalizing = false;

export function isHighlightRecording(): boolean {
  // Do NOT treat `finalizing` as recording. Mid-session clip pad/remux is
  // fire-and-forget; if this returns true during finalize, CameraView skips
  // arming the next shot's highlight and can race a second stop().
  if (starting) return true;
  if (!recording) return false;
  if (encoder && encoder.state === "configured") return true;
  return recorder != null && recorder.state !== "inactive";
}

export function isHighlightFinalizing(): boolean {
  return finalizing;
}

export function pickRecorderMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  // Chromium's MediaRecorder "video/mp4" is fragmented — iPhone and
  // Safari call those files corrupted. Record WebM here, then remux
  // to a real H.264 MP4 before disk / R2 / the guest site.
  const types = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ];
  return types.find((t) => MediaRecorder.isTypeSupported(t)) || "";
}

function currentMirror(): boolean {
  return getMirror ? !!getMirror() : false;
}

function even(n: number): number {
  return Math.max(2, n & ~1);
}

function errText(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`;
  return String(e);
}

/** Draw the print/viewfinder crop onto the canvas (not the full sensor). */
function drawCropped(
  target: CanvasImageSource,
  srcW: number,
  srcH: number,
) {
  if (!canvas || !ctx || srcW < 1 || srcH < 1) return;
  const w = canvas.width;
  const h = canvas.height;
  const r = highlightedViewRect(srcW, srcH, cropBarPct, cropBarVerticalPct);
  const mirror = currentMirror();
  if (mirror) {
    ctx.save();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(target, r.sx, r.sy, r.sw, r.sh, 0, 0, w, h);
  if (mirror) ctx.restore();
}

function mediaSize(
  media: CanvasImageSource | null | undefined,
): { width: number; height: number } | null {
  if (!media) return null;
  if (media instanceof HTMLVideoElement) {
    if (media.readyState >= 2 && media.videoWidth >= 2) {
      return { width: media.videoWidth, height: media.videoHeight };
    }
    return null;
  }
  if (typeof ImageBitmap !== "undefined" && media instanceof ImageBitmap) {
    if (media.width >= 2 && media.height >= 2) {
      return { width: media.width, height: media.height };
    }
    return null;
  }
  const img = media as HTMLImageElement | HTMLCanvasElement;
  const w =
    "naturalWidth" in img
      ? img.naturalWidth || img.width
      : (img as HTMLCanvasElement).width;
  const h =
    "naturalHeight" in img
      ? img.naturalHeight || img.height
      : (img as HTMLCanvasElement).height;
  if (w >= 2 && h >= 2) return { width: w, height: h };
  return null;
}

function sizeFromSources(): { width: number; height: number } | null {
  if (sourceVideo && sourceVideo.readyState >= 2 && sourceVideo.videoWidth >= 2) {
    return { width: sourceVideo.videoWidth, height: sourceVideo.videoHeight };
  }
  const live = getStillImage?.() ?? null;
  const liveSize = mediaSize(live);
  if (liveSize) return liveSize;
  if (stillBitmap && stillBitmap.width >= 2) {
    return { width: stillBitmap.width, height: stillBitmap.height };
  }
  if (stillImg && stillImg.complete && stillImg.naturalWidth >= 2) {
    return { width: stillImg.naturalWidth, height: stillImg.naturalHeight };
  }
  return null;
}

function releaseStillBitmap() {
  if (stillBitmap) {
    try {
      stillBitmap.close();
    } catch {
      /* ignore */
    }
    stillBitmap = null;
  }
}

/**
 * Decode the latest Canon EVF JPEG without blocking the pump on a
 * single `Image()` that never advances past frame 1. Uses
 * createImageBitmap; overlaps decode of the newest URL while encoding.
 */
function pullStill() {
  const url = getStillUrl?.() || "";
  if (!url) return;
  pendingStillUrl = url;
  if (url === lastStillUrl && (stillBitmap || stillImg?.complete)) return;
  if (stillLoading) return;
  const next = pendingStillUrl;
  stillLoading = true;

  const finish = (ok: boolean) => {
    stillLoading = false;
    if (ok) lastStillUrl = next;
    if (pendingStillUrl && pendingStillUrl !== lastStillUrl) pullStill();
  };

  if (typeof createImageBitmap === "function") {
    fetch(next)
      .then((r) => r.blob())
      .then((blob) => createImageBitmap(blob))
      .then((bmp) => {
        if (!pumping && !recording && !starting) {
          bmp.close();
          finish(false);
          return;
        }
        releaseStillBitmap();
        stillBitmap = bmp;
        finish(true);
      })
      .catch(() => {
        // Fallback for data: URLs some Chromium builds reject via fetch.
        const img = new Image();
        img.onload = () => {
          stillImg = img;
          finish(true);
        };
        img.onerror = () => finish(false);
        img.src = next;
      });
    return;
  }

  const img = new Image();
  img.onload = () => {
    stillImg = img;
    finish(true);
  };
  img.onerror = () => finish(false);
  img.src = next;
}

function drawLiveOrFreeze() {
  if (!canvas || !ctx) return;
  if (frozen && freezeCanvas) {
    ctx.drawImage(freezeCanvas, 0, 0, canvas.width, canvas.height);
    return;
  }
  // Webcam: paint the <video>. Canon: prefer the live EVF <img> that
  // CameraView already updates every IPC frame — that stays in sync
  // with the preview. Only fall back to async-decoded stills.
  if (sourceVideo && sourceVideo.readyState >= 2 && sourceVideo.videoWidth >= 2) {
    drawCropped(sourceVideo, sourceVideo.videoWidth, sourceVideo.videoHeight);
  } else {
    const live = getStillImage?.() ?? null;
    const liveSize = mediaSize(live);
    if (live && liveSize) {
      drawCropped(live, liveSize.width, liveSize.height);
    } else {
      pullStill();
      if (stillBitmap && stillBitmap.width >= 2) {
        drawCropped(stillBitmap, stillBitmap.width, stillBitmap.height);
      } else if (stillImg && stillImg.complete && stillImg.naturalWidth >= 2) {
        drawCropped(stillImg, stillImg.naturalWidth, stillImg.naturalHeight);
      }
    }
  }
  if (ctx) {
    try {
      applyLook?.(ctx);
    } catch (e) {
      console.warn("[Highlight] applyLook failed:", e);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function encodeCanvasFrame() {
  if (!canvas || !encoder || encoder.state !== "configured") return;
  if (encodeError) return;
  if (!startedAt) return;
  try {
    const ts = Math.max(0, Math.round((performance.now() - startedAt) * 1000));
    if (lastTimestampUs >= 0 && ts - lastTimestampUs < 500) return;
    const duration =
      lastTimestampUs >= 0
        ? Math.max(1000, ts - lastTimestampUs)
        : Math.round(FRAME_MS * 1000);
    const keyFrame =
      lastKeyframeUs < 0 || ts - lastKeyframeUs >= 1_000_000;
    // createImageBitmap works on software canvases; VideoFrame(canvas)
    // often throws "unaccelerated" on kiosks without a working GPU.
    const bmp = await createImageBitmap(canvas);
    const frame = new VideoFrame(bmp, { timestamp: ts, duration });
    bmp.close();
    encoder.encode(frame, { keyFrame });
    frame.close();
    lastTimestampUs = ts;
    if (keyFrame) lastKeyframeUs = ts;
    frameIndex++;
  } catch (e) {
    encodeError = errText(e);
    console.warn("[Highlight] Encode frame failed:", encodeError);
  }
}

function requestRecorderFrame() {
  if (recorder && recorder.state === "recording") {
    try {
      (
        recorder.stream.getVideoTracks()[0] as MediaStreamTrack & {
          requestFrame?: () => void;
        }
      )?.requestFrame?.();
    } catch {
      /* ignore */
    }
  }
}

async function pumpLoop() {
  const stepMs = applyLook ? 1000 / 20 : FRAME_MS;
  while (pumping) {
    if (encoder) {
      const drained = await waitEncoderDrain(encoder, 10, 200);
      if (!drained) {
        // Skip one frame instead of blocking the kiosk for seconds.
        await sleep(stepMs);
        continue;
      }
    }
    drawLiveOrFreeze();
    await encodeCanvasFrame();
    requestRecorderFrame();
    await sleep(stepMs);
  }
}

async function pickAvcCodec(
  width: number,
  height: number,
): Promise<{ codec: string; hardwareAcceleration: AvcHwAccel } | null> {
  if (typeof VideoEncoder === "undefined") return null;
  const codecs = [
    "avc1.4D401F",
    "avc1.42001F",
    "avc1.42001E",
    "avc1.4D001E",
    "avc1.64001F",
  ];
  const modes: AvcHwAccel[] = ["prefer-software", "prefer-hardware", "no-preference"];
  for (const hardwareAcceleration of modes) {
    for (const codec of codecs) {
      try {
        const probe = await VideoEncoder.isConfigSupported({
          codec,
          width,
          height,
          bitrate: 3_000_000,
          framerate: FPS,
          avc: { format: "avc" },
          hardwareAcceleration,
        });
        if (probe.supported) return { codec, hardwareAcceleration };
      } catch {
        /* try next */
      }
    }
  }
  return null;
}

function closeEncoder() {
  try {
    if (encoder && encoder.state !== "closed") encoder.close();
  } catch {
    /* ignore */
  }
  encoder = null;
  muxer = null;
}

async function beginMp4Encoder(width: number, height: number): Promise<boolean> {
  if (typeof VideoEncoder === "undefined") {
    console.warn("[Highlight] VideoEncoder API missing");
    return false;
  }
  const picked = await pickAvcCodec(width, height);
  if (!picked) {
    console.warn("[Highlight] No H.264 VideoEncoder config is supported on this PC");
    return false;
  }

  encodeError = null;
  frameIndex = 0;
  lastTimestampUs = -1;
  lastKeyframeUs = -1;
  const target = new ArrayBufferTarget();
  muxer = new Muxer({
    target,
    video: {
      codec: "avc",
      width,
      height,
    },
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });
  try {
    encoder = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          muxer?.addVideoChunk(chunk, meta);
        } catch (e) {
          console.warn("[Highlight] Mux chunk failed:", e);
        }
      },
      error: (e) => {
        encodeError = e.message;
        console.warn("[Highlight] VideoEncoder error:", e);
      },
    });
    encoder.configure({
      codec: picked.codec,
      width,
      height,
      bitrate: 3_000_000,
      framerate: FPS,
      avc: { format: "avc" },
      hardwareAcceleration: picked.hardwareAcceleration,
    });
  } catch (e) {
    console.warn("[Highlight] VideoEncoder configure failed:", errText(e));
    closeEncoder();
    return false;
  }

  mimeType = "video/mp4";
  startedAt = performance.now();
  drawLiveOrFreeze();
  await encodeCanvasFrame();
  await sleep(40);
  if (encodeError || !encoder || encoder.state !== "configured") {
    console.warn(
      "[Highlight] VideoEncoder rejected the first frame:",
      encodeError || encoder?.state,
    );
    closeEncoder();
    encodeError = null;
    frameIndex = 0;
    lastTimestampUs = -1;
    lastKeyframeUs = -1;
    startedAt = 0;
    return false;
  }

  recording = true;
  console.log(
    `[Highlight] Encoding MP4 ${picked.codec} ${picked.hardwareAcceleration} ${width}x${height} ${FPS}fps`,
  );
  return true;
}

function beginRecorder(recStream: MediaStream, label: string): boolean {
  mimeType = pickRecorderMime();
  if (!mimeType) {
    console.warn("[Highlight] MediaRecorder not supported");
    return false;
  }
  try {
    recorder = new MediaRecorder(recStream, {
      mimeType,
      videoBitsPerSecond: 4_000_000,
    });
  } catch (e) {
    console.warn("[Highlight] MediaRecorder failed:", e);
    return false;
  }
  chunks = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };
  recorder.start(200);
  startedAt = performance.now();
  recording = true;
  console.log(`[Highlight] Recording ${label} ${mimeType}`);
  return true;
}

async function waitForSourceSize(timeoutMs = 2000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    pullStill();
    const size = sizeFromSources();
    if (size) return size;
    await sleep(50);
  }
  pullStill();
  return sizeFromSources();
}

async function startCanvasCapture(opts: HighlightCaptureOpts): Promise<boolean> {
  sourceVideo = opts.video ?? null;
  getStillUrl = opts.getStillUrl ?? null;
  getStillImage = opts.getStillImage ?? null;
  getMirror = opts.getMirror ?? null;
  applyLook = opts.applyLook ?? null;
  cropBarPct = Math.max(0, opts.cropBarPercent ?? 0);
  cropBarVerticalPct = Math.max(0, opts.cropBarVerticalPercent ?? 0);
  releaseStillBitmap();
  stillImg = null;
  lastStillUrl = "";
  pendingStillUrl = "";
  stillLoading = false;

  const size = await waitForSourceSize();
  if (!size) {
    console.warn("[Highlight] No live video to record yet");
    sourceVideo = null;
    getStillUrl = null;
    getStillImage = null;
    getMirror = null;
    applyLook = null;
    cropBarPct = 0;
    cropBarVerticalPct = 0;
    return false;
  }

  const view = highlightedViewRect(
    size.width,
    size.height,
    cropBarPct,
    cropBarVerticalPct,
  );
  const scale = Math.min(1, MAX_WIDTH / Math.max(view.sw, view.sh));
  canvas = document.createElement("canvas");
  canvas.width = even(Math.round(view.sw * scale));
  canvas.height = even(Math.round(view.sh * scale));
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText =
    "position:fixed;left:0;top:0;width:4px;height:4px;opacity:0.02;pointer-events:none;z-index:0";
  document.body.appendChild(canvas);
  ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!ctx) return false;

  frozen = false;
  freezeCanvas = null;
  pumping = true;
  drawLiveOrFreeze();

  // captureStream(0) + requestFrame after each paint — a fixed FPS rate
  // often re-encodes the same canvas bitmap on Electron software canvases
  // (looks like a frozen still in the guest GIF tab).
  const recStream = canvas.captureStream(0);
  // Canon EVF (getStillImage) → prefer direct MP4 encoder so we skip the
  // heavy WebM→MP4 remux that was freezing the next posing countdown.
  // Webcam live stream still prefers MediaRecorder (off-main-thread).
  const preferEncoder = typeof opts.getStillImage === "function";
  let started = false;
  if (preferEncoder) {
    started = await beginMp4Encoder(canvas.width, canvas.height);
    if (!started) {
      started = beginRecorder(
        recStream,
        `${canvas.width}x${canvas.height}`,
      );
    }
  } else {
    started = beginRecorder(
      recStream,
      `${canvas.width}x${canvas.height}`,
    );
    if (!started) {
      started = await beginMp4Encoder(canvas.width, canvas.height);
    }
  }
  if (!started) {
    pumping = false;
    canvas.remove();
    canvas = null;
    ctx = null;
    return false;
  }

  void pumpLoop();
  return true;
}

export async function startHighlightCapture(
  opts: HighlightCaptureOpts,
): Promise<boolean> {
  // Previous shot may still be padding/muxing on the singleton — caller
  // (armHighlightRecording) retries until countdown ends.
  if (finalizing) return false;
  if (recording) return true;
  if (starting) return false;
  starting = true;
  try {
    return await startCanvasCapture(opts);
  } finally {
    starting = false;
  }
}

export function freezeHighlightCapture() {
  drawLiveOrFreeze();
  if (canvas && ctx) {
    if (!freezeCanvas) freezeCanvas = document.createElement("canvas");
    freezeCanvas.width = canvas.width;
    freezeCanvas.height = canvas.height;
    const fctx = freezeCanvas.getContext("2d", { alpha: false });
    fctx?.drawImage(canvas, 0, 0);
  }
  frozen = true;
  console.log("[Highlight] Freeze locked for 5s tail");
}

/** Optional pad before freeze — must not block the shutter (kiosk UX). */
export async function waitForHighlightLead(): Promise<void> {
  if (!recording || !startedAt) return;
  const remain = HIGHLIGHT_LEAD_MS - (performance.now() - startedAt);
  if (remain > 50) {
    console.log(
      `[Highlight] Lead ${Math.round(remain)}ms short — capturing now, tail will pad the clip`,
    );
  }
}

function resetState() {
  pumping = false;
  recording = false;
  starting = false;
  frozen = false;
  sourceVideo = null;
  getStillUrl = null;
  getStillImage = null;
  getMirror = null;
  applyLook = null;
  cropBarPct = 0;
  cropBarVerticalPct = 0;
  stillImg = null;
  releaseStillBitmap();
  lastStillUrl = "";
  pendingStillUrl = "";
  stillLoading = false;
  recorder = null;
  chunks = [];
  if (canvas?.parentNode) canvas.remove();
  canvas = null;
  ctx = null;
  freezeCanvas = null;
  mimeType = "video/mp4";
  startedAt = 0;
  closeEncoder();
  frameIndex = 0;
  lastTimestampUs = -1;
  lastKeyframeUs = -1;
  encodeError = null;
}

export function abortHighlightCapture() {
  // Never wipe an in-flight finalize — CameraView used to unmount into
  // printing and abort the LAST shot's clip, so the strip video froze
  // on a still for that pose.
  if (finalizing) {
    console.warn("[Highlight] abort skipped — finalize in progress");
    return;
  }
  pumping = false;
  if (recorder && recorder.state !== "inactive") {
    try {
      recorder.stop();
    } catch {
      /* already stopped */
    }
  }
  resetState();
}

function blobToObjectUrl(blob: Blob): string {
  return objectUrlFromBlob(blob);
}

export async function stopHighlightCapture(): Promise<string | null> {
  // Serialize stops — a second call from the next shutter must not race
  // MediaRecorder.onstop / encoder flush on the same singleton.
  if (finalizing) return null;
  if (!recording) {
    abortHighlightCapture();
    return null;
  }
  finalizing = true;
  // Stop the live pump; this function owns the freeze pad + finalize.
  pumping = false;
  if (!freezeCanvas && canvas) {
    freezeHighlightCapture();
  }
  frozen = true;

  try {
    // Cap freeze pad at the preview tail (~5s). Padding all the way to
    // TARGET_MS when the lead started late held `recording`/`finalizing`
    // through the next Canon posing countdown and made shots 2+ look stuck.
    const padStep = FRAME_MS;
    const padDeadline = performance.now() + HIGHLIGHT_PREVIEW_MS;
    while (
      performance.now() < padDeadline &&
      performance.now() - startedAt < TARGET_MS
    ) {
      if (encoder && encoder.state === "configured" && !encodeError) {
        drawLiveOrFreeze();
        await encodeCanvasFrame();
      } else if (recorder && recorder.state === "recording") {
        drawLiveOrFreeze();
        requestRecorderFrame();
      } else {
        break;
      }
      await sleep(padStep);
    }

    recording = false;

    console.log(
      `[Highlight] Stopping after ${Math.round(performance.now() - startedAt)}ms (${frameIndex} frames)`,
    );

    const rec = recorder;
    const usedEncoder = !!(encoder && muxer);

    if (usedEncoder) {
      try {
        if (encoder && encoder.state === "configured") {
          await flushEncoder(encoder, 4000);
        }
      } catch (e) {
        console.warn("[Highlight] Encoder flush failed:", e);
      }
      await sleep(40);
      try {
        muxer?.finalize();
      } catch (e) {
        console.warn("[Highlight] Mux finalize failed:", e);
      }
      const buffer = muxer?.target.buffer;
      const frames = frameIndex;
      const err = encodeError;
      resetState();
      // Release the singleton before returning so the next shot can arm.
      finalizing = false;
      const bytes = buffer ? new Uint8Array(buffer) : null;
      if (bytes && frames >= 8 && isPlayableMp4(bytes)) {
        const blob = new Blob([bytes], { type: "video/mp4" });
        const url = blobToObjectUrl(blob);
        console.log(
          `[Highlight] Clip ready ${Math.round(blob.size / 1024)}KB video/mp4 (${frames} frames)`,
        );
        return url;
      }
      console.warn(
        "[Highlight] Encoder produced no usable file:",
        err || "empty mux",
      );
      return null;
    }

    if (!rec || rec.state === "inactive") {
      finalizing = false;
      abortHighlightCapture();
      return null;
    }
    const blob = await new Promise<Blob | null>((resolve) => {
      rec.onstop = () => {
        const type = rec.mimeType || mimeType || "video/webm";
        const out = new Blob(chunks, { type });
        resolve(out.size >= 100 ? out : null);
      };
      try {
        rec.requestData?.();
        rec.stop();
      } catch {
        resolve(null);
      }
    });
    const type = blob?.type || mimeType || "video/webm";
    resetState();
    // Do NOT remux here — remuxToGuestMp4 re-encodes on the main thread
    // and was freezing Canon shots 2+ during the next countdown. Caller
    // remuxes after the next pose is armed (or awaits on the last shot).
    finalizing = false;
    if (!blob) {
      console.warn("[Highlight] Clip empty");
      return null;
    }
    const rawUrl = blobToObjectUrl(blob);
    console.log(
      `[Highlight] Clip ready ${Math.round(blob.size / 1024)}KB ${type}`,
    );
    return rawUrl;
  } finally {
    finalizing = false;
  }
}
