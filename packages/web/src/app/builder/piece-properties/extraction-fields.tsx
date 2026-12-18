import { ArraySubProps, PropertyType } from '@activepieces/pieces-framework';
import { t } from 'i18next';
import { ChevronRight, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';

import { Button } from '@/components/ui/button';

import { GenericPropertiesForm } from './generic-properties-form';

export function ExtractionFields({
  inputName,
  properties,
  disabled,
  useMentionTextInput,
}: ExtractionFieldsProps) {
  const form = useFormContext();
  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: inputName,
  });
  return (
    <div className="space-y-2">
      {fields.map((field, index) => (
        <ExtractionField
          key={field.id}
          inputName={`${inputName}.${index}`}
          properties={properties}
          disabled={disabled}
          useMentionTextInput={useMentionTextInput}
          onRemove={() => remove(index)}
        />
      ))}
      {!disabled && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            append({ name: '', type: 'string', isRequired: false })
          }
        >
          <Plus aria-hidden="true" />
          {t('Add Field')}
        </Button>
      )}
    </div>
  );
}

function ExtractionField({
  inputName,
  properties,
  disabled,
  useMentionTextInput,
  onRemove,
}: ExtractionFieldsProps & { onRemove: () => void }) {
  const [name, type] = useWatch({
    name: [`${inputName}.name`, `${inputName}.type`],
  });
  const typeOptions = properties.type;
  const typeLabel =
    typeOptions?.type === PropertyType.STATIC_DROPDOWN
      ? typeOptions.options.options.find((option) => option.value === type)
          ?.label
      : undefined;
  const [open, setOpen] = useState(!name);
  return (
    <details
      className="group rounded-md border"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 group-open:rotate-90"
        />
        <span className="min-w-0 break-all">
          {typeof name === 'string' && name ? name : t('New Field')}
        </span>
        <span className="ms-auto text-gray-11">{typeLabel}</span>
      </summary>
      <div className="space-y-3 border-t p-3" hidden={!open}>
        <GenericPropertiesForm
          prefixValue={inputName}
          props={properties}
          useMentionTextInput={useMentionTextInput}
          propertySettings={null}
          dynamicPropsInfo={null}
          disabled={disabled}
        />
        {!disabled && (
          <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
            <Trash2 aria-hidden="true" />
            {t('Remove')}
          </Button>
        )}
      </div>
    </details>
  );
}

type ExtractionFieldsProps = {
  inputName: string;
  properties: ArraySubProps<boolean>;
  disabled: boolean;
  useMentionTextInput: boolean;
};
