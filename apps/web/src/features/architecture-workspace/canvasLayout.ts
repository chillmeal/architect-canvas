import { chooseConnectionPorts, type BoxRect, type PortSide } from "./connectionRouting";
import type {
  VisualEdge,
  VisualFunctionalSubsystem,
  VisualNode,
  VisualSystem
} from "./model";

export type CanvasRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type CanvasLayout = {
  width: number;
  height: number;
  system: CanvasRect;
  subsystems: Map<string, CanvasRect>;
  nodes: Map<string, CanvasRect>;
  portsByNodeId: Map<string, PortSide[]>;
};

const MAX_COLUMNS = 4;
const SERVICE_WIDTH = 184;
const SERVICE_HEIGHT = 58;
const COLUMN_GAP = 44;
const ROW_GAP = 30;
const FP_PADDING_X = 30;
const FP_HEADER_HEIGHT = 62;
const FP_BOTTOM_PADDING = 28;
const SYSTEM_PADDING_X = 32;
const SYSTEM_HEADER_HEIGHT = 94;
const SYSTEM_BOTTOM_PADDING = 32;
const SUBSYSTEM_GAP = 24;
const CANVAS_PADDING = 22;

export function buildCanvasLayout(
  system: VisualSystem | null,
  edges: VisualEdge[]
): CanvasLayout {
  if (!system) return emptyCanvasLayout();

  const subsystemDrafts = system.subsystems.map((subsystem) =>
    layoutSubsystem(subsystem, edges)
  );
  const systemWidth = Math.max(
    444,
    ...subsystemDrafts.map((draft) => draft.width + SYSTEM_PADDING_X * 2)
  );
  const subsystems = new Map<string, CanvasRect>();
  const nodes = new Map<string, CanvasRect>();
  const subsystemByNodeId = new Map<string, string>();
  let subsystemTop = SYSTEM_HEADER_HEIGHT;

  for (const draft of subsystemDrafts) {
    const subsystemRect: CanvasRect = {
      left: SYSTEM_PADDING_X,
      top: subsystemTop,
      width: draft.width,
      height: draft.height
    };
    subsystems.set(draft.subsystem.id, subsystemRect);
    for (const [nodeId, rect] of draft.nodes) {
      nodes.set(nodeId, rect);
      subsystemByNodeId.set(nodeId, draft.subsystem.id);
    }
    subsystemTop += draft.height + SUBSYSTEM_GAP;
  }

  const systemHeight = Math.max(
    232,
    subsystemTop - (subsystemDrafts.length ? SUBSYSTEM_GAP : 0) + SYSTEM_BOTTOM_PADDING
  );
  const systemRect: CanvasRect = {
    left: CANVAS_PADDING,
    top: CANVAS_PADDING,
    width: systemWidth,
    height: systemHeight
  };
  const portsByNodeId = connectionPorts(
    systemRect,
    subsystems,
    nodes,
    subsystemByNodeId,
    edges
  );

  return {
    width: systemWidth + CANVAS_PADDING * 2,
    height: systemHeight + CANVAS_PADDING * 2,
    system: systemRect,
    subsystems,
    nodes,
    portsByNodeId
  };
}

function layoutSubsystem(subsystem: VisualFunctionalSubsystem, edges: VisualEdge[]) {
  const services = subsystem.services;
  if (!services.length) {
    return {
      subsystem,
      width: 380,
      height: 116,
      nodes: new Map<string, CanvasRect>()
    };
  }

  const serviceIds = new Set(services.map((service) => service.id));
  const localEdges = edges.filter(
    (edge) => serviceIds.has(edge.sourceNodeId) && serviceIds.has(edge.targetNodeId)
  );
  const columns = relationColumns(services, localEdges);
  const columnCount = Math.max(...columns.values()) + 1;
  const rowsByColumn = new Map<number, VisualNode[]>();

  for (const service of services) {
    const column = columns.get(service.id) ?? 0;
    const rows = rowsByColumn.get(column) ?? [];
    rows.push(service);
    rowsByColumn.set(column, rows);
  }

  for (const rows of rowsByColumn.values()) {
    rows.sort((left, right) =>
      serviceOrder(left, localEdges) - serviceOrder(right, localEdges) ||
      left.name.localeCompare(right.name, "ru")
    );
  }

  const maxRows = Math.max(...[...rowsByColumn.values()].map((rows) => rows.length));
  const width =
    FP_PADDING_X * 2 +
    columnCount * SERVICE_WIDTH +
    Math.max(0, columnCount - 1) * COLUMN_GAP;
  const height =
    FP_HEADER_HEIGHT +
    maxRows * SERVICE_HEIGHT +
    Math.max(0, maxRows - 1) * ROW_GAP +
    FP_BOTTOM_PADDING;
  const nodes = new Map<string, CanvasRect>();

  for (const [column, rows] of rowsByColumn) {
    const contentHeight =
      rows.length * SERVICE_HEIGHT + Math.max(0, rows.length - 1) * ROW_GAP;
    const verticalOffset = (height - FP_HEADER_HEIGHT - FP_BOTTOM_PADDING - contentHeight) / 2;
    rows.forEach((service, row) => {
      nodes.set(service.id, {
        left: FP_PADDING_X + column * (SERVICE_WIDTH + COLUMN_GAP),
        top: FP_HEADER_HEIGHT + verticalOffset + row * (SERVICE_HEIGHT + ROW_GAP),
        width: SERVICE_WIDTH,
        height: SERVICE_HEIGHT
      });
    });
  }

  return { subsystem, width, height, nodes };
}

