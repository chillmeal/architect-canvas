import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type WheelEvent as ReactWheelEvent
} from "react";

import type {
  AuditResponse,
  GraphEdgeDetailResponse,
  GraphProjectionResponse,
  ProjectResponse
} from "../../api/client";
import {
  describeArchitectureBackendError,
  type ArchitectureBackend,
  type AutomatedSystemResponse,
  type FunctionalSubsystemResponse
} from "../../api/architectureClient";
import {
  buildConnectionRoute,
  chooseConnectionPorts,
  type BoxRect,
  type ConnectionRoute,
  type Point,
  type PortSide
} from "./connectionRouting";
import {
  buildArchitectureView,
  nodeTypeLabel,
  type ArchitectureScope,
  type ArchitectureViewModel,
  type HierarchyLine,
  type VisualEdge,
  type VisualFunctionalSubsystem,
  type VisualNode,
  type VisualSystem
} from "./model";
import { emptyGraphProjection } from "./emptyProjection";
import {
  buildWorkspaceProjection,
  buildDomainScopeProjection,
  functionalSubsystemToProject
} from "./domainProjection";
import {
  buildWorkspaceCanvasLayout,
  type CanvasLayout,
  type CanvasRect,
  type SystemCanvasLayout
} from "./canvasLayout";
import {
  cameraOffsetForZoomAtViewportCenter,
  cameraViewport,
  minimapBounds,
  minimapMetrics,
  minimapViewportRect,
  type MinimapMetrics
} from "./canvasCamera";

type Props = {
  backend: ArchitectureBackend;
};

type ThemeName = "light" | "dark";
type DataMode = "reference" | "backend" | "draft";
type OpenMenu = "scope" | "version" | "audit" | "more" | null;
type AuditPanel = "setup" | "progress";
type AddFormState = { kind: "system" } | { kind: "fp"; systemId: string } | null;
type WorkspaceRoute = {
  systemId: string | null;
  functionalSubsystemId: string | null;
  version: string | null;
};

type MiniShape = {
  id: string;
  className: string;
  left: number;
  top: number;
  width: number;
  height: number;
  selected: boolean;
};

type MiniViewport = {
  left: number;
  top: number;
  width: number;
  height: number;
  clipped: boolean;
};

type NavigationViewport = {
  left: number;
  top: number;
  width: number;
  height: number;
};

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;
const TERMINAL_AUDIT_STATUSES = new Set([
  "COMPLETED",
  "COMPLETED_WITH_WARNINGS",
  "FAILED",
  "CANCELLED",
  "INTERRUPTED"
]);
const SUCCESSFUL_AUDIT_STATUSES = new Set(["COMPLETED", "COMPLETED_WITH_WARNINGS"]);
const GRAPH_LOAD_CONCURRENCY = 4;
const AUDIT_STEPS = [
  "Индексация репозитория",
  "Поиск компонентов и связей",
  "Построение архитектурного графа"
];

