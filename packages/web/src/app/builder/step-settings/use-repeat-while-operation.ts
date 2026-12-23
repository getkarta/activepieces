import {
  FlowAction,
  flowStructureUtil,
  RepeatWhileSettings,
} from '@activepieces/shared';
import deepEqual from 'deep-equal';
import { t } from 'i18next';
import { toast } from 'sonner';

import { BuilderStore, useBuilderStore } from '@/app/builder/builder-hooks';
import { repeatWhile } from '@/app/builder/repeat-while';

export function useRepeatWhileOperation(source: FlowAction) {
  const store = useBuilderStore();

  return (settings?: RepeatWhileSettings) => {
    const {
      flowVersion,
      applyOperation,
      removeStepSelection,
      readonly,
      repeatWhileEnabled,
    } = store.getState();
    const previous = source.repeatWhile;
    const edgeId = settings?.id ?? previous?.id;
    if (!edgeId || readonly || !repeatWhileEnabled) {
      return;
    }
    const edge = { sourceStepName: source.name, edgeId };
    const operation = repeatWhile.operation({ ...edge, settings });
    applyOperation(operation, () => {
      toast.success(
        settings ? t('Repeat While saved') : t('Repeat While removed'),
        {
          position: 'bottom-left',
          action: {
            label: t('Undo'),
            onClick: () =>
              undoRepeatWhile({
                store,
                flowId: flowVersion.flowId,
                source,
                settings,
                edgeId,
              }),
          },
        },
      );
    });
    removeStepSelection();
  };
}

function undoRepeatWhile({
  store,
  flowId,
  source,
  settings,
  edgeId,
}: {
  store: BuilderStore;
  flowId: string;
  source: FlowAction;
  settings?: RepeatWhileSettings;
  edgeId: string;
}) {
  const { flowVersion, readonly, repeatWhileEnabled, applyOperation } =
    store.getState();
  const current = flowStructureUtil.getStep(source.name, flowVersion.trigger);
  if (
    readonly ||
    !repeatWhileEnabled ||
    flowVersion.flowId !== flowId ||
    !current ||
    !flowStructureUtil.isStepAction(current) ||
    !deepEqual(current.repeatWhile, settings, { strict: true })
  ) {
    toast.error(t('The flow has changed. This edit can no longer be undone.'));
    return;
  }
  applyOperation(
    repeatWhile.operation({
      sourceStepName: source.name,
      edgeId,
      settings: source.repeatWhile,
    }),
  );
}
