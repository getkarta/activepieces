import {
  ApiOutputField,
  apiOutputFieldChanges,
  ApiOutputIssue,
  apiOutputPaths,
  ResolvedApiOutputField,
} from '@activepieces/core-utils';
import {
  FlowTrigger,
  OutputMappingIssue,
  outputReferenceValidator,
} from '@activepieces/shared';
import { t } from 'i18next';
import { useId, useMemo, useState } from 'react';

import { useBuilderStateContext } from '@/app/builder/builder-hooks';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

import { OutputChangeImpactDialog } from './output-change-impact-dialog';

export function ApiOutputPathEditor({
  stepName,
  value,
  propertySettings,
  disabled,
  onApply,
}: EditorProps) {
  const id = useId();
  const [trigger, draft, setDraft] = useBuilderStateContext((state) => [
    state.flowVersion.trigger,
    state.apiOutputEdits.get(stepName),
    state.setApiOutputEdit,
  ]);
  const [pending, setPending] = useState<PendingChange>();
  const applied = useMemo(
    () =>
      apiOutputPaths.validateApiConfiguration({
        outputFields: value,
        propertySettings,
      }),
    [value, propertySettings],
  );
  const fields = applied.success ? applied.fields : [];
  const original = fields.map((row) => row.path).join('\n');
  const text = draft?.text ?? original;
  const parsed = useMemo(
    () => apiOutputPaths.parseApiDeclarations(text),
    [text],
  );
  const count = parsed.success
    ? parsed.fields.length
    : text.split(/\r\n?|\n/).filter((line) => line.trim()).length -
      parsed.issues.length;
  const selected = fields.filter((row) => row.includeInOutput).length;

  function reset() {
    setDraft({ stepName, draft: undefined });
  }

  function propose(candidate: ApiOutputField[]) {
    if (disabled || !applied.success) return;
    const change = apiOutputFieldChanges.compareApiOutputFields({
      previous: fields,
      candidate,
    });
    if (change.kind === 'unchanged') {
      reset();
      return;
    }
    const impacts = outputReferenceValidator.apiImpacts({
      trigger,
      name: stepName,
      previous: fields,
      candidate,
    });
    if (impacts.length) {
      setPending({ candidate, impacts, trigger });
      return;
    }
    onApply(candidate);
  }

  if (!applied.success) {
    return (
      <div role="alert" className="text-sm text-danger-11">
        {t('Output schema')}
        <Diagnostics issues={applied.issues} />
      </div>
    );
  }
  return (
    <Tabs
      value={draft?.editing ? 'edit' : 'read'}
      onValueChange={(mode) =>
        setDraft({ stepName, draft: { ...draft, editing: mode === 'edit' } })
      }
      className="min-w-0 space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{t('Output schema')}</span>
        <TabsList size="sm" aria-label={t('Output schema')}>
          <TabsTrigger value="read" size="sm">
            {t('Read')}
          </TabsTrigger>
          <TabsTrigger value="edit" size="sm" disabled={disabled}>
            {t('Edit')}
          </TabsTrigger>
        </TabsList>
      </div>
      {draft?.failed && (
        <p role="alert" className="text-sm text-danger-11">
          {t('Your change was not saved')}
        </p>
      )}
      <TabsContent value="read" className="space-y-2">
        <div className="text-sm text-gray-11" role="status">
          {t('{selected} of {total} fields available downstream', {
            selected,
            total: fields.length,
          })}
        </div>
        {text !== original && (
          <p className="text-sm text-warning-11">{t('Unapplied edits')}</p>
        )}
        {fields.length > 0 ? (
          <div className="max-h-80 overflow-auto rounded-lg border p-3">
            <FieldList
              nodes={buildTree(applied.resolvedFields)}
              disabled={disabled}
              onToggle={({ indices, checked }) =>
                propose(
                  fields.map((field, index) =>
                    indices.has(index)
                      ? { ...field, includeInOutput: checked }
                      : field,
                  ),
                )
              }
            />
          </div>
        ) : (
          <p className="rounded-lg border border-dashed p-3 text-sm text-gray-11">
            {t('No output paths declared.')}
          </p>
        )}
        <p className="text-xs text-gray-11">
          {t('New fields start unchecked.')}
        </p>
      </TabsContent>
      <TabsContent value="edit" className="space-y-2">
        <Label htmlFor={id}>{t('Enter one response path per line.')}</Label>
        <Textarea
          id={id}
          className="font-mono"
          minRows={6}
          maxRows={14}
          spellCheck={false}
          disabled={disabled}
          value={text}
          placeholder={
            '@status\n@headers.x-request-id\ncall.call_id\nparticipants[].name'
          }
          aria-invalid={!parsed.success}
          aria-describedby={id + '-messages'}
          onChange={(event) =>
            setDraft({
              stepName,
              draft: { editing: true, text: event.target.value },
            })
          }
        />
        <div id={id + '-messages'} aria-live="polite" className="text-sm">
          <span className="text-gray-11">
            {t('{count} valid paths', { count })}
          </span>
          {!parsed.success && <Diagnostics issues={parsed.issues} />}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" onClick={reset}>
            {t('Cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={disabled || !parsed.success}
            onClick={() => {
              if (parsed.success)
                propose(
                  apiOutputFieldChanges.reconcileApiSelection({
                    previous: fields,
                    candidate: parsed.fields,
                  }),
                );
            }}
          >
            {t('Apply')}
          </Button>
        </div>
      </TabsContent>
      {pending && pending.trigger === trigger && (
        <OutputChangeImpactDialog
          trigger={pending.trigger}
          issues={pending.impacts}
          onCancel={() => setPending(undefined)}
          onApply={() => {
            setPending(undefined);
            if (!disabled) onApply(pending.candidate);
          }}
        />
      )}
    </Tabs>
  );
}

function Diagnostics({ issues }: { issues: ApiOutputIssue[] }) {
  return (
    <ul className="space-y-1 break-words text-danger-11">
      {issues.map(
        ({ line, message, segment, suggestion, relatedLine }, index) => (
          <li key={index}>
            {line && <strong>{t('Line {line}', { line })} · </strong>}
            {segment !== undefined && (
              <code>{segment || t('Empty segment')} </code>
            )}
            {t(message)}
            {relatedLine && (
              <> {t('See line {line}.', { line: relatedLine })}</>
            )}
            {suggestion && <code> {suggestion}</code>}
          </li>
        ),
      )}
    </ul>
  );
}

function buildTree(fields: ResolvedApiOutputField[]) {
  const root = new Map<string, FieldNode>();
  const labels = new Map([
    ['status', t('HTTP status')],
    ['headers', t('Response headers')],
    ['body', t('Response body')],
  ]);
  fields.forEach(({ segments, includeInOutput }, index) => {
    let children = root;
    segments.forEach((segment, depth) => {
      if (segment.kind === 'each') return;
      const label = depth === 0 ? labels.get(segment.key) : segment.key;
      const node: FieldNode = children.get(segment.key) ?? {
        label:
          (label ?? segment.key) +
          (segments[depth + 1]?.kind === 'each' ? '[]' : ''),
        indices: new Set(),
        selected: 0,
        children: new Map(),
      };
      children.set(segment.key, node);
      node.indices.add(index);
      if (includeInOutput) node.selected++;
      children = node.children;
    });
  });
  return root;
}

function FieldList({ nodes, onToggle, disabled }: FieldListProps) {
  const id = useId();
  return (
    <ul className="space-y-2">
      {Array.from(nodes, ([key, node], index) => {
        const checked =
          node.selected === node.indices.size
            ? true
            : node.selected === 0
            ? false
            : 'indeterminate';
        const inputId = id + '-' + index;
        return (
          <li key={key}>
            <div className="flex items-center gap-2">
              <Checkbox
                id={inputId}
                disabled={disabled}
                checked={checked}
                onCheckedChange={(value) =>
                  onToggle({ indices: node.indices, checked: value === true })
                }
              />
              <Label htmlFor={inputId} className="break-all font-normal">
                {node.label}
              </Label>
            </div>
            {node.children.size > 0 && (
              <div className="ml-2 mt-2 border-l pl-4">
                <FieldList
                  nodes={node.children}
                  disabled={disabled}
                  onToggle={onToggle}
                />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

type EditorProps = {
  stepName: string;
  value: unknown;
  propertySettings: unknown;
  disabled: boolean;
  onApply: (fields: ApiOutputField[]) => void;
};
type PendingChange = {
  candidate: ApiOutputField[];
  impacts: OutputMappingIssue[];
  trigger: FlowTrigger;
};
type FieldNode = {
  label: string;
  indices: Set<number>;
  selected: number;
  children: Map<string, FieldNode>;
};
type FieldListProps = {
  nodes: Map<string, FieldNode>;
  disabled: boolean;
  onToggle: (change: { indices: Set<number>; checked: boolean }) => void;
};