export function ArchitectureWorkspace({ backend }: Props) {
  const [theme, setTheme] = useState<ThemeName>(() => readTheme());
  const [projection, setProjection] = useState<GraphProjectionResponse>(emptyGraphProjection);
  const [scopeProjection, setScopeProjection] = useState<GraphProjectionResponse>(emptyGraphProjection);
  const [dataMode, setDataMode] = useState<DataMode>("draft");
  const [projects, setProjects] = useState<ProjectResponse[]>([]);
  const [functionalSubsystems, setFunctionalSubsystems] = useState<FunctionalSubsystemResponse[]>([]);
  const [availableAudits, setAvailableAudits] = useState<AuditResponse[]>([]);
  const [auditsByFunctionalSubsystemId, setAuditsByFunctionalSubsystemId] = useState<
    Record<string, AuditResponse[]>
  >({});
  const [graphsByAuditId, setGraphsByAuditId] = useState<
    Record<string, GraphProjectionResponse>
  >({});
  const [hiddenAuditIds, setHiddenAuditIds] = useState<string[]>(() => readHiddenAuditIds());
  const [selectedAuditIdByFunctionalSubsystemId, setSelectedAuditIdByFunctionalSubsystemId] =
    useState<Record<string, string>>({});
  const [workspaceRoute, setWorkspaceRoute] = useState<WorkspaceRoute>(() => readWorkspaceRoute());
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [currentAudit, setCurrentAudit] = useState<AuditResponse | null>(null);
  const [runningAuditId, setRunningAuditId] = useState<string | null>(null);
  const [revisionId] = useState<string | null>(null);
  const [activeScopeId, setActiveScopeId] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [auditPanel, setAuditPanel] = useState<AuditPanel>("setup");
  const [addForm, setAddForm] = useState<AddFormState>(null);
  const [editingScopeId, setEditingScopeId] = useState<string | null>(null);
  const [repositoryPathDraft, setRepositoryPathDraft] = useState("");
  const [pendingDeleteScopeId, setPendingDeleteScopeId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [selectedEdgeDetail, setSelectedEdgeDetail] = useState<GraphEdgeDetailResponse | null>(null);
  const [zoom, setZoom] = useState(1);
  const [cameraOffset, setCameraOffset] = useState({ x: 0, y: 0 });
  const [connectionRoutes, setConnectionRoutes] = useState<Record<string, ConnectionRoute>>({});
  const [miniShapes, setMiniShapes] = useState<MiniShape[]>([]);
  const [miniViewport, setMiniViewport] = useState<MiniViewport | null>(null);
  const [apiMessage, setApiMessage] = useState("Backend domain загружается");

  const scopePickerRef = useRef<HTMLDivElement | null>(null);
  const versionPickerRef = useRef<HTMLDivElement | null>(null);
  const auditControlRef = useRef<HTMLDivElement | null>(null);
  const moreControlRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const canvasInnerRef = useRef<HTMLDivElement | null>(null);
  const rightRailRef = useRef<HTMLElement | null>(null);
  const zoomToolbarRef = useRef<HTMLDivElement | null>(null);
  const minimapSurfaceRef = useRef<HTMLDivElement | null>(null);
  const minimapViewportRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef(1);
  const cameraRef = useRef({ x: 0, y: 0 });
  const pendingCameraOffsetRef = useRef<{ x: number; y: number } | null>(null);
  const cameraAnimationFrameRef = useRef<number | null>(null);
  const updateMinimapViewportRef = useRef<(commit: boolean) => void>(() => {});
  const navigationViewportRef = useRef<NavigationViewport | null>(null);
  const minimapMetricsRef = useRef<MinimapMetrics | null>(null);
  const hiddenAuditIdsRef = useRef(hiddenAuditIds);
  const panStartRef = useRef<{ x: number; y: number; cameraX: number; cameraY: number } | null>(
    null
  );
  const minimapDragRef = useRef<{
    offsetX: number;
    offsetY: number;
    metrics: MinimapMetrics;
  } | null>(null);

  hiddenAuditIdsRef.current = hiddenAuditIds;

  const applyCameraTransform = useCallback((nextCameraOffset: { x: number; y: number }) => {
    const inner = canvasInnerRef.current;
    if (!inner) return;
    inner.style.transform = `translate3d(${nextCameraOffset.x}px, ${nextCameraOffset.y}px, 0) scale(${zoomRef.current})`;
  }, []);

  const scheduleCameraOffset = useCallback((nextCameraOffset: { x: number; y: number }) => {
    cameraRef.current = nextCameraOffset;
    pendingCameraOffsetRef.current = nextCameraOffset;
    if (cameraAnimationFrameRef.current !== null) return;
    cameraAnimationFrameRef.current = window.requestAnimationFrame(() => {
      cameraAnimationFrameRef.current = null;
      const pending = pendingCameraOffsetRef.current;
      if (!pending) return;
      pendingCameraOffsetRef.current = null;
      applyCameraTransform(pending);
      updateMinimapViewportRef.current(false);
    });
  }, [applyCameraTransform]);

  const commitCameraOffset = useCallback(() => {
    if (cameraAnimationFrameRef.current !== null) {
      window.cancelAnimationFrame(cameraAnimationFrameRef.current);
      cameraAnimationFrameRef.current = null;
    }
    pendingCameraOffsetRef.current = null;
    applyCameraTransform(cameraRef.current);
    updateMinimapViewportRef.current(true);
    setCameraOffset(cameraRef.current);
  }, [applyCameraTransform]);

  const scopeView = useMemo(() => buildArchitectureView(scopeProjection), [scopeProjection]);
  const activeScope = useMemo(
    () => scopeView.scopes.find((scope) => scope.id === activeScopeId) ?? scopeView.scopes[0] ?? null,
    [activeScopeId, scopeView.scopes]
  );
  const graphsByFunctionalSubsystemId = useMemo(() => {
    const selectedGraphs: Record<string, GraphProjectionResponse | undefined> = {};
    for (const functionalSubsystem of functionalSubsystems) {
      const audits = (
        auditsByFunctionalSubsystemId[functionalSubsystem.functional_subsystem_id] ?? []
      ).filter((audit) => !hiddenAuditIds.includes(audit.audit_id));
      const selectedAuditId =
        (functionalSubsystem.functional_subsystem_id === selectedProjectId
          ? selectedAuditIdByFunctionalSubsystemId[functionalSubsystem.functional_subsystem_id]
          : null) ??
        audits[0]?.audit_id;
      if (selectedAuditId) {
        selectedGraphs[functionalSubsystem.functional_subsystem_id] = graphsByAuditId[selectedAuditId];
      }
    }
    return selectedGraphs;
  }, [
    auditsByFunctionalSubsystemId,
    functionalSubsystems,
    graphsByAuditId,
    hiddenAuditIds,
    selectedProjectId,
    selectedAuditIdByFunctionalSubsystemId
  ]);
  const workspaceProjection = useMemo(
    () => buildWorkspaceProjection(scopeProjection, graphsByFunctionalSubsystemId),
    [graphsByFunctionalSubsystemId, scopeProjection]
  );
  const canvasProjection = workspaceProjection.projection;
  const view = useMemo(() => buildArchitectureView(canvasProjection), [canvasProjection]);
  const canvasLayout = useMemo(
    () => buildWorkspaceCanvasLayout(view.systems, view.relationEdges),
    [view.relationEdges, view.systems]
  );
  const selectedProject = useMemo(
    () => projects.find((project) => project.project_id === selectedProjectId) ?? null,
    [projects, selectedProjectId]
  );
  const selectedFunctionalSubsystem = useMemo(
    () =>
      functionalSubsystems.find(
        (functionalSubsystem) =>
          functionalSubsystem.functional_subsystem_id === selectedProjectId
      ) ?? null,
    [functionalSubsystems, selectedProjectId]
  );
  const selectedNode = selectedNodeId ? view.nodeById.get(selectedNodeId) ?? null : null;
  const auditProgress = currentAudit ? auditProgressForStatus(currentAudit.status) : 0;
  const activeAuditStep = auditProgress >= 100 ? -1 : auditProgress < 34 ? 0 : auditProgress < 68 ? 1 : 2;
  const repositoryName = selectedProject?.repository_name ?? repositoryNameFromProjection(projection);
  const repositoryMeta = selectedFunctionalSubsystem?.repository_path
    ? selectedFunctionalSubsystem.repository_path
    : dataMode === "backend"
      ? "Graph projection загружен"
      : "Укажите абсолютный путь";
  const canStartAudit = Boolean(
    selectedProjectId && selectedProject && selectedFunctionalSubsystem?.repository_path
  );
  const pendingDeleteScope = pendingDeleteScopeId
    ? scopeView.scopes.find((scope) => scope.id === pendingDeleteScopeId) ?? null
    : null;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    writeStorage("architecture-theme", theme);
  }, [theme]);

  useEffect(
    () => () => {
      if (cameraAnimationFrameRef.current !== null) {
        window.cancelAnimationFrame(cameraAnimationFrameRef.current);
      }
    },
    []
  );

  useEffect(() => {
    document.body.dataset.architectureScope = activeScope?.viewScope ?? "empty";
  }, [activeScope]);

  useEffect(() => {
    const onPopState = () => setWorkspaceRoute(readWorkspaceRoute());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    setRepositoryPathDraft(selectedFunctionalSubsystem?.repository_path ?? "");
  }, [selectedFunctionalSubsystem]);

  useEffect(() => {
    if (!activeScope || activeScope.id !== activeScopeId) {
      setActiveScopeId(activeScope?.id ?? null);
    }
  }, [activeScope, activeScopeId]);

  useEffect(() => {
    const onDocumentClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!scopePickerRef.current?.contains(target) && openMenu === "scope") setOpenMenu(null);
      if (!versionPickerRef.current?.contains(target) && openMenu === "version") setOpenMenu(null);
      if (!auditControlRef.current?.contains(target) && openMenu === "audit") setOpenMenu(null);
      if (!moreControlRef.current?.contains(target) && openMenu === "more") {
        setOpenMenu(null);
        setPendingDeleteScopeId(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpenMenu(null);
      setPendingDeleteScopeId(null);
      setEditingScopeId(null);
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      setSelectedEdgeDetail(null);
    };
    document.addEventListener("click", onDocumentClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onDocumentClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const updateRoutes = useCallback(() => {
    const inner = canvasInnerRef.current;
    if (!inner) return;
    const nextRoutes: Record<string, ConnectionRoute> = {};
    const nodeRectsById = new Map<string, BoxRect>();
    const portCentersByNodeAndSide = new Map<string, Point>();

    for (const element of inner.querySelectorAll<HTMLElement>("[data-node]")) {
      const nodeId = element.getAttribute("data-node");
      if (!nodeId) continue;
      nodeRectsById.set(nodeId, getBaseRect(element, inner));
      for (const port of element.querySelectorAll<HTMLElement>("[data-port]")) {
        const side = port.getAttribute("data-port");
        if (!side) continue;
        const rect = getBaseRect(port, inner);
        portCentersByNodeAndSide.set(portCenterKey(nodeId, side), {
          x: rect.x + rect.width / 2,
          y: rect.y + rect.height / 2
        });
      }
    }

    for (const edge of view.relationEdges) {
      const sourceRect = nodeRectsById.get(edge.sourceNodeId);
      const targetRect = nodeRectsById.get(edge.targetNodeId);
      if (!sourceRect || !targetRect) continue;
      const obstacles = [...nodeRectsById.entries()]
        .filter(([nodeId]) => nodeId !== edge.sourceNodeId && nodeId !== edge.targetNodeId)
        .map(([, rect]) => rect);
      const ports =
        edge.sourcePort && edge.targetPort
          ? { sourcePort: edge.sourcePort, targetPort: edge.targetPort }
          : chooseConnectionPorts(sourceRect, targetRect);
      nextRoutes[edge.id] = buildConnectionRoute({
        source: sourceRect,
        target: targetRect,
        sourcePoint: portCentersByNodeAndSide.get(portCenterKey(edge.sourceNodeId, ports.sourcePort)),
        targetPoint: portCentersByNodeAndSide.get(portCenterKey(edge.targetNodeId, ports.targetPort)),
        obstacles,
        sourcePort: ports.sourcePort,
        targetPort: ports.targetPort
      });
    }

    setConnectionRoutes(nextRoutes);
  }, [view.relationEdges]);

  const updateMinimapViewport = useCallback((commit = true) => {
    const canvas = canvasRef.current;
    const surface = minimapSurfaceRef.current;
    if (!canvas || !surface) return;

    const navigationViewport =
      !commit && navigationViewportRef.current
        ? navigationViewportRef.current
        : getNavigationViewport(canvas, rightRailRef.current, zoomToolbarRef.current);
    navigationViewportRef.current = navigationViewport;
    const viewport = cameraViewport({
      cameraX: cameraRef.current.x,
      cameraY: cameraRef.current.y,
      zoom: zoomRef.current,
      viewportLeft: navigationViewport.left,
      viewportTop: navigationViewport.top,
      viewportWidth: navigationViewport.width,
      viewportHeight: navigationViewport.height
    });
    const metrics =
      !commit && minimapMetricsRef.current
        ? minimapMetricsRef.current
        : minimapMetrics({
            surfaceWidth: surface.clientWidth,
            surfaceHeight: surface.clientHeight,
            bounds: minimapBounds(canvasLayout.width, canvasLayout.height)
          });
    minimapMetricsRef.current = metrics;
    const nextViewport = minimapViewportRect({
      viewport,
      metrics,
      surfaceWidth: surface.clientWidth,
      surfaceHeight: surface.clientHeight
    });
    const viewportElement = minimapViewportRef.current;
    if (viewportElement) {
      viewportElement.style.left = `${nextViewport.left}px`;
      viewportElement.style.top = `${nextViewport.top}px`;
      viewportElement.style.width = `${nextViewport.width}px`;
      viewportElement.style.height = `${nextViewport.height}px`;
      viewportElement.classList.toggle("is-clipped", nextViewport.clipped);
    }
    if (commit) setMiniViewport(nextViewport);
  }, [canvasLayout.height, canvasLayout.width]);

  updateMinimapViewportRef.current = updateMinimapViewport;

  const updateMinimap = useCallback(() => {
    const inner = canvasInnerRef.current;
    const canvas = canvasRef.current;
    const surface = minimapSurfaceRef.current;
    if (!inner || !canvas || !surface) return;

    const metrics = minimapMetrics({
      surfaceWidth: surface.clientWidth,
      surfaceHeight: surface.clientHeight,
      bounds: minimapBounds(canvasLayout.width, canvasLayout.height)
    });
    minimapMetricsRef.current = metrics;
    const shapes: MiniShape[] = [];
    for (const element of inner.querySelectorAll<HTMLElement>(".boundary, .service, .event-bus")) {
      const rect = getBaseRect(element, inner);
      if (!rect.width || !rect.height) continue;
      shapes.push({
        id:
          element.getAttribute("data-node") ??
          element.getAttribute("data-boundary") ??
          `${element.className}-${shapes.length}`,
        className: element.classList.contains("boundary") ? "minimap__boundary" : "minimap__node",
        left: metrics.offsetX + rect.x * metrics.scale,
        top: metrics.offsetY + rect.y * metrics.scale,
        width: Math.max(3, rect.width * metrics.scale),
        height: Math.max(3, rect.height * metrics.scale),
        selected: Boolean(
          selectedNodeId &&
            element.getAttribute("data-node") === selectedNodeId &&
            !element.classList.contains("boundary")
        )
      });
    }
    setMiniShapes(shapes);
    updateMinimapViewport();
  }, [canvasLayout.height, canvasLayout.width, selectedNodeId, updateMinimapViewport]);

  const requestCanvasMetricsUpdate = useCallback(() => {
    window.requestAnimationFrame(() => {
      updateRoutes();
      updateMinimap();
    });
  }, [updateMinimap, updateRoutes]);

  useLayoutEffect(() => {
    requestCanvasMetricsUpdate();
  }, [canvasProjection, requestCanvasMetricsUpdate, selectedNodeId, zoom]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const updateSize = () => requestCanvasMetricsUpdate();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateSize);
    observer?.observe(canvas);
    window.addEventListener("resize", updateSize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateSize);
    };
  }, [requestCanvasMetricsUpdate]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const frame = window.requestAnimationFrame(() => {
      const navigationViewport = getNavigationViewport(canvas, rightRailRef.current, zoomToolbarRef.current);
      const nextCameraOffset = {
        x: navigationViewport.left + navigationViewport.width / 2 - (canvasLayout.width * zoomRef.current) / 2,
        y: navigationViewport.top + navigationViewport.height / 2 - (canvasLayout.height * zoomRef.current) / 2
      };
      cameraRef.current = nextCameraOffset;
      setCameraOffset(nextCameraOffset);
      requestCanvasMetricsUpdate();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [canvasLayout.height, canvasLayout.width, canvasProjection, requestCanvasMetricsUpdate]);

  const updateWorkspaceRoute = useCallback((nextRoute: WorkspaceRoute) => {
    const normalized: WorkspaceRoute = {
      systemId: nextRoute.systemId,
      functionalSubsystemId: nextRoute.functionalSubsystemId,
      version: nextRoute.version
    };
    setWorkspaceRoute((current) =>
      sameWorkspaceRoute(current, normalized) ? current : normalized
    );
    writeWorkspaceRoute(normalized);
  }, []);

  const loadGraphForAudit = useCallback(
    async (
      auditId: string,
      currentRevisionId: string | null,
      signal?: AbortSignal
    ): Promise<GraphProjectionResponse | null> => {
      try {
        const graph = await backend.getAuditGraph(auditId, currentRevisionId, { signal });
        if (signal?.aborted) return null;
        setGraphsByAuditId((current) => ({ ...current, [auditId]: graph }));
        return graph;
      } catch (error) {
        if (!signal?.aborted) {
          setApiMessage(`Версия не загружена: ${describeArchitectureBackendError(error)}`);
        }
        return null;
      }
    },
    [backend]
  );

  const loadWorkspaceAuditsAndGraphs = useCallback(
    async (
      fps: FunctionalSubsystemResponse[],
      selectedFunctionalSubsystemId: string | null,
      requestedAuditId: string | null,
      signal?: AbortSignal
    ): Promise<AuditResponse | null> => {
      const results = await mapWithConcurrency(
        fps,
        GRAPH_LOAD_CONCURRENCY,
        async (fp) => {
          try {
            const allAudits = (await backend.listProjectAudits(fp.functional_subsystem_id, { signal }))
              .filter((audit) => SUCCESSFUL_AUDIT_STATUSES.has(audit.status))
              .sort(compareAuditsNewestFirst);
            const visibleAudits = allAudits.filter(
              (audit) => !hiddenAuditIdsRef.current.includes(audit.audit_id)
            );
            const preferredAudit =
              fp.functional_subsystem_id === selectedFunctionalSubsystemId && requestedAuditId
                ? visibleAudits.find((audit) => audit.audit_id === requestedAuditId) ?? visibleAudits[0] ?? null
                : visibleAudits[0] ?? null;
            const graph = preferredAudit
              ? await backend.getAuditGraph(preferredAudit.audit_id, revisionId, { signal })
              : null;
            return {
              fpId: fp.functional_subsystem_id,
              audits: allAudits,
              visibleAudits,
              audit: preferredAudit,
              graph,
              error: null
            };
          } catch (error) {
            return {
              fpId: fp.functional_subsystem_id,
              audits: [],
              visibleAudits: [],
              audit: null,
              graph: null,
              error: describeArchitectureBackendError(error)
            };
          }
        }
      );
      if (signal?.aborted) return null;

      const audits = Object.fromEntries(results.map((result) => [result.fpId, result.audits]));
      const graphs = Object.fromEntries(
        results.flatMap((result) => (result.audit && result.graph ? [[result.audit.audit_id, result.graph]] : []))
      ) as Record<string, GraphProjectionResponse>;
      const selected = results.find((result) => result.fpId === selectedFunctionalSubsystemId) ?? null;
      const errors = results.flatMap((result) => (result.error ? [result.error] : []));

      setAuditsByFunctionalSubsystemId(audits);
      setGraphsByAuditId((current) => ({ ...current, ...graphs }));
      setAvailableAudits(selected?.visibleAudits ?? []);
      setCurrentAudit(selected?.audit ?? null);
      if (selected?.audit) {
        setSelectedAuditIdByFunctionalSubsystemId((current) => ({
          ...current,
          [selected.fpId]: selected.audit!.audit_id
        }));
        if (selected.graph) {
          setProjection(selected.graph);
          setDataMode("backend");
        }
      } else {
        setProjection(emptyGraphProjection);
        setDataMode("draft");
      }
      if (errors.length) {
        setApiMessage(`Не удалось загрузить часть версий: ${errors[0]}`);
      }
      return selected?.audit ?? null;
    },
    [backend, revisionId]
  );

  const refreshDomainState = useCallback(
    async (signal?: AbortSignal) => {
      const systems = await backend.listAutomatedSystems({ signal });
      const groups = await Promise.all(
        systems.map((system) => backend.listFunctionalSubsystems(system.automated_system_id, { signal }))
      );
      const fps = groups.flat();
      setScopeProjection(buildDomainScopeProjection(systems, fps));
      setFunctionalSubsystems(fps);
      setProjects(fps.map(functionalSubsystemToProject));
      return { systems, fps };
    },
    [backend]
  );

  const loadBackendState = useCallback(
    async (signal?: AbortSignal) => {
      try {
        await backend.health({ signal });

        const { systems, fps } = await refreshDomainState(signal);

        if (!systems.length) {
          setProjection(emptyGraphProjection);
          setSelectedProjectId(null);
          setActiveScopeId(null);
          setAvailableAudits([]);
          setAuditsByFunctionalSubsystemId({});
          setGraphsByAuditId({});
          setSelectedAuditIdByFunctionalSubsystemId({});
          setApiMessage("Backend доступен · архитектур пока нет");
          return;
        }

        const selection = resolveWorkspaceSelection(systems, fps, workspaceRoute);
        setSelectedProjectId(selection.functionalSubsystemId);
        setActiveScopeId(
          selection.functionalSubsystemId
            ? `scope:${selection.functionalSubsystemId}`
            : selection.systemId
              ? `scope:${selection.systemId}`
              : null
        );
        const selectedAudit = await loadWorkspaceAuditsAndGraphs(
          fps,
          selection.functionalSubsystemId,
          selection.version,
          signal
        );
        updateWorkspaceRoute({
          ...selection,
          version: selectedAudit?.audit_id ?? null
        });
        if (!fps.length) {
          setProjection(emptyGraphProjection);
          setDataMode("draft");
          setCurrentAudit(null);
          setApiMessage("АС загружена · добавьте ФП");
        } else if (!selectedAudit) {
          setApiMessage("ФП загружены · успешных версий пока нет");
        } else {
          setApiMessage("Архитектура и версии загружены из backend");
        }
      } catch (error) {
        if (signal?.aborted) return;

        // Сюда попадаем только если не смогли загрузить сам backend/domain state.
        setApiMessage(
          `Backend недоступен · ${describeArchitectureBackendError(error)}`
        );
        setProjection(emptyGraphProjection);
        setScopeProjection(emptyGraphProjection);
        setProjects([]);
        setFunctionalSubsystems([]);
        setAvailableAudits([]);
        setAuditsByFunctionalSubsystemId({});
        setGraphsByAuditId({});
        setSelectedAuditIdByFunctionalSubsystemId({});
        setSelectedProjectId(null);
        setActiveScopeId(null);
        setCurrentAudit(null);
        setDataMode("draft");
      }
    },
    [
      backend,
      loadWorkspaceAuditsAndGraphs,
      refreshDomainState,
      updateWorkspaceRoute,
      workspaceRoute
    ]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadBackendState(controller.signal);
    return () => controller.abort();
  }, [loadBackendState]);

  useEffect(() => {
    if (!runningAuditId) return undefined;
    let cancelled = false;

    const refreshAudit = async () => {
      try {
        const audit = await backend.getAudit(runningAuditId);
        if (cancelled) return;
        setCurrentAudit(audit);
        if (TERMINAL_AUDIT_STATUSES.has(audit.status)) {
          setRunningAuditId(null);
          if (audit.status === "COMPLETED" || audit.status === "COMPLETED_WITH_WARNINGS") {
            const selectedAudit = await loadWorkspaceAuditsAndGraphs(
              functionalSubsystems,
              audit.project_id,
              audit.audit_id
            );
            updateWorkspaceRoute({
              systemId:
                functionalSubsystems.find(
                  (item) => item.functional_subsystem_id === audit.project_id
                )?.automated_system_id ?? workspaceRoute.systemId,
              functionalSubsystemId: audit.project_id,
              version: selectedAudit?.audit_id ?? null
            });
          } else {
            setApiMessage(auditFailureMessage(audit));
          }
        }
      } catch (error) {
        if (cancelled) return;
        setRunningAuditId(null);
        setApiMessage(`Не удалось обновить аудит: ${describeArchitectureBackendError(error)}`);
      }
    };

    void refreshAudit();
    const timer = window.setInterval(() => void refreshAudit(), 700);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    backend,
    functionalSubsystems,
    loadWorkspaceAuditsAndGraphs,
    runningAuditId,
    updateWorkspaceRoute,
    workspaceRoute.systemId
  ]);

  const saveRepositoryPath = useCallback(async (): Promise<ProjectResponse | null> => {
    if (!selectedProjectId) {
      setApiMessage("Сначала выберите ФП");
      return null;
    }

    try {
      setApiMessage("Проверяю путь репозитория");
      const fp = await backend.updateFunctionalSubsystem(selectedProjectId, {
        repository_path: repositoryPathDraft.trim() || null
      });
      const project = functionalSubsystemToProject(fp);
      await refreshDomainState();
      setRepositoryPathDraft(fp.repository_path ?? "");
      setApiMessage(
        fp.repository_path
          ? `Путь сохранён · ${fp.repository_name ?? fp.name}`
          : "Путь репозитория очищен"
      );
      return project;
    } catch (error) {
      setApiMessage(`Путь не сохранён: ${describeArchitectureBackendError(error)}`);
      return null;
    }
  }, [backend, refreshDomainState, repositoryPathDraft, selectedProjectId]);

  const addScope = useCallback(
    async (name: string, kind: "system" | "fp", parentSystemId: string | null) => {
      try {
        if (kind === "system") {
          const system = await backend.createAutomatedSystem(name, idempotencyKey());
          await refreshDomainState();
          setActiveScopeId(`scope:${system.automated_system_id}`);
          setSelectedProjectId(null);
          setProjection(emptyGraphProjection);
          setDataMode("draft");
          updateWorkspaceRoute({
            systemId: system.automated_system_id,
            functionalSubsystemId: null,
            version: null
          });
          setApiMessage("АС сохранена в backend");
          return;
        }
        if (!parentSystemId) throw new Error("АС для ФП не выбрана");
        const fp = await backend.createFunctionalSubsystem(
          parentSystemId,
          { name, repository_path: null, settings: {} },
          idempotencyKey()
        );
        await refreshDomainState();
        setActiveScopeId(`scope:${fp.functional_subsystem_id}`);
        setSelectedProjectId(fp.functional_subsystem_id);
        setProjection(emptyGraphProjection);
        setDataMode("draft");
        updateWorkspaceRoute({
          systemId: parentSystemId,
          functionalSubsystemId: fp.functional_subsystem_id,
          version: null
        });
        setApiMessage("ФП сохранена в backend · выберите репозиторий");
      } catch (error) {
        setApiMessage(`Не удалось сохранить область: ${describeArchitectureBackendError(error)}`);
      }
    },
    [backend, refreshDomainState]
  );

  const deleteScope = useCallback(async () => {
    const scope = pendingDeleteScope;
    if (!scope) return;
    try {
      if (scope.kind === "system") {
        await backend.deleteAutomatedSystem(scope.nodeId);
      } else {
        await backend.deleteFunctionalSubsystem(scope.nodeId);
      }
      const { systems, fps } = await refreshDomainState();
      const fallbackFp = fps[0] ?? null;
      const fallbackSystem = systems[0] ?? null;
      setAuditsByFunctionalSubsystemId((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([fpId]) =>
            fps.some((fp) => fp.functional_subsystem_id === fpId)
          )
        )
      );
      if (fallbackFp) {
        setActiveScopeId(`scope:${fallbackFp.functional_subsystem_id}`);
        setSelectedProjectId(fallbackFp.functional_subsystem_id);
        const audit = await loadWorkspaceAuditsAndGraphs(
          fps,
          fallbackFp.functional_subsystem_id,
          null
        );
        updateWorkspaceRoute({
          systemId: fallbackFp.automated_system_id,
          functionalSubsystemId: fallbackFp.functional_subsystem_id,
          version: audit?.audit_id ?? null
        });
      } else {
        setActiveScopeId(fallbackSystem ? `scope:${fallbackSystem.automated_system_id}` : null);
        setSelectedProjectId(null);
        setProjection(emptyGraphProjection);
        setDataMode("draft");
        updateWorkspaceRoute({
          systemId: fallbackSystem?.automated_system_id ?? null,
          functionalSubsystemId: null,
          version: null
        });
      }
      setApiMessage("Удаление сохранено в backend");
    } catch (error) {
      setApiMessage(`Удаление не выполнено: ${describeArchitectureBackendError(error)}`);
    } finally {
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      setSelectedEdgeDetail(null);
      setPendingDeleteScopeId(null);
      setOpenMenu(null);
    }
  }, [
    backend,
    loadWorkspaceAuditsAndGraphs,
    pendingDeleteScope,
    refreshDomainState,
    updateWorkspaceRoute
  ]);

  const renameScope = useCallback(
    async (scope: ArchitectureScope, name: string) => {
      try {
        if (scope.kind === "system") {
          await backend.updateAutomatedSystem(scope.nodeId, name);
        } else {
          await backend.updateFunctionalSubsystem(scope.nodeId, { name });
        }
        await refreshDomainState();
        setEditingScopeId(null);
        setApiMessage("Название сохранено в backend");
      } catch (error) {
        setApiMessage(`Название не сохранено: ${describeArchitectureBackendError(error)}`);
      }
    },
    [backend, refreshDomainState, updateWorkspaceRoute]
  );

  const startAudit = useCallback(async () => {
    let project = selectedProject;
    if (
      repositoryPathDraft.trim() !==
      (selectedFunctionalSubsystem?.repository_path ?? "")
    ) {
      project = await saveRepositoryPath();
    }
    if (!project || !repositoryPathDraft.trim()) {
      setApiMessage("Сначала сохраните путь репозитория");
      return;
    }

    try {
      setAuditPanel("progress");
      setOpenMenu("audit");
      setApiMessage("Анализ поставлен в очередь");
      const audit = await backend.startAudit(project.project_id, idempotencyKey());
      setCurrentAudit(audit);
      setRunningAuditId(audit.audit_id);
    } catch (error) {
      setApiMessage(`Анализ не запущен: ${describeArchitectureBackendError(error)}`);
      setAuditPanel("setup");
    }
  }, [
    backend,
    repositoryPathDraft,
    saveRepositoryPath,
    selectedFunctionalSubsystem?.repository_path,
    selectedProject
  ]);

  const setZoomLevel = useCallback(
    (nextZoom: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const normalizedZoom = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
      if (normalizedZoom === zoomRef.current) return;
      const navigationViewport = getNavigationViewport(
        canvas,
        rightRailRef.current,
        zoomToolbarRef.current
      );
      const nextCameraOffset = cameraOffsetForZoomAtViewportCenter({
        cameraX: cameraRef.current.x,
        cameraY: cameraRef.current.y,
        oldZoom: zoomRef.current,
        newZoom: normalizedZoom,
        viewportCenterX: navigationViewport.left + navigationViewport.width / 2,
        viewportCenterY: navigationViewport.top + navigationViewport.height / 2
      });
      zoomRef.current = normalizedZoom;
      setZoom(normalizedZoom);
      cameraRef.current = nextCameraOffset;
      setCameraOffset(nextCameraOffset);
      applyCameraTransform(nextCameraOffset);
      updateMinimapViewportRef.current(false);
    },
    [applyCameraTransform]
  );

  const selectScope = (scope: ArchitectureScope) => {
    setActiveScopeId(scope.id);
    setOpenMenu(null);
    setAddForm(null);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setSelectedEdgeDetail(null);
    if (scope.kind === "functional-subsystem") {
      setSelectedProjectId(scope.nodeId);
      const audits = (auditsByFunctionalSubsystemId[scope.nodeId] ?? []).filter(
        (audit) => !hiddenAuditIds.includes(audit.audit_id)
      );
      const audit =
        audits.find(
          (item) => item.audit_id === selectedAuditIdByFunctionalSubsystemId[scope.nodeId]
        ) ?? audits[0] ?? null;
      setAvailableAudits(audits);
      setCurrentAudit(audit);
      updateWorkspaceRoute({
        systemId: scope.systemId,
        functionalSubsystemId: scope.nodeId,
        version: audit?.audit_id ?? null
      });
      if (audit && !graphsByAuditId[audit.audit_id]) {
        void loadGraphForAudit(audit.audit_id, revisionId);
      }
    } else {
      setSelectedProjectId(null);
      setCurrentAudit(null);
      setAvailableAudits([]);
      updateWorkspaceRoute({
        systemId: scope.nodeId,
        functionalSubsystemId: null,
        version: null
      });
    }
  };

  const selectNode = (nodeId: string) => {
    setSelectedNodeId((current) => (current === nodeId ? null : nodeId));
    setSelectedEdgeId(null);
    setSelectedEdgeDetail(null);
  };

  const selectEdge = (edgeId: string) => {
    if (selectedEdgeId === edgeId) {
      setSelectedEdgeId(null);
      setSelectedEdgeDetail(null);
      return;
    }
    setSelectedEdgeId(edgeId);
    setSelectedEdgeDetail(null);
    const source = workspaceProjection.edgeSources.get(edgeId);
    if (!source) return;
    void backend
      .getGraphEdge(source.graphId, source.edgeId)
      .then((detail) => setSelectedEdgeDetail(detail))
      .catch((error) => {
        setApiMessage(`Контракт связи не загружен: ${describeArchitectureBackendError(error)}`);
      });
  };

  const selectVersion = (audit: AuditResponse) => {
    setCurrentAudit(audit);
    setOpenMenu(null);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setSelectedEdgeDetail(null);
    if (!selectedProjectId) return;
    setSelectedAuditIdByFunctionalSubsystemId((current) => ({
      ...current,
      [selectedProjectId]: audit.audit_id
    }));
    updateWorkspaceRoute({
      systemId: selectedFunctionalSubsystem?.automated_system_id ?? null,
      functionalSubsystemId: selectedProjectId,
      version: audit.audit_id
    });
    if (graphsByAuditId[audit.audit_id]) {
      setProjection(graphsByAuditId[audit.audit_id]);
      setDataMode("backend");
      return;
    }
    void loadGraphForAudit(audit.audit_id, revisionId);
  };

  const hideVersion = (audit: AuditResponse) => {
    if (hiddenAuditIds.includes(audit.audit_id)) return;
    const nextHiddenAuditIds = [...hiddenAuditIds, audit.audit_id];
    setHiddenAuditIds(nextHiddenAuditIds);
    writeStorage("architecture-hidden-audits", JSON.stringify(nextHiddenAuditIds));

    const nextAvailableAudits = availableAudits.filter((item) => item.audit_id !== audit.audit_id);
    setAvailableAudits(nextAvailableAudits);
    if (currentAudit?.audit_id !== audit.audit_id) return;

    const nextAudit = nextAvailableAudits[0] ?? null;
    if (nextAudit) {
      selectVersion(nextAudit);
      return;
    }

    setCurrentAudit(null);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setSelectedEdgeDetail(null);
    if (selectedProjectId) {
      setSelectedAuditIdByFunctionalSubsystemId((current) => {
        const next = { ...current };
        delete next[selectedProjectId];
        return next;
      });
      updateWorkspaceRoute({
        systemId: selectedFunctionalSubsystem?.automated_system_id ?? null,
        functionalSubsystemId: selectedProjectId,
        version: null
      });
    }
    setProjection(emptyGraphProjection);
    setDataMode("draft");
  };

  const submitAddForm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.namedItem("name");
    if (!(input instanceof HTMLInputElement)) return;
    const name = input.value.trim();
    if (!name || !addForm) {
      input.focus();
      return;
    }
    const systemId = addForm.kind === "fp" ? addForm.systemId : null;
    setAddForm(null);
    await addScope(name, addForm.kind, systemId);
    input.value = "";
  };

  const onCanvasWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;
    setZoomLevel(zoomRef.current * Math.exp(-event.deltaY * 0.001));
  };

  const onCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    navigationViewportRef.current = getNavigationViewport(
      event.currentTarget,
      rightRailRef.current,
      zoomToolbarRef.current
    );
    panStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      cameraX: cameraRef.current.x,
      cameraY: cameraRef.current.y
    };
    event.currentTarget.classList.add("is-panning");
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onCanvasPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const panStart = panStartRef.current;
    if (!panStart) return;
    const nextCameraOffset = {
      x: panStart.cameraX + event.clientX - panStart.x,
      y: panStart.cameraY + event.clientY - panStart.y
    };
    scheduleCameraOffset(nextCameraOffset);
  };

  const stopPanning = (event: ReactPointerEvent<HTMLDivElement>) => {
    const panStart = panStartRef.current;
    if (!panStart) return;
    scheduleCameraOffset({
      x: panStart.cameraX + event.clientX - panStart.x,
      y: panStart.cameraY + event.clientY - panStart.y
    });
    panStartRef.current = null;
    commitCameraOffset();
    event.currentTarget.classList.remove("is-panning");
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onMinimapPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const canvas = canvasRef.current;
    const surface = minimapSurfaceRef.current;
    if (!canvas || !surface) return;
    const viewportRect = minimapViewportRef.current?.getBoundingClientRect();
    const fromViewport = event.target === minimapViewportRef.current;
    const metrics = minimapMetrics({
      surfaceWidth: surface.clientWidth,
      surfaceHeight: surface.clientHeight,
      bounds: minimapBounds(canvasLayout.width, canvasLayout.height)
    });
    navigationViewportRef.current = getNavigationViewport(
      canvas,
      rightRailRef.current,
      zoomToolbarRef.current
    );
    minimapMetricsRef.current = metrics;
    minimapDragRef.current = {
      offsetX: fromViewport && viewportRect ? event.clientX - viewportRect.left : (viewportRect?.width ?? 18) / 2,
      offsetY: fromViewport && viewportRect ? event.clientY - viewportRect.top : (viewportRect?.height ?? 18) / 2,
      metrics
    };
    minimapViewportRef.current?.classList.add("is-dragging");
    event.currentTarget.setPointerCapture(event.pointerId);
    moveFromMinimap(event.clientX, event.clientY);
  };

  const onMinimapPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!minimapDragRef.current) return;
    moveFromMinimap(event.clientX, event.clientY);
  };

  const stopMinimapDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!minimapDragRef.current) return;
    moveFromMinimap(event.clientX, event.clientY);
    minimapDragRef.current = null;
    commitCameraOffset();
    minimapViewportRef.current?.classList.remove("is-dragging");
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const moveFromMinimap = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    const surface = minimapSurfaceRef.current;
    const drag = minimapDragRef.current;
    if (!canvas || !surface || !drag) return;

    const surfaceRect = surface.getBoundingClientRect();
    const navigationViewport =
      navigationViewportRef.current ??
      getNavigationViewport(canvas, rightRailRef.current, zoomToolbarRef.current);
    const graphLeft = (clientX - surfaceRect.left - drag.offsetX - drag.metrics.offsetX) / drag.metrics.scale;
    const graphTop = (clientY - surfaceRect.top - drag.offsetY - drag.metrics.offsetY) / drag.metrics.scale;
    const nextCameraOffset = {
      x: navigationViewport.left - graphLeft * zoomRef.current,
      y: navigationViewport.top - graphTop * zoomRef.current
    };
    scheduleCameraOffset(nextCameraOffset);
  };

  return (
    <main className="app" aria-label="Архитектура">
      <header className="header">
        <BrandMark />
        <div className="header__title">Архитектура</div>
        <div className="header__divider">/</div>
        <div
          className={["scope-picker", openMenu === "scope" ? "is-open" : ""]
            .filter(Boolean)
            .join(" ")}
          ref={scopePickerRef}
        >
          <button
            className="scope-trigger"
            type="button"
            aria-haspopup="menu"
            aria-expanded={openMenu === "scope"}
            onClick={(event) => {
              event.stopPropagation();
              setOpenMenu(openMenu === "scope" ? null : "scope");
              setPendingDeleteScopeId(null);
            }}
          >
            <span className="scope-trigger__label">{activeScope?.displayLabel ?? "Область не выбрана"}</span>
            <ChevronIcon className="scope-trigger__chevron" />
          </button>
          <ScopeMenu
            addForm={addForm}
            editingScopeId={editingScopeId}
            scopes={scopeView.scopes}
            systems={scopeView.systems}
            activeScopeId={activeScope?.id ?? null}
            onDeleteScope={(scope) => setPendingDeleteScopeId(scope.id)}
            onEditScope={(scope) => setEditingScopeId(scope.id)}
            onRenameScope={(scope, name) => void renameScope(scope, name)}
            onSelectScope={selectScope}
            onShowAddSystem={() => setAddForm({ kind: "system" })}
            onShowAddFp={(systemId) => setAddForm({ kind: "fp", systemId })}
            onSubmitAddForm={submitAddForm}
          />
        </div>

        {activeScope?.kind === "functional-subsystem" ? (
          <VersionPicker
            allAudits={auditsByFunctionalSubsystemId[selectedProjectId ?? ""] ?? availableAudits}
            audits={availableAudits}
            currentAudit={currentAudit}
            open={openMenu === "version"}
            pickerRef={versionPickerRef}
            onHide={hideVersion}
            onSelect={selectVersion}
            onOpen={() => setOpenMenu("version")}
            onClose={() => setOpenMenu((current) => (current === "version" ? null : current))}
            onToggle={() => setOpenMenu(openMenu === "version" ? null : "version")}
          />
        ) : null}

        <div className="header__spacer" />

        <div className="header__actions">
          <div
            className={["audit-control", openMenu === "audit" ? "is-open" : "", runningAuditId ? "is-running" : ""]
              .filter(Boolean)
              .join(" ")}
            ref={auditControlRef}
          >
            <button
              className="audit-button"
              type="button"
              aria-haspopup="dialog"
              aria-expanded={openMenu === "audit"}
              onClick={(event) => {
                event.stopPropagation();
                setOpenMenu(openMenu === "audit" ? null : "audit");
                setPendingDeleteScopeId(null);
              }}
            >
              Анализ
              <ChevronIcon className="audit-button__chevron" />
            </button>
            <AuditMenu
              activeScope={activeScope}
              auditPanel={auditPanel}
              apiMessage={apiMessage}
              auditProgress={auditProgress}
              activeAuditStep={activeAuditStep}
              canStartAudit={canStartAudit}
              currentAudit={currentAudit}
              repositoryMeta={repositoryMeta}
              repositoryName={repositoryName}
              repositoryPath={repositoryPathDraft}
              onRepositoryPathChange={setRepositoryPathDraft}
              onSaveRepository={() => void saveRepositoryPath()}
              onCollapseProgress={() => {
                setOpenMenu(null);
                if (auditProgress >= 100) setAuditPanel("setup");
              }}
              onStartAudit={() => void startAudit()}
            />
          </div>

          <div
            className={["more-control", openMenu === "more" ? "is-open" : ""]
              .filter(Boolean)
              .join(" ")}
            ref={moreControlRef}
          >
            <button
              className="icon-button"
              type="button"
              aria-label="Настройки отображения"
              title="Настройки отображения"
              aria-haspopup="dialog"
              aria-expanded={openMenu === "more"}
              onClick={(event) => {
                event.stopPropagation();
                setOpenMenu(openMenu === "more" ? null : "more");
                if (openMenu === "more") setPendingDeleteScopeId(null);
              }}
            >
              <MoreIcon />
            </button>
            <MoreMenu
              theme={theme}
              onToggleTheme={() => setTheme(theme === "dark" ? "light" : "dark")}
            />
          </div>
        </div>
      </header>

      {pendingDeleteScope ? (
        <DeleteConfirmation
          scope={pendingDeleteScope}
          onAccept={() => void deleteScope()}
          onCancel={() => setPendingDeleteScopeId(null)}
        />
      ) : null}

      <section className="workspace">
        <div className="stage">
          <div
            className="canvas"
            ref={canvasRef}
            onPointerDown={onCanvasPointerDown}
            onPointerMove={onCanvasPointerMove}
            onPointerUp={stopPanning}
            onPointerCancel={stopPanning}
            onWheel={onCanvasWheel}
          >
            <div className="canvas-content">
              <div
                className={[
                  "canvas-inner",
                  selectedNodeId || selectedEdgeId ? "has-detail-selection" : "",
                  !selectedNodeId && !selectedEdgeId && activeScope ? "has-scope-selection" : ""
                ]
                  .filter(Boolean)
                  .join(" ")}
                ref={canvasInnerRef}
                style={{
                  width: canvasLayout.width,
                  height: canvasLayout.height,
                  left: 0,
                  top: 0,
                  transform: `translate3d(${cameraOffset.x}px, ${cameraOffset.y}px, 0) scale(${zoom})`
                }}
              >
                {view.systems.map((system) => {
                  const systemLayout = canvasLayout.systems.get(system.id);
                  return systemLayout ? (
                    <SystemCanvas
                      activeScope={activeScope}
                      key={system.id}
                      layout={systemLayout}
                      portsByNodeId={canvasLayout.portsByNodeId}
                      selectedEdgeId={selectedEdgeId}
                      selectedNodeId={selectedNodeId}
                      system={system}
                      view={view}
                      onSelectNode={selectNode}
                    />
                  ) : null;
                })}
                <RelationsCanvas
                  canvasLayout={canvasLayout}
                  connectionRoutes={connectionRoutes}
                  selectedEdgeId={selectedEdgeId}
                  selectedNodeId={selectedNodeId}
                  view={view}
                  onSelectEdge={selectEdge}
                />
              </div>
            </div>
          </div>

          <div className="zoom" aria-label="Масштаб" ref={zoomToolbarRef}>
            <button type="button" aria-label="Уменьшить масштаб" onClick={() => setZoomLevel(zoomRef.current - 0.1)}>
              <MinusIcon />
            </button>
            <div className="zoom__value">{Math.round(zoom * 100)}%</div>
            <button type="button" aria-label="Увеличить масштаб" onClick={() => setZoomLevel(zoomRef.current + 0.1)}>
              <PlusIcon />
            </button>
          </div>
        </div>

        <aside className="right-rail" ref={rightRailRef}>
          <Inspector
            selectedEdgeDetail={selectedEdgeDetail}
            selectedEdgeId={selectedEdgeId}
            selectedNode={selectedNode}
            view={view}
            onSelectEdge={selectEdge}
          />
          <section className="panel minimap" aria-label="Навигация по полотну">
            <div
              className="minimap__surface"
              ref={minimapSurfaceRef}
              onPointerDown={onMinimapPointerDown}
              onPointerMove={onMinimapPointerMove}
              onPointerUp={stopMinimapDrag}
              onPointerCancel={stopMinimapDrag}
            >
              <div aria-hidden="true">
                {miniShapes.map((shape) => (
                  <span
                    className={[shape.className, shape.selected ? "is-selected" : ""]
                      .filter(Boolean)
                      .join(" ")}
                    key={shape.id}
                    style={{
                      left: shape.left,
                      top: shape.top,
                      width: shape.width,
                      height: shape.height
                    }}
                  />
                ))}
              </div>
              <div
                className="minimap__viewport"
                ref={minimapViewportRef}
                aria-hidden="true"
                style={
                  miniViewport
                    ? {
                        left: miniViewport.left,
                        top: miniViewport.top,
                        width: miniViewport.width,
                        height: miniViewport.height
                      }
                    : undefined
                }
              />
            </div>
          </section>
        </aside>
      </section>
    </main>
  );
}

