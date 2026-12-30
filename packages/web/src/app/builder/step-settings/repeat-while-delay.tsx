import { RepeatWhileSettings } from '@activepieces/shared';
import { t } from 'i18next';
import { useFormContext, useWatch } from 'react-hook-form';

import { FormFieldMentionInput } from '@/app/builder/piece-properties/text-input-with-mentions';
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
} from '@/components/ui/form';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import { OperandIssues } from './output-mapping-issues';

export function RepeatWhileDelay() {
  const { control } = useFormContext<RepeatWhileSettings>();
  const delayType = useWatch({ control, name: 'delayBeforeIteration.type' });
  return (
    <div className="flex flex-col gap-3">
      <FormField
        control={control}
        name="delayBeforeIteration"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('Delay Before Iteration')}</FormLabel>
            <Select
              value={field.value.type}
              onValueChange={(type) => {
                if (type !== field.value.type) {
                  field.onChange(emptyDelay(type));
                }
              }}
            >
              <FormControl>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                <SelectItem value="NONE">{t('No delay')}</SelectItem>
                <SelectItem value="DURATION">{t('Duration')}</SelectItem>
                <SelectItem value="TIMESTAMP">
                  {t('Until a date and time')}
                </SelectItem>
              </SelectContent>
            </Select>
            <FormDescription>
              {t(
                'Wait only when the return edge is taken. The initial pass starts immediately.',
              )}
            </FormDescription>
          </FormItem>
        )}
      />
      {delayType !== 'NONE' && (
        <FormField
          key={delayType}
          control={control}
          name="delayBeforeIteration.value"
          render={({ field }) => (
            <FormItem>
              <FormLabel>
                {delayType === 'DURATION' ? t('Duration') : t('Timestamp')}
              </FormLabel>
              <FormFieldMentionInput
                initialValue={field.value}
                onChange={field.onChange}
                minHeightClassName="min-h-9"
                placeholder={
                  delayType === 'DURATION'
                    ? t('Enter a duration or choose a step output')
                    : t('Enter an ISO timestamp or choose a step output')
                }
              />
              <OperandIssues name={field.name} />
            </FormItem>
          )}
        />
      )}
      {delayType === 'DURATION' && (
        <FormField
          control={control}
          name="delayBeforeIteration.unit"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('Unit')}</FormLabel>
              <Select value={field.value} onValueChange={field.onChange}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  <SelectItem value="seconds">{t('Seconds')}</SelectItem>
                  <SelectItem value="minutes">{t('Minutes')}</SelectItem>
                  <SelectItem value="hours">{t('Hours')}</SelectItem>
                  <SelectItem value="days">{t('Days')}</SelectItem>
                </SelectContent>
              </Select>
            </FormItem>
          )}
        />
      )}
    </div>
  );
}

function emptyDelay(type: string): RepeatWhileSettings['delayBeforeIteration'] {
  switch (type) {
    case 'DURATION':
      return { type, value: '', unit: 'minutes' };
    case 'TIMESTAMP':
      return { type, value: '' };
    default:
      return { type: 'NONE' };
  }
}
