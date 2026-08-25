import type {
  GraphEdgeProjectionResponse,
  GraphHierarchyEdgeResponse,
  GraphNodeProjectionResponse,
  GraphProjectionResponse,
  ProjectResponse
} from "../../api/client";
import type { AutomatedSystemResponse, FunctionalSubsystemResponse } from "../../api/architectureClient";
import type { ArchitectureScope } from "./model";

export type GraphEdgeSource = {
  graphId: string;
  edgeId: string;
};

export type WorkspaceProjection = {
  projection: GraphProjectionResponse;
  edgeSources: Map<string, GraphEdgeSource>;
};

const GROUP_NODE_TYPES = new Set([
  "AUTOMATED_SYSTEM",
  "FUNCTIONAL_SUBSYSTEM",
  "MODULE",
  "SUBMODULE"
]);

export function buildDomainScopeProjection(
  systems: AutomatedSystemResponse[],
  functionalSubsystems: FunctionalSubsystemResponse[]
): GraphProjectionResponse {
  const nodes: GraphNodeProjectionResponse[] = [
    ...systems.map((system) => scopeNode(system.automated_system_id, "AUTOMATED_SYSTEM", system.name)),
    ...functionalSubsystems.map((fp) =>
      scopeNode(fp.functional_subsystem_id, "FUNCTIONAL_SUBSYSTEM", fp.name)
    )
  ];
  const edges: GraphEdgeProjectionResponse[] = functionalSubsystems.map((fp) => ({
    edge_id: `contains:${fp.automated_system_id}:${fp.functional_subsystem_id}`,
    source_node_id: fp.automated_system_id,
    target_node_id: fp.functional_subsystem_id,
    edge_type: "CONTAINS",
    origin: "MANUAL",
    validation_state: "CONFIRMED",
    confidence: 1,
    protocol: null
  }));
  const hierarchy: GraphHierarchyEdgeResponse[] = functionalSubsystems.map((fp) => ({
    edge_id: `contains:${fp.automated_system_id}:${fp.functional_subsystem_id}`,
    parent_node_id: fp.automated_system_id,
    child_node_id: fp.functional_subsystem_id
  }));
  return {
    graph_id: "domain-scopes",
    audit_id: "domain-scopes",
    project_id: "domain-scopes",
    repository_state_id: "domain-scopes",
    schema_version: "0.1.0",
    status: "PUBLISHED",
    summary: { source: "rest-domain" },
    nodes,
    edges,
    hierarchy,
    revision: null,
    layout_hints: {},
    issue_counters: { total: 0 }
  };
}

export function functionalSubsystemToProject(fp: FunctionalSubsystemResponse): ProjectResponse {
  return {
    project_id: fp.functional_subsystem_id,
    name: fp.name,
    repository_name: fp.repository_name ?? "Репозиторий не выбран",
    is_archived: false,
    settings: fp.settings,
    created_at: fp.created_at,
    updated_at: fp.updated_at,
    repository_state: null
  };
}

export function buildCanvasProjection(
  scopeProjection: GraphProjectionResponse,
  auditProjection: GraphProjectionResponse,
  activeScope: ArchitectureScope | null
): GraphProjectionResponse {
  if (!activeScope) return emptyLike(auditProjection);

  const domainNodes = new Map(
    scopeProjection.nodes.map((node) => [node.node_id, node])
  );
  const systemNode = domainNodes.get(activeScope.systemId);
  if (!systemNode) return emptyLike(auditProjection);

  const domainHierarchy = scopeProjection.hierarchy.filter(
    (edge) => edge.parent_node_id === activeScope.systemId
  );

  if (activeScope.kind === "system") {
    const fpIds = new Set(domainHierarchy.map((edge) => edge.child_node_id));
    return {
      ...auditProjection,
      nodes: [
        systemNode,
        ...scopeProjection.nodes.filter((node) => fpIds.has(node.node_id))
      ],
      edges: scopeProjection.edges.filter((edge) =>
        domainHierarchy.some((hierarchyEdge) => hierarchyEdge.edge_id === edge.edge_id)
      ),
      hierarchy: domainHierarchy
    };
  }

  const fpNode = domainNodes.get(activeScope.nodeId);
  if (!fpNode) return emptyLike(auditProjection);

  const serviceNodes = auditProjection.nodes.filter(
    (node) => !GROUP_NODE_TYPES.has(node.node_type)
  );
  const serviceIds = new Set(serviceNodes.map((node) => node.node_id));
  const relationEdges = auditProjection.edges.filter(
    (edge) =>
      edge.edge_type !== "CONTAINS" &&
      serviceIds.has(edge.source_node_id) &&
      serviceIds.has(edge.target_node_id)
  );
  const systemContainsFp = scopeProjection.edges.find(
    (edge) =>
      edge.source_node_id === activeScope.systemId &&
      edge.target_node_id === activeScope.nodeId
  ) ?? containsEdge(activeScope.systemId, activeScope.nodeId);
  const fpContainsServices = serviceNodes.map((node) =>
    containsEdge(activeScope.nodeId, node.node_id)
  );

  return {
    ...auditProjection,
    nodes: [systemNode, fpNode, ...serviceNodes],
    edges: [systemContainsFp, ...fpContainsServices, ...relationEdges],
    hierarchy: [
      hierarchyEdge(systemContainsFp),
      ...fpContainsServices.map(hierarchyEdge)
    ]
  };
}

