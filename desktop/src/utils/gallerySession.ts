/** Short guest-gallery codes and the R2 manifest the public site fetches. */

import { uploadToR2 } from "@/services/r2";

const ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

export function makeGalleryShortCode(length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return out;
}

/** `photo-1.jpg` → sibling `photo-1-print.jpg` (preserves Windows separators). */
export function printCropSiblingPath(filePath?: string): string | null {
  if (!filePath) return null;
  const lastSlash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  const dir = lastSlash >= 0 ? filePath.slice(0, lastSlash + 1) : "";
  const name = lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
  if (/photo-\d+-print\.(jpe?g|png)$/i.test(name)) return filePath;
  const m = name.match(/^photo-(\d+)\.(jpe?g|png)$/i);
  if (!m) return null;
  return `${dir}photo-${m[1]}-print.jpg`;
}

/** QR target: gallery page + `?s=` only — no photo/video keys in the link. */
export function buildShortGalleryUrl(shortCode: string): string {
  const raw = (
    import.meta.env.VITE_GALLERY_BASE_URL ||
    `${window.location.origin}/gallery/`
  ).replace(/\/+$/, "");
  return `${raw}/?s=${encodeURIComponent(shortCode)}`;
}

export type GalleryManifest = {
  v: 1;
  title: string;
  /** Viewfinder-cropped stills (Grid tab / print-matching). */
  ids: string[];
  /** Full uncropped stills for the gallery download row. */
  fullIds?: string[];
  print?: string;
  /** Animated GIF of the captures — shown as an <img> so phones can long-press save. */
  gif?: string;
  /** Framed strip highlight (and fallback clips). */
  vids?: string[];
  /** Per-shot uncropped highlight clips. */
  fullVids?: string[];
  slots?: string;
  par?: string;
  /** Template occupancy — gallery Grid tab uses these, not a guess from photo count. */
  rows?: number;
  cols?: number;
  shots?: number;
};

export function galleryManifestDataUrl(manifest: GalleryManifest): string {
  const json = JSON.stringify(manifest);
  return `data:application/json;base64,${btoa(json)}`;
}

export function r2PublicUrl(key?: string): string {
  const value = String(key || "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  const base = (import.meta.env.VITE_R2_PUBLIC_URL || "").replace(/\/+$/, "");
  if (!base) return "";
  const path = value
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `${base}/${path}`;
}

export function galleryFolder(): string {
  return String(import.meta.env.VITE_R2_FOLDER || "nostalgia-photobooth").replace(
    /^\/+|\/+$/g,
    "",
  );
}

export function shortCodeFromGalleryUrl(url?: string): string {
  try {
    const parsed = new URL(String(url || ""));
    return String(parsed.searchParams.get("s") || "").trim().toLowerCase();
  } catch {
    return "";
  }
}

export async function readGalleryManifest(
  shortCode: string,
): Promise<GalleryManifest | null> {
  const code = String(shortCode || "").trim();
  const base = (import.meta.env.VITE_R2_PUBLIC_URL || "").replace(/\/+$/, "");
  if (!code || !base) return null;
  const folder = galleryFolder();
  const url = `${base}/${folder}/s/${encodeURIComponent(code)}.json`;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) return null;
  return (await res.json()) as GalleryManifest;
}

export function gallerySessionPayload(opts: {
  code: string;
  sessionId: string;
  createdAt?: string;
  title?: string;
  photoIds?: string[];
  videoIds?: string[];
  fullVids?: string[];
  printId?: string;
  gifId?: string;
  galleryUrl?: string;
  email?: string;
  eventId?: string;
  eventName?: string;
  boothMode?: string;
}) {
  const photos = (opts.photoIds || []).map((id) => r2PublicUrl(id)).filter(Boolean);
  const videos = [...(opts.videoIds || []), ...(opts.fullVids || [])]
    .map((id) => r2PublicUrl(id))
    .filter(Boolean)
    .filter((url, index, list) => list.indexOf(url) === index);
  const printUrl = r2PublicUrl(opts.printId);
  const gifUrl = r2PublicUrl(opts.gifId);
  return {
    code: opts.code,
    sessionId: opts.sessionId,
    title: opts.title || "Nostalgia Photobooth",
    createdAt: opts.createdAt || new Date().toISOString(),
    photoCount: photos.length,
    videoCount: videos.length,
    coverUrl: printUrl || gifUrl || photos[0] || "",
    printUrl,
    gifUrl,
    photos,
    videos,
    galleryUrl: opts.galleryUrl || buildShortGalleryUrl(opts.code),
    email: String(opts.email || "").trim().toLowerCase(),
    eventId: String(opts.eventId || "").trim(),
    eventName: String(opts.eventName || "").trim(),
    boothMode: String(opts.boothMode || "").trim(),
  };
}

export type GalleryLayoutMeta = {
  slots?: string;
  par?: string;
  rows?: number;
  cols?: number;
  shots?: number;
};

export async function publishGallerySession(opts: {
  shortCode: string;
  publicIds: string[];
  printId?: string;
  videoIds?: string[];
  fullIds?: string[];
  fullVids?: string[];
  gifId?: string;
  layout?: GalleryLayoutMeta;
}): Promise<string> {
  const {
    shortCode,
    publicIds,
    printId,
    videoIds,
    fullIds,
    fullVids,
    gifId,
    layout,
  } = opts;
  if (
    publicIds.length === 0 &&
    !printId &&
    !gifId &&
    !(videoIds && videoIds.length) &&
    !(fullIds && fullIds.length) &&
    !(fullVids && fullVids.length)
  ) {
    return "";
  }
  const r2Base = (import.meta.env.VITE_R2_PUBLIC_URL || "").replace(/\/+$/, "");
  if (!r2Base) {
    console.warn("[Gallery] No VITE_R2_PUBLIC_URL set");
    return "";
  }

  const manifest = galleryManifestDataUrl({
    v: 1,
    title: "Nostalgia Photobooth",
    ids: publicIds,
    fullIds: fullIds && fullIds.length ? fullIds : undefined,
    print: printId || undefined,
    vids: videoIds && videoIds.length ? videoIds : undefined,
    fullVids: fullVids && fullVids.length ? fullVids : undefined,
    gif: gifId || undefined,
    slots: layout?.slots,
    par: layout?.par,
    rows: layout?.rows,
    cols: layout?.cols,
    shots: layout?.shots,
  });
  const uploaded = await uploadToR2(
    manifest,
    "nostalgia-photobooth",
    `s/${shortCode}`,
  );
  if (!uploaded.success) {
    console.warn("[Gallery] Manifest upload failed:", uploaded.error);
    return "";
  }
  return buildShortGalleryUrl(shortCode);
}
