// @vitest-environment jsdom
import {
  AiRouterAction,
  AiRouterMatchMode,
  BranchExecutionType,
  BranchOperator,
  CodeAction,
  EmptyTrigger,
  FlowAction,
  FlowActionType,
  flowOperations,
  flowStructureUtil,
  FlowTriggerType,
  FlowVersion,
  FlowVersionState,
  LoopOnItemsAction,
  ProcessInBatchesAction,
  StepLocationRelativeToParent,
} from '@activepieces/shared';
import { describe, expect, it, vi } from 'vitest';

import { getAvailableSteps } from '@/app/builder/data-selector/available-steps';
import { flowCanvasUtils } from '@/app/builder/flow-canvas/utils/flow-canvas-utils';
import {
  ApEdgeType,
  ApNodeType,
  CanvasOrientation,
} from '@/app/builder/flow-canvas/utils/types';
import { repeatWhile } from '@/app/builder/repeat-while';

vi.mock('@/features/flow-runs', () => ({
  flowRunUtils: {
    extractStepOutput: () => undefined,
    findLastStepWithStatus: () => null,
  },
}));

const createCodeAction = (
  name: string,
  nextAction?: CodeAction,
): CodeAction => ({
  name,
  valid: true,
  displayName: name,
  lastUpdatedDate: '2026-01-01T00:00:00.000Z',
  type: FlowActionType.CODE,
  settings: {
    sourceCode: {
      code: 'export const code = async () => true;',
      packageJson: '{}',
    },
    input: {},
    errorHandlingOptions: {},
  },
  nextAction,
});

const createAiRouter = (): AiRouterAction => ({
  name: 'step_1',
  valid: true,
  displayName: 'AI Router',
  lastUpdatedDate: '2026-01-01T00:00:00.000Z',
  type: FlowActionType.AI_ROUTER,
  settings: {
    text: '{{trigger.body.message}}',
    question: 'Which team?',
    matchMode: AiRouterMatchMode.BEST_MATCH,
    branches: [
      {
        branchType: BranchExecutionType.CONDITION,
        branchName: 'Billing',
        description: 'payments',
      },
      {
        branchType: BranchExecutionType.CONDITION,
        branchName: 'Technical',
        description: 'bugs',
      },
      {
        branchType: BranchExecutionType.FALLBACK,
        branchName: 'Otherwise',
        description: 'else',
      },
    ],
  },
  children: [null, null, null],
});

const createBatchAction = ({
  name,
  firstLoopAction,
  nextAction,
}: {
  name: string;
  firstLoopAction?: FlowAction;
  nextAction?: FlowAction;
}): ProcessInBatchesAction => ({
  name,
  valid: true,
  displayName: name,
  lastUpdatedDate: '2026-01-01T00:00:00.000Z',
  type: FlowActionType.PROCESS_IN_BATCHES,
  settings: {
    items: '{{ trigger.rows }}',
    batchSize: 10,
    errorHandlingOptions: {},
  },
  firstLoopAction,
  nextAction,
});

const createFlowVersion = (firstAction?: FlowAction): FlowVersion => {
  const trigger: EmptyTrigger = {
    name: 'trigger',
    valid: false,
    displayName: 'Select Trigger',
    type: FlowTriggerType.EMPTY,
    settings: {},
    lastUpdatedDate: '2026-01-01T00:00:00.000Z',
    nextAction: firstAction,
  };
  return {
    id: 'version-id',
    created: '2026-01-01T00:00:00.000Z',
    updated: '2026-01-01T00:00:00.000Z',
    flowId: 'flow-id',
    displayName: 'Test flow',
    trigger,
    updatedBy: null,
    valid: false,
    schemaVersion: null,
    agentIds: [],
    state: FlowVersionState.DRAFT,
    connectionIds: [],
    backupFiles: null,
    notes: [],
  };
};

const getStepNode = (
  graph: ReturnType<typeof flowCanvasUtils.createFlowGraph>,
  name: string,
) => {
  const node = graph.nodes.find(
    (n) => n.id === name && n.type === ApNodeType.STEP,
  );
  expect(node).toBeDefined();
  return node!;
};

