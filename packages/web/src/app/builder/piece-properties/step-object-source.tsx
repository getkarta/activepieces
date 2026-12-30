import { t } from 'i18next';
import { useState } from 'react';

import { useBuilderStateContext } from '@/app/builder/builder-hooks';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { textMentionUtils } from './text-input-with-mentions/text-input-utils';

export function StepObjectSource({
  value,
  onChange,
  disabled,
  label,
}: {
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
  label: string;
}) {
  const setHandler = useBuilderStateContext(
    (state) => state.setInsertMentionHandler,
  );
  const [error, setError] = useState(false);
  const source =
    value &&
    typeof value === 'object' &&
    'source' in value &&
    typeof value.source === 'string'
      ? value.source
      : '';
  return (
    <div className="space-y-2">
      <label className="block text-sm font-medium">
        {label}
        <Input
          className={textMentionUtils.inputWithMentionsCssClass}
          readOnly
          disabled={disabled}
          value={source}
          placeholder={t('Select an object from an earlier step')}
          onFocus={() =>
            setHandler((path, sample) => {
              if (
                !/^\w+\['output'\]/.test(path) ||
                (sample !== undefined &&
                  sample !== '' &&
                  (sample === null ||
                    typeof sample !== 'object' ||
                    Array.isArray(sample)))
              ) {
                setError(true);
                return;
              }
              setError(false);
              onChange({ source: path, value: '{{' + path + '}}' });
            })
          }
        />
      </label>
      {source && !disabled && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            onChange({});
            setError(false);
          }}
        >
          {t('Clear')}
        </Button>
      )}
      {error && (
        <div role="alert" className="text-sm text-danger-11">
          {t('Select an object from an earlier step')}
        </div>
      )}
    </div>
  );
}
