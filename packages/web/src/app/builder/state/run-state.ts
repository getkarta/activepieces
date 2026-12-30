import {
  deepEquals,
  isNil,
  stringifyNullOrUndefined,
} from '@activepieces/core-utils';
import {
  FlowAction,
  FlowActionType,
  FlowOperationType,
  FlowRun,
  flowOperations,
  flowStructureUtil,
  FlowVersion,
  LoopStepOutput,
  REPEAT_WHILE_STEP_TYPE,
  RepeatWhileSettings,
  SampleDataFileType,
  selectedOutputSchema,
  StepOutput,
  StepRunResponse,
  TestStepProgressEvent,
  WebsocketClientEvent,
} from '@activepieces/shared';
import { t } from 'i18next';
import { Socket } from 'socket.io-client';
import { StoreApi } from 'zustand';

import { internalErrorToast } from '@/components/ui/sonner';
import { flowRunUtils } from '@/features/flow-runs';
import { repeatWhileRunUtils } from '@/features/flow-runs/utils/repeat-while-run-utils';

import { BuilderState } from '../builder-hooks';
import { defaultAgentOutput, isRunAgent } from '../test-step/agent-test-step';

export type UpdateSampleDataParams = {
  stepName: string;
  input?: unknown;
  output?: unknown;
};

export type RunState = {
  run: FlowRun | null;
  setRun: (run: FlowRun, flowVersion: FlowVersion) => void;
  clearRun: (userHasPermissionToEditFlow: boolean) => void;
  loopsIndexes: Record<string, number>;
  repeatWhileByStep: Record<string, RepeatWhileSettings>;
  setRepeatWhileIndex: (params: { edgeId: string; index: number }) => void;
  setLoopIndex: (params: {
    stepName: string;
    index: number;
    steps: Record<string, StepOutput>;
  }) => void;
  batchesIndexes: Record<string, number>;
  setBatchIndex: (params: { stepName: string; index: number }) => void;
  selectFailedStep: () => void;
  addActionTestListener: (params: {
    runId: string;
    stepName: string;
    testedVersion: FlowVersion;
    sampleRevision?: string;
  }) => void;
  removeStepTestListener: (stepName: string) => void;
  stepTestListeners: Record<string, StepTestListener | null | undefined>;
  updateSampleData: (params: UpdateSampleDataParams) => void;
  apiTestInfo: Record<
    string,
    { sampleId: string; missingPaths: string[] } | 'retest' | undefined
  >;
  errorLogs: Record<string, string | null>;
  setErrorLogs: (stepName: string, error: string | null) => void;
  getErrorLogs: (stepName: string) => string | null;
  setConsoleLogs: (stepName: string, consoleLogs: string | null) => void;
  getConsoleLogs: (stepName: string) => string | null;
  consoleLogs: Record<string, string | null>;
  removeAllStepTestsListeners: () => void;
  startTestRunSubscription: () => AbortSignal;
  abortTestRunSubscription: () => void;
  isStepBeingTested: (stepName: string) => boolean;
  /**Used to revert the sample data locally when the test is cancelled */
  revertSampleDataLocallyCallbacks: Record<string, (() => void) | undefined>;
  beforeStepTestPreparation: (step: FlowAction) => void;
};
function finishManagedTest({
  step,
  response,
  sampleRevision,
  get,
  set,
}: {
  step: FlowAction;
  response: StepRunResponse;
  sampleRevision: string;
  get: StoreApi<BuilderState>['getState'];
  set: StoreApi<BuilderState>['setState'];
}) {
  const stepName = step.name;
  const output = response.success
    ? selectedOutputSchema.filterSample({
        step,
        output: response.output,
        partial: false,
      })
    : undefined;
  const success = !isNil(output);
  const test = { revision: sampleRevision, success, input: response.input };
  if (!success) {
    get().setErrorLogs(
      stepName,
      response.standardError ||
        t('Test this step again to refresh sample values.'),
    );
    set((state) => ({
      apiTestInfo: { ...state.apiTestInfo, [stepName]: undefined },
      flowVersion: flowOperations.apply(state.flowVersion, {
        type: FlowOperationType.UPDATE_SAMPLE_DATA_INFO,
        request: {
          stepName,
          sampleDataSettings: selectedOutputSchema.withoutOutput(
            step.settings.sampleData,
          ),
        },
      }),
    }));
  }
  get().applyOperation(
    {
      type: FlowOperationType.SAVE_SAMPLE_DATA,
      request: {
        stepName,
        type: SampleDataFileType.OUTPUT,
        payload: output ?? null,
        ...(selectedOutputSchema.isApiStep(step)
          ? { stepTest: test }
          : { llmTest: test }),
      },
    },
    () => {
      const state = get();
      const saved = flowStructureUtil.getStep(
        stepName,
        state.flowVersion.trigger,
      );
      if (
        !success ||
        !saved?.settings.sampleData?.sampleDataFileId ||
        saved.lastUpdatedDate !== step.lastUpdatedDate ||
        state.isStepBeingTested(stepName) ||
        selectedOutputSchema.compare({ previous: step, current: saved }) !==
          'unchanged'
      ) {
        return;
      }
      if (selectedOutputSchema.isApiStep(saved)) {
        const sampleId = saved.settings.sampleData.sampleDataFileId;
        const missingPaths = response.testMetadata?.missingPaths ?? [];
        set((current) => ({
          apiTestInfo: {
            ...current.apiTestInfo,
            [stepName]: { sampleId, missingPaths },
          },
        }));
      }
      state.setSampleDataLocally({ stepName, type: 'output', value: output });
      state.setSampleDataLocally({
        stepName,
        type: 'input',
        value: response.input,
      });
    },
  );
}

