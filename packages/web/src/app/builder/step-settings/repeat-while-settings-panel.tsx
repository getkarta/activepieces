import {
  FlowAction,
  outputReferenceValidator,
  flowStructureUtil,
  FlowVersion,
  RepeatWhileSettings,
  RepeatWhileSettingsWithValidation,
  RepeatWhileTarget,
  repeatWhileValidator,
} from '@activepieces/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { t } from 'i18next';
import { Repeat2, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { useForm, useFormContext, useWatch } from 'react-hook-form';

import { useBuilderStateContext } from '@/app/builder/builder-hooks';
import { repeatWhile } from '@/app/builder/repeat-while';
import { SidebarHeader } from '@/app/builder/sidebar-header';
import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';

import { ConditionEditor } from './branch-settings';
import { OperandIssueContext } from './output-mapping-issues';
import { RepeatWhileDelay } from './repeat-while-delay';
import { useRepeatWhileOperation } from './use-repeat-while-operation';

export function RepeatWhileSettingsPanel() {
  const [version, sourceName, targetStepName, close, canEdit] =
    useBuilderStateContext((state) => [
      state.flowVersion,
      state.selectedStep,
      state.repeatWhileTarget,
      state.removeStepSelection,
      state.repeatWhileEnabled && !state.readonly,
    ]);
  const source = flowStructureUtil.getStep(sourceName ?? '', version.trigger);
  return (
    <div className="flex h-full flex-col text-sm">
      <SidebarHeader
        leadingIcon={<Repeat2 className="size-4 text-accent-11" />}
        onClose={close}
      >
        <h2 className="font-medium">{t('Repeat While')}</h2>
      </SidebarHeader>
      <Separator />
      {canEdit && source && flowStructureUtil.isStepAction(source) ? (
        <RepeatWhileForm
          key={JSON.stringify([
            source.name,
            targetStepName,
            source.repeatWhile,
          ])}
          source={source}
          version={version}
          targetStepName={targetStepName}
          close={close}
        />
      ) : (
        <p className="p-4 text-gray-11">
          {t('This edge is no longer editable.')}
        </p>
      )}
    </div>
  );
}

function RepeatWhileForm({
  source,
  version,
  targetStepName,
  close,
}: {
  source: FlowAction;
  version: FlowVersion;
  targetStepName: string | null;
  close: () => void;
}) {
  const apply = useRepeatWhileOperation(source);
  const initial = useMemo(
    () =>
      repeatWhile.defaultSettings({
        source,
        trigger: version.trigger,
        targetStepName,
      }),
    [source, version.trigger, targetStepName],
  );
  const targets = useMemo(
    () =>
      repeatWhileValidator.getTargets({
        trigger: version.trigger,
        sourceStepName: source.name,
        settings: initial,
      }),
    [initial, version.trigger, source.name],
  );
  const form = useForm({
    resolver: zodResolver(RepeatWhileSettingsWithValidation),
    defaultValues: initial,
    mode: 'onChange',
  });
  const candidate = useWatch({ control: form.control });
  const issues = useMemo(() => {
    const result = RepeatWhileSettings.safeParse(candidate);
    if (!result.success) return [];
    const updated = flowStructureUtil.transferFlow(version, (step) =>
      step.name === source.name ? { ...step, repeatWhile: result.data } : step,
    );
    return outputReferenceValidator
      .inspect(updated)
      .issues.filter(
        (issue) =>
          issue.consumer === source.name && issue.edgeId === result.data.id,
      );
  }, [version, source.name, candidate]);
  const canReturn = targets.some((target) => !target.reason);
  const { errors } = form.formState;

  function save(settings: RepeatWhileSettings) {
    const message = repeatWhile.validateSettings({
      version,
      sourceStepName: source.name,
      settings,
      mode: 'publish',
    });
    if (message) {
      form.setError('root', { message });
      return;
    }
    apply(settings);
  }

  return (
    <Form {...form}>
      <form
        className="flex min-h-0 grow flex-col"
        onSubmit={form.handleSubmit(save, () => {
          form.setError('root', {
            message: t(
              'Choose a target, complete or remove unfinished conditions, and enter a positive whole number for Max Iterations.',
            ),
          });
        })}
        noValidate
      >
        <ScrollArea className="min-h-0 grow">
          <div className="flex flex-col gap-5 p-4">
            <p className="text-gray-11 wrap-anywhere">
              {t('After {source}', { source: source.displayName })}
            </p>
            <RepeatWhileTargetField targets={targets} />
            {canReturn && (
              <OperandIssueContext.Provider value={issues}>
                <Separator />
                <ConditionEditor
                  readonly={false}
                  conditionsPath="conditions"
                  heading={t('Conditions (optional)')}
                  emptyDescription={t(
                    'Without conditions, the edge repeats until Max Iterations is reached.',
                  )}
                />
                <Separator />
                <IterationLimit />
                <RepeatWhileDelay />
                <IterationPreview />
              </OperandIssueContext.Provider>
            )}
          </div>
        </ScrollArea>
        {errors.root?.message && (
          <p role="alert" className="px-4 py-2 text-danger-11">
            {errors.root.message}
          </p>
        )}
        <div className="flex shrink-0 items-center gap-2 border-t border-gray-6 p-3">
          {source.repeatWhile && (
            <Button
              type="button"
              variant="ghost"
              className="text-danger-11"
              aria-label={t('Remove Repeat While')}
              onClick={() => apply()}
            >
              <Trash2 aria-hidden />
              {t('Remove')}
            </Button>
          )}
          <div className="grow" />
          <Button type="button" variant="outline" onClick={close}>
            {t('Cancel')}
          </Button>
          <Button type="submit" disabled={!canReturn}>
            {t('Save')}
          </Button>
        </div>
      </form>
    </Form>
  );
}

function RepeatWhileTargetField({ targets }: { targets: RepeatWhileTarget[] }) {
  const { control } = useFormContext<RepeatWhileSettings>();
  const eligible = targets.filter((target) => !target.reason);
  const reason = targets.findLast((target) => target.reason)?.reason;
  if (!eligible.length) {
    return (
      <p role="alert" className="text-gray-11">
        {repeatWhile.validationMessage(reason ?? 'TARGET_NOT_UPSTREAM')}
      </p>
    );
  }
  return (
    <FormField
      control={control}
      name="targetStepName"
      render={({ field }) => (
        <FormItem>
          <FormLabel>{t('Return to')}</FormLabel>
          <Select value={field.value} onValueChange={field.onChange}>
            <FormControl>
              <SelectTrigger autoFocus>
                <SelectValue placeholder={t('Choose an earlier action')} />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              {eligible.map((target) => (
                <SelectItem
                  value={target.targetStepName}
                  key={target.targetStepName}
                >
                  {target.stepNumber}. {target.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {reason && (
            <FormDescription>
              {repeatWhile.validationMessage(reason)}
            </FormDescription>
          )}
        </FormItem>
      )}
    />
  );
}

function IterationLimit() {
  const { control } = useFormContext<RepeatWhileSettings>();
  return (
    <FormField
      name="maxIterations"
      control={control}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{t('Max Iterations')}</FormLabel>
          <FormControl>
            <Input
              {...field}
              type="number"
              min={1}
              step={1}
              value={Number.isNaN(field.value) ? '' : field.value}
              onChange={(event) =>
                field.onChange(event.currentTarget.valueAsNumber)
              }
            />
          </FormControl>
          <FormDescription>
            {t(
              'Counts returns to the target. The initial pass does not count.',
            )}
          </FormDescription>
        </FormItem>
      )}
    />
  );
}

function IterationPreview() {
  const { control } = useFormContext<RepeatWhileSettings>();
  const [count, type] = useWatch({
    control,
    name: ['maxIterations', 'delayBeforeIteration.type'],
  });
  if (!Number.isSafeInteger(count) || count < 1) {
    return (
      <p role="alert" className="text-danger-11">
        {t('Enter a positive whole number.')}
      </p>
    );
  }
  return (
    <p aria-live="polite" className="rounded-lg bg-accent-3 p-3 text-accent-11">
      {type === 'NONE'
        ? t(
            'One immediate pass and up to {count, plural, =1 {1 return} other {# returns}} without a delay.',
            { count },
          )
        : t(
            'One immediate pass and up to {count, plural, =1 {1 delayed return} other {# delayed returns}}.',
            { count },
          )}
    </p>
  );
}
