import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/app/App";
import type {
  ArchitectureBackend,
  AutomatedSystemResponse,
  FunctionalSubsystemResponse
} from "../src/api/architectureClient";
import type { AuditResponse, GraphProjectionResponse } from "../src/api/client";
import { buildConnectionRoute } from "../src/features/architecture-workspace/connectionRouting";
import {
  cameraOffsetForZoomAtViewportCenter,
  cameraViewport,
  minimapBounds,
  minimapMetrics,
  minimapViewportRect,
} from "../src/features/architecture-workspace/canvasCamera";
import { buildArchitectureView } from "../src/features/architecture-workspace/model";
import {
  buildCanvasLayout,
  buildWorkspaceCanvasLayout
} from "../src/features/architecture-workspace/canvasLayout";
import {
  buildCanvasProjection,
  buildDomainScopeProjection,
  buildWorkspaceProjection
} from "../src/features/architecture-workspace/domainProjection";
import { buildFlowGraph } from "../src/features/graph-canvas/graphLayout";

describe("App", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    window.localStorage.removeItem("architecture-hidden-audits");
  });

  it("renders the React architecture workspace as the primary interface", async () => {
    const backend = createBackend();

    render(<App backend={backend} />);

    expect(screen.getByRole("main", { name: "Архитектура" })).toBeInTheDocument();
    expect(screen.queryByTitle("Архитектура")).not.toBeInTheDocument();
    expect(screen.queryByText("Архитектура ещё не построена")).not.toBeInTheDocument();

    await waitFor(() => expect(backend.health).toHaveBeenCalled());
  });

  it("uses the mouse wheel for zoom and canvas drag for pan semantics", async () => {
    const { container } = render(<App backend={createBackend()} />);
    const canvas = container.querySelector<HTMLElement>(".canvas");

    expect(canvas).not.toBeNull();
    expect(screen.getByText("100%")).toBeInTheDocument();

    fireEvent.wheel(canvas!, {
      deltaY: -120,
      clientX: 500,
      clientY: 350
    });

    await waitFor(() =>
      expect(screen.queryByText("100%")).not.toBeInTheDocument()
    );
  });

  it("does not inject the old demo graph when backend has no architecture scopes", async () => {
    const backend = createBackend();

    render(<App backend={backend} />);

    await waitFor(() =>
      expect(backend.listAutomatedSystems).toHaveBeenCalled()
    );

    expect(screen.queryByText("Payments Platform")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Fraud Service" })
    ).not.toBeInTheDocument();

    expect(document.body).toHaveAttribute("data-architecture-scope", "empty");
  });

  it("loads only successful versions and numbers them from the first success", async () => {
    const backend = createBackend({
      listAutomatedSystems: vi.fn(async () => [automatedSystemFixture]),
      listFunctionalSubsystems: vi.fn(async () => [functionalSubsystemFixture]),
      listProjectAudits: vi.fn(async () => [
        auditFixture("audit-old", "COMPLETED", "2026-08-20T10:00:00Z", "bbbbbbbb"),
        auditFixture("audit-failed", "FAILED", "2026-08-25T10:00:00Z", "ffffffff"),
        auditFixture("audit-latest", "COMPLETED_WITH_WARNINGS", "2026-08-24T10:00:00Z", "aaaaaaaa")
      ])
    });

    render(<App backend={backend} />);

    await waitFor(() =>
      expect(backend.getAuditGraph).toHaveBeenCalledWith(
        "audit-latest",
        null,
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
    );

    fireEvent.click(screen.getAllByText("v.2")[0].closest("button")!);

    expect(screen.getAllByText("v.2")).toHaveLength(2);
    expect(screen.getAllByText("v.1")).toHaveLength(1);
    expect(screen.getByText(/aaaaaaaa/)).toBeInTheDocument();
    expect(screen.getByText(/bbbbbbbb/)).toBeInTheDocument();
    expect(screen.queryByText(/ffffffff/)).not.toBeInTheDocument();
  });

  it("closes the version menu after the pointer leaves both trigger and menu", async () => {
    const backend = createBackend({
      listAutomatedSystems: vi.fn(async () => [automatedSystemFixture]),
      listFunctionalSubsystems: vi.fn(async () => [functionalSubsystemFixture]),
      listProjectAudits: vi.fn(async () => [
        auditFixture("audit-latest", "COMPLETED", "2026-08-24T10:00:00Z", "aaaaaaaa")
      ])
    });

    render(<App backend={backend} />);
    await waitFor(() => expect(screen.getAllByText("v.1")).toHaveLength(2));

    const trigger = screen.getAllByText("v.1")[0].closest("button")!;
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    fireEvent.pointerLeave(trigger.closest(".snapshot-picker")!);
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
  });

  it("persists hidden versions in the frontend without deleting backend history", async () => {
    const backend = createBackend({
      listAutomatedSystems: vi.fn(async () => [automatedSystemFixture]),
      listFunctionalSubsystems: vi.fn(async () => [functionalSubsystemFixture]),
      listProjectAudits: vi.fn(async () => [
        auditFixture("audit-old", "COMPLETED", "2026-08-20T10:00:00Z", "bbbbbbbb"),
        auditFixture("audit-latest", "COMPLETED", "2026-08-24T10:00:00Z", "aaaaaaaa")
      ])
    });

    const firstRender = render(<App backend={backend} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Скрыть v.1" })).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Скрыть v.1" }));

    expect(screen.queryByRole("button", { name: "Скрыть v.1" })).not.toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("architecture-hidden-audits") ?? "[]")).toContain(
      "audit-old"
    );
    firstRender.unmount();

    render(<App backend={backend} />);
    await waitFor(() => expect(screen.getByText("v.2")).toBeInTheDocument());
    expect(screen.queryByText(/bbbbbbbb/)).not.toBeInTheDocument();
  });

  it("restores the selected FP version from the URL", async () => {
    window.history.replaceState(
      null,
      "",
      "/?functionalSubsystemId=fp-1&version=audit-old"
    );
    const backend = createBackend({
      listAutomatedSystems: vi.fn(async () => [automatedSystemFixture]),
      listFunctionalSubsystems: vi.fn(async () => [functionalSubsystemFixture]),
      listProjectAudits: vi.fn(async () => [
        auditFixture("audit-old", "COMPLETED", "2026-08-20T10:00:00Z", "bbbbbbbb"),
        auditFixture("audit-latest", "COMPLETED", "2026-08-24T10:00:00Z", "aaaaaaaa")
      ])
    });

    render(<App backend={backend} />);

    await waitFor(() =>
      expect(backend.getAuditGraph).toHaveBeenCalledWith(
        "audit-old",
        null,
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
    );
    expect(screen.getAllByText("v.1")).toHaveLength(2);
    expect(window.location.search).toContain("version=audit-old");
  });

  it("shows the interaction contract when a canvas edge is selected directly", async () => {
    const backend = createBackend({
      listAutomatedSystems: vi.fn(async () => [automatedSystemFixture]),
      listFunctionalSubsystems: vi.fn(async () => [functionalSubsystemFixture]),
      listProjectAudits: vi.fn(async () => [
        auditFixture("audit-1", "COMPLETED", "2026-08-24T10:00:00Z", "aaaaaaaa")
      ]),
      getGraphEdge: vi.fn(async () => ({
        edge_id: "sync-1",
        source_node_id: "service-1",
        target_node_id: "service-2",
        edge_type: "SYNC_CALL",
        origin: "INFERRED",
        validation_state: "CONFIRMED",
        confidence: 0.88,
        protocol: "HTTP/REST",
        contract: "POST /payments",
        metadata: {},
        evidence: [],
        validation_record: null
      }))
    });

    const { container } = render(<App backend={backend} />);
    await waitFor(() => expect(container.querySelector(".relation-hitbox")).not.toBeNull());

    fireEvent.click(container.querySelector(".relation-hitbox")!);

    await waitFor(() => expect(screen.getByText("POST /payments")).toBeInTheDocument());
    expect(screen.getByText("Orders API → Billing API")).toBeInTheDocument();
    expect(screen.getByText("HTTP/REST")).toBeInTheDocument();
    expect(backend.getGraphEdge).toHaveBeenCalledWith("snapshot-1", "sync-1");
  });

  it("persists scope creation, rename and confirmed deletion through the backend", async () => {
    const backend = createBackend({
      listAutomatedSystems: vi.fn(async () => [automatedSystemFixture]),
      listFunctionalSubsystems: vi.fn(async () => [functionalSubsystemFixture]),
      updateFunctionalSubsystem: vi.fn(async (_fpId, request) => ({
        ...functionalSubsystemFixture,
        name: request.name ?? functionalSubsystemFixture.name
      }))
    });

    render(<App backend={backend} />);
    await waitFor(() => expect(screen.getAllByText("Core / Payments")).toHaveLength(2));

    fireEvent.click(screen.getByRole("button", { name: "Редактировать Payments" }));
    const renameInput = screen.getByRole("textbox", { name: "Новое название ФП" });
    fireEvent.change(renameInput, { target: { value: "Payments 2" } });
    fireEvent.submit(renameInput.closest("form")!);
    await waitFor(() =>
      expect(backend.updateFunctionalSubsystem).toHaveBeenCalledWith(
        "fp-1",
        { name: "Payments 2" }
      )
    );

    fireEvent.click(screen.getByRole("button", { name: "Удалить Payments" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Удалить" }));
    await waitFor(() => expect(backend.deleteFunctionalSubsystem).toHaveBeenCalledWith("fp-1"));

    fireEvent.click(screen.getByRole("button", { name: /Добавить АС/ }));
    const addInput = screen.getByRole("textbox", { name: "Название АС" });
    fireEvent.change(addInput, { target: { value: "New AS" } });
    fireEvent.submit(addInput.closest("form")!);
    await waitFor(() =>
      expect(backend.createAutomatedSystem).toHaveBeenCalledWith(
        "New AS",
        expect.any(String)
      )
    );
  });
});

describe("buildFlowGraph", () => {
  it("converts graph projection into flow nodes and relation edges", () => {
    const graph = buildFlowGraph(graphFixture);

    expect(graph.nodes.map((node) => node.id)).toEqual([
      "system-1",
      "subsystem-1",
      "service-2",
      "service-1"
    ]);
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0].source).toBe("service-1");
    expect(graph.edges[0].target).toBe("service-2");
    expect(graph.edges[0].data?.nodeBounds.length).toBe(2);
  });
});

