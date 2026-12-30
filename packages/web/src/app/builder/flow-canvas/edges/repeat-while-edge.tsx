import { REPEAT_WHILE_STEP_TYPE } from '@activepieces/shared';
import { BaseEdge, EdgeLabelRenderer, EdgeProps } from '@xyflow/react';
import { t } from 'i18next';
import { Clock3, Repeat2 } from 'lucide-react';

import { useBuilderStateContext } from '@/app/builder/builder-hooks';
import { TextWithTooltip } from '@/components/custom/text-with-tooltip';
import { Button } from '@/components/ui/button';

import { ApRepeatWhileEdge } from '../utils/types';

export function RepeatWhileEdge({
  id,
  source,
  data,
}: EdgeProps<ApRepeatWhileEdge>) {
  const [openRepeatWhile, canEdit, selectStep, setPanelOpen, edge] =
    useBuilderStateContext((state) => [
      state.openRepeatWhile,
      state.repeatWhileEnabled && !state.readonly,
      state.selectStepByName,
      state.setStepDataPanelOpen,
      state.run?.steps?.[state.repeatWhileByStep[source]?.id],
    ]);
  const history =
    edge?.type === REPEAT_WHILE_STEP_TYPE ? edge.output : undefined;
  const description = t('Repeat While from {source} to {target}', {
    source: data.sourceName,
    target: data.targetName,
  });
  const stroke = 'var(--accent-10)';
  return (
    <>
      <BaseEdge
        id={id}
        path={data.path}
        style={{ stroke, strokeDasharray: '6 4', strokeWidth: 2 }}
      />
      <path
        d={data.arrow}
        fill="none"
        stroke={stroke}
        strokeWidth={2}
        strokeLinecap="round"
      />
      <EdgeLabelRenderer>
        <Button
          type="button"
          className="nodrag nopan pointer-events-auto absolute max-w-46 rounded-full border-accent-7 text-accent-11 shadow-sm"
          variant="outline"
          size={data.compact ? 'icon-sm' : 'sm'}
          style={{
            transform: `translate(-50%, -50%) translate(${data.label.x}px, ${data.label.y}px)`,
          }}
          aria-label={description}
          title={description}
          disabled={!canEdit && !history}
          onClick={(event) => {
            event.stopPropagation();
            if (history) {
              selectStep(source);
              setPanelOpen(true);
              return;
            }
            openRepeatWhile({ sourceStepName: source });
          }}
        >
          {history && data.hasDelay ? (
            <Clock3 aria-label={t('Delay Before Iteration')} />
          ) : (
            <Repeat2 aria-hidden />
          )}
          {!data.compact && (
            <>
              <TextWithTooltip tooltipMessage={description}>
                <span className="min-w-0 truncate">{t('Repeat While')}</span>
              </TextWithTooltip>
              <span className="rounded-full bg-accent-3 px-1.5 text-xs tabular-nums">
                {history
                  ? `${history.iterationsUsed}/${data.maxIterations}`
                  : data.maxIterations}
              </span>
              {!history && data.hasDelay && (
                <Clock3 aria-label={t('Delay Before Iteration')} />
              )}
            </>
          )}
        </Button>
      </EdgeLabelRenderer>
    </>
  );
}
