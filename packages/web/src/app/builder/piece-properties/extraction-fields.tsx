import { ArraySubProps, PropertyType } from '@activepieces/pieces-framework';
import { t } from 'i18next';
import { ArrowDown, ArrowUp, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';

import { GenericPropertiesForm } from './generic-properties-form';

export function ExtractionFields({
  inputName,
  properties,
  disabled,
  useMentionTextInput,
  showOutputSelection = false,
}: ExtractionFieldsProps) {
  const form = useFormContext();
  const { fields, append, move, remove } = useFieldArray({
    control: form.control,
    name: inputName,
  });
  const supportsSelection =
    properties.includeInOutput?.type === PropertyType.CHECKBOX;
  const showSelection = supportsSelection && showOutputSelection;
  return (
    <div className="space-y-2">
      {fields.map((field, index) => (
        <ExtractionField
          key={field.id}
          inputName={`${inputName}.${index}`}
          properties={properties}
          disabled={disabled}
          useMentionTextInput={useMentionTextInput}
          showOutputSelection={showSelection}
          onMoveUp={index > 0 ? () => move(index, index - 1) : undefined}
          onMoveDown={
            index < fields.length - 1 ? () => move(index, index + 1) : undefined
          }
          onRemove={() => remove(index)}
        />
      ))}
      {!disabled && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            append({
              name: '',
              type: 'string',
              isRequired: false,
              ...(supportsSelection && { includeInOutput: false }),
            })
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
  showOutputSelection,
  onMoveUp,
  onMoveDown,
  onRemove,
}: ExtractionFieldProps) {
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
  const fieldLabel = typeof name === 'string' && name ? name : t('New Field');
  return (
    <details
      aria-label={fieldLabel}
      className="group rounded-md border"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 group-open:rotate-90"
        />
        <span className="min-w-0 break-all">{fieldLabel}</span>
        <span className="ms-auto text-gray-11">{typeLabel}</span>
      </summary>
      <div className="space-y-3 border-t p-3" hidden={!open}>
        <GenericPropertiesForm
          prefixValue={inputName}
          props={properties}
          hiddenPropNames={
            showOutputSelection
              ? ['isRequired', 'includeInOutput']
              : ['includeInOutput']
          }
          useMentionTextInput={useMentionTextInput}
          propertySettings={null}
          dynamicPropsInfo={null}
          disabled={disabled}
        />
        {showOutputSelection && (
          <>
            <ExtractionCheckbox
              name={`${inputName}.isRequired`}
              label={t('Required')}
              disabled={disabled}
            />
            <ExtractionCheckbox
              name={`${inputName}.includeInOutput`}
              label={t('Available to downstream steps')}
              description={t('Allow subsequent steps to use this value.')}
              disabled={disabled}
            />
          </>
        )}
        {!disabled && (
          <div className="flex items-center gap-1">
            {showOutputSelection && (onMoveUp || onMoveDown) && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('Move up')}
                  disabled={!onMoveUp}
                  onClick={onMoveUp}
                >
                  <ArrowUp aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('Move down')}
                  disabled={!onMoveDown}
                  onClick={onMoveDown}
                >
                  <ArrowDown aria-hidden="true" />
                </Button>
              </>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
              <Trash2 aria-hidden="true" />
              {t('Remove')}
            </Button>
          </div>
        )}
      </div>
    </details>
  );
}

function ExtractionCheckbox({
  name,
  label,
  description,
  disabled,
}: ExtractionCheckboxProps) {
  const { control } = useFormContext();
  return (
    <FormField
      name={name}
      control={control}
      render={({ field }) => (
        <FormItem>
          <div className="flex items-center gap-2">
            <FormControl>
              <Checkbox
                ref={field.ref}
                checked={field.value === true}
                onCheckedChange={(checked) => field.onChange(checked === true)}
                onBlur={field.onBlur}
                disabled={disabled}
              />
            </FormControl>
            <FormLabel className="leading-5">{label}</FormLabel>
          </div>
          {description && (
            <FormDescription className="ps-6">{description}</FormDescription>
          )}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

type ExtractionFieldsProps = {
  inputName: string;
  properties: ArraySubProps<boolean>;
  disabled: boolean;
  useMentionTextInput: boolean;
  showOutputSelection?: boolean;
};

type ExtractionFieldProps = ExtractionFieldsProps & {
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onRemove: () => void;
};

type ExtractionCheckboxProps = {
  name: string;
  label: string;
  description?: string;
  disabled: boolean;
};