describe("buildArchitectureView", () => {
  it("renders flat real-audit components through a view-only fallback hierarchy", () => {
    const flatProjection: GraphProjectionResponse = {
      ...graphFixture,
      nodes: [
        nodeProjection("service-1", "MICROSERVICE", "Orders API"),
        nodeProjection("service-2", "MICROSERVICE", "Billing API")
      ],
      edges: [edgeProjection("sync-1", "service-1", "service-2", "SYNC_CALL")],
      hierarchy: []
    };

    const view = buildArchitectureView(flatProjection);

    expect(view.systems).toHaveLength(1);
    expect(view.systems[0].subsystems[0].className).toBe("fp-flat");
    expect(view.systems[0].subsystems[0].services.map((node) => node.id)).toEqual([
      "service-1",
      "service-2"
    ]);
    expect(view.nodeById.has("service-1")).toBe(true);
    expect(view.nodeById.has("service-2")).toBe(true);
    expect(view.relationEdges).toHaveLength(1);
  });
});

describe("MVP canvas projection and layout", () => {
  it("uses persisted AS and FP names while flattening audit services", () => {
    const scopeProjection = buildDomainScopeProjection(
      [automatedSystemFixture],
      [functionalSubsystemFixture]
    );
    const scopeView = buildArchitectureView(scopeProjection);
    const fpScope = scopeView.scopes.find((scope) => scope.nodeId === "fp-1")!;
    const canvasProjection = buildCanvasProjection(scopeProjection, graphFixture, fpScope);
    const view = buildArchitectureView(canvasProjection);

    expect(view.systems[0].label).toBe("Core");
    expect(view.systems[0].subsystems[0].label).toBe("Payments");
    expect(view.systems[0].subsystems[0].modules).toEqual([]);
    expect(view.systems[0].subsystems[0].services.map((service) => service.name)).toEqual([
      "Orders API",
      "Billing API"
    ]);
  });

  it("sizes boundaries from content and exposes ports only on connected sides", () => {
    const view = buildArchitectureView(graphFixture);
    const layout = buildCanvasLayout(view.systems[0], view.relationEdges);

    expect(layout.width).toBeLessThanOrEqual(1080);
    expect(layout.system.height).toBeGreaterThan(
      layout.subsystems.get("subsystem-1")!.height
    );
    expect(layout.portsByNodeId.get("service-1")).toHaveLength(1);
    expect(layout.portsByNodeId.get("service-2")).toHaveLength(1);
  });

  it("combines all persisted systems while namespacing local audit identifiers", () => {
    const secondSystem: AutomatedSystemResponse = {
      ...automatedSystemFixture,
      automated_system_id: "system-2",
      name: "Operations"
    };
    const secondFp: FunctionalSubsystemResponse = {
      ...functionalSubsystemFixture,
      functional_subsystem_id: "fp-2",
      automated_system_id: "system-2",
      name: "Settlement"
    };
    const scopeProjection = buildDomainScopeProjection(
      [automatedSystemFixture, secondSystem],
      [functionalSubsystemFixture, secondFp]
    );
    const secondGraph: GraphProjectionResponse = {
      ...graphFixture,
      graph_id: "snapshot-2",
      audit_id: "audit-2",
      project_id: "fp-2"
    };
    const workspace = buildWorkspaceProjection(scopeProjection, {
      "fp-1": graphFixture,
      "fp-2": secondGraph
    });
    const view = buildArchitectureView(workspace.projection);
    const layout = buildWorkspaceCanvasLayout(view.systems, view.relationEdges);

    expect(view.systems.map((system) => system.label)).toEqual(["Core", "Operations"]);
    expect(view.nodeById.size).toBe(4);
    expect(new Set(view.nodeById.keys()).size).toBe(4);
    expect(workspace.edgeSources.size).toBe(2);
    expect(layout.systems.get("system-2")!.system.top).toBeGreaterThan(
      layout.systems.get("system-1")!.system.top
    );
  });
});