describe('Repeat While authoring', () => {
  function callFlow() {
    const source = createCodeAction('D', createCodeAction('E'));
    const version = createFlowVersion(
      createCodeAction(
        'A',
        createCodeAction('B', createCodeAction('C', source)),
      ),
    );
    const defaults = repeatWhile.defaultSettings({
      source,
      trigger: version.trigger,
      targetStepName: 'B',
    });
    const settings = {
      ...defaults,
      conditions: [
        [
          {
            firstValue: "{{C['output']['retry']}}",
            operator: BranchOperator.BOOLEAN_IS_TRUE,
          },
          {
            firstValue: "{{D['output']['approved']}}",
            operator: BranchOperator.BOOLEAN_IS_TRUE,
          },
        ],
      ],
      delayBeforeIteration: {
        type: 'DURATION',
        unit: 'minutes',
        value: "{{D['output']['waitMinutes']}}",
      },
    } satisfies typeof defaults;
    const edge = { sourceStepName: 'D', edgeId: settings.id };
    const saved = flowOperations.apply(
      version,
      repeatWhile.operation({ ...edge, settings }),
    );
    return { version, source, edge, settings, saved };
  }

  it('includes the source in the edge picker only, with the original step numbers', () => {
    const { version } = callFlow();
    const picker = { trigger: version.trigger, selectedStep: 'D' };
    const before = getAvailableSteps({ ...picker, includeSource: false });
    expect(before.map((step) => step.name)).toEqual(['trigger', 'A', 'B', 'C']);
    const after = getAvailableSteps({ ...picker, includeSource: true });
    expect(after).toEqual([
      ...before,
      expect.objectContaining({ name: 'D', dfsIndex: 4 }),
    ]);
  });

  it('skips disabled outputs in the edge picker and preserves the ordinary step picker', () => {
    const { version } = callFlow();
    const { trigger } = flowStructureUtil.transferFlow(version, (step) =>
      step.name === 'C' ? { ...step, skip: true } : step,
    );
    const picker = { trigger, selectedStep: 'D' };
    expect(
      getAvailableSteps({ ...picker, includeSource: true }).map(
        (step) => step.name,
      ),
    ).toEqual(['trigger', 'A', 'B', 'D']);
    expect(
      getAvailableSteps({ ...picker, includeSource: false }).map(
        (step) => step.name,
      ),
    ).toEqual(['trigger', 'A', 'B', 'C']);
  });

  it('starts and reopens an unconditional return without a blank condition', () => {
    const { source, version, edge } = callFlow();
    const settings = repeatWhile.defaultSettings({
      source,
      trigger: version.trigger,
      targetStepName: 'B',
    });
    expect(settings.conditions).toEqual([]);
    const saved = flowOperations.apply(
      version,
      repeatWhile.operation({ ...edge, settings }),
    );
    const reopened = repeatWhile.defaultSettings({
      source: flowStructureUtil.getActionOrThrow('D', saved.trigger),
      trigger: saved.trigger,
    });
    expect(reopened).toEqual(settings);
    expect(
      repeatWhile.validateSettings({
        version: saved,
        sourceStepName: 'D',
        settings: reopened,
        mode: 'publish',
      }),
    ).toBeUndefined();
  });

  it('reserves existing edge IDs even when editing an independent return', () => {
    const { saved } = callFlow();
    const source = flowStructureUtil.getActionOrThrow('E', saved.trigger);
    const defaults = repeatWhile.defaultSettings({
      source,
      trigger: saved.trigger,
    });
    expect(defaults.id).toBe('repeat-while-2');
    expect(defaults.delayBeforeIteration).toEqual({ type: 'NONE' });
  });

  it.each<CanvasOrientation>(['vertical', 'horizontal'])(
    'adds a return after %s layout and leaves forward positions untouched',
    (orientation) => {
      const { version, saved } = callFlow();
      const before = flowCanvasUtils.createFlowGraph({
        version,
        orientation,
        notes: [],
      });
      const after = flowCanvasUtils.createFlowGraph({
        version: saved,
        orientation,
        notes: [],
      });
      expect(after.nodes.map((node) => node.position)).toEqual(
        before.nodes.map((node) => node.position),
      );
      expect(after.edges.slice(0, -1)).toEqual(before.edges);
      const edge = after.edges.at(-1);
      expect(edge).toMatchObject({
        type: ApEdgeType.REPEAT_WHILE,
        source: 'D',
        target: 'B',
        data: { maxIterations: 3, hasDelay: true },
      });
      if (edge?.type !== ApEdgeType.REPEAT_WHILE) {
        throw new Error('Missing return edge');
      }
      const target = getStepNode(after, 'B');
      const axis = orientation === 'vertical' ? 'x' : 'y';
      expect(edge.data.label[axis]).toBeLessThan(target.position[axis]);
      expect(edge.data.path).not.toContain('NaN');
    },
  );

  it('restores the exact source settings, reconnects, and removes only the edge', () => {
    const { version, edge, settings, saved } = callFlow();
    expect(
      repeatWhile.validateSettings({
        version,
        sourceStepName: 'D',
        settings,
        mode: 'publish',
      }),
    ).toBeUndefined();
    const source = flowStructureUtil.getActionOrThrow('D', saved.trigger);
    const reopened = repeatWhile.defaultSettings({
      source,
      trigger: saved.trigger,
    });
    expect(reopened).toEqual(settings);
    const reconnected = repeatWhile.defaultSettings({
      source,
      trigger: saved.trigger,
      targetStepName: 'A',
    });
    expect(reconnected).toEqual({ ...settings, targetStepName: 'A' });
    const moved = flowOperations.apply(
      saved,
      repeatWhile.operation({ ...edge, settings: reconnected }),
    );
    const removed = flowOperations.apply(moved, repeatWhile.operation(edge));
    expect(
      flowStructureUtil.getAllSteps(removed.trigger).map((step) => step.name),
    ).toEqual(['trigger', 'A', 'B', 'C', 'D', 'E']);
    expect(flowStructureUtil.getStep('D', removed.trigger)).not.toHaveProperty(
      'repeatWhile',
    );
    const restored = flowOperations.apply(
      removed,
      repeatWhile.operation({ ...edge, settings }),
    );
    expect(flowStructureUtil.getStep('D', restored.trigger)).toMatchObject({
      repeatWhile: settings,
    });
  });
});

