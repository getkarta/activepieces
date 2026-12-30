import {
  FlowRunStatus,
  FlowTrigger,
  GenericStepOutput,
  REPEAT_WHILE_STEP_TYPE,
  RepeatWhileProgress,
  RepeatWhileSettings,
  RepeatWhileStepResult,
  StepOutput,
  StepOutputStatus,
  UpdateRunProgressRequest,
  repeatWhileValidator,
} from '@activepieces/shared';

function indexByStep(
  trigger: FlowTrigger,
): Record<string, RepeatWhileSettings> {
  const result = repeatWhileValidator.validate({ trigger, mode: 'draft' });
  if (!result.valid) {
    return {};
  }
  return Object.fromEntries(
    result.plan.regions.flatMap(({ bodyStepNames, settings }) =>
      bodyStepNames.map((name) => [name, settings]),
    ),
  );
}

function getSelection({
  settings,
  steps,
  indexes,
  runStatus,
}: SelectionParams): RepeatWhileSelection | undefined {
  if (!settings || !steps || !runStatus) {
    return undefined;
  }
  const edge = steps[settings.id];
  if (
    edge?.type !== REPEAT_WHILE_STEP_TYPE ||
    !edge.output?.iterations.length
  ) {
    return undefined;
  }
  const latest = edge.output.iterations.length - 1;
  const index = Math.min(indexes[settings.id] ?? latest, latest);
  return {
    settings,
    output: edge.output,
    status: edge.status,
    index,
    runStatus,
  };
}

function mergeProgress({
  steps,
  progress,
  step,
}: MergeParams): Record<string, StepOutput> {
  const { edgeId, pass, iterationsUsed, lastReturn, exitReason, status } =
    progress;
  const existing = steps[edgeId];
  const edge = existing?.type === REPEAT_WHILE_STEP_TYPE ? existing : undefined;
  const previous = edge?.output;
  if (
    edge?.status === StepOutputStatus.SUCCEEDED ||
    (previous &&
      (pass < previous.iterations.length - 1 ||
        iterationsUsed < previous.iterationsUsed))
  ) {
    return steps;
  }
  const iterations = [...(previous?.iterations ?? [])];
  while (iterations.length <= pass) {
    iterations.push({});
  }
  if (step && step.path[0]?.[0] === edgeId && step.path[0][1] === pass) {
    iterations[pass] = { ...iterations[pass], [step.name]: step.output };
  }
  const returns = [...(previous?.returns ?? [])];
  if (lastReturn) {
    returns[lastReturn.iteration - 1] = lastReturn;
  }
  const updated = new GenericStepOutput<
    typeof REPEAT_WHILE_STEP_TYPE,
    RepeatWhileStepResult
  >({
    type: REPEAT_WHILE_STEP_TYPE,
    status,
    input: null,
    output: { iterationsUsed, iterations, returns, exitReason },
  });
  return { ...steps, [edgeId]: updated };
}

export const repeatWhileRunUtils = { indexByStep, getSelection, mergeProgress };

type MergeParams = {
  steps: Record<string, StepOutput>;
  progress: RepeatWhileProgress;
  step: UpdateRunProgressRequest['step'];
};

type SelectionParams = {
  settings?: RepeatWhileSettings;
  steps?: Record<string, StepOutput>;
  indexes: Record<string, number>;
  runStatus?: FlowRunStatus;
};

export type RepeatWhileSelection = {
  settings: RepeatWhileSettings;
  output: RepeatWhileStepResult;
  status: StepOutputStatus;
  index: number;
  runStatus: FlowRunStatus;
};
