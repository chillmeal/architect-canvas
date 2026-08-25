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
  graphHeight: number,
  viewport: CameraViewport
): CanvasWorldBounds {
  const padding = 120;
  const left = Math.min(-padding, viewport.left - padding);
  const top = Math.min(-padding, viewport.top - padding);
  const right = Math.max(graphWidth + padding, viewport.left + viewport.width + padding);
  const bottom = Math.max(graphHeight + padding, viewport.top + viewport.height + padding);
  return { left, top, width: right - left, height: bottom - top };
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