describe('flowCanvasUtils.createFlowGraph', () => {
  it('keeps the existing vertical layout untouched', () => {
    const graph = flowCanvasUtils.createFlowGraph({
      version: createFlowVersion(createCodeAction('step_1')),
      notes: [],
      orientation: 'vertical',
    });
    expect(getStepNode(graph, 'trigger').position).toEqual({ x: 0, y: 0 });
    expect(getStepNode(graph, 'step_1').position).toEqual({ x: 0, y: 120 });
  });

  it('lays steps out left to right in horizontal orientation', () => {
    const graph = flowCanvasUtils.createFlowGraph({
      version: createFlowVersion(
        createCodeAction('step_1', createCodeAction('step_2')),
      ),
      notes: [],
      orientation: 'horizontal',
    });
    expect(getStepNode(graph, 'trigger').position).toEqual({ x: 0, y: 0 });
    expect(getStepNode(graph, 'step_1').position).toEqual({ x: 160, y: 0 });
    expect(getStepNode(graph, 'step_2').position).toEqual({ x: 320, y: 0 });
  });

  it('connects each step edge to its subgraph end node', () => {
    const graph = flowCanvasUtils.createFlowGraph({
      version: createFlowVersion(createCodeAction('step_1')),
      notes: [],
      orientation: 'vertical',
    });
    const triggerEdge = graph.edges.find((edge) => edge.source === 'trigger');
    expect(triggerEdge?.type).toEqual(ApEdgeType.STRAIGHT_LINE);
    expect(triggerEdge?.target).toEqual('trigger-subgraph-end');
    const lastEdge = graph.edges.find((edge) => edge.source === 'step_1');
    expect(lastEdge?.target).toEqual('step_1-subgraph-end');
  });
});

describe('flowCanvasUtils.createFlowGraph with an AI router', () => {
  it('draws one labelled branch per route', () => {
    const graph = flowCanvasUtils.createFlowGraph({
      version: createFlowVersion(createAiRouter()),
      notes: [],
      orientation: 'vertical',
    });

    const branchLabels = graph.edges
      .filter((edge) => edge.type === ApEdgeType.ROUTER_START_EDGE)
      .map((edge) => edge.data?.label);

    expect(branchLabels).toEqual(['Billing', 'Technical', 'Otherwise']);
  });

  it('gives every empty route its own add button', () => {
    const graph = flowCanvasUtils.createFlowGraph({
      version: createFlowVersion(createAiRouter()),
      notes: [],
      orientation: 'vertical',
    });

    const addButtons = graph.nodes.filter(
      (node) => node.type === ApNodeType.BIG_ADD_BUTTON,
    );

    expect(addButtons).toHaveLength(3);
  });
});