function ScopeMenu({
  addForm,
  editingScopeId,
  scopes,
  systems,
  activeScopeId,
  onDeleteScope,
  onEditScope,
  onRenameScope,
  onSelectScope,
  onShowAddFp,
  onShowAddSystem,
  onSubmitAddForm
}: {
  addForm: AddFormState;
  editingScopeId: string | null;
  scopes: ArchitectureScope[];
  systems: VisualSystem[];
  activeScopeId: string | null;
  onDeleteScope: (scope: ArchitectureScope) => void;
  onEditScope: (scope: ArchitectureScope) => void;
  onRenameScope: (scope: ArchitectureScope, name: string) => void;
  onSelectScope: (scope: ArchitectureScope) => void;
  onShowAddFp: (systemId: string) => void;
  onShowAddSystem: () => void;
  onSubmitAddForm: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <div className="scope-menu" role="menu" aria-label="Выбор области архитектуры">
      <div className="scope-menu__head">Область архитектуры</div>
      {systems.map((system) => {
        const systemScope = scopes.find((scope) => scope.nodeId === system.id);
        const childScopes = scopes.filter(
          (scope) => scope.systemId === system.id && scope.kind === "functional-subsystem"
        );
        return (
          <div className="scope-system" data-system-name={system.label} key={system.id}>
            {systemScope ? (
              <ScopeOption
                active={systemScope.id === activeScopeId}
                editing={systemScope.id === editingScopeId}
                scope={systemScope}
                type="АС"
                onDeleteScope={onDeleteScope}
                onEditScope={onEditScope}
                onRenameScope={onRenameScope}
                onSelectScope={onSelectScope}
              />
            ) : null}
            <div className="scope-children">
              {childScopes.map((scope) => (
                <ScopeOption
                  active={scope.id === activeScopeId}
                  editing={scope.id === editingScopeId}
                  key={scope.id}
                  scope={scope}
                  type="ФП"
                  onDeleteScope={onDeleteScope}
                  onEditScope={onEditScope}
                  onRenameScope={onRenameScope}
                  onSelectScope={onSelectScope}
                />
              ))}
              {addForm?.kind === "fp" && addForm.systemId === system.id ? (
                <ScopeAddForm label="Название ФП" onSubmit={onSubmitAddForm} />
              ) : (
                <button className="scope-add" type="button" onClick={() => onShowAddFp(system.id)}>
                  <span className="scope-add__plus">+</span>
                  Добавить ФП
                </button>
              )}
            </div>
          </div>
        );
      })}
      <div className="scope-menu__footer">
        {addForm?.kind === "system" ? (
          <ScopeAddForm label="Название АС" onSubmit={onSubmitAddForm} />
        ) : (
          <button className="scope-add" type="button" onClick={onShowAddSystem}>
            <span className="scope-add__plus">+</span>
            Добавить АС
          </button>
        )}
      </div>
    </div>
  );
}

