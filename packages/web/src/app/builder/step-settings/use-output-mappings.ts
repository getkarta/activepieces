import { LocalesEnum } from '@activepieces/core-utils';
import {
  PieceMetadataModel,
  PiecePropertyMap,
} from '@activepieces/pieces-framework';
import {
  FlowActionType,
  flowStructureUtil,
  FlowVersion,
  OutputMappingIssue,
  outputReferenceValidator,
  MappingProperties,
  PieceAction,
  PieceAudienceFilter,
  selectedOutputSchema,
  Step,
} from '@activepieces/shared';
import { useQueries } from '@tanstack/react-query';
import { useMemo } from 'react';

import { pieceQueryKey, piecesApi } from '@/features/pieces';

export function useOutputMappings({
  version,
  step,
  pieceModel,
}: {
  version: FlowVersion;
  step: Step;
  pieceModel?: PieceMetadataModel;
}) {
  const { trigger } = version;
  const recipients = useMemo(() => {
    if (!selectedOutputSchema.isLlmStep(step)) return [];
    return outputReferenceValidator
      .inspect({ trigger })
      .consumers.filter((item) => item.name !== step.name);
  }, [trigger, step]);
  const pieces = useMemo(
    () =>
      new Map(
        recipients.map(({ settings }) => {
          const params = {
            name: settings.pieceName,
            version: settings.pieceVersion,
            audience: PieceAudienceFilter.ALL,
            locale: LocalesEnum.ENGLISH,
          };
          return [JSON.stringify(pieceQueryKey(params)), params];
        }),
      ),
    [recipients],
  );
  const queries = useQueries({
    queries: Array.from(pieces.values(), (params) => ({
      queryKey: pieceQueryKey(params),
      queryFn: () => piecesApi.get(params),
      staleTime: Infinity,
    })),
  });
  const properties = new Map<string, PiecePropertyMap>();
  const models = new Map(
    Array.from(pieces.keys(), (key, index) => [key, queries[index]?.data]),
  );
  for (const { name, settings } of recipients) {
    const key = pieceQueryKey({
      name: settings.pieceName,
      version: settings.pieceVersion,
      locale: LocalesEnum.ENGLISH,
      audience: PieceAudienceFilter.ALL,
    });
    const props = models.get(JSON.stringify(key))?.actions[
      settings.actionName ?? ''
    ]?.props;
    if (props) properties.set(name, props);
  }
  if (step.type === FlowActionType.PIECE && step.settings.actionName) {
    const props = pieceModel?.actions[step.settings.actionName]?.props;
    if (props) properties.set(step.name, props);
  }
  const issues = outputReferenceValidator
    .inspect({ trigger, properties })
    .issues.filter((issue) => issue.consumer === step.name);
  return { issues, properties };
}

export function outputImpact({
  version,
  candidate,
  properties,
}: {
  version: FlowVersion;
  candidate: PieceAction;
  properties: MappingProperties;
}): OutputMappingIssue[] {
  const previous = flowStructureUtil.getStep(candidate.name, version.trigger);
  if (!selectedOutputSchema.isLlmStep(previous)) return [];
  const before = selectedOutputSchema.buildSelectedOutputSchema(previous);
  const after = selectedOutputSchema.buildSelectedOutputSchema(candidate);
  const selected = new Map(
    before?.map((field) => [field.segments[0].key, field.type]),
  );
  if (
    after?.length === selected.size &&
    after.every((field) => selected.get(field.segments[0].key) === field.type)
  ) {
    return [];
  }
  const old = outputReferenceValidator.inspect({
    trigger: version.trigger,
    properties,
  }).issues;
  const updated = flowStructureUtil.transferFlow(version, (step) =>
    step.type === FlowActionType.PIECE && step.name === candidate.name
      ? { ...step, settings: candidate.settings }
      : step,
  );
  return outputReferenceValidator
    .inspect({ trigger: updated.trigger, properties })
    .issues.filter(
      (issue) =>
        issue.source === candidate.name &&
        (issue.severity === 'warning' ||
          !old.some(
            (existing) =>
              existing.source === issue.source &&
              existing.consumer === issue.consumer &&
              existing.input === issue.input &&
              existing.field === issue.field &&
              existing.reason === issue.reason &&
              existing.actual === issue.actual,
          )),
    );
}