describe('flowCanvasUtils.createFlowGraph — process in batches', () => {
  const buildBatchGraph = (batch: ProcessInBatchesAction) =>
    flowCanvasUtils.createFlowGraph({
      version: createFlowVersion(batch),
      notes: [],
      orientation: 'vertical',
    });

  it('lays batched steps inline in the main column, with no lane and no return node', () => {
    const graph = buildBatchGraph(
      createBatchAction({
        name: 'batch_1',
        firstLoopAction: createCodeAction('child_1'),
        nextAction: createCodeAction('after_1'),
      }),
    );
    expect(getStepNode(graph, 'batch_1').position).toEqual({ x: 0, y: 120 });
    expect(getStepNode(graph, 'child_1').position).toEqual({ x: 0, y: 240 });
    expect(getStepNode(graph, 'after_1').position).toEqual({ x: 0, y: 420 });
    expect(
      graph.nodes.some((node) => node.type === ApNodeType.LOOP_RETURN_NODE),
    ).toBe(false);
    expect(
      graph.edges.some((edge) =>
        [ApEdgeType.LOOP_START_EDGE, ApEdgeType.LOOP_RETURN_EDGE].includes(
          edge.type,
        ),
      ),
    ).toBe(false);
  });

  it('keeps both bottom seams: append inside the batch, then after it', () => {
    const graph = buildBatchGraph(
      createBatchAction({
        name: 'batch_1',
        firstLoopAction: createCodeAction('child_1'),
        nextAction: createCodeAction('after_1'),
      }),
    );
    const insideSeam = graph.edges.find((edge) => edge.source === 'child_1');
    expect(insideSeam?.target).toEqual('child_1-subgraph-end');
    expect(insideSeam?.data?.parentStepName).toEqual('child_1');

    const outsideSeam = graph.edges.find(
      (edge) => edge.id === 'batch_1-batch-end-edge',
    );
    expect(outsideSeam?.source).toEqual('child_1-subgraph-end');
    expect(outsideSeam?.data?.parentStepName).toEqual('batch_1');
    expect(outsideSeam?.data?.stepLocationRelativeToParent).toBeUndefined();
  });

  it('adds inside the batch from the entry seam', () => {
    const graph = buildBatchGraph(
      createBatchAction({
        name: 'batch_1',
        firstLoopAction: createCodeAction('child_1'),
      }),
    );
    const entrySeam = graph.edges.find(
      (edge) => edge.id === 'batch_1-batch-start-edge',
    );
    expect(entrySeam?.type).toEqual(ApEdgeType.STRAIGHT_LINE);
    expect(entrySeam?.data).toMatchObject({
      parentStepName: 'batch_1',
      stepLocationRelativeToParent: StepLocationRelativeToParent.INSIDE_BATCH,
      hideAddButton: false,
    });
  });

  it('puts an empty batch add button in the main column and hides the seam button', () => {
    const graph = buildBatchGraph(createBatchAction({ name: 'batch_1' }));
    const addButton = graph.nodes.find(
      (node) => node.type === ApNodeType.BIG_ADD_BUTTON,
    );
    expect(addButton?.position).toEqual({ x: 0, y: 240 });
    expect(
      graph.edges.find((edge) => edge.id === 'batch_1-batch-start-edge')?.data,
    ).toMatchObject({ hideAddButton: true, drawArrowHead: false });
  });

  it('leaves the loop layout offset into its lane', () => {
    const loop: LoopOnItemsAction = {
      name: 'loop_1',
      valid: true,
      displayName: 'loop_1',
      lastUpdatedDate: '2026-01-01T00:00:00.000Z',
      type: FlowActionType.LOOP_ON_ITEMS,
      settings: { items: '{{ trigger.rows }}' },
      firstLoopAction: createCodeAction('child_1'),
    };
    const graph = flowCanvasUtils.createFlowGraph({
      version: createFlowVersion(loop),
      notes: [],
      orientation: 'vertical',
    });
    expect(getStepNode(graph, 'child_1').position.x).toBeGreaterThan(0);
    expect(
      graph.nodes.some((node) => node.type === ApNodeType.LOOP_RETURN_NODE),
    ).toBe(true);
  });
});
