import { FlowAction, flowStructureUtil } from '@activepieces/shared';
import { t } from 'i18next';
import { Repeat2 } from 'lucide-react';
import { PointerEvent, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { useBuilderStore } from '@/app/builder/builder-hooks';
import { repeatWhile } from '@/app/builder/repeat-while';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function RepeatWhileHandle({
  source,
  isHorizontal,
}: {
  source: FlowAction;
  isHorizontal: boolean;
}) {
  const store = useBuilderStore();
  const origin = useRef<Point | null>(null);
  const dragged = useRef(false);
  const [preview, setPreview] = useState<Line | null>(null);

  function start(event: PointerEvent<HTMLButtonElement>) {
    event.stopPropagation();
    if (event.button !== 0 || !event.isPrimary) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    origin.current = { x: event.clientX, y: event.clientY };
    dragged.current = false;
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const from = origin.current;
    if (!from || !event.isPrimary) {
      return;
    }
    const to = { x: event.clientX, y: event.clientY };
    if (Math.hypot(to.x - from.x, to.y - from.y) >= 5) {
      dragged.current = true;
      setPreview({ from, to });
    }
  }

  function cancel() {
    origin.current = null;
    setPreview(null);
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    if (!origin.current || !event.isPrimary) {
      return;
    }
    cancel();
    if (!dragged.current) {
      return;
    }
    const targetStepName = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest('.react-flow__node')
      ?.getAttribute('data-id');
    if (!targetStepName) {
      return;
    }
    const { flowVersion, openRepeatWhile } = store.getState();
    const current = flowStructureUtil.getStep(source.name, flowVersion.trigger);
    if (!current || !flowStructureUtil.isStepAction(current)) {
      return;
    }
    const settings = repeatWhile.defaultSettings({
      source: current,
      trigger: flowVersion.trigger,
      targetStepName,
    });
    const error = repeatWhile.validateSettings({
      version: flowVersion,
      sourceStepName: source.name,
      settings,
      mode: 'draft',
    });
    if (error) {
      toast.error(error, { position: 'top-center' });
      return;
    }
    openRepeatWhile({ sourceStepName: source.name, targetStepName });
  }

  const label = t('Repeat While from {source}', { source: source.displayName });
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon-xs"
        aria-label={label}
        title={t('Drag to an earlier action or click to choose a target.')}
        className={cn(
          'nodrag nopan absolute z-10 touch-none rounded-full border-accent-7 text-accent-11 opacity-0 shadow-sm group-hover:opacity-100 focus-visible:opacity-100',
          isHorizontal
            ? 'top-0 left-1/2 -translate-x-1/2 -translate-y-1/2'
            : 'left-0 top-1/2 -translate-x-1/2 -translate-y-1/2',
          preview && 'opacity-100',
        )}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') {
            cancel();
          }
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (!dragged.current || event.detail === 0) {
            store.getState().openRepeatWhile({ sourceStepName: source.name });
          }
        }}
      >
        <Repeat2 aria-hidden />
      </Button>
      {preview &&
        createPortal(
          <svg
            className="pointer-events-none fixed inset-0 z-50 size-full text-accent-10"
            aria-hidden
          >
            <line
              x1={preview.from.x}
              y1={preview.from.y}
              x2={preview.to.x}
              y2={preview.to.y}
              stroke="currentColor"
              strokeWidth={2}
              strokeDasharray="6 4"
            />
          </svg>,
          document.body,
        )}
    </>
  );
}

type Point = { x: number; y: number };
type Line = { from: Point; to: Point };
