/**
 * Guest QR media queue: persist pending R2 uploads, resume when the
 * booth is back online, and let Admin retry failed sessions.
 *
 * Jobs store file paths / publicIds only — never the photo bytes —
 * so localStorage stays small. Bytes are re-read from the session
 * folder (or used from memory on the first attempt).
 */
import { getR2Status, uploadBytesToR2, uploadToR2 } from "@/services/r2";
import { usePhotoboothStore } from "@/stores/photobooth";
import { usePaymentStore } from "@/stores/payment";
import { isBoothMode, useGalleryEventsStore, type GalleryEvent } from "@/stores/galleryEvents";
import type { MediaUploadStatus } from "@/stores/photobooth";
import {
  gallerySessionPayload,
  makeGalleryShortCode,
  publishGallerySession,
  shortCodeFromGalleryUrl,
  type GalleryLayoutMeta,
} from "@/utils/gallerySession";
import {
  publishBoothSession,
  listSyncedSessions,
  queueBoothUploadStatus,
  syncBoothSessionsFromR2,
  assignBoothSessions,
  type BoothSessionAssignment,
  type BoothUploadStatus,
} from "@/services/boothCloud";
import { isPlayableMp4, remuxToGuestMp4 } from "@/utils/guestMp4";
import { mediaUrlToBytes, objectUrlFromBlob, revokeMediaUrl } from "@/utils/mediaBytes";

const STORAGE_KEY = "nostalgia-pending-uploads";
const PING_TIMEOUT_MS = 4_000;
const FILE_UPLOAD_TIMEOUT_MS = 90_000;
const AUTO_RESUME_MS = 20_000;
/** Sessions saved after guest email became required. Older folders may omit it. */
const EMAIL_REQUIRED_AFTER = Date.parse("2026-12-21T00:00:00+08:00");

export type GalleryAssetKind =
  | "photo"
  | "photo-full"
  | "print"
  | "gif"
  | "highlight-strip"
  | "highlight-full";

export type GalleryUploadAsset = {
  kind: GalleryAssetKind;
  filename: string;
  publicId: string;
  mime: string;
  captureIndex?: number;
  /** In-memory only — stripped before persist. */
  dataUrl?: string;
  bytes?: Uint8Array;
};

export type GalleryUploadJob = {
  sessionId: string;
  sessionTs: number;
  sessionFolder: string | null;
  shortCode: string;
  templateId?: string;
  status: MediaUploadStatus;
  error?: string;
  /** Set when upload + gallery manifest succeed. */
  shareableUrl?: string;
  assets: GalleryUploadAsset[];
  layout?: GalleryLayoutMeta;
  email?: string;
  eventId?: string;
  eventName?: string;
  boothMode?: string;
  uploadedAssets?: number;
  pendingPublication?: ReturnType<typeof gallerySessionPayload>;
  updatedAt: number;
};

type PersistableJob = Omit<GalleryUploadJob, "assets"> & {
  assets: Array<Omit<GalleryUploadAsset, "dataUrl" | "bytes">>;
};

let jobs: GalleryUploadJob[] = loadJobs();
let processing = false;
let watcherStarted = false;
const inFlight = new Set<string>();
const listeners = new Set<() => void>();
const knownIds = new Set<string>();
const confirmed = new Set<string>();
const skipped = new Map<string, "missing" | "no code">();
let checking = false;
let checkingStorage = false;
let scanMessage = "";
let scanned = false;
let syncError = "";

function loadJobs(): GalleryUploadJob[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PersistableJob[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((j) => j && typeof j.sessionId === "string")
      .map((j) => ({
        ...j,
        status: j.status === "uploading" ? "pending" : j.status,
        assets: Array.isArray(j.assets) ? j.assets : [],
      }));
  } catch {
    return [];
  }
}

function persistJobs() {
  const slim: PersistableJob[] = jobs.map((j) => ({
    ...j,
    assets: j.assets.map(({ dataUrl: _d, bytes: _b, ...rest }) => rest),
  }));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(slim));
  } catch (e) {
    console.warn("[UploadQueue] Failed to persist jobs:", e);
  }
  notifyProgress();
}

function notifyProgress() {
  listeners.forEach((cb) => cb());
  queueBoothUploadStatus(getUploadQueueStatus());
}

export function onUploadQueueChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function listUploadJobs(): GalleryUploadJob[] {
  return jobs.map((j) => ({ ...j, assets: [...j.assets] }));
}

export function pendingUploadCount(): number {
  return jobs.filter((j) => j.status === "pending" || j.status === "failed")
    .length;
}