function ScopeOption({
  active,
  editing,
  scope,
  type,
  onDeleteScope,
  onEditScope,
  onRenameScope,
  onSelectScope
}: {
  active: boolean;
  editing: boolean;
  scope: ArchitectureScope;
  type: string;
  onDeleteScope: (scope: ArchitectureScope) => void;
  onEditScope: (scope: ArchitectureScope) => void;
  onRenameScope: (scope: ArchitectureScope, name: string) => void;
  onSelectScope: (scope: ArchitectureScope) => void;
}) {
  if (editing) {
    return (
      <form
        className="scope-rename-form"
        onSubmit={(event) => {
          event.preventDefault();
          const input = event.currentTarget.elements.namedItem("scope-name");
          if (!(input instanceof HTMLInputElement) || !input.value.trim()) return;
          onRenameScope(scope, input.value.trim());
        }}
      >
        <input
          aria-label={`Новое название ${type}`}
          autoFocus
          defaultValue={scope.label}
          maxLength={48}
          name="scope-name"
        />
        <button aria-label="Сохранить название" type="submit">
          <CheckIcon />
        </button>
      </form>
    );
  }

  return (
    <div className={["scope-option-row", active ? "is-active" : ""].filter(Boolean).join(" ")}>
      <button
        className="scope-option"
        type="button"
        role="menuitemradio"
        aria-checked={active}
        onClick={() => onSelectScope(scope)}
      >
        <span className="scope-option__type">{type}</span>
        <span className="scope-option__name">{scope.label}</span>
        <CheckIcon className="scope-option__check" />
      </button>
      <div className="scope-option__actions">
        <button
          aria-label={`Редактировать ${scope.label}`}
          title="Редактировать"
          type="button"
          onClick={() => onEditScope(scope)}
        >
          <EditIcon />
        </button>
        <button
          aria-label={`Удалить ${scope.label}`}
          className="is-danger"
          title="Удалить"
          type="button"
          onClick={() => onDeleteScope(scope)}
        >
          <TrashIcon />
        </button>
      </div>
    </div>
  );
}

