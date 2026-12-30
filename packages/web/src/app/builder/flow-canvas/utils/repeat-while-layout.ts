import { flowStructureUtil } from '@activepieces/shared';

import { flowCanvasLayoutConsts } from './layout-consts';
import {
  ApEdgeType,
  ApNode,
  ApNodeType,
  ApRepeatWhileEdge,
  CanvasOrientation,
} from './types';

export function buildRepeatWhileEdges({
  nodes,
  orientation,
}: {
  nodes: ApNode[];
  orientation: CanvasOrientation;
}): ApRepeatWhileEdge[] {
  const steps = nodes.filter((node) => node.type === ApNodeType.STEP);
  if (
    !steps.some(
      ({ data }) => 'repeatWhile' in data.step && data.step.repeatWhile,
    )
  ) {
    return [];
  }
  const horizontal = orientation === 'horizontal';
  const { width, height } = flowCanvasLayoutConsts.STEP_NODE_SIZE[orientation];
  const size = horizontal ? height : width;
  const anchors = steps.map(({ position }) =>
    horizontal
      ? { along: position.x + width / 2, cross: position.y }
      : { along: position.y + height / 2, cross: position.x },
  );
  const byName = new Map(
    steps.map((node, index) => [
      node.id,
      { anchor: anchors[index], step: node.data.step },
    ]),
  );
  const edges: ApRepeatWhileEdge[] = [];
  for (const [index, node] of steps.entries()) {
    const source = node.data.step;
    if (!flowStructureUtil.isStepAction(source) || !source.repeatWhile) {
      continue;
    }
    const settings = source.repeatWhile;
    const target = byName.get(settings.targetStepName);
    if (!target) {
      continue;
    }
    const start = anchors[index];
    const end = target.anchor;
    const span = anchors.filter(
      ({ along }) => along >= end.along && along <= start.along,
    );
    const outside = span.every(
      ({ cross }) => cross >= start.cross && cross >= end.cross,
    );
    const compact = !outside && start.cross === end.cross;
    const direction = start.cross > end.cross ? 1 : -1;
    const offset = direction > 0 ? size : 0;
    const lane =
      direction > 0
        ? Math.max(...span.map(({ cross }) => cross)) + size + 100
        : compact
        ? start.cross - 40
        : Math.min(...span.map(({ cross }) => cross)) - 100;
    edges.push({
      id: `repeat-while:${settings.id}`,
      type: ApEdgeType.REPEAT_WHILE,
      source: source.name,
      target: target.step.name,
      selectable: false,
      data: {
        ...returnPath({ start, end, lane, offset, direction, horizontal }),
        compact,
        sourceName: source.displayName,
        targetName: target.step.displayName,
        maxIterations: settings.maxIterations,
        hasDelay: settings.delayBeforeIteration.type !== 'NONE',
      },
    });
  }
  return edges;
}

function returnPath({
  start,
  end,
  lane,
  offset,
  direction,
  horizontal,
}: {
  start: Anchor;
  end: Anchor;
  lane: number;
  offset: number;
  direction: number;
  horizontal: boolean;
}) {
  const radius = 12;
  const corner = lane - direction * radius;
  const tip = end.cross + offset + direction * 3;
  const middle = (start.along + end.along) / 2;
  function point({ cross, along }: Anchor) {
    return horizontal ? `${along} ${cross}` : `${cross} ${along}`;
  }
  return {
    path: [
      `M ${point({ cross: start.cross + offset, along: start.along })}`,
      `L ${point({ cross: corner, along: start.along })}`,
      `Q ${point({ cross: lane, along: start.along })} ${point({
        cross: lane,
        along: start.along - radius,
      })}`,
      `L ${point({ cross: lane, along: end.along + radius })}`,
      `Q ${point({ cross: lane, along: end.along })} ${point({
        cross: corner,
        along: end.along,
      })}`,
      `L ${point({ cross: tip, along: end.along })}`,
    ].join(' '),
    arrow: `M ${point({
      cross: tip + direction * 7,
      along: end.along - 5,
    })} L ${point({ cross: tip, along: end.along })} L ${point({
      cross: tip + direction * 7,
      along: end.along + 5,
    })}`,
    label: horizontal ? { x: middle, y: lane } : { x: lane, y: middle },
  };
}

type Anchor = { along: number; cross: number };
