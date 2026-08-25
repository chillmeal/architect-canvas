export type CameraViewport = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type CanvasWorldBounds = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type MinimapMetrics = {
  scale: number;
  offsetX: number;
  offsetY: number;
};

type ViewportInput = {
  cameraX: number;
  cameraY: number;
  zoom: number;
  viewportLeft: number;
  viewportTop: number;
  viewportWidth: number;
  viewportHeight: number;
};

export function cameraViewport(input: ViewportInput): CameraViewport {
  return {
    left: (input.viewportLeft - input.cameraX) / input.zoom,
    top: (input.viewportTop - input.cameraY) / input.zoom,
    width: input.viewportWidth / input.zoom,
    height: input.viewportHeight / input.zoom
  };
}

export function cameraOffsetForZoomAtViewportCenter({
  cameraX,
  cameraY,
  oldZoom,
  newZoom,
  viewportCenterX,
  viewportCenterY
}: {
  cameraX: number;
  cameraY: number;
  oldZoom: number;
  newZoom: number;
  viewportCenterX: number;
  viewportCenterY: number;
}): { x: number; y: number } {
  const worldX = (viewportCenterX - cameraX) / oldZoom;
  const worldY = (viewportCenterY - cameraY) / oldZoom;
  return {
    x: viewportCenterX - worldX * newZoom,
    y: viewportCenterY - worldY * newZoom
  };
}

export function minimapBounds(
  graphWidth: number,
  graphHeight: number
): CanvasWorldBounds {
  const padding = 120;
  return {
    left: -padding,
    top: -padding,
    width: graphWidth + padding * 2,
    height: graphHeight + padding * 2
  };
}

export function minimapViewportRect({
  viewport,
  metrics,
  surfaceWidth,
  surfaceHeight
}: {
  viewport: CameraViewport;
  metrics: MinimapMetrics;
  surfaceWidth: number;
  surfaceHeight: number;
}): CameraViewport & { clipped: boolean } {
  const width = Math.min(surfaceWidth, Math.max(6, viewport.width * metrics.scale));
  const height = Math.min(surfaceHeight, Math.max(6, viewport.height * metrics.scale));
  const requestedLeft = metrics.offsetX + viewport.left * metrics.scale;
  const requestedTop = metrics.offsetY + viewport.top * metrics.scale;
  const left = clamp(requestedLeft, 0, Math.max(0, surfaceWidth - width));
  const top = clamp(requestedTop, 0, Math.max(0, surfaceHeight - height));
  return {
    left,
    top,
    width,
    height,
    clipped: left !== requestedLeft || top !== requestedTop
  };
}

export function minimapMetrics({
  surfaceWidth,
  surfaceHeight,
  bounds
}: {
  surfaceWidth: number;
  surfaceHeight: number;
  bounds: CanvasWorldBounds;
}): MinimapMetrics {
  const padding = 9;
  const scale = Math.min(
    (surfaceWidth - padding * 2) / Math.max(1, bounds.width),
    (surfaceHeight - padding * 2) / Math.max(1, bounds.height)
  );
  return {
    scale,
    offsetX: (surfaceWidth - bounds.width * scale) / 2 - bounds.left * scale,
    offsetY: (surfaceHeight - bounds.height * scale) / 2 - bounds.top * scale
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