function ScopeAddForm({
  label,
  onSubmit
}: {
  label: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form className="scope-add-form" onSubmit={onSubmit}>
      <input name="name" type="text" maxLength={48} placeholder={label} autoComplete="off" aria-label={label} />
      <button type="submit" aria-label={label}>
        ✓
      </button>
    </form>
  );
}

function VersionPicker({
  allAudits,
  audits,
  currentAudit,
  open,
  pickerRef,
  onHide,
  onSelect,
  onOpen,
  onClose,
  onToggle
}: {
  allAudits: AuditResponse[];
  audits: AuditResponse[];
  currentAudit: AuditResponse | null;
  open: boolean;
  pickerRef: RefObject<HTMLDivElement>;
  onHide: (audit: AuditResponse) => void;
  onSelect: (audit: AuditResponse) => void;
  onOpen: () => void;
  onClose: () => void;
  onToggle: () => void;
}) {
  const closeTimerRef = useRef<number | null>(null);
  const selectedAudit = currentAudit && SUCCESSFUL_AUDIT_STATUSES.has(currentAudit.status)
    ? currentAudit
    : audits[0] ?? null;

  const cancelClose = () => {
    if (closeTimerRef.current === null) return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  };

  const scheduleClose = () => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
    }, 160);
  };

  useEffect(
    () => () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    },
    []
  );

  return (
    <div
      className={["snapshot-picker", open ? "is-open" : ""].filter(Boolean).join(" ")}
      ref={pickerRef}
      onPointerEnter={() => {
        cancelClose();
        if (!open) onOpen();
      }}
      onPointerLeave={scheduleClose}
      onFocusCapture={cancelClose}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onClose();
      }}
    >
      <button
        className="snapshot-trigger"
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={(event) => {
          event.stopPropagation();
          onToggle();
        }}
      >
        <span className="snapshot-trigger__label">
          {selectedAudit ? versionLabel(audits, selectedAudit) : "v."}
        </span>
        <ChevronIcon className="snapshot-trigger__chevron" />
      </button>
      <div className="snapshot-menu" role="menu" aria-label="Версия архитектуры">
        <div className="snapshot-menu__head">Версии архитектуры</div>
        {audits.length ? (
          audits.map((audit) => (
            <div
              className={[
                "snapshot-option-row",
                selectedAudit?.audit_id === audit.audit_id ? "is-active" : ""
              ].filter(Boolean).join(" ")}
              key={audit.audit_id}
            >
              <button
                className="snapshot-option"
                role="menuitemradio"
                aria-checked={selectedAudit?.audit_id === audit.audit_id}
                type="button"
                onClick={() => onSelect(audit)}
              >
                <span>
                  <span className="snapshot-option__name">
                    {versionLabel(allAudits, audit)}
                  </span>
                  <span className="snapshot-option__meta">
                    {formatSnapshotDate(audit)} · {shortCommit(audit)}
                  </span>
                </span>
                <CheckIcon />
              </button>
              <button
                className="snapshot-option__delete"
                type="button"
                aria-label={`Скрыть ${versionLabel(allAudits, audit)}`}
                title="Убрать из списка"
                onClick={() => onHide(audit)}
              >
                <TrashIcon />
              </button>
            </div>
          ))
        ) : (
          <div className="snapshot-menu__empty">Успешных версий пока нет</div>
        )}
      </div>
    </div>
  );
}