/**
 * Combines the persisted AS/FP hierarchy with one immutable graph version per
 * FP. Audit node and edge identifiers are local to a graph, so they are
 * namespaced before the graphs share one canvas.
 */
export function buildWorkspaceProjection(
  scopeProjection: GraphProjectionResponse,
  graphsByFunctionalSubsystemId: Readonly<Record<string, GraphProjectionResponse | undefined>>
): WorkspaceProjection {
  const nodes = [...scopeProjection.nodes];
  const edges = [...scopeProjection.edges];
  const hierarchy = [...scopeProjection.hierarchy];
  const edgeSources = new Map<string, GraphEdgeSource>();
  const functionalSubsystemIds = new Set(
    scopeProjection.nodes
      .filter((node) => node.node_type === "FUNCTIONAL_SUBSYSTEM")
      .map((node) => node.node_id)
  );

  for (const functionalSubsystemId of functionalSubsystemIds) {
    const graph = graphsByFunctionalSubsystemId[functionalSubsystemId];
    if (!graph) continue;

    const serviceNodes = graph.nodes.filter((node) => !GROUP_NODE_TYPES.has(node.node_type));
    const serviceIds = new Set(serviceNodes.map((node) => node.node_id));

    for (const node of serviceNodes) {
      const nodeId = workspaceNodeId(functionalSubsystemId, node.node_id);
      nodes.push({
        ...node,
        node_id: nodeId,
        stable_key: `workspace/${functionalSubsystemId}/${node.stable_key}`
      });

      const contains = containsEdge(functionalSubsystemId, nodeId);
      edges.push(contains);
      hierarchy.push(hierarchyEdge(contains));
    }

    for (const edge of graph.edges) {
      if (
        edge.edge_type === "CONTAINS" ||
        !serviceIds.has(edge.source_node_id) ||
        !serviceIds.has(edge.target_node_id)
      ) {
        continue;
      }

      const edgeId = workspaceEdgeId(functionalSubsystemId, edge.edge_id);
      edges.push({
        ...edge,
        edge_id: edgeId,
        source_node_id: workspaceNodeId(functionalSubsystemId, edge.source_node_id),
        target_node_id: workspaceNodeId(functionalSubsystemId, edge.target_node_id)
      });
      edgeSources.set(edgeId, { graphId: graph.graph_id, edgeId: edge.edge_id });
    }
  }

  return {
    projection: {
      ...scopeProjection,
      graph_id: "workspace",
      audit_id: "workspace",
      project_id: "workspace",
      repository_state_id: "workspace",
      nodes,
      edges,
      hierarchy
    },
    edgeSources
  };
}

function workspaceNodeId(functionalSubsystemId: string, nodeId: string): string {
  return `workspace-node:${encodeURIComponent(functionalSubsystemId)}:${encodeURIComponent(nodeId)}`;
}

function workspaceEdgeId(functionalSubsystemId: string, edgeId: string): string {
  return `workspace-edge:${encodeURIComponent(functionalSubsystemId)}:${encodeURIComponent(edgeId)}`;
}

function scopeNode(nodeId: string, nodeType: string, name: string): GraphNodeProjectionResponse {
  return {
    node_id: nodeId,
    stable_key: `domain/${nodeType}/${nodeId}`,
    node_type: nodeType,
    name,
    origin: "MANUAL",
    validation_state: "CONFIRMED",
    confidence: 1
  };
}

function containsEdge(parentNodeId: string, childNodeId: string): GraphEdgeProjectionResponse {
  return {
    edge_id: `canvas-contains:${parentNodeId}:${childNodeId}`,
    source_node_id: parentNodeId,
    target_node_id: childNodeId,
    edge_type: "CONTAINS",
    origin: "MANUAL",
    validation_state: "CONFIRMED",
    confidence: 1,
    protocol: null
  };
}

function hierarchyEdge(edge: GraphEdgeProjectionResponse): GraphHierarchyEdgeResponse {
  return {
    edge_id: edge.edge_id,
    parent_node_id: edge.source_node_id,
    child_node_id: edge.target_node_id
  };
}

function emptyLike(projection: GraphProjectionResponse): GraphProjectionResponse {
  return {
    ...projection,
    nodes: [],
    edges: [],
    hierarchy: []
  };
}
