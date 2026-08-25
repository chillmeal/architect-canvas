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

export type SystemCanvasLayout = {
  system: CanvasRect;
  subsystems: Map<string, CanvasRect>;
  nodes: Map<string, CanvasRect>;
  subsystemByNodeId: Map<string, string>;
};

export type CanvasLayout = {
  width: number;
  height: number;
  /** Kept for focused single-system callers and existing layout consumers. */
  system: CanvasRect;
  subsystems: Map<string, CanvasRect>;
  nodes: Map<string, CanvasRect>;
  systems: Map<string, SystemCanvasLayout>;
  portsByNodeId: Map<string, PortSide[]>;
};

const MAX_FALLBACK_COLUMNS = 4;
const SERVICE_WIDTH = 184;
const SERVICE_HEIGHT = 62;
const COLUMN_GAP = 48;
const ROW_GAP = 32;
const FP_PADDING_X = 30;
const FP_HEADER_HEIGHT = 62;
const FP_BOTTOM_PADDING = 30;
const SYSTEM_PADDING_X = 32;
const SYSTEM_HEADER_HEIGHT = 74;
const SYSTEM_BOTTOM_PADDING = 32;
const SUBSYSTEM_GAP = 26;
const SYSTEM_GAP = 44;
const CANVAS_PADDING = 28;

export function buildCanvasLayout(
  system: VisualSystem | null,
  edges: VisualEdge[]
): CanvasLayout {
  return buildWorkspaceCanvasLayout(system ? [system] : [], edges);
}

export function buildWorkspaceCanvasLayout(
  systems: readonly VisualSystem[],
  edges: VisualEdge[]
): CanvasLayout {
  if (!systems.length) return emptyCanvasLayout();

  const layouts = new Map<string, SystemCanvasLayout>();
  let top = CANVAS_PADDING;
  let widestSystem = 0;

  for (const visualSystem of systems) {
    const draft = layoutSystem(visualSystem, edges);
    const system: CanvasRect = {
      left: CANVAS_PADDING,
      top,
      width: draft.width,
      height: draft.height
    };
    layouts.set(visualSystem.id, {
      system,
      subsystems: draft.subsystems,
      nodes: draft.nodes,
      subsystemByNodeId: draft.subsystemByNodeId
    });
    widestSystem = Math.max(widestSystem, draft.width);
    top += draft.height + SYSTEM_GAP;
  }

  const firstLayout = layouts.get(systems[0].id)!;
  return {
    width: widestSystem + CANVAS_PADDING * 2,
    height: top - SYSTEM_GAP + CANVAS_PADDING,
    system: firstLayout.system,
    subsystems: firstLayout.subsystems,
    nodes: firstLayout.nodes,
    systems: layouts,
    portsByNodeId: connectionPorts(layouts, edges)
  };
}