function AuditMenu({
  activeAuditStep,
  activeScope,
  apiMessage,
  auditPanel,
  auditProgress,
  canStartAudit,
  currentAudit,
  repositoryMeta,
  repositoryName,
  repositoryPath,
  onRepositoryPathChange,
  onSaveRepository,
  onCollapseProgress,
  onStartAudit
}: {
  activeAuditStep: number;
  activeScope: ArchitectureScope | null;
  apiMessage: string;
  auditPanel: AuditPanel;
  auditProgress: number;
  canStartAudit: boolean;
  currentAudit: AuditResponse | null;
  repositoryMeta: string;
  repositoryName: string;
  repositoryPath: string;
  onRepositoryPathChange: (value: string) => void;
  onSaveRepository: () => void;
  onCollapseProgress: () => void;
  onStartAudit: () => void;
}) {
  const progressStatus =
    auditProgress >= 100 ? auditStatusLabel(currentAudit?.status) : auditStatusLabel(currentAudit?.status ?? "QUEUED");

  return (
    <div className="audit-menu" role="dialog" aria-label="Настройка анализа">
      {auditPanel === "setup" ? (
        <div>
          <div className="audit-menu__eyebrow">Анализ</div>
          <div className="audit-menu__title">{activeScope?.displayLabel ?? "Область не выбрана"}</div>

          <form
            className="repository-path-form"
            onSubmit={(event) => {
              event.preventDefault();
              onSaveRepository();
            }}
          >
            <label htmlFor="repository-path">Путь к репозиторию</label>
            <div className="repository-path-form__field">
              <FolderIcon />
              <input
                id="repository-path"
                value={repositoryPath}
                placeholder="C:\\projects\\functional-subsystem"
                autoComplete="off"
                onChange={(event) => onRepositoryPathChange(event.target.value)}
              />
              <button aria-label="Сохранить путь" type="submit" title="Сохранить путь">
                <CheckIcon />
              </button>
            </div>
            <div className="repository-path-form__footer">
              <span title={repositoryMeta}>{repositoryName}</span>
            </div>
          </form>
          <button className="audit-run" type="button" disabled={!canStartAudit} onClick={onStartAudit}>
            Начать анализ
          </button>
          <div className="audit-progress__repository">{apiMessage}</div>
        </div>
      ) : (
        <div className="audit-progress" aria-live="polite">
          <div className="audit-progress__header">
            <div>
              <div className="audit-menu__eyebrow">{progressStatus}</div>
              <div className="audit-menu__title">{activeScope?.displayLabel ?? "Область не выбрана"}</div>
            </div>
            <div className="audit-progress__percentage">{Math.round(auditProgress)}%</div>
          </div>
          <div className="audit-progress__track" aria-hidden="true">
            <span className="audit-progress__bar" style={{ width: `${auditProgress}%` }} />
          </div>
          <div className="audit-progress__repository">{repositoryName}</div>
          <div className="audit-steps">
            {AUDIT_STEPS.map((step, index) => (
              <div
                className={[
                  "audit-step",
                  index === activeAuditStep ? "is-active" : "",
                  auditProgress >= 100 || index < activeAuditStep ? "is-done" : ""
                ]
                  .filter(Boolean)
                  .join(" ")}
                key={step}
              >
                <span className="audit-step__marker" />
                <span>{step}</span>
              </div>
            ))}
          </div>
          <button className="audit-progress__action" type="button" onClick={onCollapseProgress}>
            {auditProgress >= 100 ? "Готово" : "Свернуть"}
          </button>
        </div>
      )}
    </div>
  );
}

function MoreMenu({ theme, onToggleTheme }: { theme: ThemeName; onToggleTheme: () => void }) {
  return (
    <div className="more-menu" role="dialog" aria-label="Настройки отображения">
      <div className="settings-title">Интерфейс</div>
      <div className="settings-row">
        <span>
          <span className="settings-row__label">Тема интерфейса</span>
          <span className="settings-row__meta">{theme === "dark" ? "Тёмная" : "Светлая"}</span>
        </span>
        <button
          className="theme-switch"
          type="button"
          role="switch"
          aria-checked={theme === "dark"}
          aria-label={theme === "dark" ? "Выключить тёмную тему" : "Включить тёмную тему"}
          onClick={onToggleTheme}
        />
      </div>
    </div>
  );
}

function DeleteConfirmation({
  scope,
  onAccept,
  onCancel
}: {
  scope: ArchitectureScope;
  onAccept: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="confirmation-backdrop" role="presentation" onPointerDown={onCancel}>
      <div
        className="delete-confirm panel"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-confirm-title"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="settings-title">Подтверждение</div>
        <div className="delete-confirm__title" id="delete-confirm-title">
          Удалить {scope.kind === "system" ? "АС" : "ФП"}?
        </div>
        <div className="delete-confirm__text">
          <span className="delete-confirm__name">{scope.label}</span> и все связанные данные будут удалены.
        </div>
        <div className="delete-confirm__actions">
          <button className="delete-cancel" type="button" onClick={onCancel}>Отмена</button>
          <button className="delete-accept" type="button" onClick={onAccept}>Удалить</button>
        </div>
      </div>
    </div>
  );
}

