import type { GraphProjectionResponse } from "../../api/client";

export const emptyGraphProjection: GraphProjectionResponse = {
  graph_id: "empty",
  audit_id: "empty",
  project_id: "empty",
  repository_state_id: "empty",
  schema_version: "0.1.0",
  status: "PUBLISHED",
  summary: { source: "empty-state" },
  nodes: [],
  edges: [],
  hierarchy: [],
  revision: null,
  layout_hints: {},
  issue_counters: { total: 0 }
};