describe("buildConnectionRoute", () => {
  it("starts and ends exactly at the center of selected ports", () => {
    const route = buildConnectionRoute({
      source: { x: 10, y: 20, width: 100, height: 40 },
      target: { x: 220, y: 20, width: 80, height: 40 },
      sourcePort: "right",
      targetPort: "left"
    });

    expect(route.sourcePoint).toEqual({ x: 110, y: 40 });
    expect(route.targetPoint).toEqual({ x: 220, y: 40 });
    expect(route.path.startsWith("M 110 40")).toBe(true);
    expect(route.path.endsWith("L 220 40")).toBe(true);
  });

  it("rounds orthogonal bends without moving the endpoints", () => {
    const route = buildConnectionRoute({
      source: { x: 10, y: 20, width: 100, height: 40 },
      target: { x: 220, y: 130, width: 80, height: 40 }
    });

    expect(route.path.startsWith("M 110 40")).toBe(true);
    expect(route.path.endsWith("L 220 150")).toBe(true);
    expect(route.path).toContain("Q");
  });

  it("routes around unrelated obstacle boxes", () => {
    const obstacle = { x: 140, y: 10, width: 50, height: 70 };

    const route = buildConnectionRoute({
      source: { x: 10, y: 20, width: 100, height: 40 },
      target: { x: 260, y: 20, width: 80, height: 40 },
      sourcePort: "right",
      targetPort: "left",
      obstacles: [obstacle]
    });

    expect(polylineIntersectsRect(route.points, expandRect(obstacle, 18))).toBe(false);
  });
});

