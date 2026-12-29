import { flowStructureUtil, FlowTrigger } from '@activepieces/shared';

export function getAvailableSteps({
  trigger,
  selectedStep,
  includeSource,
}: {
  trigger?: FlowTrigger;
  selectedStep: string;
  includeSource: boolean;
}) {
  if (!selectedStep || !trigger) {
    return [];
  }
  const path = flowStructureUtil.findPathToStep(trigger, selectedStep);
  if (!includeSource) {
    return path;
  }
  const skipped = flowStructureUtil.getSkippedStepNames({ trigger });
  const available = path.filter((step) => !skipped.has(step.name));
  const source = flowStructureUtil.getStep(selectedStep, trigger);
  return source && !skipped.has(source.name)
    ? [
        ...available,
        {
          ...source,
          dfsIndex: flowStructureUtil.getStepNumber(trigger, selectedStep) - 1,
        },
      ]
    : available;
}
