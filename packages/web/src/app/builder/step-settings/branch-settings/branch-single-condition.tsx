import {
  BranchOperator,
  textConditions,
  singleValueConditions,
} from '@activepieces/shared';
import { t } from 'i18next';
import { Trash } from 'lucide-react';
import { useFormContext, useWatch } from 'react-hook-form';

import { SearchableSelect } from '@/components/custom/searchable-select';
import { Button } from '@/components/ui/button';
import { FormField, FormItem, FormMessage } from '@/components/ui/form';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

import { InvalidStepIcon } from '../../../../components/custom/alert-icon';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../../../../components/ui/tooltip';
import { TextInputWithMentions } from '../../piece-properties/text-input-with-mentions';
import { OperandIssues } from '../output-mapping-issues';

import type { ConditionsPath, ConditionFields } from '.';

const textToBranchOperation: Record<BranchOperator, string> = {
  [BranchOperator.TEXT_CONTAINS]: t('Contains (Text)'),
  [BranchOperator.TEXT_DOES_NOT_CONTAIN]: t('Does not contain (Text)'),
  [BranchOperator.TEXT_EXACTLY_MATCHES]: t('Exactly matches (Text)'),
  [BranchOperator.TEXT_DOES_NOT_EXACTLY_MATCH]: t(
    'Does not exactly match (Text)',
  ),
  [BranchOperator.TEXT_STARTS_WITH]: t('Starts with (Text)'),
  [BranchOperator.TEXT_DOES_NOT_START_WITH]: t('Does not start with (Text)'),
  [BranchOperator.TEXT_ENDS_WITH]: t('Ends with (Text)'),
  [BranchOperator.TEXT_DOES_NOT_END_WITH]: t('Does not end with (Text)'),
  [BranchOperator.LIST_CONTAINS]: t('Contains (List)'),
  [BranchOperator.LIST_DOES_NOT_CONTAIN]: t('Does not contain (List)'),
  [BranchOperator.NUMBER_IS_GREATER_THAN]: t('Is greater than (Number)'),
  [BranchOperator.NUMBER_IS_LESS_THAN]: t('Is less than (Number)'),
  [BranchOperator.NUMBER_IS_EQUAL_TO]: t('Is equal to (Number)'),
  [BranchOperator.DATE_IS_AFTER]: t('After (Date/time)'),
  [BranchOperator.DATE_IS_BEFORE]: t('Before (Date/time)'),
  [BranchOperator.DATE_IS_EQUAL]: t('Equals (Date/time)'),
  [BranchOperator.BOOLEAN_IS_TRUE]: t('Is true (Boolean)'),
  [BranchOperator.BOOLEAN_IS_FALSE]: t('Is false (Boolean)'),
  [BranchOperator.LIST_IS_EMPTY]: t('Is empty (List)'),
  [BranchOperator.LIST_IS_NOT_EMPTY]: t('Is not empty (List)'),
  [BranchOperator.EXISTS]: t('Exists'),
  [BranchOperator.DOES_NOT_EXIST]: t('Does not exist'),
};
const operationOptions = Object.entries(textToBranchOperation).map(
  ([value, label]) => ({ value, label }),
);

type BranchSingleConditionProps = {
  showDelete: boolean;
  groupIndex: number;
  conditionIndex: number;
  readonly: boolean;
  deleteClick: () => void;
  conditionsPath: ConditionsPath;
};

const BranchSingleCondition = ({
  deleteClick,
  groupIndex,
  conditionIndex,
  showDelete,
  readonly,
  conditionsPath,
}: BranchSingleConditionProps) => {
  const form = useFormContext<ConditionFields>();

  const caseSensitiveId = `${conditionsPath}.${groupIndex}.${conditionIndex}.caseSensitive`;
  const condition = useWatch({
    control: form.control,
    name: `${conditionsPath}.${groupIndex}.${conditionIndex}`,
  });

  const isTextCondition =
    condition.operator && textConditions.includes(condition?.operator);
  const isSingleValueCondition =
    condition.operator && singleValueConditions.includes(condition?.operator);
  const isInvalid = isSingleValueCondition
    ? condition.firstValue.length === 0
    : condition.firstValue.length === 0 ||
      ('secondValue' in condition && condition.secondValue?.length === 0);
  return (
    <>
      <div className="flex flex-col gap-3 grow">
        <FormField
          name={`${conditionsPath}.${groupIndex}.${conditionIndex}.firstValue`}
          control={form.control}
          render={({ field }) => {
            return (
              <FormItem className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <Label>{t('First value')}</Label>
                  {isInvalid && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <div>
                          <InvalidStepIcon className="h-4 w-4 shrink-0"></InvalidStepIcon>
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="bottom">
                        {t('Incomplete condition')}
                      </TooltipContent>
                    </Tooltip>
                  )}
                </div>
                <TextInputWithMentions
                  disabled={readonly}
                  onChange={(value) => {
                    field.onChange(value);
                    form.trigger();
                  }}
                  initialValue={field.value}
                ></TextInputWithMentions>
                <OperandIssues name={field.name} />
              </FormItem>
            );
          }}
        />
        <FormField
          name={`${conditionsPath}.${groupIndex}.${conditionIndex}.operator`}
          control={form.control}
          render={({ field }) => (
            <FormItem className="flex flex-col gap-1">
              <Label>{t('Condition')}</Label>
              <SearchableSelect
                disabled={readonly}
                value={field.value}
                options={operationOptions}
                placeholder={''}
                onChange={(e) => {
                  if (
                    isSingleValueCondition &&
                    e !== null &&
                    !singleValueConditions.some((operator) => operator === e)
                  ) {
                    form.setValue(
                      `${conditionsPath}.${groupIndex}.${conditionIndex}.secondValue`,
                      '',
                    );
                  }
                  field.onChange(e);
                  form.trigger();
                }}
              />
            </FormItem>
          )}
        />
        {!isSingleValueCondition && (
          <FormField
            name={`${conditionsPath}.${groupIndex}.${conditionIndex}.secondValue`}
            control={form.control}
            render={({ field }) => (
              <FormItem className="flex flex-col gap-1">
                <Label>{t('Second value')}</Label>
                <TextInputWithMentions
                  disabled={readonly}
                  initialValue={field.value || ''}
                  onChange={(value) => {
                    field.onChange(value);
                    form.trigger();
                  }}
                ></TextInputWithMentions>
                <OperandIssues name={field.name} />
              </FormItem>
            )}
          />
        )}
      </div>

      <div className="flex justify-start items-center gap-2 mt-2">
        {isTextCondition && (
          <FormField
            name={`${conditionsPath}.${groupIndex}.${conditionIndex}.caseSensitive`}
            control={form.control}
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center gap-2 p-1">
                  <Switch
                    disabled={readonly}
                    id={caseSensitiveId}
                    checked={field.value}
                    onCheckedChange={(e) => field.onChange(e)}
                  />
                  <Label htmlFor={caseSensitiveId}>{t('Case sensitive')}</Label>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />
        )}
        <div className="grow"></div>
        <div>
          {showDelete && (
            <Button
              type="button"
              variant={'basic'}
              className="text-danger-11 gap-2 items-center"
              size={'sm'}
              onClick={deleteClick}
            >
              <Trash className="w-4 h-4"></Trash> {t('Remove')}
            </Button>
          )}
        </div>
      </div>
    </>
  );
};

BranchSingleCondition.displayName = 'BranchSingleCondition';
export { BranchSingleCondition };