function isCurrentManagedTest({
  testedVersion,
  current,
  stepName,
}: {
  testedVersion: FlowVersion;
  current: FlowVersion;
  stepName: string;
}) {
  const previous = flowStructureUtil.getStep(stepName, testedVersion.trigger);
  const step = flowStructureUtil.getStep(stepName, current.trigger);
  if (
    !selectedOutputSchema.isManagedStep(previous) &&
    !selectedOutputSchema.isManagedStep(step)
  ) {
    return true;
  }
  return (
    testedVersion.id === current.id &&
    previous?.lastUpdatedDate === step?.lastUpdatedDate &&
    deepEquals({ a: previous?.settings, b: step?.settings })
  );
}

type RunStateInitialState = {
  run: FlowRun | null;
  flowVersion: FlowVersion;
  socket: Socket;
};
type StepTestListener = {
  onProgress: (response: TestStepProgressEvent) => void;
  onFinish: (response: StepRunResponse) => void;
  error: (error: any) => void;
};
export const createRunState = (
  initialState: RunStateInitialState,
  get: StoreApi<BuilderState>['getState'],
  set: StoreApi<BuilderState>['setState'],
): RunState => {
  let testRunAbortController: AbortController | null = null;
  return {
    revertSampleDataLocallyCallbacks: {},
    run: initialState.run,
    repeatWhileByStep: initialState.run
      ? repeatWhileRunUtils.indexByStep(initialState.flowVersion.trigger)
      : {},
    setRepeatWhileIndex: ({ edgeId, index }) =>
      set((state) => {
        const edge = state.run?.steps?.[edgeId];
        if (
          edge?.type !== REPEAT_WHILE_STEP_TYPE ||
          !Number.isInteger(index) ||
          !edge.output?.iterations[index]
        ) {
          return state;
        }
        return {
          loopsIndexes: { ...state.loopsIndexes, [edgeId]: index },
          userManuallySelectedStepDuringRun: true,
        };
      }),
    batchesIndexes: {},
    setBatchIndex: ({ stepName, index }) =>
      set((state) => {
        if (state.batchesIndexes[stepName] === index) {
          return state;
        }
        const loopNamesInBatch = flowStructureUtil
          .getAllChildSteps(
            flowStructureUtil.getStepOrThrow(
              stepName,
              state.flowVersion.trigger,
            ),
          )
          .filter((step) => step.type === FlowActionType.LOOP_ON_ITEMS)
          .map((step) => step.name);
        return {
          batchesIndexes: { ...state.batchesIndexes, [stepName]: index },
          loopsIndexes: Object.fromEntries(
            Object.entries(state.loopsIndexes).filter(
              ([loopName]) => !loopNamesInBatch.includes(loopName),
            ),
          ),
          userManuallySelectedStepDuringRun:
            state.userManuallySelectedStepDuringRun || !isNil(state.run),
        };
      }),
    loopsIndexes:
      initialState.run && initialState.run.steps
        ? flowRunUtils.pinLoopsToIterationsWithFailedStep(initialState.run, {})
        : {},
    setRun: async (run: FlowRun, flowVersion: FlowVersion) =>
      set((state) => {
        get().removeAllStepTestsListeners();
        const isNewRun = state.run?.id !== run.id;
        const loopsIndexes = flowRunUtils.pinLoopsToIterationsWithFailedStep(
          run,
          state.loopsIndexes,
          {
            liveFollowPaused:
              !isNewRun && state.userManuallySelectedStepDuringRun,
          },
        );
        return {
          loopsIndexes,
          repeatWhileByStep:
            isNewRun || flowVersion.trigger !== state.flowVersion.trigger
              ? repeatWhileRunUtils.indexByStep(flowVersion.trigger)
              : state.repeatWhileByStep,
          batchesIndexes: isNewRun ? {} : state.batchesIndexes,
          run,
          flowVersion,
          readonly: true,
          userManuallySelectedStepDuringRun: isNewRun
            ? false
            : state.userManuallySelectedStepDuringRun,
          isStepDataPanelOpen: isNewRun ? true : state.isStepDataPanelOpen,
        };
      }),
    selectFailedStep: () => {
      const { run, selectStepByName } = get();
      if (isNil(run) || isNil(run.failedStep)) {
        return;
      }
      set((state) => ({
        loopsIndexes: flowRunUtils.pinLoopsToIterationsWithFailedStep(
          run,
          state.loopsIndexes,
        ),
      }));
      selectStepByName(run.failedStep.name);
    },
    clearRun: (userHasPermissionToEditFlow: boolean) =>
      set({
        run: null,
        repeatWhileByStep: {},
        readonly: !userHasPermissionToEditFlow,
        loopsIndexes: {},
        batchesIndexes: {},
        selectedBranchIndex: null,
        userManuallySelectedStepDuringRun: false,
        isStepDataPanelOpen: false,
      }),
    setLoopIndex: ({ stepName, index, steps }) => {
      set((state) => {
        const parentLoop = flowStructureUtil.getStepOrThrow(
          stepName,
          state.flowVersion.trigger,
        );
        if (parentLoop.type !== FlowActionType.LOOP_ON_ITEMS) {
          console.error(
            `Trying to set loop index for a step that is not a loop: ${stepName}`,
          );
          return state;
        }
        const childLoops = flowStructureUtil
          .getAllChildSteps(parentLoop)
          .filter((c) => c.type === FlowActionType.LOOP_ON_ITEMS)
          .filter((c) => c.name !== stepName);
        const loopsIndexes = { ...state.loopsIndexes };

        loopsIndexes[stepName] = index;

        childLoops.forEach((childLoop) => {
          const childLoopOutput = flowRunUtils.extractStepOutput(
            childLoop.name,
            loopsIndexes,
            steps,
          ) as LoopStepOutput | undefined;

          if (isNil(childLoopOutput) || isNil(childLoopOutput.output)) {
            loopsIndexes[childLoop.name] = 0;
          } else {
            loopsIndexes[childLoop.name] = Math.max(
              Math.min(
                loopsIndexes[childLoop.name],
                childLoopOutput.output.iterations.length - 1,
              ),
              0,
            );
          }
        });
        return {
          loopsIndexes,
          userManuallySelectedStepDuringRun:
            state.userManuallySelectedStepDuringRun || !isNil(state.run),
        };
      });
    },
    addActionTestListener: ({
      runId,
      stepName,
      testedVersion,
      sampleRevision,
    }) => {
      const step = flowStructureUtil.getStep(stepName, testedVersion.trigger);
      const managed = selectedOutputSchema.isManagedStep(step);
      const isCurrent = () =>
        isCurrentManagedTest({
          testedVersion,
          current: get().flowVersion,
          stepName,
        });
      const promptForRetest = () => {
        const current = get().flowVersion;
        const active = flowStructureUtil.getStep(stepName, current.trigger);
        if (
          current.id === testedVersion.id &&
          selectedOutputSchema.isManagedStep(active) &&
          !(
            selectedOutputSchema.isApiStep(active) &&
            active.settings.sampleData?.sampleDataFileId
          )
        ) {
          get().setErrorLogs(
            stepName,
            t('Test this step again to refresh sample values.'),
          );
        }
      };
      if (!isCurrent() || (managed && !sampleRevision)) {
        promptForRetest();
        return;
      }
      if (isNil(step) || !flowStructureUtil.isAction(step?.type)) {
        console.error(`Step ${stepName} not found or is not an action`);
        return;
      }
      const socket = initialState.socket;
      get().beforeStepTestPreparation(step);
      const handleStepFinished = (response: StepRunResponse) => {
        if (
          response.runId === runId &&
          get().stepTestListeners[stepName]?.onFinish === handleStepFinished
        ) {
          get().removeStepTestListener(stepName);
          if (!isCurrent()) {
            promptForRetest();
            return;
          }
          if (managed && sampleRevision) {
            finishManagedTest({ step, response, sampleRevision, get, set });
            return;
          }
          if (response.success) {
            get().updateSampleData({
              stepName: stepName,
              output: response.output,
              input: response.input,
            });
          }
          if (!response.success) {
            get().setErrorLogs(
              stepName,
              response.standardError === '' ? null : response.standardError,
            );
            set((state) => {
              const failedStep = flowStructureUtil.getStep(
                stepName,
                state.flowVersion.trigger,
              );
              return {
                flowVersion: flowOperations.apply(state.flowVersion, {
                  type: FlowOperationType.UPDATE_SAMPLE_DATA_INFO,
                  request: {
                    stepName,
                    sampleDataSettings: failedStep?.settings.sampleData ?? {},
                  },
                }),
              };
            });
          }
          if (step.type === FlowActionType.CODE) {
            get().setConsoleLogs(
              stepName,
              response.standardOutput === '' ? null : response.standardOutput,
            );
          }
        }
      };
      const handleError = (error: unknown) => {
        if (get().stepTestListeners[stepName]?.onFinish !== handleStepFinished)
          return;
        get().removeStepTestListener(stepName);
        get().revertSampleDataLocallyCallbacks[stepName]?.();
        console.error(error);
        internalErrorToast();
      };
      socket.on(WebsocketClientEvent.TEST_STEP_FINISHED, handleStepFinished);
      socket.on('error', handleError);
      // Each update carries the whole output, so one that arrives late must not undo a newer one.
      let lastSequence = 0;
      const handleOnProgress = (response: TestStepProgressEvent) => {
        const sequence = response.sequence ?? 0;
        if (
          managed ||
          response.runId !== runId ||
          !response.output ||
          sequence < lastSequence
        ) {
          return;
        }
        lastSequence = sequence;
        get().setSampleDataLocally({
          stepName: stepName,
          type: 'output',
          value: response.output,
        });
      };
      socket.on(WebsocketClientEvent.TEST_STEP_PROGRESS, handleOnProgress);
      set((state) => ({
        stepTestListeners: {
          ...state.stepTestListeners,
          [stepName]: {
            onProgress: handleOnProgress,
            onFinish: handleStepFinished,
            error: handleError,
          },
        },
      }));
    },
    removeStepTestListener: (stepName: string) => {
      set((state) => {
        const socket = initialState.socket;
        const listeners = state.stepTestListeners[stepName];
        if (listeners) {
          socket.off(
            WebsocketClientEvent.TEST_STEP_FINISHED,
            listeners.onFinish,
          );
          socket.off(
            WebsocketClientEvent.TEST_STEP_PROGRESS,
            listeners.onProgress,
          );
          socket.off('error', listeners.error);
        }
        const stepTestListeners = { ...state.stepTestListeners };
        stepTestListeners[stepName] = null;
        return {
          stepTestListeners,
        };
      });
    },
    stepTestListeners: {},
    updateSampleData: ({ stepName, input, output }: UpdateSampleDataParams) => {
      const { setSampleDataLocally, applyOperation, flowVersion } = get();
      const step = flowStructureUtil.getStep(stepName, flowVersion.trigger);
      if (isNil(step)) {
        console.error(`Step ${stepName} not found`);
        internalErrorToast();
        return;
      }

      set((state) => {
        // only update the last test date
        return {
          flowVersion: flowOperations.apply(state.flowVersion, {
            type: FlowOperationType.UPDATE_SAMPLE_DATA_INFO,
            request: {
              stepName: step.name,
              sampleDataSettings: step.settings.sampleData ?? {},
            },
          }),
        };
      });

      setSampleDataLocally({
        stepName: step.name,
        type: 'output',
        value: output,
      });
      const payload = isNil(output) ? stringifyNullOrUndefined(output) : output;
      applyOperation({
        type: FlowOperationType.SAVE_SAMPLE_DATA,
        request: {
          stepName: step.name,
          payload,
          type: SampleDataFileType.OUTPUT,
        },
      });
      if (!isNil(input)) {
        setSampleDataLocally({
          stepName: step.name,
          type: 'input',
          value: input,
        });
        applyOperation({
          type: FlowOperationType.SAVE_SAMPLE_DATA,
          request: {
            stepName: step.name,
            payload: input,
            type: SampleDataFileType.INPUT,
          },
        });
      }
    },
    setErrorLogs: (stepName: string, error: string | null) => {
      set((state) => {
        return {
          errorLogs: {
            ...state.errorLogs,
            [stepName]: error,
          },
        };
      });
    },
    getErrorLogs: (stepName: string) => {
      return get().errorLogs[stepName] ?? null;
    },
    apiTestInfo: {},
    errorLogs: {},
    setConsoleLogs: (stepName: string, consoleLogs: string | null) => {
      set((state) => {
        return {
          consoleLogs: {
            ...state.consoleLogs,
            [stepName]: consoleLogs,
          },
        };
      });
    },
    getConsoleLogs: (stepName: string) => {
      return get().consoleLogs[stepName] ?? null;
    },
    consoleLogs: {},
    removeAllStepTestsListeners: () => {
      const stepTestListeners = get().stepTestListeners;
      Object.keys(stepTestListeners).forEach((stepName) => {
        get().removeStepTestListener(stepName);
      });
    },
    startTestRunSubscription: () => {
      testRunAbortController?.abort();
      testRunAbortController = new AbortController();
      return testRunAbortController.signal;
    },
    abortTestRunSubscription: () => {
      testRunAbortController?.abort();
      testRunAbortController = null;
    },
    isStepBeingTested: (stepName: string) => {
      return !isNil(get().stepTestListeners[stepName]);
    },
    beforeStepTestPreparation: (step: FlowAction) => {
      const stepName = step.name;
      get().removeStepTestListener(stepName);
      const currentSampleData = get().outputSampleData[stepName];
      const currentErrorLogs = get().errorLogs[stepName];
      const currentConsoleLogs = get().consoleLogs[stepName];
      const currentSampleDataInput = get().inputSampleData[stepName];
      if (isRunAgent(step)) {
        get().setSampleDataLocally({
          stepName: stepName,
          type: 'output',
          value: defaultAgentOutput,
        });
      } else {
        get().setSampleDataLocally({
          stepName: stepName,
          type: 'output',
          value: null,
        });
      }
      get().setErrorLogs(stepName, null);
      get().setConsoleLogs(stepName, null);
      get().setSampleDataLocally({
        stepName: stepName,
        type: 'input',
        value: null,
      });
      const testedVersion = get().flowVersion;
      const revertSampleDataLocallyCallback = () => {
        if (
          !isCurrentManagedTest({
            testedVersion,
            current: get().flowVersion,
            stepName,
          })
        ) {
          return;
        }
        get().setSampleDataLocally({
          stepName: stepName,
          type: 'output',
          value: currentSampleData,
        });
        get().setSampleDataLocally({
          stepName: stepName,
          type: 'input',
          value: currentSampleDataInput,
        });
        get().setErrorLogs(stepName, currentErrorLogs);
        get().setConsoleLogs(stepName, currentConsoleLogs);
        set((state) => {
          return {
            revertSampleDataLocallyCallbacks: {
              ...state.revertSampleDataLocallyCallbacks,
              [stepName]: undefined,
            },
          };
        });
      };
      set((state) => {
        return {
          revertSampleDataLocallyCallbacks: {
            ...state.revertSampleDataLocallyCallbacks,
            [stepName]: revertSampleDataLocallyCallback,
          },
        };
      });
    },
  };
};
