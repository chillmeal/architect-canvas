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
  scrollLeft: number;
  scrollTop: number;
  graphOriginLeft: number;
  graphOriginTop: number;
  zoom: number;
  viewportLeft: number;
  viewportTop: number;
  viewportWidth: number;
  viewportHeight: number;
};

export function cameraViewport(input: ViewportInput): CameraViewport {
  return {
    left: (input.scrollLeft + input.viewportLeft - input.graphOriginLeft) / input.zoom,
    top: (input.scrollTop + input.viewportTop - input.graphOriginTop) / input.zoom,
    width: input.viewportWidth / input.zoom,
    height: input.viewportHeight / input.zoom
  };
}

export function scrollForZoomAtViewportCenter({
  scrollLeft,
  scrollTop,
  oldGraphOriginLeft,
  oldGraphOriginTop,
  newGraphOriginLeft,
  newGraphOriginTop,
  oldZoom,
  newZoom,
  viewportCenterX,
  viewportCenterY
}: {
  scrollLeft: number;
  scrollTop: number;
  oldGraphOriginLeft: number;
  oldGraphOriginTop: number;
  newGraphOriginLeft: number;
  newGraphOriginTop: number;
  oldZoom: number;
  newZoom: number;
  viewportCenterX: number;
  viewportCenterY: number;
}): { left: number; top: number } {
  const worldX = (scrollLeft + viewportCenterX - oldGraphOriginLeft) / oldZoom;
  const worldY = (scrollTop + viewportCenterY - oldGraphOriginTop) / oldZoom;
  return {
    left: newGraphOriginLeft + worldX * newZoom - viewportCenterX,
    top: newGraphOriginTop + worldY * newZoom - viewportCenterY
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
