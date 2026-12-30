import { emptyCondition, RepeatWhileSettings } from '@activepieces/shared';
import { t } from 'i18next';
import { Plus } from 'lucide-react';
import React from 'react';
import { useFormContext, useFieldArray } from 'react-hook-form';

import { BranchConditionGroup } from '@/app/builder/step-settings/branch-settings/branch-condition-group';
import { Button } from '@/components/ui/button';

type BranchSettingsProps = {
  readonly: boolean;
  branchIndex: number;
};

const BranchSettings = React.memo(
  ({ readonly, branchIndex }: BranchSettingsProps) => {
    return (
      <ConditionEditor
        readonly={readonly}
        conditionsPath={`settings.branches.${branchIndex}.conditions`}
        heading={t('Execute If')}
      />
    );
  },
);

export function ConditionEditor({
  readonly,
  conditionsPath,
  heading,
  emptyDescription,
}: {
  readonly: boolean;
  conditionsPath: ConditionsPath;
  heading: string;
  emptyDescription?: string;
}) {
  const form = useFormContext<ConditionFields>();
  const { fields, append, remove, update } = useFieldArray({
    control: form.control,
    name: conditionsPath,
  });

  const canRemoveGroup = fields.length > 1 || emptyDescription !== undefined;

  const handleDelete = ({
    groupIndex,
    conditionIndex,
  }: {
    groupIndex: number;
    conditionIndex: number;
  }) => {
    const conditions = form.getValues(conditionsPath);
    const group = conditions[groupIndex];
    const isSingleConditionInGroup = group.length === 1;

    if (!canRemoveGroup && isSingleConditionInGroup) {
      update(groupIndex, [emptyCondition]);
    } else if (isSingleConditionInGroup) {
      remove(groupIndex);
    } else {
      update(
        groupIndex,
        group.filter((_, index) => index !== conditionIndex),
      );
    }
  };

  const handleAnd = (groupIndex: number) => {
    const conditions = form.getValues(conditionsPath);
    update(groupIndex, [...conditions[groupIndex], emptyCondition]);
  };

  const addGroup = () => {
    append([[emptyCondition]]);
  };

  return (
    <div className="flex flex-col gap-4" onSubmit={(e) => e.preventDefault()}>
      <div>{heading}</div>
      {fields.length === 0 && emptyDescription && (
        <div className="flex flex-col items-start gap-3">
          <p className="text-xs text-gray-11">{emptyDescription}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addGroup}
            disabled={readonly}
          >
            <Plus aria-hidden />
            {t('Add condition')}
          </Button>
        </div>
      )}
      {fields.map((fieldGroup, groupIndex) => (
        <BranchConditionGroup
          key={fieldGroup.id}
          readonly={readonly}
          conditionsPath={conditionsPath}
          canRemoveGroup={canRemoveGroup}
          groupIndex={groupIndex}
          onAnd={() => handleAnd(groupIndex)}
          onOr={addGroup}
          handleDelete={(conditionIndex: number) =>
            handleDelete({ groupIndex, conditionIndex })
          }
        />
      ))}
    </div>
  );
}

BranchSettings.displayName = 'BranchSettings';
export { BranchSettings };

type Conditions = RepeatWhileSettings['conditions'];
export type ConditionsPath =
  | 'conditions'
  | `settings.branches.${number}.conditions`;
export type ConditionFields = {
  conditions: Conditions;
  settings: { branches: { conditions: Conditions }[] };
};