describe("canvas camera", () => {
  it("keeps the viewport center on the same graph point while zooming", () => {
    const previous = cameraViewport({
      cameraX: -20,
      cameraY: -120,
      zoom: 1,
      viewportLeft: 0,
      viewportTop: 0,
      viewportWidth: 800,
      viewportHeight: 600
    });
    const nextCamera = cameraOffsetForZoomAtViewportCenter({
      cameraX: -20,
      cameraY: -120,
      oldZoom: 1,
      newZoom: 1.5,
      viewportCenterX: 400,
      viewportCenterY: 300
    });
    const next = cameraViewport({
      cameraX: nextCamera.x,
      cameraY: nextCamera.y,
      zoom: 1.5,
      viewportLeft: 0,
      viewportTop: 0,
      viewportWidth: 800,
      viewportHeight: 600
    });

    expect(next.left + next.width / 2).toBeCloseTo(previous.left + previous.width / 2);
    expect(next.top + next.height / 2).toBeCloseTo(previous.top + previous.height / 2);
  });

  it("keeps a fixed minimap scale while clamping a far viewport marker", () => {
    const bounds = minimapBounds(488, 276);
    const metrics = minimapMetrics({ surfaceWidth: 260, surfaceHeight: 160, bounds });
    const viewport = minimapViewportRect({
      viewport: { left: -1200, top: -1200, width: 728, height: 516 },
      metrics,
      surfaceWidth: 260,
      surfaceHeight: 160
    });

    expect(bounds).toEqual({ left: -120, top: -120, width: 728, height: 516 });
    expect(metrics.offsetX + 488 * metrics.scale).toBeLessThan(260);
    expect(metrics.offsetY + 276 * metrics.scale).toBeLessThan(160);
    expect(viewport.clipped).toBe(true);
  });
});

