import {
  apiOutputPaths,
  isNil,
  tryCatch,
  deepEquals,
  prune,
} from '@activepieces/core-utils';
import {
  FlowAction,
  FlowActionType,
  FlowOperationRequest,
  FlowOperationType,
  FlowVersion,
  FlowVersionState,
  PieceActionSettings,
  PopulatedFlow,
  SampleDataFileType,
  selectedOutputSchema,
  flowOperations,
  flowStructureUtil,
  StepSettings,
  FlowTrigger,
  FlowTriggerType,
} from '@activepieces/shared';
import { QueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { t } from 'i18next';
import { toast } from 'sonner';
import { StoreApi } from 'zustand';

import { checkRepeatWhileConflict } from '@/app/builder/repeat-while-conflict';
import { RightSideBarType } from '@/app/builder/types';
import { internalErrorToast } from '@/components/ui/sonner';
import { flowsApi, sampleDataApi, sampleDataHooks } from '@/features/flows';
import {
  PieceSelectorItem,
  PieceSelectorOperation,
  pieceSelectorUtils,
} from '@/features/pieces';
import { api } from '@/lib/api';
import { wait } from '@/lib/dom-utils';
import { KeyedDebounce } from '@/lib/keyed-debounce';
import { PromiseQueue } from '@/lib/promise-queue';

import { BuilderState } from '../builder-hooks';
import { flowCanvasUtils } from '../flow-canvas/utils/flow-canvas-utils';

export type FlowState = {
  flow: PopulatedFlow;
  flowVersion: FlowVersion;
  outputSampleData: Record<string, unknown | undefined>;
  inputSampleData: Record<string, unknown | undefined>;
  saving: boolean;
  apiOutputEdits: ReadonlyMap<string, ApiOutputEdit>;
  setApiOutputEdit: (params: {
    stepName: string;
    draft?: ApiOutputEdit;
  }) => void;
  renameFlowClientSide: (newName: string) => void;
  moveToFolderClientSide: (folderId: string) => void;
  applyOperation: (
    operation: FlowOperationRequest,
    onSuccess?: () => void,
  ) => void;
  savePendingEdits: () => Promise<void>;
  flushPendingEdits: () => void;
  setFlow: (flow: PopulatedFlow) => void;
  applyDraftRefresh: (flow: PopulatedFlow) => void;
  refreshDraft: () => Promise<boolean>;
  refreshDraftAfterFailedSave: () => Promise<void>;
  showsNewestVersion: () => boolean;
  draftRefreshCount: number;
  noteRefreshCounts: Record<string, number>;
  setSampleDataLocally: (params: {
    stepName: string;
    type: 'input' | 'output';
    value: unknown;
  }) => void;
  setVersion: (
    flowVersion: FlowVersion,
    shouldReselectInitialStep?: boolean,
  ) => void;
  addOperationListener: (
    listener: (
      flowVersion: FlowVersion,
      operation: FlowOperationRequest,
    ) => void,
  ) => void;
  removeOperationListener: (
    listener: (
      flowVersion: FlowVersion,
      operation: FlowOperationRequest,
    ) => void,
  ) => void;
  isPublishing: boolean;
  setIsPublishing: (isPublishing: boolean) => void;
  operationListeners: Array<
    (flowVersion: FlowVersion, operation: FlowOperationRequest) => void
  >;
  handleAddingOrUpdatingStep: (props: {
    pieceSelectorItem: PieceSelectorItem;
    operation: PieceSelectorOperation;
    overrideSettings?: StepSettings;
    selectStepAfter: boolean;
    customLogoUrl?: string;
  }) => string;
};
export type FlowInitialState = Pick<
  FlowState,
  'flow' | 'flowVersion' | 'outputSampleData' | 'inputSampleData'
> & {
  queryClient: QueryClient;
};

export const createFlowState = (
  initialState: FlowInitialState,
  get: StoreApi<BuilderState>['getState'],
  set: StoreApi<BuilderState>['setState'],
): FlowState => {
  const flowUpdatesQueue = new PromiseQueue();
  const flowUpdatesDebounce = new KeyedDebounce({ wait: 1000, maxWait: 5000 });
  const addToFlowUpdatesQueue = (task: () => Promise<void>) => {
    flowUpdatesQueue.add(async () => {
      try {
        await task();
      } finally {
        set({
          saving:
            flowUpdatesQueue.size() !== 0 || !flowUpdatesDebounce.isEmpty(),
        });
      }
    });
  };
  const addToFlowUpdatesQueueAfterPendingEdits = (
    task: () => Promise<void>,
  ) => {
    flowUpdatesDebounce.flush();
    addToFlowUpdatesQueue(task);
  };
  let confirmedFlow = {
    ...initialState.flow,
    version: initialState.flowVersion,
  };
  let viewRevision = 0;
  const latestOutputUpdates = new Map<string, FlowVersion>();
  let failedSaves = 0;
  let failedSavesShownByRefresh = 0;
  const refreshDraft = coalesceRuns(async () => {
    const failedSavesAtStart = failedSaves;
    const applied = await saveThenRefreshDraft({
      get,
      flowUpdatesQueue,
      flowUpdatesDebounce,
    });
    if (applied) {
      failedSavesShownByRefresh = failedSavesAtStart;
    }
    return applied;
  });
  return {
    saving: false,
    apiOutputEdits: new Map(),
    setApiOutputEdit: ({ stepName, draft }) =>
      set((state) => {
        const edits = new Map(state.apiOutputEdits);
        if (draft) edits.set(stepName, draft);
        else edits.delete(stepName);
        return { apiOutputEdits: edits };
      }),
    outputSampleData: reconcileOutputSamples({
      samples: initialState.outputSampleData,
      current: initialState.flowVersion,
    }),
    inputSampleData: initialState.inputSampleData,
    flow: initialState.flow,
    flowVersion: initialState.flowVersion,
    renameFlowClientSide: (newName: string) => {
      set((state) => {
        return {
          flowVersion: {
            ...state.flowVersion,
            displayName: newName,
          },
        };
      });
    },
    moveToFolderClientSide: (folderId: string) => {
      set((state) => {
        return {
          flow: {
            ...state.flow,
            folderId,
          },
        };
      });
    },
    setFlow: (flow: PopulatedFlow) => set({ flow, selectedStep: null }),
    applyDraftRefresh: (flow: PopulatedFlow) =>
      set((state) => {
        confirmedFlow = flow;
        const samples = reconcileSamples({ state, version: flow.version });
        if (
          isSelectedStepGone({
            selectedStep: state.selectedStep,
            refreshedVersion: flow.version,
          })
        ) {
          return {
            flow,
            flowVersion: flow.version,
            ...samples,
            readonly: state.readonly || isLockedAndUnpublished(flow),
            noteRefreshCounts: countNoteRefreshes({
              counts: state.noteRefreshCounts,
              currentVersion: state.flowVersion,
              refreshedVersion: flow.version,
            }),
            selectedStep: null,
            selectedBranchIndex: null,
            rightSidebar:
              state.rightSidebar === RightSideBarType.PIECE_SETTINGS ||
              state.rightSidebar === RightSideBarType.REPEAT_WHILE
                ? RightSideBarType.NONE
                : state.rightSidebar,
          };
        }
        return {
          flow,
          flowVersion: flow.version,
          ...samples,
          readonly: state.readonly || isLockedAndUnpublished(flow),
          selectedBranchIndex: haveSelectedStepBranchesChanged({
            selectedStep: state.selectedStep,
            currentVersion: state.flowVersion,
            refreshedVersion: flow.version,
          })
            ? null
            : state.selectedBranchIndex,
          draftRefreshCount: hasSelectedStepChanged({
            selectedStep: state.selectedStep,
            currentVersion: state.flowVersion,
            refreshedVersion: flow.version,
          })
            ? state.draftRefreshCount + 1
            : state.draftRefreshCount,
          noteRefreshCounts: countNoteRefreshes({
            counts: state.noteRefreshCounts,
            currentVersion: state.flowVersion,
            refreshedVersion: flow.version,
          }),
        };
      }),
    draftRefreshCount: 0,
    noteRefreshCounts: {},
    setSampleDataLocally: ({
      stepName,
      value,
      type,
    }: {
      stepName: string;
      value: unknown;
      type: 'input' | 'output';
    }) =>
      set((state) => {
        if (type === 'input') {
          return {
            inputSampleData: {
              ...state.inputSampleData,
              [stepName]: value,
            },
          };
        }
        const step = flowStructureUtil.getStep(
          stepName,
          state.flowVersion.trigger,
        );
        return {
          outputSampleData: {
            ...state.outputSampleData,
            [stepName]: selectedOutputSchema.isManagedStep(step)
              ? selectedOutputSchema.filterSample({ step, output: value })
              : value,
          },
        };
      }),
    setIsPublishing: (isPublishing: boolean) =>
      set((state) => {
        if (isPublishing) {
          state.removeStepSelection();
          state.setReadOnly(true);
        } else {
          state.setReadOnly(false);
        }
        return {
          isPublishing,
        };
      }),
    isPublishing: false,
    applyOperation: (operation: FlowOperationRequest, onSuccess?: () => void) =>
      set((state) => {
        if (state.readonly) {
          if (operation.type === FlowOperationType.UPDATE_NOTE) {
            const newFlowVersion = flowOperations.apply(
              state.flowVersion,
              operation,
            );
            return {
              flowVersion: newFlowVersion,
            };
          }
          console.warn('Cannot apply operation while readonly');
          return state;
        }
        const newFlowVersion = checkRepeatWhileConflict(() =>
          flowOperations.apply(state.flowVersion, operation),
        );
        if (!newFlowVersion) {
          return state;
        }
        const revision = viewRevision;
        const schemaUpdate = apiOutputUpdate({
          operation,
          version: state.flowVersion,
        });
        const draft = schemaUpdate
          ? state.apiOutputEdits.get(schemaUpdate.name)
          : undefined;
        if (schemaUpdate) {
          latestOutputUpdates.set(schemaUpdate.name, newFlowVersion);
          if (draft?.editing || draft?.failed) {
            state.setApiOutputEdit({
              stepName: schemaUpdate.name,
              draft: draft.editing ? undefined : { ...draft, failed: false },
            });
          }
        }
        if (
          operation.type === FlowOperationType.IMPORT_FLOW ||
          operation.type === FlowOperationType.USE_AS_DRAFT
        ) {
          latestOutputUpdates.clear();
          set({ apiOutputEdits: new Map() });
        }
        if (operation.type === FlowOperationType.DELETE_ACTION) {
          for (const stepName of operation.request.names) {
            latestOutputUpdates.delete(stepName);
            if (state.apiOutputEdits.has(stepName))
              state.setApiOutputEdit({ stepName });
          }
        }
        if (
          operation.type === FlowOperationType.UPDATE_ACTION &&
          (operation.request.type !== FlowActionType.PIECE ||
            !apiOutputPaths.isApiCall(operation.request.settings))
        ) {
          latestOutputUpdates.delete(operation.request.name);
          if (state.apiOutputEdits.has(operation.request.name))
            state.setApiOutputEdit({ stepName: operation.request.name });
        }
        const edited =
          operation.type === FlowOperationType.UPDATE_ACTION
            ? flowStructureUtil.getStep(
                operation.request.name,
                newFlowVersion.trigger,
              )
            : undefined;
        const previous = edited
          ? flowStructureUtil.getStep(edited.name, state.flowVersion.trigger)
          : undefined;
        const change = edited
          ? selectedOutputSchema.compare({ previous, current: edited })
          : 'unchanged';
        state.operationListeners.forEach((listener) => {
          listener(state.flowVersion, operation);
        });
        set({ saving: true });
        const updateRequest = async () => {
          try {
            const savedFlow = await saveOperation({
              flowId: state.flow.id,
              operation: withoutApiSampleData(operation),
            });
            if (revision !== viewRevision) return;
            confirmedFlow = savedFlow;
            const serverFlowVersion = savedFlow.version;
            if (
              schemaUpdate &&
              latestOutputUpdates.get(schemaUpdate.name) === newFlowVersion
            ) {
              latestOutputUpdates.delete(schemaUpdate.name);
            }
            if (
              operation.type === FlowOperationType.SAVE_SAMPLE_DATA ||
              change !== 'unchanged' ||
              serverFlowVersion.id !== state.flowVersion.id
            ) {
              sampleDataHooks.invalidateSampleData(
                serverFlowVersion.id,
                initialState.queryClient,
              );
            }
            set((state) => {
              if (
                schemaUpdate &&
                state.flowVersion.trigger === newFlowVersion.trigger
              ) {
                const hasPreview = flowStructureUtil.getStep(
                  schemaUpdate.name,
                  serverFlowVersion.trigger,
                )?.settings.sampleData?.sampleDataFileId;
                return {
                  flow: savedFlow,
                  flowVersion: serverFlowVersion,
                  ...(hasPreview
                    ? {}
                    : {
                        outputSampleData: {
                          ...state.outputSampleData,
                          [schemaUpdate.name]: undefined,
                        },
                      }),
                };
              }
              const updatedFlowVersionWithUpdatedSampleData =
                handleUpdatingSampleDataForStepLocallyAfterServerUpdate({
                  operation,
                  sentVersion: newFlowVersion,
                  editedStepName:
                    change === 'visibility' ? edited?.name : undefined,
                  localFlowVersion: state.flowVersion,
                  updatedFlowVersion: serverFlowVersion,
                });
              const verified = reconcileMappingValidity({
                current: updatedFlowVersionWithUpdatedSampleData,
                server: serverFlowVersion,
                stillCurrent:
                  state.flowVersion.trigger === newFlowVersion.trigger,
              });
              return {
                flow: withNewestDraft({
                  flow: state.flow,
                  version: serverFlowVersion,
                }),
                flowVersion: {
                  ...verified,
                  id: serverFlowVersion.id,
                  state: serverFlowVersion.state,
                },
              };
            });
            onSuccess?.();
          } catch (error) {
            console.error(error);
            showFailedSaveToast(error);
            failedSaves += 1;
            if (
              schemaUpdate &&
              revision === viewRevision &&
              latestOutputUpdates.get(schemaUpdate.name) === newFlowVersion
            ) {
              latestOutputUpdates.delete(schemaUpdate.name);
              const current = get();
              if (current.flowVersion.trigger === newFlowVersion.trigger) {
                current.applyDraftRefresh(confirmedFlow);
              }
              const unsaved = current.apiOutputEdits.get(schemaUpdate.name);
              current.setApiOutputEdit({
                stepName: schemaUpdate.name,
                draft: {
                  ...(unsaved ?? draft ?? { editing: false }),
                  failed: true,
                },
              });
            }
            get()
              .refreshDraft()
              .catch(() => undefined);
            throw error;
          }
        };

        switch (operation.type) {
          case FlowOperationType.SAVE_SAMPLE_DATA: {
            addToFlowUpdatesQueueAfterPendingEdits(updateRequest);
            break;
          }
          case FlowOperationType.UPDATE_TRIGGER:
          case FlowOperationType.UPDATE_ACTION: {
            if (schemaUpdate || change === 'visibility') {
              addToFlowUpdatesQueueAfterPendingEdits(updateRequest);
              break;
            }
            flowUpdatesDebounce.schedule({
              key: operation.request.name,
              run: () => addToFlowUpdatesQueue(updateRequest),
            });
            break;
          }
          case FlowOperationType.UPDATE_NOTE:
          case FlowOperationType.DELETE_NOTE: {
            flowUpdatesDebounce.schedule({
              key: operation.request.id,
              run: () => addToFlowUpdatesQueue(updateRequest),
            });
            break;
          }
          case FlowOperationType.DELETE_ACTION: {
            const inputSampleData = { ...state.inputSampleData };
            const outputSampleData = { ...state.outputSampleData };
            const apiTestInfo = { ...state.apiTestInfo };
            operation.request.names.forEach((name) => {
              delete apiTestInfo[name];
              delete inputSampleData[name];
              delete outputSampleData[name];
              state.removeStepTestListener(name);
            });
            set(() => {
              return {
                inputSampleData,
                outputSampleData,
                apiTestInfo,
              };
            });
            addToFlowUpdatesQueueAfterPendingEdits(updateRequest);
            break;
          }
          default: {
            addToFlowUpdatesQueueAfterPendingEdits(updateRequest);
          }
        }

        if (edited && change !== 'unchanged') {
          const output =
            change === 'visibility'
              ? selectedOutputSchema.filterSample({
                  step: edited,
                  output: state.outputSampleData[edited.name],
                })
              : undefined;
          const outputSampleData = {
            ...state.outputSampleData,
            [edited.name]: output,
          };
          const inputSampleData = { ...state.inputSampleData };
          const apiTestInfo = { ...state.apiTestInfo };
          const invalidatedSample =
            schemaUpdate &&
            change === 'structure' &&
            previous?.settings.sampleData?.sampleDataFileId;
          apiTestInfo[edited.name] =
            selectedOutputSchema.isApiStep(edited) &&
            (invalidatedSample || apiTestInfo[edited.name] === 'retest')
              ? 'retest'
              : undefined;
          if (
            selectedOutputSchema.apiRequestChanged({
              previous,
              current: edited,
            })
          ) {
            delete inputSampleData[edited.name];
          }
          const previousSamples = new Set(
            flowStructureUtil
              .getAllSteps(state.flowVersion.trigger)
              .filter((step) => step.settings.sampleData)
              .map((step) => step.name),
          );
          for (const step of flowStructureUtil.getAllSteps(
            newFlowVersion.trigger,
          )) {
            if (
              step.name !== edited.name &&
              previousSamples.has(step.name) &&
              !step.settings.sampleData
            ) {
              delete outputSampleData[step.name];
              delete inputSampleData[step.name];
              delete apiTestInfo[step.name];
            }
          }
          return {
            flowVersion: newFlowVersion,
            outputSampleData,
            inputSampleData,
            apiTestInfo,
            errorLogs: { ...state.errorLogs, [edited.name]: null },
          };
        }
        return { flowVersion: newFlowVersion };
      }),
    savePendingEdits: async () => {
      get().flushPendingEdits();
      await flowUpdatesQueue.drain();
      if (!flowUpdatesDebounce.isEmpty()) {
        await get().savePendingEdits();
      }
    },
    flushPendingEdits: () => {
      flowUpdatesDebounce.flush();
    },
    refreshDraft,
    refreshDraftAfterFailedSave: async () => {
      if (failedSaves === failedSavesShownByRefresh) {
        return;
      }
      await refreshDraft();
    },
    showsNewestVersion: () => {
      const { run, flow, flowVersion } = get();
      const isPublishedVersionWithNoDraft =
        flowVersion.id === flow.version.id &&
        flowVersion.id === flow.publishedVersionId;
      return (
        isNil(run) &&
        (flowVersion.state === FlowVersionState.DRAFT ||
          isPublishedVersionWithNoDraft)
      );
    },
    setVersion: (
      flowVersion: FlowVersion,
      shouldReselectInitialStep: boolean = true,
    ) => {
      viewRevision++;
      latestOutputUpdates.clear();
      confirmedFlow = { ...get().flow, version: flowVersion };
      const initiallySelectedStep =
        flowCanvasUtils.determineInitiallySelectedStep(null, flowVersion);
      const isEmptyTriggerInitiallySelected =
        initiallySelectedStep === 'trigger' &&
        flowVersion.trigger.type === FlowTriggerType.EMPTY;
      set((state) => ({
        flow: withNewestDraft({ flow: state.flow, version: flowVersion }),
        apiOutputEdits: new Map(),
        flowVersion,
        ...reconcileSamples({ state, version: flowVersion }),
        run: null,
        selectedStep: shouldReselectInitialStep
          ? initiallySelectedStep
          : state.selectedStep,
        readonly:
          state.flow.publishedVersionId !== flowVersion.id &&
          flowVersion.state === FlowVersionState.LOCKED,
        rightSidebar:
          initiallySelectedStep && !isEmptyTriggerInitiallySelected
            ? RightSideBarType.PIECE_SETTINGS
            : RightSideBarType.NONE,
        selectedBranchIndex: null,
      }));
    },
    operationListeners: [],
    addOperationListener: (
      listener: (
        flowVersion: FlowVersion,
        operation: FlowOperationRequest,
      ) => void,
    ) =>
      set((state) => ({
        operationListeners: [...state.operationListeners, listener],
      })),
    removeOperationListener: (
      listener: (
        flowVersion: FlowVersion,
        operation: FlowOperationRequest,
      ) => void,
    ) =>
      set((state) => ({
        operationListeners: state.operationListeners.filter(
          (l) => l !== listener,
        ),
      })),
    handleAddingOrUpdatingStep: ({
      pieceSelectorItem,
      operation,
      overrideSettings,
      selectStepAfter,
      customLogoUrl,
    }): string => {
      const {
        applyOperation,
        selectStepByName,
        flowVersion,
        setOpenedPieceSelectorStepNameOrAddButtonId,
        removeStepTestListener,
      } = get();
      const defaultValues = pieceSelectorUtils.getDefaultStepValues({
        stepName: pieceSelectorUtils.getStepNameFromOperationType(
          operation,
          flowVersion,
        ),
        pieceSelectorItem,
        overrideDefaultSettings: overrideSettings,
        customLogoUrl,
      });
      const isTrigger =
        defaultValues.type === FlowTriggerType.PIECE ||
        defaultValues.type === FlowTriggerType.EMPTY;
      switch (operation.type) {
        case FlowOperationType.UPDATE_TRIGGER: {
          if (!isTrigger) {
            break;
          }
          if (flowVersion.trigger.type === FlowTriggerType.EMPTY) {
            set(() => {
              return {
                rightSidebar: RightSideBarType.PIECE_SETTINGS,
              };
            });
          }
          applyOperation({
            type: FlowOperationType.UPDATE_TRIGGER,
            request: defaultValues,
          });
          selectStepByName('trigger');
          applyOperation({
            type: FlowOperationType.UPDATE_SAMPLE_DATA_INFO,
            request: {
              stepName: 'trigger',
              sampleDataSettings: undefined,
            },
          });
          break;
        }
        case FlowOperationType.ADD_ACTION: {
          if (isTrigger) {
            break;
          }
          applyOperation({
            type: FlowOperationType.ADD_ACTION,
            request: {
              ...operation.actionLocation,
              action: {
                ...defaultValues,
              },
            },
          });
          if (selectStepAfter) {
            selectStepByName(defaultValues.name);
          }
          break;
        }
        case FlowOperationType.UPDATE_ACTION: {
          const currentAction = flowStructureUtil.getStep(
            operation.stepName,
            flowVersion.trigger,
          );
          if (isNil(currentAction)) {
            console.error(
              "Trying to update an action that's not in the displayed flow version",
            );
            break;
          }
          if (
            !flowStructureUtil.isAction(currentAction.type) ||
            !flowStructureUtil.isAction(defaultValues.type)
          ) {
            break;
          }
          applyOperation({
            type: FlowOperationType.UPDATE_ACTION,
            request: {
              type: defaultValues.type,
              displayName: defaultValues.displayName,
              name: operation.stepName,
              settings: {
                ...defaultValues.settings,
                customLogoUrl,
              },
              valid: defaultValues.valid,
            },
          });
          applyOperation({
            type: FlowOperationType.UPDATE_SAMPLE_DATA_INFO,
            request: {
              stepName: operation.stepName,
              sampleDataSettings: undefined,
            },
          });
          removeStepTestListener(operation.stepName);
          break;
        }
      }
      setOpenedPieceSelectorStepNameOrAddButtonId(null);
      return defaultValues.name;
    },
  };
};

function apiOutputUpdate({
  operation,
  version,
}: {
  operation: FlowOperationRequest;
  version: FlowVersion;
}) {
  if (
    operation.type !== FlowOperationType.UPDATE_ACTION ||
    operation.request.type !== FlowActionType.PIECE ||
    !apiOutputPaths.isApiCall(operation.request.settings)
  )
    return undefined;
  const previous = flowStructureUtil.getStep(
    operation.request.name,
    version.trigger,
  );
  if (
    previous?.type !== FlowActionType.PIECE ||
    !apiOutputPaths.isApiCall(previous.settings)
  )
    return undefined;
  return deepEquals({
    a: previous.settings.input.outputFields,
    b: operation.request.settings.input.outputFields,
  })
    ? undefined
    : operation.request;
}

function withoutApiSampleData(
  operation: FlowOperationRequest,
): FlowOperationRequest {
  if (
    operation.type !== FlowOperationType.UPDATE_ACTION ||
    operation.request.type !== FlowActionType.PIECE ||
    !apiOutputPaths.isApiCall(operation.request.settings)
  )
    return operation;
  const { name, displayName, type, valid, skip, settings } = operation.request;
  const { sampleData: _, ...inputSettings }: PieceActionSettings = settings;
  return {
    type: operation.type,
    request: { name, displayName, type, valid, skip, settings: inputSettings },
  };
}

function coalesceRuns<T>(run: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  let queued: Promise<T> | null = null;
  const start = (): Promise<T> => {
    const current = run().finally(() => {
      running = null;
    });
    running = current;
    return current;
  };
  const startAfter = async (previous: Promise<T>): Promise<T> => {
    await tryCatch(() => previous);
    queued = null;
    return start();
  };
  return () => {
    if (!isNil(queued)) {
      return queued;
    }
    if (isNil(running)) {
      return start();
    }
    queued = startAfter(running);
    return queued;
  };
}

async function saveThenRefreshDraft({
  get,
  flowUpdatesQueue,
  flowUpdatesDebounce,
}: {
  get: StoreApi<BuilderState>['getState'];
  flowUpdatesQueue: PromiseQueue;
  flowUpdatesDebounce: KeyedDebounce;
}): Promise<boolean> {
  if (!get().showsNewestVersion()) {
    return false;
  }
  await tryCatch(() => get().savePendingEdits());
  return fetchDraftAndApplyWithNoPendingEdits({
    get,
    flowUpdatesQueue,
    flowUpdatesDebounce,
  });
}

async function fetchDraftAndApplyWithNoPendingEdits({
  get,
  flowUpdatesQueue,
  flowUpdatesDebounce,
}: {
  get: StoreApi<BuilderState>['getState'];
  flowUpdatesQueue: PromiseQueue;
  flowUpdatesDebounce: KeyedDebounce;
}): Promise<boolean> {
  const { flow, flowVersion: versionAtRequest } = get();
  const { data: serverFlow, error } = await tryCatch(() =>
    failAfterTimeout(() => flowsApi.get(flow.id)),
  );
  if (error !== null) {
    internalErrorToast();
    throw error;
  }
  const { flowVersion, applyDraftRefresh, showsNewestVersion } = get();
  if (!showsNewestVersion()) {
    return false;
  }
  if (
    flowVersion !== versionAtRequest ||
    hasPendingEdits({ flowUpdatesQueue, flowUpdatesDebounce })
  ) {
    await waitForPendingEditsToSave({ flowUpdatesQueue, flowUpdatesDebounce });
    return fetchDraftAndApplyWithNoPendingEdits({
      get,
      flowUpdatesQueue,
      flowUpdatesDebounce,
    });
  }
  applyDraftRefresh(serverFlow);
  refreshChangedSampleData({
    get,
    previousVersion: flowVersion,
    refreshedFlow: serverFlow,
  }).catch(() => undefined);
  return true;
}

async function refreshChangedSampleData({
  get,
  previousVersion,
  refreshedFlow,
}: {
  get: StoreApi<BuilderState>['getState'];
  previousVersion: FlowVersion;
  refreshedFlow: PopulatedFlow;
}): Promise<void> {
  const changedSteps = flowStructureUtil
    .getAllSteps(refreshedFlow.version.trigger)
    .filter((step) => hasSampleDataChanged({ step, previousVersion }));
  await Promise.all(
    changedSteps.map((step) =>
      refreshStepSampleData({ get, flow: refreshedFlow, step }),
    ),
  );
}

function hasSampleDataChanged({
  step,
  previousVersion,
}: {
  step: FlowAction | FlowTrigger;
  previousVersion: FlowVersion;
}): boolean {
  return !deepEquals({
    a: flowStructureUtil.getStep(step.name, previousVersion.trigger)?.settings
      .sampleData,
    b: step.settings.sampleData,
  });
}

async function refreshStepSampleData({
  get,
  flow,
  step,
}: {
  get: StoreApi<BuilderState>['getState'];
  flow: PopulatedFlow;
  step: FlowAction | FlowTrigger;
}): Promise<void> {
  const request = {
    flowId: flow.id,
    flowVersionId: flow.version.id,
    stepName: step.name,
    projectId: flow.projectId,
  };
  const inputFileId = step.settings.sampleData?.sampleDataInputFileId;
  const outputFileId = step.settings.sampleData?.sampleDataFileId;
  const [output, input] = await Promise.all([
    tryCatch(async () =>
      selectedOutputSchema.isManagedStep(step) && isNil(outputFileId)
        ? undefined
        : sampleDataApi.get({ ...request, type: SampleDataFileType.OUTPUT }),
    ),
    tryCatch(async () =>
      isNil(inputFileId)
        ? undefined
        : sampleDataApi.get({ ...request, type: SampleDataFileType.INPUT }),
    ),
  ]);
  const { flowVersion, setSampleDataLocally } = get();
  const shownStep = flowStructureUtil.getStep(step.name, flowVersion.trigger);
  if (
    flowVersion.id !== flow.version.id ||
    !shownStep ||
    (selectedOutputSchema.isManagedStep(step) &&
      (get().isStepBeingTested(step.name) ||
        step.lastUpdatedDate !== shownStep.lastUpdatedDate)) ||
    selectedOutputSchema.compare({ previous: step, current: shownStep }) !==
      'unchanged' ||
    !deepEquals({
      a: shownStep.settings.sampleData,
      b: step.settings.sampleData,
    })
  ) {
    return;
  }
  if (output.error === null) {
    setSampleDataLocally({
      stepName: step.name,
      type: 'output',
      value: output.data,
    });
  }
  if (input.error === null) {
    setSampleDataLocally({
      stepName: step.name,
      type: 'input',
      value: input.data,
    });
  }
}

async function waitForPendingEditsToSave({
  flowUpdatesQueue,
  flowUpdatesDebounce,
}: {
  flowUpdatesQueue: PromiseQueue;
  flowUpdatesDebounce: KeyedDebounce;
}): Promise<void> {
  await flowUpdatesDebounce.whenEmpty();
  await tryCatch(() => flowUpdatesQueue.drain());
  if (hasPendingEdits({ flowUpdatesQueue, flowUpdatesDebounce })) {
    return waitForPendingEditsToSave({ flowUpdatesQueue, flowUpdatesDebounce });
  }
}

function hasPendingEdits({
  flowUpdatesQueue,
  flowUpdatesDebounce,
}: {
  flowUpdatesQueue: PromiseQueue;
  flowUpdatesDebounce: KeyedDebounce;
}): boolean {
  return !flowUpdatesDebounce.isEmpty() || !flowUpdatesQueue.isIdle();
}

function saveOperation({
  flowId,
  operation,
}: {
  flowId: string;
  operation: FlowOperationRequest;
}): Promise<PopulatedFlow> {
  return sendWithRetries({
    send: () => failAfterTimeout(() => flowsApi.update(flowId, operation)),
    retryDelaysMs: IDEMPOTENT_OPERATION_TYPES.includes(operation.type)
      ? SAVE_RETRY_DELAYS_MS
      : [],
  });
}

async function sendWithRetries({
  send,
  retryDelaysMs,
}: {
  send: () => Promise<PopulatedFlow>;
  retryDelaysMs: number[];
}): Promise<PopulatedFlow> {
  const { data: savedFlow, error } = await tryCatch(send);
  if (error === null) {
    return savedFlow;
  }
  const [delayMs, ...laterDelaysMs] = retryDelaysMs;
  if (isNil(delayMs) || !isTransientSaveError(error)) {
    throw error;
  }
  await wait(delayMs);
  return sendWithRetries({ send, retryDelaysMs: laterDelaysMs });
}

async function failAfterTimeout<T>(send: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new AxiosError(
            `timeout of ${FLOW_REQUEST_TIMEOUT_MS}ms exceeded`,
            AxiosError.ETIMEDOUT,
          ),
        ),
      FLOW_REQUEST_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([send(), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

function isTransientSaveError(error: unknown) {
  if (!api.isError(error)) {
    return false;
  }
  if (isNil(error.response)) {
    return true;
  }
  const { status } = error.response;
  return (
    status === api.httpStatus.RequestTimeout ||
    status === api.httpStatus.TooManyRequests ||
    status >= api.httpStatus.InternalServerError
  );
}

function showFailedSaveToast(error: unknown) {
  toast.error(t('Your change was not saved'), {
    id: 'failed-flow-save',
    description:
      api.serverErrorMessage(error) ??
      t('The builder now shows the last saved version of the flow.'),
  });
}

/**Because the server creates the sample data files ids and we need to update the local flow version with the new sample data files ids so when an update happens again in the future it doesn't get unset */
const handleUpdatingSampleDataForStepLocallyAfterServerUpdate = ({
  operation,
  editedStepName,
  sentVersion,
  localFlowVersion,
  updatedFlowVersion,
}: {
  operation: FlowOperationRequest;
  editedStepName?: string;
  sentVersion: FlowVersion;
  localFlowVersion: FlowVersion;
  updatedFlowVersion: FlowVersion;
}) => {
  const stepName =
    operation.type === FlowOperationType.SAVE_SAMPLE_DATA
      ? operation.request.stepName
      : editedStepName;
  if (isNil(stepName)) {
    return localFlowVersion;
  }
  const localStep = flowStructureUtil.getStep(
    stepName,
    localFlowVersion.trigger,
  );
  const updatedStep = flowStructureUtil.getStep(
    stepName,
    updatedFlowVersion.trigger,
  );
  if (
    !localStep ||
    !updatedStep ||
    (selectedOutputSchema.isManagedStep(localStep) &&
      flowStructureUtil.getStep(stepName, sentVersion.trigger)
        ?.lastUpdatedDate !== localStep.lastUpdatedDate) ||
    selectedOutputSchema.compare({
      previous: updatedStep,
      current: localStep,
    }) !== 'unchanged'
  ) {
    return localFlowVersion;
  }
  return flowOperations.apply(localFlowVersion, {
    type: FlowOperationType.UPDATE_SAMPLE_DATA_INFO,
    request: {
      stepName,
      sampleDataSettings: updatedStep.settings.sampleData,
    },
  });
};

function reconcileMappingValidity({
  current,
  server,
  stillCurrent,
}: {
  current: FlowVersion;
  server: FlowVersion;
  stillCurrent: boolean;
}): FlowVersion {
  if (!stillCurrent || !server.trigger) return current;
  const steps = flowStructureUtil.getAllSteps(current.trigger);
  if (!steps.some(selectedOutputSchema.isManagedStep)) return current;
  const validity = new Map(
    flowStructureUtil
      .getAllSteps(server.trigger)
      .map((step) => [step.name, step.valid]),
  );
  if (
    current.valid === server.valid &&
    steps.every((step) => step.valid === validity.get(step.name))
  )
    return current;
  return flowStructureUtil.transferFlow(
    { ...current, valid: server.valid },
    (step) => ({
      ...step,
      valid: validity.get(step.name) ?? step.valid,
    }),
  );
}

function reconcileSamples({
  state,
  version,
}: {
  state: BuilderState;
  version: FlowVersion;
}) {
  const previous = state.flowVersion;
  const outputSampleData = reconcileOutputSamples({
    samples: state.outputSampleData,
    previous,
    current: version,
  });
  const inputSampleData = { ...state.inputSampleData };
  const apiTestInfo = { ...state.apiTestInfo };
  const errorLogs = { ...state.errorLogs };
  const current = new Map(
    flowStructureUtil
      .getAllSteps(version.trigger)
      .map((step) => [step.name, step]),
  );
  for (const old of flowStructureUtil.getAllSteps(previous.trigger)) {
    const step = current.get(old.name);
    if (
      !step ||
      selectedOutputSchema.apiRequestChanged({
        previous: old,
        current: step,
      }) ||
      old.settings.sampleData?.sampleDataInputFileId !==
        step.settings.sampleData?.sampleDataInputFileId
    ) {
      delete inputSampleData[old.name];
    }
    if (!step) delete outputSampleData[old.name];
    if (
      (selectedOutputSchema.isApiStep(old) ||
        selectedOutputSchema.isApiStep(step)) &&
      (previous.id !== version.id ||
        old.lastUpdatedDate !== step?.lastUpdatedDate ||
        old.settings.sampleData?.sampleDataFileId !==
          step?.settings.sampleData?.sampleDataFileId ||
        selectedOutputSchema.compare({ previous: old, current: step }) !==
          'unchanged')
    ) {
      delete apiTestInfo[old.name];
      delete errorLogs[old.name];
    }
  }
  return { inputSampleData, outputSampleData, apiTestInfo, errorLogs };
}

function reconcileOutputSamples({
  samples,
  previous,
  current,
}: {
  samples: Record<string, unknown>;
  previous?: FlowVersion;
  current: FlowVersion;
}) {
  const result = { ...samples };
  const oldSteps = new Map(
    previous &&
      flowStructureUtil
        .getAllSteps(previous.trigger)
        .map((step) => [step.name, step]),
  );
  for (const step of flowStructureUtil.getAllSteps(current.trigger)) {
    const old = oldSteps.get(step.name);
    if (
      old?.settings.sampleData?.sampleDataFileId &&
      !step.settings.sampleData?.sampleDataFileId
    ) {
      delete result[step.name];
    }
    if (
      !selectedOutputSchema.isManagedStep(step) &&
      !selectedOutputSchema.isManagedStep(old)
    ) {
      continue;
    }
    const fileId = step.settings.sampleData?.sampleDataFileId;
    const retained =
      !previous ||
      (old?.settings.sampleData?.sampleDataFileId === fileId &&
        selectedOutputSchema.compare({ previous: old, current: step }) !==
          'structure');
    result[step.name] =
      fileId && retained
        ? selectedOutputSchema.filterSample({
            step,
            output: samples[step.name],
          })
        : undefined;
  }
  return result;
}

function withNewestDraft({
  flow,
  version,
}: {
  flow: PopulatedFlow;
  version: FlowVersion;
}): PopulatedFlow {
  if (
    version.state !== FlowVersionState.DRAFT ||
    version.id === flow.version.id
  ) {
    return flow;
  }
  return { ...flow, version };
}

function isSelectedStepGone({
  selectedStep,
  refreshedVersion,
}: {
  selectedStep: string | null;
  refreshedVersion: FlowVersion;
}): boolean {
  return (
    !isNil(selectedStep) &&
    isNil(flowStructureUtil.getStep(selectedStep, refreshedVersion.trigger))
  );
}

function countNoteRefreshes({
  counts,
  currentVersion,
  refreshedVersion,
}: {
  counts: Record<string, number>;
  currentVersion: FlowVersion;
  refreshedVersion: FlowVersion;
}): Record<string, number> {
  const currentContent = new Map(
    currentVersion.notes.map((note) => [note.id, note.content]),
  );
  return refreshedVersion.notes
    .filter(
      (note) =>
        currentContent.has(note.id) &&
        currentContent.get(note.id) !== note.content,
    )
    .reduce(
      (next, note) => ({ ...next, [note.id]: (next[note.id] ?? 0) + 1 }),
      counts,
    );
}

function hasSelectedStepChanged({
  selectedStep,
  currentVersion,
  refreshedVersion,
}: {
  selectedStep: string | null;
  currentVersion: FlowVersion;
  refreshedVersion: FlowVersion;
}): boolean {
  if (isNil(selectedStep)) {
    return false;
  }
  return !deepEquals({
    a: stepFormContent(
      flowStructureUtil.getStep(selectedStep, currentVersion.trigger),
    ),
    b: stepFormContent(
      flowStructureUtil.getStep(selectedStep, refreshedVersion.trigger),
    ),
  });
}

function haveSelectedStepBranchesChanged({
  selectedStep,
  currentVersion,
  refreshedVersion,
}: {
  selectedStep: string | null;
  currentVersion: FlowVersion;
  refreshedVersion: FlowVersion;
}): boolean {
  if (isNil(selectedStep)) {
    return false;
  }
  return !deepEquals({
    a: routerBranches(
      flowStructureUtil.getStep(selectedStep, currentVersion.trigger),
    ),
    b: routerBranches(
      flowStructureUtil.getStep(selectedStep, refreshedVersion.trigger),
    ),
  });
}

function routerBranches(step: FlowAction | FlowTrigger | undefined) {
  if (
    step?.type !== FlowActionType.ROUTER &&
    step?.type !== FlowActionType.AI_ROUTER
  ) {
    return undefined;
  }
  return step.settings.branches;
}

function isLockedAndUnpublished(flow: PopulatedFlow): boolean {
  return (
    flow.version.state === FlowVersionState.LOCKED &&
    flow.version.id !== flow.publishedVersionId
  );
}

function stepFormContent(step: FlowAction | FlowTrigger | undefined) {
  if (isNil(step)) {
    return undefined;
  }
  const { sampleData: _, ...settings } = step.settings;
  return prune({
    type: step.type,
    displayName: step.displayName,
    skip: 'skip' in step ? step.skip : undefined,
    settings,
  });
}

type ApiOutputEdit = { editing: boolean; text?: string; failed?: boolean };

const SAVE_RETRY_DELAYS_MS = [1000, 2000, 4000];

const FLOW_REQUEST_TIMEOUT_MS = 60_000;

const IDEMPOTENT_OPERATION_TYPES = [
  FlowOperationType.UPDATE_ACTION,
  FlowOperationType.UPDATE_TRIGGER,
  FlowOperationType.UPDATE_NOTE,
  FlowOperationType.CHANGE_NAME,
  FlowOperationType.SET_SKIP_ACTION,
  FlowOperationType.UPDATE_SAMPLE_DATA_INFO,
  FlowOperationType.IMPORT_FLOW,
];