export function getUploadQueueStatus(): BoothUploadStatus {
  const ids = new Set(knownIds);
  const outstanding = new Set<string>();
  for (const job of jobs) {
    ids.add(job.sessionId);
    if (job.status !== "done") outstanding.add(job.sessionId);
  }
  const total = ids.size;
  const doneCount = [...ids].filter(id => confirmed.has(id) && !outstanding.has(id)).length;
  const failedCount = jobs.filter(j => j.status === "failed").length;
  const uploading = jobs.filter(j => j.status === "uploading");
  const current = uploading[0] || jobs.find(j => j.status !== "done");
  const verifying = checking || (!scanned && !syncError);
  const skippedCount = skipped.size;
  const complete = scanned && !checking && !syncError && doneCount + skippedCount === total;
  const status = uploading.length || verifying ? "uploading"
    : failedCount || syncError ? "failed"
    : !complete ? "pending" : total ? "done" : "idle";
  const summary = complete ? "Sync complete" : `${doneCount}/${total - skippedCount} sessions synced`;
  const partial = uploading.reduce((sum, job) =>
    sum + (job.pendingPublication ? 0.95 : (job.uploadedAssets || 0) / (job.assets.length + 2)), 0);
  const detail = syncError || (uploading.length && current
    ? current.pendingPublication ? "Saving to Firebase" : `${current.uploadedAssets || 0}/${current.assets.length} files`
    : checkingStorage ? scanMessage || "Checking remaining sessions in R2"
    : verifying ? "Checking Firebase" : failedCount ? `${failedCount} failed, retrying`
    : !complete ? "Waiting for confirmation" : "");
  return {
    status,
    progress: total ? Math.min(complete ? 100 : 99, Math.floor((doneCount + skippedCount + partial) * 100 / total)) : 0,
    doneCount, failedCount, uploadingCount: uploading.length,
    pendingCount: total - doneCount - skippedCount - failedCount - uploading.length,
    currentSessionId: current?.sessionId || "",
    currentShortCode: current?.shortCode || "",
    message: total ? [summary, detail].filter(Boolean).join(" · ") : detail || "No uploads in progress",
  };
}

export function jobForSession(sessionId?: string): GalleryUploadJob | undefined {
  if (!sessionId) return undefined;
  return jobs.find((j) => j.sessionId === sessionId);
}

function upsertJob(next: GalleryUploadJob) {
  const i = jobs.findIndex((j) => j.sessionId === next.sessionId);
  if (i >= 0) jobs[i] = next;
  else jobs.unshift(next);
  if (jobs.length > 80) {
    const keep = jobs.filter((j) => j.status !== "done");
    const done = jobs.filter((j) => j.status === "done").slice(0, 20);
    jobs = [...keep, ...done];
  }
  persistJobs();
}

function patchJob(sessionId: string, patch: Partial<GalleryUploadJob>) {
  const i = jobs.findIndex((j) => j.sessionId === sessionId);
  if (i < 0) return;
  jobs[i] = { ...jobs[i]!, ...patch, updatedAt: Date.now() };
  persistJobs();
}

function stampStrips(sessionId: string, status: MediaUploadStatus, shareableUrl?: string) {
  const store = usePhotoboothStore();
  store.patchRecentStripSession(sessionId, {
    uploadStatus: status,
    ...(shareableUrl ? { shareableUrl } : {}),
  });
}

/**
 * Chromium's navigator.onLine is a hint only. On many Windows mini-PCs
 * (NucBox and similar) it stays false with virtual NICs / NCSI even when
 * the booth has a working WAN path — so we never treat it as definitive.
 */
export function isBrowserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export type CloudReadyReason =
  | "ready"
  | "not-configured"
  | "unreachable"
  | "timeout";

export type UploadRetryResult = {
  ok: boolean;
  uploaded?: number;
  /** True when the cloud could not be reached / is not set up. */
  noConnection?: boolean;
  reason?: CloudReadyReason;
  /** Raw detail from the R2 status probe (HTTP code, missing keys, …). */
  detail?: string;
  sessionId?: string;
  shareableUrl?: string;
};

