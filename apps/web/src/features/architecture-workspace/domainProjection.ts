import type {
  GraphEdgeProjectionResponse,
  GraphHierarchyEdgeResponse,
  GraphNodeProjectionResponse,
  GraphProjectionResponse,
  ProjectResponse
} from "../../api/client";
import type { AutomatedSystemResponse, FunctionalSubsystemResponse } from "../../api/architectureClient";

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
