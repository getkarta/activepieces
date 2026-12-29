// @vitest-environment jsdom
/* eslint-disable jest-dom/prefer-in-document -- @testing-library/jest-dom is not a dependency of packages/web */
import { PieceMetadataModel, Property } from '@activepieces/pieces-framework';
import {
  BranchExecutionType,
  BranchOperator,
  CodeAction,
  EmptyTrigger,
  FlowActionType,
  FlowOperationRequest,
  FlowOperationStatus,
  FlowOperationType,
  FlowStatus,
  FlowTriggerType,
  FlowVersionState,
  PackageType,
  PieceType,
  PopulatedFlow,
  RouterExecutionType,
  StepLocationRelativeToParent,
  flowOperations,
} from '@activepieces/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { io } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const savedOperations = vi.hoisted((): FlowOperationRequest[] => []);

vi.mock('i18next', () => ({ t: (key: string) => key }));

vi.mock('@/features/flows/api/flows-api', () => ({
  flowsApi: {
    update: async (_flowId: string, operation: FlowOperationRequest) => {
      savedOperations.push(operation);
      return { version: { id: 'draft-1', state: 'DRAFT' } };
    },
  },
}));

vi.mock('@/app/builder/step-settings/code-settings/code-editor', () => ({
  CodeEditor: () => null,
}));

vi.mock('@/features/projects', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/projects')>()),
  projectCollectionUtils: {
    useCurrentProject: () => ({ project: { id: 'project-1' } }),
  },
}));

import {
  BuilderStateContext,
  BuilderStore,
  createBuilderStore,
} from '@/app/builder/builder-hooks';
import { RepeatWhileSettingsPanel } from '@/app/builder/step-settings/repeat-while-settings-panel';
import { StepSettingsPanel } from '@/app/builder/step-settings/step-settings-panel';
import { RightSideBarType } from '@/app/builder/types';
import { flowsApi } from '@/features/flows';
import { piecesApi } from '@/features/pieces';

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