export async function probeCloud(
  timeoutMs = PING_TIMEOUT_MS,
): Promise<{ ready: boolean; reason: CloudReadyReason; detail?: string }> {
  // Always probe R2 — do not short-circuit on navigator.onLine.
  try {
    const status = await Promise.race([
      getR2Status(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("R2 ping timed out")), timeoutMs),
      ),
    ]);
    if (!status.configured) {
      return {
        ready: false,
        reason: "not-configured",
        detail: status.error || status.missing?.join(", "),
      };
    }
    if (status.apiOk) {
      return { ready: true, reason: "ready" };
    }
    return {
      ready: false,
      reason: "unreachable",
      detail: status.error || "Cloudflare R2 API check failed",
    };
  } catch (err) {
    return {
      ready: false,
      reason: "timeout",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function cloudIsReady(timeoutMs = PING_TIMEOUT_MS): Promise<boolean> {
  return (await probeCloud(timeoutMs)).ready;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out`)), ms),
    ),
  ]);
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + chunk)),
    );
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

function toUint8(bytes: Uint8Array | ArrayBuffer | number[] | { type?: string; data?: number[] } | null | undefined): Uint8Array | null {
  if (!bytes) return null;
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (Array.isArray(bytes)) return new Uint8Array(bytes);
  if (typeof bytes === "object" && Array.isArray((bytes as { data?: number[] }).data)) {
    return new Uint8Array((bytes as { data: number[] }).data);
  }
  return new Uint8Array(bytes as ArrayBuffer);
}

async function loadAssetPayload(
  job: GalleryUploadJob,
  asset: GalleryUploadAsset,
): Promise<{ dataUrl?: string; bytes?: Uint8Array; mime: string } | null> {
  if (asset.dataUrl) return { dataUrl: asset.dataUrl, mime: asset.mime };
  if (asset.bytes && asset.bytes.byteLength) {
    return { bytes: asset.bytes, mime: asset.mime };
  }
  const api = window.electronAPI;
  if (!api?.readSessionFile || !job.sessionFolder) return null;
  const rel = `${job.sessionFolder}/${asset.filename}`.replace(/\\/g, "/");
  const read = await api.readSessionFile(rel);
  if (!read?.success || !read.bytes) return null;
  const bytes = toUint8(read.bytes);
  if (!bytes) return null;
  const mime = read.mime || asset.mime;
  return { bytes, mime };
}

async function uploadAsset(
  payload: { dataUrl?: string; bytes?: Uint8Array; mime: string },
  publicId: string,
): Promise<{ url?: string; publicId?: string } | null> {
  const isBinary =
    payload.mime.startsWith("video/") || payload.mime === "image/gif";
  if (isBinary) {
    let bytes = payload.bytes;
    if (!bytes && payload.dataUrl) {
      const comma = payload.dataUrl.indexOf(",");
      if (comma < 0) return null;
      const bin = atob(payload.dataUrl.slice(comma + 1));
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    }
    if (!bytes) return null;
    if (payload.mime.startsWith("video/") && !isPlayableMp4(bytes)) {
      const rawUrl = objectUrlFromBlob(new Blob([bytes], { type: payload.mime }));
      const remuxed = await remuxToGuestMp4(rawUrl);
      const parsed = remuxed ? await mediaUrlToBytes(remuxed) : null;
      revokeMediaUrl(rawUrl);
      if (remuxed && remuxed !== rawUrl) revokeMediaUrl(remuxed);
      if (parsed && isPlayableMp4(parsed.bytes)) {
        bytes = parsed.bytes;
      } else {
        throw new Error(`Clip is not a playable MP4: ${publicId}`);
      }
    }
    const videoId = payload.mime.startsWith("video/")
      ? publicId.replace(/\.[a-z0-9]+$/i, "") + ".mp4"
      : publicId;
    const cr = await withTimeout(
      uploadBytesToR2(
        bytes,
        payload.mime.startsWith("video/") ? "video/mp4" : payload.mime,
        "nostalgia-photobooth",
        videoId,
      ),
      FILE_UPLOAD_TIMEOUT_MS,
      videoId,
    );
    if (cr.success && cr.publicId) return { url: cr.url, publicId: cr.publicId };
    throw new Error(cr.error || `Upload failed: ${publicId}`);
  }

  let dataUrl = payload.dataUrl;
  if (!dataUrl && payload.bytes) {
    dataUrl = bytesToDataUrl(payload.bytes, payload.mime);
  }
  if (!dataUrl) return null;
  const cr = await withTimeout(
    uploadToR2(dataUrl, "nostalgia-photobooth", publicId),
    FILE_UPLOAD_TIMEOUT_MS,
    publicId,
  );
  if (cr.success && cr.publicId) return { url: cr.url, publicId: cr.publicId };
  throw new Error(cr.error || `Upload failed: ${publicId}`);
}

export function enqueueGalleryUpload(job: GalleryUploadJob): GalleryUploadJob {
  knownIds.add(job.sessionId);
  skipped.delete(job.sessionId);
  confirmed.delete(job.sessionId);
  const next: GalleryUploadJob = {
    ...job,
    email: job.email || usePaymentStore().guestEmail || undefined,
    ...sessionEventFields(job),
    status: "pending",
    error: undefined,
    updatedAt: Date.now(),
  };
  upsertJob(next);
  stampStrips(next.sessionId, "pending");
  return next;
}

export async function processSessionUpload(sessionId: string): Promise<boolean> {
  const job = jobs.find((j) => j.sessionId === sessionId);
  if (!job) return false;
  if (job.status === "done") return true;
  if (inFlight.has(sessionId)) return false;
  inFlight.add(sessionId);

  patchJob(sessionId, {
    status: "uploading",
    error: undefined,
    uploadedAssets: 0,
  });
  stampStrips(sessionId, "uploading");

  try {
    if (job.pendingPublication) {
      const email = await resolveJobEmail(job);
      const publication = {
        ...job.pendingPublication,
        email: email || job.pendingPublication.email || "",
      };
      if (!publication.printUrl) throw new Error("Print output is required");
      if (!normalizeSessionEmail(publication.email) && job.sessionTs >= EMAIL_REQUIRED_AFTER) {
        throw new Error("Guest email is required");
      }
      await publishBoothSession(publication);
      confirmed.add(sessionId);
      stampStrips(sessionId, "done", job.shareableUrl);
      patchJob(sessionId, { status: "done", pendingPublication: undefined, email: publication.email || job.email });
      return true;
    }
    const photoIds: string[] = [];
    const fullStillIds: string[] = [];
    const photoMeta: Array<{ url: string; publicId: string }> = [];
    let printId: string | undefined;
    const stripIds: string[] = [];
    const fullVids: string[] = [];
    let gifId: string | undefined;
    let uploadedAssets = 0;
    const markAssetDone = () => {
      uploadedAssets += 1;
      patchJob(sessionId, { uploadedAssets });
    };

    for (const asset of job.assets) {
      const isHighlight =
        asset.kind === "highlight-strip" || asset.kind === "highlight-full";
      let payload: { dataUrl?: string; bytes?: Uint8Array; mime: string } | null;
      try {
        payload = await loadAssetPayload(job, asset);
      } catch (e) {
        if (isHighlight) {
          console.warn("[UploadQueue] Skip highlight load:", asset.filename, e);
          markAssetDone();
          continue;
        }
        throw e;
      }
      if (!payload) {
        if (isHighlight) {
          console.warn("[UploadQueue] Skip missing highlight:", asset.filename);
          markAssetDone();
          continue;
        }
        throw new Error(`Missing local file: ${asset.filename}`);
      }
      let uploaded: { url?: string; publicId?: string } | null;
      try {
        uploaded = await uploadAsset(payload, asset.publicId);
      } catch (e) {
        if (isHighlight) {
          console.warn("[UploadQueue] Skip highlight upload:", asset.filename, e);
          markAssetDone();
          continue;
        }
        throw e;
      }
      if (!uploaded?.publicId) {
        if (isHighlight) {
          console.warn("[UploadQueue] Skip highlight with no id:", asset.filename);
          markAssetDone();
          continue;
        }
        throw new Error(`Upload produced no id: ${asset.filename}`);
      }
      if (asset.kind === "photo") {
        photoIds.push(uploaded.publicId);
        if (uploaded.url) {
          photoMeta.push({ url: uploaded.url, publicId: uploaded.publicId });
        }
      } else if (asset.kind === "photo-full") {
        fullStillIds.push(uploaded.publicId);
      } else if (asset.kind === "print") {
        printId = uploaded.publicId;
      } else if (asset.kind === "highlight-strip") {
        stripIds.push(uploaded.publicId);
      } else if (asset.kind === "gif") {
        gifId = uploaded.publicId;
      } else {
        fullVids.push(uploaded.publicId);
      }
      markAssetDone();
    }

    const shareableUrl = await withTimeout(
      publishGallerySession({
        shortCode: job.shortCode,
        publicIds: photoIds,
        printId,
        videoIds: stripIds.length ? stripIds : undefined,
        fullIds: fullStillIds.length
          ? fullStillIds
          : photoIds.length
            ? photoIds
            : undefined,
        fullVids: fullVids.length ? fullVids : undefined,
        gifId,
        layout: job.layout,
      }),
      FILE_UPLOAD_TIMEOUT_MS,
      "gallery manifest",
    );
    if (!shareableUrl) {
      throw new Error("Gallery manifest upload failed");
    }

    const email = await resolveJobEmail(job);
    if (!printId) throw new Error("Print output is required");
    if (!email && (job.sessionTs || 0) >= EMAIL_REQUIRED_AFTER) {
      throw new Error("Guest email is required");
    }
    const pendingPublication = gallerySessionPayload({
      code: job.shortCode, sessionId,
      createdAt: new Date(job.sessionTs || Date.now()).toISOString(),
      photoIds: photoIds.length ? photoIds : fullStillIds,
      videoIds: stripIds, fullVids, printId, gifId, galleryUrl: shareableUrl,
      email,
      eventId: job.eventId,
      eventName: job.eventName,
      boothMode: job.boothMode,
    });
    if (!pendingPublication.printUrl) throw new Error("Print output is required");
    patchJob(sessionId, { pendingPublication, shareableUrl, email: email || undefined });
    await publishBoothSession(pendingPublication);
    confirmed.add(sessionId);
    const store = usePhotoboothStore();
    store.patchRecentStripSession(sessionId, {
      uploadStatus: "done",
      shareableUrl,
      cloudinaryPhotos: photoMeta.length ? photoMeta : undefined,
      cloudinaryUrl: photoMeta[0]?.url,
      cloudinaryPublicId: photoMeta[0]?.publicId,
    });
    patchJob(sessionId, {
      status: "done",
      pendingPublication: undefined,
      error: undefined,
      shareableUrl,
    });
    console.log("[UploadQueue] Session uploaded:", sessionId, shareableUrl);
    return true;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.warn("[UploadQueue] Session upload failed:", sessionId, error);
    patchJob(sessionId, { status: "failed", error });
    stampStrips(sessionId, "failed");
    return false;
  } finally {
    inFlight.delete(sessionId);
  }
}

export async function submitGalleryUpload(job: GalleryUploadJob): Promise<boolean> {
  enqueueGalleryUpload(job);
  const ready = await cloudIsReady();
  if (!ready) {
    console.warn(
      "[UploadQueue] Offline or slow R2 — session left pending:",
      job.sessionId,
    );
    return false;
  }
  return processSessionUpload(job.sessionId);
}

export async function processPendingUploads(): Promise<number> {
  if (processing) return 0;
  const due = jobs.filter((j) => j.status === "pending" || j.status === "failed");
  if (!due.length) return 0;
  if (!(await cloudIsReady())) return 0;

  processing = true;
  let ok = 0;
  try {
    for (const job of due) {
      const done = await processSessionUpload(job.sessionId);
      if (done) ok += 1;
    }
  } finally {
    processing = false;
  }
  return ok;
}

export async function retrySessionUpload(
  sessionId: string,
): Promise<UploadRetryResult> {
  let job: GalleryUploadJob | undefined = jobs.find(
    (j) => j.sessionId === sessionId,
  );
  if (!job) {
    const rebuilt = await reconstructJobFromDisk(sessionId);
    if (!rebuilt) return { ok: false };
    job = rebuilt;
    enqueueGalleryUpload(job);
  } else if (job.status === "done") {
    return { ok: true };
  } else {
    patchJob(sessionId, { status: "pending", error: undefined });
    stampStrips(sessionId, "pending");
  }
  const probe = await probeCloud();
  if (!probe.ready) {
    return {
      ok: false,
      noConnection: true,
      reason: probe.reason,
      detail: probe.detail,
    };
  }
  const ok = await processSessionUpload(sessionId);
  const doneJob = jobs.find((j) => j.sessionId === sessionId);
  return { ok, sessionId, shareableUrl: doneJob?.shareableUrl };
}

export async function retryPendingUploads(): Promise<UploadRetryResult> {
  for (const job of jobs) {
    if (job.status === "failed") {
      patchJob(job.sessionId, { status: "pending", error: undefined });
      stampStrips(job.sessionId, "pending");
    }
  }
  if (processing) return { ok: true, uploaded: 0 };
  const due = jobs.filter((j) => j.status === "pending" || j.status === "failed");
  if (!due.length) return { ok: true, uploaded: 0 };
  const probe = await probeCloud();
  if (!probe.ready) {
    return {
      ok: false,
      uploaded: 0,
      noConnection: true,
      reason: probe.reason,
      detail: probe.detail,
    };
  }
  processing = true;
  let uploaded = 0;
  try {
    for (const job of due) {
      if (await processSessionUpload(job.sessionId)) uploaded += 1;
    }
  } finally {
    processing = false;
  }
  return { ok: uploaded > 0, uploaded };
}

function eventNameFromFolder(folder?: string | null): string {
  const match = String(folder || "").replace(/\\/g, "/").match(/(?:^|\/)Events\/([^/]+)\//i);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

function sanitizeEventFolderName(name: string): string {
  const cleaned = String(name || "")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .slice(0, 60);
  return cleaned || "Event";
}

function eventFolderFromPath(folder?: string | null): string {
  const match = String(folder || "").replace(/\\/g, "/").match(/(?:^|\/)Events\/([^/]+)\//i);
  return match?.[1] ? decodeURIComponent(match[1]).toLowerCase() : "";
}

function matchLocalEvent(
  local: { folder?: string; eventId?: string; eventName?: string; sessionId?: string },
  events: GalleryEvent[],
): GalleryEvent | null {
  const eventId = String(local.eventId || "").trim();
  if (eventId) {
    const byId = events.find((event) => event.id === eventId);
    if (byId) return byId;
  }
  const folderName = eventFolderFromPath(local.folder) || sanitizeEventFolderName(local.eventName || "").toLowerCase();
  if (folderName && folderName !== "event") {
    const byFolder = events.filter((event) => sanitizeEventFolderName(event.name).toLowerCase() === folderName);
    if (byFolder.length === 1) return byFolder[0]!;
    if (byFolder.length > 1) {
      return [...byFolder].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0] || null;
    }
  }
  const folder = String(local.folder || "").replace(/\\/g, "/").toLowerCase();
  if (!folder) return null;
  const strips = usePhotoboothStore().recentStrips.filter((strip) => strip.sessionId === local.sessionId);
  return events.find((event) => event.photoIds.some((photoId) => {
    const id = String(photoId || "").replace(/\\/g, "/").toLowerCase();
    if (!id) return false;
    if (id.includes(`/${folder}/`) || id.startsWith(`${folder}/`) || id.includes(folder)) return true;
    return strips.some((strip) => strip.id === photoId || String(strip.path || "").replace(/\\/g, "/").toLowerCase() === id);
  })) || null;
}

function normalizeSessionEmail(value: unknown) {
  const email = String(value || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
}

async function resolveJobEmail(job: GalleryUploadJob) {
  const direct = normalizeSessionEmail(job.email);
  if (direct) return direct;
  if (job.sessionFolder) {
    const meta = await readLocalSessionMeta(job.sessionFolder);
    const fromDisk = normalizeSessionEmail(meta.email);
    if (fromDisk) return fromDisk;
  }
  return normalizeSessionEmail(usePaymentStore().guestEmail);
}

async function readLocalSessionMeta(folder: string) {
  try {
    const meta = await window.electronAPI?.readSessionFile?.(`${folder}/session.json`);
    if (!meta?.success || !meta.bytes) return {};
    const bytes = meta.bytes instanceof Uint8Array ? meta.bytes : new Uint8Array(meta.bytes as ArrayBuffer);
    return JSON.parse(new TextDecoder().decode(bytes)) || {};
  } catch {
    return {};
  }
}

function localCodedSessions(
  synced: Array<{ sessionId: string; code: string }>,
): Array<{ sessionId: string; code: string }> {
  const found = new Map<string, { sessionId: string; code: string }>();
  const add = (sessionId: string, code: string) => {
    const normalized = String(code || "").trim().toLowerCase();
    if (!normalized) return;
    const prior = found.get(normalized);
    found.set(normalized, {
      code: normalized,
      sessionId: sessionId || prior?.sessionId || "",
    });
  };
  for (const session of synced) add(session.sessionId, session.code);
  for (const job of jobs) add(job.sessionId, job.shortCode || shortCodeFromGalleryUrl(job.shareableUrl));
  for (const strip of usePhotoboothStore().recentStrips) {
    add(strip.sessionId || "", shortCodeFromGalleryUrl(strip.shareableUrl));
  }
  return [...found.values()];
}

async function buildLocalEventAssignments(
  synced: Array<{ sessionId: string; code: string }>,
): Promise<BoothSessionAssignment[]> {
  const events = useGalleryEventsStore().events;
  if (!events.length) return [];
  const local = (await window.electronAPI?.listLocalSessions?.()) || [];
  const bySession = new Map(local.map((item) => [item.sessionId, item]));
  const strips = usePhotoboothStore().recentStrips;
  const assignments: BoothSessionAssignment[] = [];
  for (const session of localCodedSessions(synced)) {
    const code = String(session.code || "").toLowerCase();
    const strip = strips.find((entry) => shortCodeFromGalleryUrl(entry.shareableUrl) === code);
    const sessionId = session.sessionId || strip?.sessionId || "";
    const item = bySession.get(sessionId);
    const job = jobs.find((entry) => entry.sessionId === sessionId || entry.shortCode === code);
    const folder = item?.folder || job?.sessionFolder || sessionFolderFromPath(strip?.path) || "";
    const meta = folder ? await readLocalSessionMeta(folder) : {};
    const event = matchLocalEvent({
      folder,
      sessionId,
      eventId: String(item?.eventId || meta.eventId || job?.eventId || ""),
      eventName: String(item?.eventName || meta.eventName || job?.eventName || ""),
    }, events);
    if (!event || !session.code) continue;
    const boothMode = [meta.boothMode, item?.boothMode, job?.boothMode, event.mode]
      .map((value) => String(value || ""))
      .find((value) => isBoothMode(value)) || "";
    const email = normalizeSessionEmail(meta.email || item?.email || job?.email);
    assignments.push({
      code: session.code,
      sessionId: sessionId || item?.sessionId || "",
      eventId: event.id,
      eventName: event.name,
      boothMode,
      ...(email ? { email } : {}),
    });
  }
  return assignments;
}

function sessionEventFields(job: Pick<GalleryUploadJob, "eventId" | "eventName" | "boothMode" | "sessionFolder" | "sessionId">) {
  const event = matchLocalEvent({
    folder: job.sessionFolder,
    sessionId: job.sessionId,
    eventId: job.eventId,
    eventName: job.eventName,
  }, useGalleryEventsStore().events);
  const eventName = String(event?.name || job.eventName || eventNameFromFolder(job.sessionFolder) || "").trim();
  const eventId = String(event?.id || job.eventId || "").trim();
  const boothMode = String(job.boothMode || event?.mode || "").trim();
  return {
    ...(eventId ? { eventId } : {}),
    ...(eventName ? { eventName } : {}),
    ...(boothMode ? { boothMode } : {}),
  };
}

function sessionFolderFromPath(filePath?: string): string | null {
  if (!filePath) return null;
  const norm = filePath.replace(/\\/g, "/");
  // Events/<name>/<MM-DD-YY>/Session N  or  <MM-DD-YY>/Session N
  const m = norm.match(
    /((?:Events\/[^/]+\/)?\d{2}-\d{2}-\d{2}\/Session \d+)/i,
  );
  return m ? m[1] : null;
}

function mimeFromName(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  if (ext === "png") return "image/png";
  if (ext === "gif") return "image/gif";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "mp4" || ext === "m4v" || ext === "mov") return "video/mp4";
  if (ext === "webm") return "video/webm";
  return "application/octet-stream";
}

async function reconstructJobFromFolder(
  sessionId: string,
  folder: string,
  templateId?: string,
): Promise<GalleryUploadJob | null> {
  if (!folder || !window.electronAPI?.listSessionFiles) return null;

  const files = await window.electronAPI.listSessionFiles(folder);
  if (!files?.length) return null;

  const sessionTs = Number(sessionId.replace(/^session_/, "")) || Date.now();
  let email = "";
  let eventId = "";
  let eventName = eventNameFromFolder(folder);
  try {
    const meta = await window.electronAPI?.readSessionFile?.(`${folder}/session.json`);
    if (meta?.success && meta.bytes) {
      const bytes = meta.bytes instanceof Uint8Array ? meta.bytes : new Uint8Array(meta.bytes as ArrayBuffer);
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) || {};
      email = String(parsed.email || "").trim();
      eventId = String(parsed.eventId || "").trim();
      eventName = String(parsed.eventName || eventName).trim();
    }
  } catch {
    /* Older folders may not have email or event details yet. */
  }
  if (!eventId && eventName) {
    eventId = useGalleryEventsStore().events.find((event) => event.name === eventName)?.id || "";
  }
  const assets: GalleryUploadAsset[] = [];
  const printStills: GalleryUploadAsset[] = [];
  const fullStills: GalleryUploadAsset[] = [];
  for (const file of files) {
    const name = file.name;
    if (/^photo-\d+-print\.(jpe?g|png)$/i.test(name)) {
      const n = Number(name.match(/\d+/)?.[0] || "1") - 1;
      printStills.push({
        kind: "photo",
        filename: name,
        publicId: `nostalgia_${sessionTs}_${n}`,
        mime: mimeFromName(name),
        captureIndex: n,
      });
    } else if (/^photo-\d+\.jpe?g$/i.test(name)) {
      const n = Number(name.match(/\d+/)?.[0] || "1") - 1;
      fullStills.push({
        kind: "photo-full",
        filename: name,
        publicId: `nostalgia_${sessionTs}_${n}_full`,
        mime: mimeFromName(name),
        captureIndex: n,
      });
    } else if (/^strip\.png$/i.test(name)) {
      assets.push({
        kind: "print",
        filename: name,
        publicId: `nostalgia_${sessionTs}_print`,
        mime: "image/png",
      });
    } else if (/^session\.gif$/i.test(name)) {
      assets.push({
        kind: "gif",
        filename: name,
        publicId: `nostalgia_${sessionTs}_gif`,
        mime: "image/gif",
      });
    } else if (/^highlight-strip\./i.test(name)) {
      assets.push({
        kind: "highlight-strip",
        filename: name,
        publicId: `nostalgia_${sessionTs}_hlstrip`,
        mime: "video/mp4",
      });
    } else if (/^highlight-\d+\./i.test(name)) {
      const n = name.match(/highlight-(\d+)/i)?.[1] || "1";
      assets.push({
        kind: "highlight-full",
        filename: name,
        publicId: `nostalgia_${sessionTs}_hl${n}`,
        mime: "video/mp4",
      });
    }
  }
  printStills.sort((a, b) => (a.captureIndex ?? 0) - (b.captureIndex ?? 0));
  fullStills.sort((a, b) => (a.captureIndex ?? 0) - (b.captureIndex ?? 0));
  assets.push(...printStills, ...fullStills);
  if (!assets.length) return null;

  return {
    sessionId,
    sessionTs,
    sessionFolder: folder,
    shortCode: makeGalleryShortCode(),
    templateId,
    email: email || undefined,
    eventId: eventId || undefined,
    eventName: eventName || undefined,
    status: "pending",
    assets,
    updatedAt: Date.now(),
  };
}

async function reconstructJobFromDisk(
  sessionId: string,
): Promise<GalleryUploadJob | null> {
  const store = usePhotoboothStore();
  const strips = store.recentStrips.filter((s) => s.sessionId === sessionId);
  const folder =
    strips.map((s) => sessionFolderFromPath(s.path)).find(Boolean) || null;
  if (!folder) return null;
  return reconstructJobFromFolder(
    sessionId,
    folder,
    strips.find((s) => s.templateId)?.templateId,
  );
}

/**
 * Rebuild + upload a session from its disk folder (Admin Gallery Show QR
 * when recentStrips / queue no longer hold the sitting).
 */
export async function retryUploadFromFolder(opts: {
  sessionId?: string;
  folder: string;
  templateId?: string;
}): Promise<UploadRetryResult & { sessionId?: string; shareableUrl?: string }> {
  const folder = opts.folder.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!folder) return { ok: false };

  let sessionId = (opts.sessionId || "").trim();
  if (!sessionId) {
    // Prefer session.json if present; else a stable id from the folder.
    try {
      const r = await window.electronAPI?.readSessionFile?.(
        `${folder}/session.json`,
      );
      if (r?.success && r.bytes) {
        const bytes =
          r.bytes instanceof Uint8Array
            ? r.bytes
            : new Uint8Array(r.bytes as ArrayBuffer);
        const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
          sessionId?: string;
          templateId?: string;
        };
        if (parsed.sessionId) sessionId = parsed.sessionId;
        if (!opts.templateId && parsed.templateId) {
          opts.templateId = parsed.templateId;
        }
      }
    } catch {
      /* ignore */
    }
  }
  if (!sessionId) {
    sessionId = `session_${folder.replace(/[^a-zA-Z0-9]+/g, "_")}`;
  }

  let job = jobs.find((j) => j.sessionId === sessionId);
  if (!job) {
    const rebuilt = await reconstructJobFromFolder(
      sessionId,
      folder,
      opts.templateId,
    );
    if (!rebuilt) return { ok: false, sessionId };
    job = rebuilt;
    enqueueGalleryUpload(job);
  } else if (job.status === "done") {
    const store = usePhotoboothStore();
    const url =
      job.shareableUrl ||
      store.recentStrips.find(
        (s) => s.sessionId === sessionId && s.shareableUrl,
      )?.shareableUrl;
    return { ok: true, sessionId, shareableUrl: url };
  } else {
    patchJob(sessionId, { status: "pending", error: undefined });
    stampStrips(sessionId, "pending");
  }

  const probe = await probeCloud();
  if (!probe.ready) {
    return {
      ok: false,
      noConnection: true,
      reason: probe.reason,
      detail: probe.detail,
      sessionId,
    };
  }
  const ok = await processSessionUpload(sessionId);
  const doneJob = jobs.find((j) => j.sessionId === sessionId);
  const store = usePhotoboothStore();
  const shareableUrl =
    doneJob?.shareableUrl ||
    store.recentStrips.find(
      (s) => s.sessionId === sessionId && s.shareableUrl,
    )?.shareableUrl;
  return { ok, sessionId, shareableUrl };
}

export async function syncCompletedBoothSessions(): Promise<void> {
  if (checking) return;
  checking = true;
  syncError = "";
  persistJobs();
  try {
    await reconcileSessions();
    scanned = true;
  } catch (error) {
    syncError = "Sync failed, retrying";
    console.warn("[Booth] Session verification failed:", error);
  } finally {
    checkingStorage = false;
    checking = false;
    persistJobs();
  }
}

async function reconcileSessions() {
  const store = usePhotoboothStore();
  const local = (await window.electronAPI?.listLocalSessions?.()) || [];
  const byCode = new Map<string, string>();
  for (const item of local) if (item.sessionId) knownIds.add(item.sessionId);

  for (const job of jobs) {
    knownIds.add(job.sessionId);
    if (job.shortCode) byCode.set(job.shortCode, job.sessionId);
    const fromUrl = shortCodeFromGalleryUrl(job.shareableUrl);
    if (fromUrl) byCode.set(fromUrl, job.sessionId);
  }

  for (const strip of store.recentStrips) {
    const fromUrl = shortCodeFromGalleryUrl(strip.shareableUrl);
    const id = strip.sessionId || byCode.get(fromUrl) || (fromUrl && `code:${fromUrl}`);
    if (!id) continue;
    knownIds.add(id);
    if (fromUrl) byCode.set(fromUrl, id);
  }

  if (!knownIds.size) return;
  persistJobs();
  const matchLocal = (session: { sessionId: string; code: string }) =>
    knownIds.has(session.sessionId) ? session.sessionId : byCode.get(session.code.toLowerCase());
  const synced = await listSyncedSessions();
  for (const session of synced) {
    const id = matchLocal(session);
    if (id) {
      skipped.delete(id);
      confirmed.add(id);
    }
  }
  const assignments = await buildLocalEventAssignments(synced);
  const placeSessions = async () => {
    if (!assignments.length) return;
    try {
      await assignBoothSessions(assignments);
    } catch (error) {
      console.warn("[Booth] Could not place sessions into events:", error);
    }
  };
  await placeSessions();
  const queued = new Set(jobs.filter(j => j.status !== "done").map(j => j.sessionId));
  const missing = new Set([...knownIds].filter(id => !confirmed.has(id) && !queued.has(id) && !skipped.has(id)));
  if (!missing.size) return;
  checkingStorage = true;
  scanMessage = "";
  notifyProgress();
  const codes = [...byCode].filter(([, id]) => missing.has(id));
  const linked = new Set(codes.map(([, id]) => id));
  const absent = new Set<string>();
  for (const id of missing) if (!linked.has(id)) skipped.set(id, "no code");
  if (codes.length) await syncBoothSessionsFromR2({
    sessionIds: [...missing],
    shortCodes: codes.map(([code]) => code),
    assignments: assignments.filter((item) => codes.some(([code]) => code === item.code)),
  }, session => {
    const id = matchLocal(session);
    if (id && missing.has(id)) {
      confirmed.add(id);
      notifyProgress();
    }
  }, (checked, count) => {
    scanMessage = checked === count ? "Finishing sync" : `Checking R2 ${checked}/${count}`;
    notifyProgress();
  }, code => absent.add(code));
  const unresolved = new Set(codes.filter(([code]) => !absent.has(code)).map(([, id]) => id));
  for (const id of linked) {
    if (confirmed.has(id) || jobs.some(j => j.sessionId === id && j.status !== "done")) continue;
    if (!unresolved.has(id)) skipped.set(id, "missing");
    else syncError = "R2 check failed, retrying";
  }
  // Restore lost queue entries only for sessions previously marked for upload.
  // Never publish an arbitrary local folder or replace an existing QR code.
  for (const item of local) {
    const id = item.sessionId;
    if (!missing.has(id) || linked.has(id) || confirmed.has(id) || jobForSession(id)) continue;
    const strip = store.recentStrips.find(s => s.sessionId === id &&
      (s.uploadStatus === "failed" || s.uploadStatus === "pending"));
    if (!strip) continue;
    const rebuilt = await reconstructJobFromFolder(id, item.folder, strip.templateId);
    if (!rebuilt || jobForSession(id)) continue;
    rebuilt.shortCode = shortCodeFromGalleryUrl(strip.shareableUrl) || rebuilt.shortCode;
    enqueueGalleryUpload(rebuilt);
  }
  await placeSessions();
  if (pendingUploadCount()) void processPendingUploads();
}

export function startUploadQueueWatcher(): void {
  if (watcherStarted || typeof window === "undefined") return;
  watcherStarted = true;
  window.addEventListener("online", () => {
    console.log("[UploadQueue] Connection restored — resuming pending uploads");
    void processPendingUploads();
  });
  window.setInterval(() => {
    if (pendingUploadCount() > 0) void processPendingUploads();
  }, AUTO_RESUME_MS);
  void processPendingUploads();
  window.setInterval(() => {
    if (syncError || [...knownIds].some(id => !confirmed.has(id) && !skipped.has(id) &&
      !jobs.some(job => job.sessionId === id && job.status !== "done"))) {
      void syncCompletedBoothSessions();
    }
  }, 120000);
}

if (typeof window !== "undefined") {
  window.setTimeout(() => {
    void syncCompletedBoothSessions();
  }, 1500);
}
