/**
 * Turns a filter's overlay list into the layers the admin preview paints
 * and the still the preview bakes. The guest shooting screen keeps its
 * own copy so capture timing stays local to that view.
 */
import type { CameraFilter, OverlayMediaKind } from "@/stores/photobooth";
import { filterMediaOverlays } from "@/stores/photobooth";

export type OverlayRuntime = { url: string; type: OverlayMediaKind };

export type OverlayPreviewLayer = {
  id: string;
  url: string;
  kind: OverlayMediaKind;
  style: Record<string, string>;
};

export type OverlayLookLayer = {
  source: CanvasImageSource;
  blendMode: string;
  opacity: number;
};

export function overlayPreviewLayers(
  filter: CameraFilter | null | undefined,
  runtimeFor: (overlayId: string) => OverlayRuntime | null,
): OverlayPreviewLayer[] {
  if (!filter) return [];
  return filterMediaOverlays(filter).flatMap((layer) => {
    const runtime = runtimeFor(layer.id);
    if (!runtime || layer.opacity <= 0) return [];
    return [
      {
        id: layer.id,
        url: runtime.url,
        kind: runtime.type,
        style: {
          mixBlendMode: layer.blendMode,
          opacity: String(layer.opacity),
        },
      },
    ];
  });
}

export function readyOverlaySources(
  filter: CameraFilter | null | undefined,
  runtimeFor: (overlayId: string) => OverlayRuntime | null,
  elements: (HTMLImageElement | HTMLVideoElement)[],
): OverlayLookLayer[] {
  if (!filter) return [];
  const layers = filterMediaOverlays(filter).filter(
    (layer) => layer.opacity > 0 && runtimeFor(layer.id),
  );
  const out: OverlayLookLayer[] = [];
  layers.forEach((layer, index) => {
    const el = elements[index];
    if (el instanceof HTMLVideoElement && el.readyState >= 2) {
      out.push({ source: el, blendMode: layer.blendMode, opacity: layer.opacity });
    } else if (
      el instanceof HTMLImageElement &&
      el.complete &&
      el.naturalWidth >= 2
    ) {
      out.push({ source: el, blendMode: layer.blendMode, opacity: layer.opacity });
    }
  });
  return out;
}