function relationColumns(services: VisualNode[], edges: VisualEdge[]): Map<string, number> {
  const columns = new Map<string, number>();
  if (!edges.length) {
    const columnCount = Math.min(MAX_COLUMNS, Math.max(1, Math.ceil(Math.sqrt(services.length))));
    services.forEach((service, index) => columns.set(service.id, index % columnCount));
    return columns;
  }

  const serviceIds = new Set(services.map((service) => service.id));
  const indegree = new Map(services.map((service) => [service.id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (!serviceIds.has(edge.sourceNodeId) || !serviceIds.has(edge.targetNodeId)) continue;
    indegree.set(edge.targetNodeId, (indegree.get(edge.targetNodeId) ?? 0) + 1);
    const targets = outgoing.get(edge.sourceNodeId) ?? [];
    targets.push(edge.targetNodeId);
    outgoing.set(edge.sourceNodeId, targets);
  }

  const queue = services
    .filter((service) => indegree.get(service.id) === 0)
    .sort((left, right) => left.name.localeCompare(right.name, "ru"))
    .map((service) => service.id);
  while (queue.length) {
    const nodeId = queue.shift()!;
    const nodeColumn = columns.get(nodeId) ?? 0;
    columns.set(nodeId, Math.min(MAX_COLUMNS - 1, nodeColumn));
    for (const targetId of outgoing.get(nodeId) ?? []) {
      columns.set(
        targetId,
        Math.min(MAX_COLUMNS - 1, Math.max(columns.get(targetId) ?? 0, nodeColumn + 1))
      );
      const nextIndegree = (indegree.get(targetId) ?? 1) - 1;
      indegree.set(targetId, nextIndegree);
      if (nextIndegree === 0) queue.push(targetId);
    }
  }

  const unresolved = services.filter((service) => !columns.has(service.id));
  const cycleColumnCount = Math.min(MAX_COLUMNS, Math.max(2, Math.ceil(Math.sqrt(unresolved.length))));
  unresolved
    .sort((left, right) => left.name.localeCompare(right.name, "ru"))
    .forEach((service, index) => columns.set(service.id, index % cycleColumnCount));
  return columns;
}

function serviceOrder(service: VisualNode, edges: VisualEdge[]): number {
  let score = 0;
  for (const edge of edges) {
    if (edge.sourceNodeId === service.id) score -= 1;
    if (edge.targetNodeId === service.id) score += 1;
  }
  return score;
}

function connectionPorts(
  systemRect: CanvasRect,
  subsystems: Map<string, CanvasRect>,
  nodes: Map<string, CanvasRect>,
  subsystemByNodeId: Map<string, string>,
  edges: VisualEdge[]
): Map<string, PortSide[]> {
  const nodeBoxes = new Map<string, BoxRect>();
  for (const [nodeId, nodeRect] of nodes) {
    const subsystemId = subsystemByNodeId.get(nodeId);
    const subsystem = subsystemId ? subsystems.get(subsystemId) : undefined;
    if (!subsystem) continue;
    nodeBoxes.set(nodeId, {
      x: systemRect.left + subsystem.left + nodeRect.left,
      y: systemRect.top + subsystem.top + nodeRect.top,
      width: nodeRect.width,
      height: nodeRect.height
    });
  }

  const ports = new Map<string, Set<PortSide>>();
  for (const edge of edges) {
    const source = nodeBoxes.get(edge.sourceNodeId);
    const target = nodeBoxes.get(edge.targetNodeId);
    if (!source || !target) continue;
    const selected = chooseConnectionPorts(source, target);
    addPort(ports, edge.sourceNodeId, selected.sourcePort);
    addPort(ports, edge.targetNodeId, selected.targetPort);
  }

  const order: readonly PortSide[] = ["left", "right", "top", "bottom"];
  return new Map(
    [...ports].map(([nodeId, sides]) => [
      nodeId,
      order.filter((side) => sides.has(side))
    ])
  );
}

function addPort(
  ports: Map<string, Set<PortSide>>,
  nodeId: string,
  side: PortSide
): void {
  const sides = ports.get(nodeId) ?? new Set<PortSide>();
  sides.add(side);
  ports.set(nodeId, sides);
}

function emptyCanvasLayout(): CanvasLayout {
  return {
    width: 488,
    height: 276,
    system: { left: CANVAS_PADDING, top: CANVAS_PADDING, width: 444, height: 232 },
    subsystems: new Map(),
    nodes: new Map(),
    portsByNodeId: new Map()
  };
}
