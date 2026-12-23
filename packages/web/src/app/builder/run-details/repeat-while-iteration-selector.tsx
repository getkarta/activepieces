import {
  FlowRunStatus,
  StepOutputStatus,
  flowStructureUtil,
  isFlowRunStateTerminal,
} from '@activepieces/shared';
import { t } from 'i18next';
import { Clock3, Repeat2 } from 'lucide-react';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { RepeatWhileSelection } from '@/features/flow-runs/utils/repeat-while-run-utils';

import { useBuilderStateContext } from '../builder-hooks';

export function RepeatWhileIterationSelector({
  selection,
}: {
  selection: RepeatWhileSelection;
}) {
  const [setIndex, trigger] = useBuilderStateContext((state) => [
    state.setRepeatWhileIndex,
    state.flowVersion.trigger,
  ]);
  const { settings, output, index } = selection;
  const decision = output.returns[index];
  const pass = output.iterations[index];
  const pausedStep = Object.keys(pass).find(
    (name) => pass[name].status === StepOutputStatus.PAUSED,
  );
  const waitingFor = pausedStep ?? settings.targetStepName;
  const stepName =
    flowStructureUtil.getStep(waitingFor, trigger)?.displayName ?? waitingFor;
  const deadline = decision?.deadline;
  const isTerminal = isFlowRunStateTerminal({
    status: selection.runStatus,
    ignoreInternalError: false,
  });
  const isCurrent = index === output.iterations.length - 1;

  return (
    <section
      aria-label={t('Repeat While')}
      className="shrink-0 space-y-2 border-b bg-gray-2 px-3 py-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 font-medium text-gray-12">
          <Repeat2 className="size-4 text-accent-11" aria-hidden />
          {t('Repeat While')}
        </div>
        <span className="text-gray-11 tabular-nums">
          {t('{used} of {limit} iterations used', {
            used: output.iterationsUsed,
            limit: settings.maxIterations,
          })}
        </span>
      </div>
      <Select
        value={String(index)}
        onValueChange={(value) =>
          setIndex({ edgeId: settings.id, index: Number(value) })
        }
        disabled={output.iterations.length === 1}
      >
        <SelectTrigger
          size="sm"
          aria-label={t('Repeat While pass')}
          className="bg-panel disabled:opacity-100"
        >
          <SelectValue>{passLabel(index)}</SelectValue>
          <span className="ml-auto truncate text-xs text-gray-11">
            {output.iterations.length === 1
              ? t('1 pass started')
              : t('{total} passes started', {
                  total: output.iterations.length,
                })}
          </span>
        </SelectTrigger>
        <SelectContent>
          {output.iterations.map((_, passIndex) => (
            <SelectItem key={passIndex} value={String(passIndex)}>
              {passLabel(passIndex)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div aria-live="polite" className="space-y-1 break-words text-gray-11">
        {decision && (
          <p>
            {settings.conditions?.length
              ? t('Condition was true')
              : t('No conditions were set.')}
          </p>
        )}
        {isCurrent && (
          <p>
            {currentPassMessage({
              selection,
              stepName,
              pausedStep,
              isTerminal,
            })}
          </p>
        )}
        {deadline && (
          <div className="flex items-start gap-1.5">
            <Clock3 className="size-3.5 shrink-0" aria-hidden />
            <time dateTime={deadline}>
              {isCurrent && !isTerminal
                ? t('Scheduled for {time}', { time: formatDeadline(deadline) })
                : t('Was scheduled for {time}', {
                    time: formatDeadline(deadline),
                  })}
            </time>
          </div>
        )}
      </div>
    </section>
  );
}

function passLabel(index: number) {
  return index === 0
    ? t('Initial pass')
    : t('Iteration {number}', { number: index });
}

function currentPassMessage({
  selection,
  stepName,
  pausedStep,
  isTerminal,
}: {
  selection: RepeatWhileSelection;
  stepName: string;
  pausedStep?: string;
  isTerminal: boolean;
}) {
  const { runStatus, status, output } = selection;
  switch (output.exitReason) {
    case 'CONDITION_FALSE':
      return t('Condition was false. Continued forward.');
    case 'MAX_ITERATIONS':
      return t('Max Iterations reached. Continued forward.');
    case 'SOURCE_NOT_REACHED':
      return t('The branch with the Repeat While edge was skipped.');
  }
  if (
    status === StepOutputStatus.SUCCEEDED ||
    runStatus === FlowRunStatus.SUCCEEDED
  ) {
    return t('Completed');
  }
  if (runStatus === FlowRunStatus.CANCELED) {
    return t('Run canceled');
  }
  if (isTerminal) {
    return t('Run failed');
  }
  if (pausedStep) {
    return t('Waiting for {step}', { step: stepName });
  }
  if (status === StepOutputStatus.PAUSED) {
    return t('Waiting to repeat {step}', { step: stepName });
  }
  return t('Running');
}

function formatDeadline(deadline: string) {
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(deadline));
}