function layoutSystem(system: VisualSystem, edges: VisualEdge[]) {
  const subsystemDrafts = system.subsystems.map((subsystem) => layoutSubsystem(subsystem, edges));
  const width = Math.max(
    444,
    ...subsystemDrafts.map((draft) => draft.width + SYSTEM_PADDING_X * 2)
  );
  const subsystems = new Map<string, CanvasRect>();
  const nodes = new Map<string, CanvasRect>();
  const subsystemByNodeId = new Map<string, string>();
  let subsystemTop = SYSTEM_HEADER_HEIGHT;

  for (const draft of subsystemDrafts) {
    subsystems.set(draft.subsystem.id, {
      left: SYSTEM_PADDING_X,
      top: subsystemTop,
      width: draft.width,
      height: draft.height
    });
    for (const [nodeId, rect] of draft.nodes) {
      nodes.set(nodeId, rect);
      subsystemByNodeId.set(nodeId, draft.subsystem.id);
    }
    subsystemTop += draft.height + SUBSYSTEM_GAP;
  }

  return {
    width,
    height: Math.max(
      178,
      subsystemTop - (subsystemDrafts.length ? SUBSYSTEM_GAP : 0) + SYSTEM_BOTTOM_PADDING
    ),
    subsystems,
    nodes,
    subsystemByNodeId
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
  const layers = relationLayers(services, localEdges);
  const columnCount = Math.max(...layers.keys()) + 1;
  const maxRows = Math.max(...[...layers.values()].map((layer) => layer.length));
  const width =
    FP_PADDING_X * 2 + columnCount * SERVICE_WIDTH + Math.max(0, columnCount - 1) * COLUMN_GAP;
  const height =
    FP_HEADER_HEIGHT +
    maxRows * SERVICE_HEIGHT +
    Math.max(0, maxRows - 1) * ROW_GAP +
    FP_BOTTOM_PADDING;
  const nodes = new Map<string, CanvasRect>();

  for (const [column, layer] of layers) {
    const contentHeight =
      layer.length * SERVICE_HEIGHT + Math.max(0, layer.length - 1) * ROW_GAP;
    const verticalOffset = (height - FP_HEADER_HEIGHT - FP_BOTTOM_PADDING - contentHeight) / 2;
    layer.forEach((service, row) => {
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

function relationLayers(services: VisualNode[], edges: VisualEdge[]): Map<number, VisualNode[]> {
  if (!edges.length) return fallbackLayers(services);

  const byId = new Map(services.map((service) => [service.id, service]));
  const indegree = new Map(services.map((service) => [service.id, 0]));
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const edge of edges) {
    if (!byId.has(edge.sourceNodeId) || !byId.has(edge.targetNodeId)) continue;
    outgoing.set(edge.sourceNodeId, [...(outgoing.get(edge.sourceNodeId) ?? []), edge.targetNodeId]);
    incoming.set(edge.targetNodeId, [...(incoming.get(edge.targetNodeId) ?? []), edge.sourceNodeId]);
    indegree.set(edge.targetNodeId, (indegree.get(edge.targetNodeId) ?? 0) + 1);
  }

  const levelById = new Map<string, number>();
  const queue = services
    .filter((service) => indegree.get(service.id) === 0)
    .sort(compareServices)
    .map((service) => service.id);
  while (queue.length) {
    const currentId = queue.shift()!;
    const level = levelById.get(currentId) ?? 0;
    levelById.set(currentId, level);
    for (const targetId of outgoing.get(currentId) ?? []) {
      levelById.set(targetId, Math.max(levelById.get(targetId) ?? 0, level + 1));
      const nextIndegree = (indegree.get(targetId) ?? 1) - 1;
      indegree.set(targetId, nextIndegree);
      if (nextIndegree === 0) queue.push(targetId);
    }
    queue.sort((left, right) => compareServices(byId.get(left)!, byId.get(right)!));
  }

  const unresolved = services.filter((service) => !levelById.has(service.id)).sort(compareServices);
  if (unresolved.length) {
    const cycleStart = Math.max(0, ...levelById.values()) + (levelById.size ? 1 : 0);
    unresolved.forEach((service, index) => levelById.set(service.id, cycleStart + (index % 2)));
  }

  const layers = new Map<number, VisualNode[]>();
  for (const service of services) {
    const level = levelById.get(service.id) ?? 0;
    layers.set(level, [...(layers.get(level) ?? []), service]);
  }
  for (const layer of layers.values()) layer.sort(compareServices);

  // Deterministic barycentric passes reduce crossings without a force simulation.
  for (let pass = 0; pass < 3; pass += 1) {
    orderLayers(layers, incoming, false);
    orderLayers(layers, outgoing, true);
  }
  return new Map([...layers.entries()].sort(([left], [right]) => left - right));
}

function orderLayers(
  layers: Map<number, VisualNode[]>,
  neighbours: Map<string, string[]>,
  reverse: boolean
): void {
  const entries = [...layers.entries()].sort(([left], [right]) => (reverse ? right - left : left - right));
  const positions = new Map<string, number>();
  for (const [, layer] of entries) layer.forEach((service, index) => positions.set(service.id, index));

  for (const [, layer] of entries) {
    layer.sort((left, right) => {
      const leftScore = barycenter(neighbours.get(left.id), positions);
      const rightScore = barycenter(neighbours.get(right.id), positions);
      return leftScore - rightScore || compareServices(left, right);
    });
    layer.forEach((service, index) => positions.set(service.id, index));
  }
}

function barycenter(nodeIds: string[] | undefined, positions: Map<string, number>): number {
  if (!nodeIds?.length) return Number.POSITIVE_INFINITY;
  const known = nodeIds
    .map((nodeId) => positions.get(nodeId))
    .filter((value): value is number => value !== undefined);
  if (!known.length) return Number.POSITIVE_INFINITY;
  return known.reduce((sum, value) => sum + value, 0) / known.length;
}

function fallbackLayers(services: VisualNode[]): Map<number, VisualNode[]> {
  const columnCount = Math.min(
    MAX_FALLBACK_COLUMNS,
    Math.max(1, Math.ceil(Math.sqrt(services.length)))
  );
  const layers = new Map<number, VisualNode[]>();
  [...services].sort(compareServices).forEach((service, index) => {
    const column = index % columnCount;
    layers.set(column, [...(layers.get(column) ?? []), service]);
  });
  return layers;
}

function compareServices(left: VisualNode, right: VisualNode): number {
  return left.name.localeCompare(right.name, "ru") || left.id.localeCompare(right.id);
}

function connectionPorts(
  systems: Map<string, SystemCanvasLayout>,
  edges: VisualEdge[]
): Map<string, PortSide[]> {
  const nodeBoxes = new Map<string, BoxRect>();
  for (const systemLayout of systems.values()) {
    for (const [nodeId, node] of systemLayout.nodes) {
      const subsystemId = systemLayout.subsystemByNodeId.get(nodeId);
      const subsystem = subsystemId ? systemLayout.subsystems.get(subsystemId) : undefined;
      if (!subsystem) continue;
      nodeBoxes.set(nodeId, {
        x: systemLayout.system.left + subsystem.left + node.left,
        y: systemLayout.system.top + subsystem.top + node.top,
        width: node.width,
        height: node.height
      });
    }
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
    [...ports].map(([nodeId, sides]) => [nodeId, order.filter((side) => sides.has(side))])
  );
}

function addPort(ports: Map<string, Set<PortSide>>, nodeId: string, side: PortSide): void {
  const sides = ports.get(nodeId) ?? new Set<PortSide>();
  sides.add(side);
  ports.set(nodeId, sides);
}

function emptyCanvasLayout(): CanvasLayout {
  const system = { left: CANVAS_PADDING, top: CANVAS_PADDING, width: 444, height: 178 };
  return {
    width: 500,
    height: 234,
    system,
    subsystems: new Map(),
    nodes: new Map(),
    systems: new Map(),
    portsByNodeId: new Map()
  };
}