const automatedSystemFixture: AutomatedSystemResponse = {
  automated_system_id: "system-1",
  name: "Core",
  created_at: "2026-08-20T09:00:00Z",
  updated_at: "2026-08-20T09:00:00Z"
};

const functionalSubsystemFixture: FunctionalSubsystemResponse = {
  functional_subsystem_id: "fp-1",
  automated_system_id: "system-1",
  name: "Payments",
  repository_path: "C:\\projects\\payments",
  repository_name: "payments",
  settings: {},
  created_at: "2026-08-20T09:00:00Z",
  updated_at: "2026-08-20T09:00:00Z"
};

const graphFixture: GraphProjectionResponse = {
  graph_id: "snapshot-1",
  audit_id: "audit-1",
  project_id: "project-1",
  repository_state_id: "repo-state-1",
  schema_version: "1.0",
  status: "PUBLISHED",
  summary: {},
  nodes: [
    nodeProjection("system-1", "AUTOMATED_SYSTEM", "Payments Platform"),
    nodeProjection("subsystem-1", "FUNCTIONAL_SUBSYSTEM", "Customer Payments"),
    nodeProjection("service-1", "MICROSERVICE", "Orders API"),
    nodeProjection("service-2", "MICROSERVICE", "Billing API")
  ],
  edges: [
    edgeProjection("contains-1", "system-1", "subsystem-1", "CONTAINS"),
    edgeProjection("contains-2", "subsystem-1", "service-1", "CONTAINS"),
    edgeProjection("contains-3", "subsystem-1", "service-2", "CONTAINS"),
    edgeProjection("sync-1", "service-1", "service-2", "SYNC_CALL")
  ],
  hierarchy: [
    {
      edge_id: "contains-1",
      parent_node_id: "system-1",
      child_node_id: "subsystem-1"
    },
    {
      edge_id: "contains-2",
      parent_node_id: "subsystem-1",
      child_node_id: "service-1"
    },
    {
      edge_id: "contains-3",
      parent_node_id: "subsystem-1",
      child_node_id: "service-2"
    }
  ],
  revision: null,
  layout_hints: {},
  issue_counters: { total: 0 }
};

function nodeProjection(nodeId: string, nodeType: string, name: string) {
  return {
    node_id: nodeId,
    stable_key: `stable/${nodeId}`,
    node_type: nodeType,
    name,
    origin: "INFERRED",
    validation_state: "CONFIRMED",
    confidence: 0.92
  };
}