function SystemCanvas({
  activeScope,
  layout,
  portsByNodeId,
  selectedEdgeId,
  selectedNodeId,
  system,
  view,
  onSelectNode
}: {
  activeScope: ArchitectureScope | null;
  layout: SystemCanvasLayout;
  portsByNodeId: Map<string, PortSide[]>;
  selectedEdgeId: string | null;
  selectedNodeId: string | null;
  system: VisualSystem;
  view: ArchitectureViewModel;
  onSelectNode: (nodeId: string) => void;
}) {
  const relatedNodeIds = relatedNodes(view.relationEdges, selectedNodeId);
  const highlightedNodeIds = highlightedNodes(view.relationEdges, selectedNodeId, selectedEdgeId);
  const isSystemDimmed = Boolean(
    activeScope && !selectedNodeId && !selectedEdgeId && activeScope.systemId !== system.id
  );

  return (
    <section
      className={["boundary system", isSystemDimmed ? "is-dimmed" : ""].filter(Boolean).join(" ")}
      data-boundary={system.id}
      style={layout.system}
    >
        <div className="system__head">
          <div className="system__title"><span>АС</span><strong>{system.label}</strong></div>
        </div>
        {system.subsystems.map((subsystem) => (
          <FunctionalSubsystemView
            activeScope={activeScope}
            highlightedNodeIds={highlightedNodeIds}
            key={subsystem.id}
            layout={layout}
            portsByNodeId={portsByNodeId}
            relatedNodeIds={relatedNodeIds}
            selectedNodeId={selectedNodeId}
            subsystem={subsystem}
            onSelectNode={onSelectNode}
          />
        ))}
    </section>
  );
}

function RelationsCanvas({
  canvasLayout,
  connectionRoutes,
  selectedEdgeId,
  selectedNodeId,
  view,
  onSelectEdge
}: {
  canvasLayout: CanvasLayout;
  connectionRoutes: Record<string, ConnectionRoute>;
  selectedEdgeId: string | null;
  selectedNodeId: string | null;
  view: ArchitectureViewModel;
  onSelectEdge: (edgeId: string) => void;
}) {
  return (
    <svg className="relations" width={canvasLayout.width} height={canvasLayout.height} viewBox={`0 0 ${canvasLayout.width} ${canvasLayout.height}`} aria-hidden="true">
      <defs>
        <marker id="arrow-green" viewBox="0 0 8 8" refX="8" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8Z" fill="var(--green)" /></marker>
        <marker id="arrow-gray" viewBox="0 0 8 8" refX="8" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8Z" fill="var(--line)" /></marker>
        <marker id="arrow-yellow" viewBox="0 0 8 8" refX="8" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8Z" fill="var(--yellow)" /></marker>
      </defs>
      {view.relationEdges.map((edge) => {
        const route = connectionRoutes[edge.id];
        const selected = edge.id === selectedEdgeId;
        const related = selectedNodeId ? edge.sourceNodeId === selectedNodeId || edge.targetNodeId === selectedNodeId : false;
        const marker = selected ? "arrow-yellow" : related ? "arrow-green" : "arrow-gray";
        return (
          <g key={edge.id}>
            <path className={["relation", related ? "is-related" : "", selected ? "connection-selected" : ""].filter(Boolean).join(" ")} d={route?.path ?? ""} data-edge={edge.id} markerEnd={`url(#${marker})`} />
            <path className="relation-hitbox" d={route?.path ?? ""} onClick={() => onSelectEdge(edge.id)} onPointerDown={(event) => { if (event.button === 0) event.stopPropagation(); }} />
          </g>
        );
      })}
    </svg>
  );
}

function FunctionalSubsystemView({
  activeScope,
  highlightedNodeIds,
  layout,
  portsByNodeId,
  relatedNodeIds,
  selectedNodeId,
  subsystem,
  onSelectNode
}: {
  highlightedNodeIds: Set<string>;
  activeScope: ArchitectureScope | null;
  layout: SystemCanvasLayout;
  portsByNodeId: Map<string, PortSide[]>;
  relatedNodeIds: Set<string>;
  selectedNodeId: string | null;
  subsystem: VisualFunctionalSubsystem;
  onSelectNode: (nodeId: string) => void;
}) {
  const isDimmed = Boolean(
    activeScope &&
      !selectedNodeId &&
      activeScope.kind === "functional-subsystem" &&
      activeScope.nodeId !== subsystem.id
  );
  return (
    <section
      className={["boundary functional-subsystem", isDimmed ? "is-dimmed" : ""].filter(Boolean).join(" ")}
      data-boundary={subsystem.id}
      style={layout.subsystems.get(subsystem.id)}
    >
      <div className="boundary__label">
        <span>ФП</span>
        <strong>{subsystem.label}</strong>
      </div>
      {subsystem.services.map((node) => (
        <GraphNodeButton
          highlightedNodeIds={highlightedNodeIds}
          key={node.id}
          node={node}
          position={layout.nodes.get(node.id)}
          ports={portsByNodeId.get(node.id) ?? []}
          relatedNodeIds={relatedNodeIds}
          selectedPort={null}
          selectedNodeId={selectedNodeId}
          onSelectNode={onSelectNode}
        />
      ))}
    </section>
  );
}

function GraphNodeButton({
  highlightedNodeIds,
  node,
  position,
  ports,
  relatedNodeIds,
  selectedPort,
  selectedNodeId,
  onSelectNode
}: {
  highlightedNodeIds: Set<string>;
  node: VisualNode;
  position: CanvasRect | undefined;
  ports: PortSide[];
  relatedNodeIds: Set<string>;
  selectedPort: PortSide | null;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
}) {
  const className = [
    node.kind === "event" ? "event-bus" : "service",
    node.className,
    selectedNodeId === node.id ? "selected" : "",
    relatedNodeIds.has(node.id) ? "is-related" : "",
    highlightedNodeIds.has(node.id) ? "connection-highlighted" : ""
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      className={className}
      data-node={node.id}
      style={position}
      type="button"
      onClick={() => onSelectNode(node.id)}
      onPointerDown={(event) => {
        if (event.button === 0) event.stopPropagation();
      }}
    >
      {node.name}
      {ports.map((port) => (
        <i
          className={["port", `port--${port}`, selectedPort === port ? "is-connection-selected" : ""]
            .filter(Boolean)
            .join(" ")}
          data-port={port}
          key={port}
        />
      ))}
    </button>
  );
}

