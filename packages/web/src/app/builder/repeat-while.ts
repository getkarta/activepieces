import {
  FlowAction,
  FlowOperationRequest,
  FlowOperationType,
  flowStructureUtil,
  FlowTrigger,
  FlowVersion,
  RepeatWhileSettings,
  RepeatWhileValidationError,
  repeatWhileValidator,
} from '@activepieces/shared';
import { t } from 'i18next';

function defaultSettings({
  source,
  trigger,
  targetStepName,
}: {
  source: FlowAction;
  trigger: FlowTrigger;
  targetStepName?: string | null;
}): RepeatWhileSettings {
  if (source.repeatWhile) {
    return {
      ...source.repeatWhile,
      conditions: source.repeatWhile.conditions ?? [],
      targetStepName: targetStepName ?? source.repeatWhile.targetStepName,
    };
  }
  const reserved = new Set(
    flowStructureUtil.getReservedStepNames(
      flowStructureUtil.getAllSteps(trigger),
    ),
  );
  let number = 1;
  while (reserved.has(`repeat-while-${number}`)) {
    number++;
  }
  return {
    id: `repeat-while-${number}`,
    targetStepName: targetStepName ?? '',
    maxIterations: 3,
    conditions: [],
    delayBeforeIteration: { type: 'NONE' },
  };
}

function validationMessage(reason: RepeatWhileValidationError['code']): string {
  switch (reason) {
    case 'OVERLAPPING_REGIONS':
      return t('Repeat While edges cannot overlap or nest inside each other.');
    case 'LOOP_BOUNDARY':
      return t('Repeat While cannot run inside or across a loop or batch.');
    case 'SOURCE_DISABLED':
    case 'TARGET_DISABLED':
      return t('Enable both steps before connecting them.');
    case 'TRIGGER_TARGET':
    case 'TARGET_NOT_FOUND':
    case 'SELF_LINK':
    case 'TARGET_NOT_UPSTREAM':
      return t('Choose an earlier action on the same execution path.');
    case 'INVALID_DELAY':
      return t(
        'Enter a positive duration, a timestamp with a time zone, or a step output.',
      );
    case 'INVALID_EXPRESSION':
    case 'UNAVAILABLE_REFERENCE':
      return t(
        'Use a valid expression with outputs available after the source step.',
      );
    case 'INCOMPLETE_CONDITIONS':
      return t('Incomplete condition');
    default:
      return t('Check the Repeat While settings and try again.');
  }
}

function validateSettings({
  version,
  sourceStepName,
  settings,
  mode,
}: {
  version: FlowVersion;
  sourceStepName: string;
  settings: RepeatWhileSettings;
  mode: 'draft' | 'publish';
}): string | undefined {
  const { trigger } = flowStructureUtil.transferFlow(version, (step) =>
    step.name === sourceStepName ? { ...step, repeatWhile: settings } : step,
  );
  const result = repeatWhileValidator.validate({ trigger, mode });
  return result.valid ? undefined : validationMessage(result.error.code);
}

function operation({
  sourceStepName,
  edgeId,
  settings,
}: {
  sourceStepName: string;
  edgeId: string;
  settings?: RepeatWhileSettings;
}): FlowOperationRequest {
  return settings
    ? {
        type: FlowOperationType.UPSERT_REPEAT_WHILE_EDGE,
        request: { sourceStepName, settings },
      }
    : {
        type: FlowOperationType.DELETE_REPEAT_WHILE_EDGE,
        request: { sourceStepName, edgeId },
      };
}

export const repeatWhile = {
  defaultSettings,
  validationMessage,
  validateSettings,
  operation,
};