function edgeProjection(
  edgeId: string,
  source: string,
  target: string,
  edgeType: string
) {
  return {
    edge_id: edgeId,
    source_node_id: source,
    target_node_id: target,
    edge_type: edgeType,
    origin: "INFERRED",
    validation_state: "CONFIRMED",
    confidence: 0.88,
    protocol: edgeType === "SYNC_CALL" ? "HTTP/REST" : null
  };
}

function polylineIntersectsRect(
  points: readonly { x: number; y: number }[],
  rect: { x: number; y: number; width: number; height: number }
) {
  for (let index = 1; index < points.length; index += 1) {
    if (segmentIntersectsRect(points[index - 1], points[index], rect)) {
      return true;
    }
  }

  return false;
}

function segmentIntersectsRect(
  start: { x: number; y: number },
  end: { x: number; y: number },
  rect: { x: number; y: number; width: number; height: number }
) {
  if (start.x === end.x) {
    const top = Math.min(start.y, end.y);
    const bottom = Math.max(start.y, end.y);

    return (
      start.x > rect.x &&
      start.x < rect.x + rect.width &&
      bottom > rect.y &&
      top < rect.y + rect.height
    );
  }

  if (start.y === end.y) {
    const left = Math.min(start.x, end.x);
    const right = Math.max(start.x, end.x);

    return (
      start.y > rect.y &&
      start.y < rect.y + rect.height &&
      right > rect.x &&
      left < rect.x + rect.width
    );
  }

  return true;
}

function expandRect(
  rect: { x: number; y: number; width: number; height: number },
  clearance: number
) {
  return {
    x: rect.x - clearance,
    y: rect.y - clearance,
    width: rect.width + clearance * 2,
    height: rect.height + clearance * 2
  };
}

function createBackend(overrides: Partial<ArchitectureBackend> = {}): ArchitectureBackend {
  return {
    health: vi.fn(async () => ({
      app_env: "test",
      status: "ok"
    })),

    listProjects: vi.fn(async () => []),

    createProject: vi.fn(async () => {
      throw new Error("not implemented");
    }),

    pickLocalRepositoryDirectory: vi.fn(async () => ({
      repository_path: null,
      supported: true
    })),

    listAutomatedSystems: vi.fn(async () => []),

    createAutomatedSystem: vi.fn(async () => {
      throw new Error("not implemented");
    }),

    updateAutomatedSystem: vi.fn(async () => {
      throw new Error("not implemented");
    }),

    deleteAutomatedSystem: vi.fn(async () => undefined),

    listFunctionalSubsystems: vi.fn(async () => []),

    createFunctionalSubsystem: vi.fn(async () => {
      throw new Error("not implemented");
    }),

    updateFunctionalSubsystem: vi.fn(async () => {
      throw new Error("not implemented");
    }),

    deleteFunctionalSubsystem: vi.fn(async () => undefined),

    listProjectAudits: vi.fn(async () => []),

    startAudit: vi.fn(async () => {
      throw new Error("not implemented");
    }),

    getAudit: vi.fn(async () => {
      throw new Error("not implemented");
    }),

    getAuditGraph: vi.fn(async () => graphFixture),

    getGraphNode: vi.fn(async () => ({})),

    getGraphEdge: vi.fn(async () => {
      throw new Error("not implemented");
    }),

    createGraphRevision: vi.fn(async () => {
      throw new Error("not implemented");
    }),

    createGraphOverride: vi.fn(async () => {
      throw new Error("not implemented");
    }),

    commitGraphRevision: vi.fn(async () => {
      throw new Error("not implemented");
    }),

    deleteUnsavedManualNode: vi.fn(async () => undefined),

    ...overrides
  };
}

function auditFixture(
  auditId: string,
  status: string,
  completedAt: string,
  commitSha: string
): AuditResponse {
  return {
    audit_id: auditId,
    project_id: "fp-1",
    status,
    summary: {},
    repository_state: {
      commit_sha: commitSha,
      branch: "main",
      dirty: false,
      tree_hash: `tree-${auditId}`,
      non_git: false
    },
    created_at: completedAt,
    updated_at: completedAt,
    completed_at: completedAt
  };
}