describe('StepSettingsPanel', () => {
  beforeEach(() => {
    savedOperations.length = 0;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('confirms a visibility edit once, supports cancel and retains the downstream expression for repair', async () => {
    vi.useRealTimers();
    const piece = llmPiece();
    const expression = '{{step_1.output.topic}}';
    const flow = draftFromServer({
      flow: draftFlow({
        lookUpOrderInput: {},
        sendReceiptInput: { recipient: expression },
      }),
      operations: [
        configureLlm({
          piece,
          stepName: 'step_1',
          field: { name: 'topic', type: 'string', includeInOutput: true },
        }),
      ],
    });
    vi.spyOn(flowsApi, 'update').mockImplementation(async (_id, operation) => {
      savedOperations.push(operation);
      return draftFromServer({ flow, operations: [operation] });
    });
    const store = createStore(flow);
    store.getState().selectStepByName('step_1');
    vi.spyOn(piecesApi, 'get').mockResolvedValue(piece);
    const client = new QueryClient();
    client.setQueryData(['flags'], { EDITION: 'ce' });
    render(
      <QueryClientProvider client={client}>
        <BuilderStateContext.Provider value={store}>
          <StepSettingsPanel
            pieceModel={piece}
            pieceModelLoading={false}
            pieceModelNotFound={false}
          />
        </BuilderStateContext.Provider>
      </QueryClientProvider>,
    );
    const proposal = async () => {
      fireEvent.click(screen.getByText('topic', { selector: 'summary span' }));
      fireEvent.click(
        await screen.findByRole('checkbox', {
          name: 'Available to downstream steps',
          checked: true,
        }),
      );
      await screen.findByText('Output changes affect downstream mappings');
    };
    await proposal();
    expect(screen.getAllByText(/recipient/)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      store.getState().flowVersion.trigger.nextAction?.settings.input.fields,
    ).toMatchObject([{ includeInOutput: true }]);
    await proposal();
    fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
    const source = store.getState().flowVersion.trigger.nextAction;
    expect(source?.settings.input.fields).toMatchObject([
      { includeInOutput: false },
    ]);
    expect(source?.nextAction).toMatchObject({
      valid: false,
      settings: { input: { recipient: expression } },
    });
    await act(async () => store.getState().savePendingEdits());
    expect(
      savedOperations.filter(
        (op) => op.type === FlowOperationType.UPDATE_ACTION,
      ),
    ).toHaveLength(1);
  });

  it('marks each Repeat While operand and the delay using a hidden output of the edge source', () => {
    const piece = llmPiece();
    vi.spyOn(piecesApi, 'get').mockResolvedValue(piece);
    const expression = '{{step_2.output.retry_delay}}';
    const flow = draftFromServer({
      flow: draftFlow({ lookUpOrderInput: {} }),
      operations: [
        configureLlm({
          piece,
          stepName: 'step_2',
          field: {
            name: 'retry_delay',
            type: 'number',
            includeInOutput: false,
          },
        }),
        {
          type: FlowOperationType.UPSERT_REPEAT_WHILE_EDGE,
          request: {
            sourceStepName: 'step_2',
            settings: {
              id: 'edge',
              targetStepName: 'step_1',
              maxIterations: 2,
              conditions: [
                [
                  {
                    operator: BranchOperator.NUMBER_IS_EQUAL_TO,
                    firstValue: expression,
                    secondValue: expression,
                  },
                ],
              ],
              delayBeforeIteration: {
                type: 'DURATION',
                unit: 'seconds',
                value: expression,
              },
            },
          },
        },
      ],
    });
    const store = createStore(flow);
    store.setState({
      repeatWhileEnabled: true,
      selectedStep: 'step_2',
      rightSidebar: RightSideBarType.REPEAT_WHILE,
    });
    const client = new QueryClient();
    client.setQueryData(['flags'], {
      EDITION: 'ce',
      REPEAT_WHILE_ENABLED: true,
    });
    render(
      <QueryClientProvider client={client}>
        <BuilderStateContext.Provider value={store}>
          <RepeatWhileSettingsPanel />
        </BuilderStateContext.Provider>
      </QueryClientProvider>,
    );
    expect(
      screen.getAllByRole('alert').map((item) => item.textContent),
    ).toEqual([
      expect.stringMatching(/step_2 · Repeat While edge .*First value/),
      expect.stringMatching(/step_2 · Repeat While edge .*Second value/),
      expect.stringMatching(
        /step_2 · Repeat While edge .*Delay before iteration/,
      ),
    ]);
  });

  it('switches the Action operation on the same step and keeps the next step', async () => {
    const api = {
      name: 'api_call',
      displayName: 'API Call',
      props: {},
      description: '',
      requireAuth: false,
    };
    const llm = { ...api, name: 'llm_call', displayName: 'LLM Call' };
    const piece: PieceMetadataModel = {
      name: '@activepieces/piece-karta-action',
      displayName: 'Action',
      version: '0.1.0',
      description: '',
      logoUrl: '',
      authors: [],
      actions: { api_call: api, llm_call: llm },
      triggers: {},
      projectUsage: 0,
      pieceType: PieceType.OFFICIAL,
      packageType: PackageType.REGISTRY,
      contextInfo: undefined,
    };
    const flow = draftFromServer({
      flow: draftFlow({ lookUpOrderInput: {} }),
      operations: [
        {
          type: FlowOperationType.UPDATE_ACTION,
          request: {
            name: 'step_1',
            displayName: 'API Call',
            type: FlowActionType.PIECE,
            valid: true,
            settings: {
              pieceName: piece.name,
              pieceVersion: piece.version,
              actionName: api.name,
              input: { url: 'https://example.test' },
              propertySettings: {},
            },
          },
        },
      ],
    });
    const store = createStore(flow);
    store.getState().selectStepByName('step_1');
    vi.spyOn(piecesApi, 'get').mockResolvedValue(piece);
    const client = new QueryClient();
    client.setQueryData(['flags'], { EDITION: 'ce' });
    render(
      <QueryClientProvider client={client}>
        <BuilderStateContext.Provider value={store}>
          <StepSettingsPanel pieceModel={piece} pieceModelLoading={false} pieceModelNotFound={false} />
        </BuilderStateContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Action' }), {
      key: 'ArrowDown',
    });
    fireEvent.click(screen.getByRole('option', { name: 'LLM Call' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(store.getState().flowVersion.trigger.nextAction).toMatchObject({
      name: 'step_1',
      displayName: 'LLM Call',
      settings: { actionName: llm.name, input: {} },
      nextAction: { name: 'step_2' },
    });
    expect(
      store.getState().flowVersion.trigger.nextAction?.settings.input,
    ).not.toHaveProperty('url');
  });

  it("shows an agent's change to the open step, and the person's next edit keeps it", async () => {
    const store = createStore(
      draftFlow({ lookUpOrderInput: { customerEmail: '{{trigger.email}}' } }),
    );
    store.getState().selectStepByName('step_1');
    renderPanel(store);
    expect(screen.getByDisplayValue('customerEmail')).toBeTruthy();

    act(() => {
      store.getState().applyDraftRefresh(
        draftFlow({
          lookUpOrderInput: {
            customerEmail: '{{trigger.email}}',
            orderId: '{{trigger.order}}',
          },
        }),
      );
    });

    expect(screen.getByDisplayValue('orderId')).toBeTruthy();

    fireEvent.change(screen.getByDisplayValue('customerEmail'), {
      target: { value: 'customerEmailAddress' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(lastSavedStepInput()).toEqual({
      customerEmailAddress: '{{trigger.email}}',
      orderId: '{{trigger.order}}',
    });
  });

  it('keeps the open form and its focus when an agent changes a different step', async () => {
    const store = createStore(
      draftFlow({ lookUpOrderInput: { customerEmail: '{{trigger.email}}' } }),
    );
    store.getState().selectStepByName('step_1');
    renderPanel(store);
    const focusedField = screen.getByDisplayValue('customerEmail');
    act(() => {
      focusedField.focus();
    });

    await act(async () => {
      store.getState().applyDraftRefresh(
        draftFlow({
          lookUpOrderInput: { customerEmail: '{{trigger.email}}' },
          sendReceiptInput: { recipient: '{{trigger.billingEmail}}' },
        }),
      );
    });

    expect(screen.getByDisplayValue('customerEmail')).toBe(focusedField);
    expect(document.activeElement).toBe(focusedField);
  });

  it("keeps the open form when the refresh carries the person's own saved edit", async () => {
    const flow = draftFlow({
      lookUpOrderInput: { customerEmail: '{{trigger.email}}' },
    });
    const store = createStore(flow);
    store.getState().selectStepByName('step_1');
    renderPanel(store);
    const focusedField = screen.getByDisplayValue('customerEmail');
    act(() => {
      focusedField.focus();
    });
    fireEvent.change(focusedField, {
      target: { value: 'customerEmailAddress' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    await act(async () => {
      store.getState().applyDraftRefresh(
        draftFromServer({
          flow,
          operations: [
            ...savedOperations,
            {
              type: FlowOperationType.UPDATE_ACTION,
              request: sendReceiptStep({
                recipient: '{{trigger.billingEmail}}',
              }),
            },
          ],
        }),
      );
    });

    expect(screen.getByDisplayValue('customerEmailAddress')).toBe(focusedField);
    expect(document.activeElement).toBe(focusedField);
  });

  it('closes the panel when a different writer deletes the open step', () => {
    const flow = draftFlow({
      lookUpOrderInput: { customerEmail: '{{trigger.email}}' },
    });
    const store = createStore(flow);
    store.getState().selectStepByName('step_2');
    renderPanel(store);
    expect(screen.getByDisplayValue('recipient')).toBeTruthy();
    const consoleError = vi.spyOn(console, 'error');

    act(() => {
      store.getState().applyDraftRefresh(draftWithoutSendReceipt(flow));
    });

    expect(screen.queryByDisplayValue('recipient')).toBeNull();
    expect(store.getState()).toMatchObject({
      selectedStep: null,
      rightSidebar: RightSideBarType.NONE,
      selectedBranchIndex: null,
    });
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('keeps the versions list open when a different writer deletes the selected step', () => {
    const flow = draftFlow({
      lookUpOrderInput: { customerEmail: '{{trigger.email}}' },
    });
    const store = createStore(flow);
    store.getState().selectStepByName('step_2');
    store.getState().setRightSidebar(RightSideBarType.VERSIONS);

    store.getState().applyDraftRefresh(draftWithoutSendReceipt(flow));

    expect(store.getState()).toMatchObject({
      selectedStep: null,
      rightSidebar: RightSideBarType.VERSIONS,
      selectedBranchIndex: null,
    });
  });

  it('keeps the open sidebar and the selected branch when the open step stays', () => {
    const store = createStore(
      flowWithRouter({ routerDisplayName: 'Route by country' }),
    );
    store.getState().selectStepByName('step_3');
    store.getState().setSelectedBranchIndex(1);

    store
      .getState()
      .applyDraftRefresh(
        flowWithRouter({ routerDisplayName: 'Route by region' }),
      );

    expect(store.getState()).toMatchObject({
      selectedStep: 'step_3',
      rightSidebar: RightSideBarType.PIECE_SETTINGS,
      selectedBranchIndex: 1,
    });
  });

  it('shows the router settings when a different writer deletes a branch before the selected branch', () => {
    const store = createStore(flowWithEuropeAndAsiaRoutes());
    store.getState().selectStepByName('step_3');
    store.getState().setSelectedBranchIndex(1);

    store.getState().applyDraftRefresh(
      flowWithEuropeAndAsiaRoutes({
        operations: [
          {
            type: FlowOperationType.DELETE_BRANCH,
            request: { stepName: 'step_3', branchIndex: 0 },
          },
        ],
      }),
    );

    expect(store.getState()).toMatchObject({
      selectedStep: 'step_3',
      rightSidebar: RightSideBarType.PIECE_SETTINGS,
      selectedBranchIndex: null,
    });
  });

  it('shows the router settings when a different writer moves the branches', () => {
    const store = createStore(flowWithEuropeAndAsiaRoutes());
    store.getState().selectStepByName('step_3');
    store.getState().setSelectedBranchIndex(1);

    store.getState().applyDraftRefresh(
      flowWithEuropeAndAsiaRoutes({
        operations: [
          {
            type: FlowOperationType.MOVE_BRANCH,
            request: {
              stepName: 'step_3',
              sourceBranchIndex: 0,
              targetBranchIndex: 1,
            },
          },
        ],
      }),
    );

    expect(store.getState()).toMatchObject({
      selectedStep: 'step_3',
      rightSidebar: RightSideBarType.PIECE_SETTINGS,
      selectedBranchIndex: null,
    });
  });
});

function configureLlm({
  piece,
  stepName,
  field,
}: {
  piece: PieceMetadataModel;
  stepName: string;
  field: { name: string; type: 'string' | 'number'; includeInOutput: boolean };
}): FlowOperationRequest {
  return {
    type: FlowOperationType.UPDATE_ACTION,
    request: {
      type: FlowActionType.PIECE,
      name: stepName,
      displayName: 'Extract',
      valid: true,
      settings: {
        pieceName: piece.name,
        pieceVersion: piece.version,
        actionName: 'llm_call',
        propertySettings: {},
        errorHandlingOptions: { continueOnFailure: {}, retryOnFailure: {} },
        input: { fields: [{ ...field, isRequired: true }] },
      },
    },
  };
}

function llmPiece(): PieceMetadataModel {
  const properties = {
    name: Property.ShortText({ displayName: 'Name', required: true }),
    type: Property.StaticDropdown({
      displayName: 'Type',
      required: true,
      options: {
        disabled: false,
        options: [
          { label: 'Text', value: 'string' },
          { label: 'Number', value: 'number' },
        ],
      },
    }),
    isRequired: Property.Checkbox({ displayName: 'Required', required: false }),
    includeInOutput: Property.Checkbox({
      displayName: 'Available',
      required: false,
    }),
  };
  const action = {
    name: 'llm_call',
    displayName: 'LLM Call',
    description: '',
    requireAuth: false,
    props: {
      fields: Property.Array({
        displayName: 'Fields',
        required: true,
        properties,
      }),
    },
  };
  return {
    name: '@activepieces/piece-karta-action',
    version: '0.1.0',
    displayName: 'Action',
    description: '',
    logoUrl: '',
    authors: [],
    actions: { llm_call: action },
    triggers: {},
    projectUsage: 0,
    pieceType: PieceType.OFFICIAL,
    packageType: PackageType.REGISTRY,
    contextInfo: undefined,
  };
}

function createStore(flow: PopulatedFlow): BuilderStore {
  return createBuilderStore({
    flow,
    flowVersion: flow.version,
    readonly: false,
    hideTestWidget: false,
    run: null,
    outputSampleData: {},
    inputSampleData: {},
    socket: io({ autoConnect: false }),
    queryClient: new QueryClient(),
  });
}

function renderPanel(store: BuilderStore) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BuilderStateContext.Provider value={store}>
        <StepSettingsPanel
          pieceModel={undefined}
          pieceModelLoading={false}
          pieceModelNotFound={false}
        />
      </BuilderStateContext.Provider>
    </QueryClientProvider>,
  );
}

function lastSavedStepInput() {
  const stepUpdates = savedOperations.filter(
    (operation) => operation.type === FlowOperationType.UPDATE_ACTION,
  );
  const lastUpdate = stepUpdates[stepUpdates.length - 1];
  if (lastUpdate?.type !== FlowOperationType.UPDATE_ACTION) {
    return undefined;
  }
  return lastUpdate.request.type === FlowActionType.CODE
    ? lastUpdate.request.settings.input
    : undefined;
}

function draftFlow({
  lookUpOrderInput,
  sendReceiptInput = { recipient: '{{trigger.email}}' },
}: DraftFlowParams): PopulatedFlow {
  const lookUpOrder: CodeAction = {
    ...codeStep({
      name: 'step_1',
      displayName: 'Look up order',
      input: lookUpOrderInput,
    }),
    nextAction: sendReceiptStep(sendReceiptInput),
  };
  const trigger: EmptyTrigger = {
    name: 'trigger',
    valid: false,
    displayName: 'Select Trigger',
    type: FlowTriggerType.EMPTY,
    settings: {},
    lastUpdatedDate: '2026-01-01T00:00:00.000Z',
    nextAction: lookUpOrder,
  };
  return {
    id: 'flow-1',
    created: '2026-01-01T00:00:00.000Z',
    updated: '2026-01-01T00:00:00.000Z',
    projectId: 'project-1',
    externalId: 'flow-1',
    ownerId: null,
    folderId: null,
    status: FlowStatus.DISABLED,
    publishedVersionId: null,
    metadata: null,
    operationStatus: FlowOperationStatus.NONE,
    timeSavedPerRun: null,
    templateId: null,
    createdBy: null,
    version: {
      id: 'draft-1',
      created: '2026-01-01T00:00:00.000Z',
      updated: '2026-01-01T00:00:00.000Z',
      flowId: 'flow-1',
      displayName: 'Order lookup',
      trigger,
      updatedBy: null,
      valid: false,
      schemaVersion: null,
      agentIds: [],
      state: FlowVersionState.DRAFT,
      connectionIds: [],
      backupFiles: null,
      notes: [],
    },
  };
}

function draftFromServer({
  flow,
  operations,
}: {
  flow: PopulatedFlow;
  operations: FlowOperationRequest[];
}): PopulatedFlow {
  const version = operations.reduce(
    (draft, operation) => flowOperations.apply(draft, operation),
    flow.version,
  );
  return PopulatedFlow.parse(JSON.parse(JSON.stringify({ ...flow, version })));
}

function draftWithoutSendReceipt(flow: PopulatedFlow): PopulatedFlow {
  return draftFromServer({
    flow,
    operations: [
      {
        type: FlowOperationType.DELETE_ACTION,
        request: { names: ['step_2'] },
      },
    ],
  });
}

function flowWithRouter({
  routerDisplayName,
}: {
  routerDisplayName: string;
}): PopulatedFlow {
  return draftFromServer({
    flow: draftFlow({
      lookUpOrderInput: { customerEmail: '{{trigger.email}}' },
    }),
    operations: [
      {
        type: FlowOperationType.ADD_ACTION,
        request: {
          parentStep: 'step_2',
          stepLocationRelativeToParent: StepLocationRelativeToParent.AFTER,
          action: {
            name: 'step_3',
            type: FlowActionType.ROUTER,
            displayName: routerDisplayName,
            valid: true,
            settings: {
              executionType: RouterExecutionType.EXECUTE_FIRST_MATCH,
              branches: [
                {
                  branchName: 'Europe',
                  branchType: BranchExecutionType.CONDITION,
                  conditions: [[]],
                },
                {
                  branchName: 'Otherwise',
                  branchType: BranchExecutionType.FALLBACK,
                },
              ],
            },
          },
        },
      },
    ],
  });
}

function flowWithEuropeAndAsiaRoutes({
  operations = [],
}: {
  operations?: FlowOperationRequest[];
} = {}): PopulatedFlow {
  return draftFromServer({
    flow: flowWithRouter({ routerDisplayName: 'Route by country' }),
    operations: [
      {
        type: FlowOperationType.ADD_BRANCH,
        request: {
          stepName: 'step_3',
          branchIndex: 1,
          branchName: 'Asia',
          conditions: [[]],
        },
      },
      ...operations,
    ],
  });
}

function sendReceiptStep(input: Record<string, string>): CodeAction {
  return codeStep({ name: 'step_2', displayName: 'Send receipt', input });
}

function codeStep({
  name,
  displayName,
  input,
}: {
  name: string;
  displayName: string;
  input: Record<string, string>;
}): CodeAction {
  return {
    name,
    valid: true,
    displayName,
    lastUpdatedDate: '2026-01-01T00:00:00.000Z',
    type: FlowActionType.CODE,
    settings: {
      sourceCode: {
        code: 'export const code = async (inputs) => inputs;',
        packageJson: '{}',
      },
      input,
      errorHandlingOptions: {},
    },
  };
}

type DraftFlowParams = {
  lookUpOrderInput: Record<string, string>;
  sendReceiptInput?: Record<string, string>;
};