function Inspector({
  selectedEdgeDetail,
  selectedEdgeId,
  selectedNode,
  view,
  onSelectEdge
}: {
  selectedEdgeDetail: GraphEdgeDetailResponse | null;
  selectedEdgeId: string | null;
  selectedNode: VisualNode | null;
  view: ArchitectureViewModel;
  onSelectEdge: (edgeId: string) => void;
}) {
  const connections = selectedNode
    ? view.relationEdges.filter(
        (edge) => edge.sourceNodeId === selectedNode.id || edge.targetNodeId === selectedNode.id
      )
    : [];
  const selectedEdge = selectedEdgeId
    ? view.relationEdges.find((edge) => edge.id === selectedEdgeId) ?? null
    : null;
  const selectedEdgeTitle = selectedEdge
    ? `${view.nodeById.get(selectedEdge.sourceNodeId)?.name ?? selectedEdge.sourceNodeId} → ${
        view.nodeById.get(selectedEdge.targetNodeId)?.name ?? selectedEdge.targetNodeId
      }`
    : "Связь не выбрана";
  const hierarchy = selectedNode ? view.hierarchyLinesByNodeId.get(selectedNode.id) ?? [] : [];

  return (
    <section
      className={["panel inspector", selectedNode || selectedEdge ? "" : "is-hidden"]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="overline">
        {selectedNode
          ? selectedNode.kind === "event"
            ? "Выбранная точка обмена"
            : "Выбранный сервис"
          : "Выбранная связь"}
      </div>
      <div className="inspector__title-row">
        <div className="inspector__title">{selectedNode?.name ?? selectedEdgeTitle}</div>
        <span className="badge">
          {selectedNode
            ? nodeTypeLabel(selectedNode.nodeType).toLowerCase()
            : selectedEdge?.protocolLabel ?? "connection"}
        </span>
      </div>
      {selectedNode ? (
        <>
          <div className="section-title">Иерархия</div>
          <div className="hierarchy">
            {hierarchy.map((line, index) => (
              <HierarchyTextLine index={index} key={`${line.text}-${index}`} line={line} />
            ))}
          </div>
          <div className="section-title">Связи</div>
          <div className="connection-list">
            {connections.length ? (
              connections.map((edge) => (
                <ConnectionItem
                  active={edge.id === selectedEdgeId}
                  edge={edge}
                  key={edge.id}
                  otherNode={otherEndpoint(edge, selectedNode.id, view)}
                  outgoing={edge.sourceNodeId === selectedNode.id}
                  onSelectEdge={onSelectEdge}
                />
              ))
            ) : (
              <div className="connection-list__empty">Связи не найдены</div>
            )}
          </div>
        </>
      ) : null}
      {selectedEdgeId ? (
        <div className="connection-contract" aria-live="polite">
          <div className="connection-contract__label">Контракт взаимодействия</div>
          <div className="connection-contract__value">
            {selectedEdgeDetail?.contract?.trim() || "Контракт не указан"}
          </div>
          {selectedEdgeDetail?.protocol ? (
            <div className="connection-contract__meta">{selectedEdgeDetail.protocol}</div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function HierarchyTextLine({ index, line }: { index: number; line: HierarchyLine }) {
  return (
    <>
      {index ? <br /> : null}
      <span className={line.selected ? "hierarchy__selected" : undefined}>{line.text}</span>
    </>
  );
}

function ConnectionItem({
  active,
  edge,
  otherNode,
  outgoing,
  onSelectEdge
}: {
  active: boolean;
  edge: VisualEdge;
  otherNode: VisualNode | null;
  outgoing: boolean;
  onSelectEdge: (edgeId: string) => void;
}) {
  return (
    <button
      className={["connection-item", active ? "is-active" : ""].filter(Boolean).join(" ")}
      data-edge={edge.id}
      type="button"
      onClick={() => onSelectEdge(edge.id)}
    >
      <RelationIcon />
      <span>
        <span className="connection-item__name">{otherNode?.name ?? edge.targetNodeId}</span>
        <span className="connection-item__meta">{edge.protocolLabel}</span>
      </span>
      <span className={["connection-item__tag", outgoing ? "" : "neutral"].filter(Boolean).join(" ")}>
        {outgoing ? "Исходящая" : "Входящая"}
      </span>
    </button>
  );
}

function relatedNodes(edges: VisualEdge[], selectedNodeId: string | null): Set<string> {
  const nodeIds = new Set<string>();
  if (!selectedNodeId) return nodeIds;
  for (const edge of edges) {
    if (edge.sourceNodeId === selectedNodeId) nodeIds.add(edge.targetNodeId);
    if (edge.targetNodeId === selectedNodeId) nodeIds.add(edge.sourceNodeId);
  }
  return nodeIds;
}

function highlightedNodes(
  edges: VisualEdge[],
  selectedNodeId: string | null,
  selectedEdgeId: string | null
): Set<string> {
  const nodeIds = new Set<string>();
  if (!selectedEdgeId) return nodeIds;
  const edge = edges.find((item) => item.id === selectedEdgeId);
  if (!edge) return nodeIds;
  if (!selectedNodeId) {
    nodeIds.add(edge.sourceNodeId);
    nodeIds.add(edge.targetNodeId);
    return nodeIds;
  }
  if (edge.sourceNodeId === selectedNodeId) nodeIds.add(edge.targetNodeId);
  if (edge.targetNodeId === selectedNodeId) nodeIds.add(edge.sourceNodeId);
  return nodeIds;
}

function otherEndpoint(edge: VisualEdge, selectedNodeId: string, view: ArchitectureViewModel): VisualNode | null {
  const otherNodeId = edge.sourceNodeId === selectedNodeId ? edge.targetNodeId : edge.sourceNodeId;
  return view.nodeById.get(otherNodeId) ?? null;
}

function portCenterKey(nodeId: string, side: string): string {
  return `${nodeId}:${side}`;
}

function getBaseRect(element: HTMLElement, root: HTMLElement): BoxRect {
  const rootRect = root.getBoundingClientRect();
  const elementRect = element.getBoundingClientRect();
  const measuredScaleX = root.offsetWidth ? rootRect.width / root.offsetWidth : 1;
  const measuredScaleY = root.offsetHeight ? rootRect.height / root.offsetHeight : 1;
  const scaleX = Number.isFinite(measuredScaleX) && measuredScaleX > 0 ? measuredScaleX : 1;
  const scaleY = Number.isFinite(measuredScaleY) && measuredScaleY > 0 ? measuredScaleY : 1;

  return {
    x: (elementRect.left - rootRect.left) / scaleX,
    y: (elementRect.top - rootRect.top) / scaleY,
    width: elementRect.width / scaleX,
    height: elementRect.height / scaleY
  };
}

function getNavigationViewport(
  canvas: HTMLElement,
  rightRail: HTMLElement | null,
  zoomToolbar: HTMLElement | null
) {
  const canvasRect = canvas.getBoundingClientRect();
  const railRect = rightRail?.getBoundingClientRect();
  const zoomRect = zoomToolbar?.getBoundingClientRect();
  const top = railRect ? Math.max(0, railRect.top - canvasRect.top) : 0;
  const right = railRect ? Math.max(0, canvasRect.right - railRect.left + 18) : 0;
  const bottom = zoomRect ? Math.max(0, canvasRect.bottom - zoomRect.top + 12) : 0;
  return {
    left: 0,
    top,
    width: Math.max(1, canvas.clientWidth - right),
    height: Math.max(1, canvas.clientHeight - top - bottom)
  };
}

function repositoryNameFromProjection(projection: GraphProjectionResponse): string {
  const source = projection.summary.repository_name;
  return typeof source === "string" ? source : "payments-platform";
}

function auditFailureMessage(audit: AuditResponse): string {
  const rawError = audit.summary.error;
  if (rawError && typeof rawError === "object" && !Array.isArray(rawError)) {
    const message = (rawError as Record<string, unknown>).message;
    if (typeof message === "string" && message.trim()) {
      return `Анализ ${audit.status.toLowerCase()} · ${message}`;
    }
  }
  return `Анализ завершился со статусом ${audit.status}`;
}

function auditProgressForStatus(status: string): number {
  const progressByStatus: Record<string, number> = {
    QUEUED: 4,
    SCANNING: 22,
    DISCOVERING: 42,
    ANALYZING: 58,
    VALIDATING: 76,
    ASSEMBLING: 90,
    PARTIAL: 100,
    COMPLETED: 100,
    COMPLETED_WITH_WARNINGS: 100,
    FAILED: 100,
    CANCELLED: 100,
    INTERRUPTED: 100
  };
  return progressByStatus[status] ?? 0;
}

function auditStatusLabel(status: string | undefined): string {
  const labels: Record<string, string> = {
    QUEUED: "Анализ поставлен в очередь",
    SCANNING: "Индексируем репозиторий",
    DISCOVERING: "Находим компоненты и связи",
    ANALYZING: "Анализируем компоненты",
    VALIDATING: "Проверяем evidence",
    ASSEMBLING: "Собираем архитектурный граф",
    PARTIAL: "Анализ завершён частично",
    COMPLETED: "Анализ завершён",
    COMPLETED_WITH_WARNINGS: "Анализ завершён с предупреждениями",
    FAILED: "Анализ завершился ошибкой",
    CANCELLED: "Анализ отменён",
    INTERRUPTED: "Анализ прерван"
  };
  return labels[status ?? ""] ?? "Подготовка анализа";
}

function formatSnapshotDate(audit: AuditResponse): string {
  const timestamp = audit.completed_at ?? audit.created_at;
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(timestamp));
}

function shortCommit(audit: AuditResponse): string {
  const commit = audit.repository_state.commit_sha;
  return commit ? commit.slice(0, 8) : "local";
}

function versionLabel(audits: AuditResponse[], audit: AuditResponse): string {
  const index = audits.findIndex((item) => item.audit_id === audit.audit_id);
  return `v.${Math.max(1, audits.length - index)}`;
}

function compareAuditsNewestFirst(left: AuditResponse, right: AuditResponse): number {
  return (
    new Date(right.completed_at ?? right.created_at).getTime() -
    new Date(left.completed_at ?? left.created_at).getTime()
  );
}

function readWorkspaceRoute(): WorkspaceRoute {
  const search = new URLSearchParams(window.location.search);
  return {
    systemId: search.get("systemId"),
    functionalSubsystemId: search.get("functionalSubsystemId"),
    version: search.get("version")
  };
}

function writeWorkspaceRoute(route: WorkspaceRoute): void {
  const url = new URL(window.location.href);
  setSearchParam(url.searchParams, "systemId", route.systemId);
  setSearchParam(url.searchParams, "functionalSubsystemId", route.functionalSubsystemId);
  setSearchParam(url.searchParams, "version", route.version);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

function setSearchParam(params: URLSearchParams, key: string, value: string | null): void {
  if (value) params.set(key, value);
  else params.delete(key);
}

function sameWorkspaceRoute(left: WorkspaceRoute, right: WorkspaceRoute): boolean {
  return (
    left.systemId === right.systemId &&
    left.functionalSubsystemId === right.functionalSubsystemId &&
    left.version === right.version
  );
}

function resolveWorkspaceSelection(
  systems: AutomatedSystemResponse[],
  functionalSubsystems: FunctionalSubsystemResponse[],
  route: WorkspaceRoute
): WorkspaceRoute {
  const fp = route.functionalSubsystemId
    ? functionalSubsystems.find(
        (item) => item.functional_subsystem_id === route.functionalSubsystemId
      )
    : null;
  if (fp) {
    return {
      systemId: fp.automated_system_id,
      functionalSubsystemId: fp.functional_subsystem_id,
      version: route.version
    };
  }

  const system = route.systemId
    ? systems.find((item) => item.automated_system_id === route.systemId)
    : null;
  if (system) {
    return { systemId: system.automated_system_id, functionalSubsystemId: null, version: null };
  }

  const firstFp = functionalSubsystems[0] ?? null;
  if (firstFp) {
    return {
      systemId: firstFp.automated_system_id,
      functionalSubsystemId: firstFp.functional_subsystem_id,
      version: route.version
    };
  }
  return { systemId: systems[0]?.automated_system_id ?? null, functionalSubsystemId: null, version: null };
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(values[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), values.length) }, () => worker())
  );
  return results;
}

function idempotencyKey(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `audit-${Math.random().toString(36).slice(2)}`;
}

function readTheme(): ThemeName {
  return readStorage("architecture-theme", "dark") === "light" ? "light" : "dark";
}

function readStorage(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Local storage can be disabled in embedded browser contexts.
  }
}

function readHiddenAuditIds(): string[] {
  try {
    const parsed: unknown = JSON.parse(readStorage("architecture-hidden-audits", "[]"));
    return Array.isArray(parsed) && parsed.every((value) => typeof value === "string")
      ? parsed
      : [];
  } catch {
    return [];
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 180 180" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="header-logo-flow" x1="139" y1="27" x2="48" y2="149" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#159FEA" />
          <stop offset=".52" stopColor="#21B77A" />
          <stop offset="1" stopColor="#B9D92B" />
        </linearGradient>
      </defs>
      <path
        d="M147 35C164 56 168 82 159 106C146 138 113 156 79 150C45 144 22 116 25 82C28 48 56 24 89 26C117 27 138 48 139 75C140 99 122 120 98 123C75 126 55 110 53 88C51 68 65 51 84 48C101 46 116 57 118 73C120 87 111 99 98 101C87 103 77 96 76 86"
        stroke="url(#header-logo-flow)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="14"
      />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M3.5 7.5h6l1.6 2H20.5v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7.5Z" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.5" />
      <path d="M3.5 10h17" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="5" cy="12" r="1.6" fill="currentColor" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" />
      <circle cx="19" cy="12" r="1.6" fill="currentColor" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4.5 7h15M9 7V4.8h6V7M7 7l.7 12h8.6L17 7M10 10.5v5M14 10.5v5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
    </svg>
  );
}

function EditIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="m5 16.5-.8 3.3 3.3-.8L18.2 8.3l-2.5-2.5L5 16.5Z" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
      <path d="m14.8 6.7 2.5 2.5" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function ChevronIcon({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="m6 8 4 4 4-4" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" />
    </svg>
  );
}

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="m5 9 2.5 2.5L13 6" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 12h12" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 6v12M6 12h12" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
    </svg>
  );
}

function RelationIcon() {
  return (
    <svg className="relation-icon" viewBox="0 0 32 18" fill="none" aria-hidden="true">
      <circle cx="6" cy="9" r="4" fill="var(--surface)" stroke="currentColor" strokeWidth="1.8" />
      <path d="M10 9H23" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
      <circle cx="26" cy="9" r="4" fill="var(--surface)" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}
