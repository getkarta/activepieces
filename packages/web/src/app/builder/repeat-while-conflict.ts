import { tryCatchSync } from '@activepieces/core-utils';
import { RepeatWhileConflictError } from '@activepieces/shared';
import { t } from 'i18next';
import { toast } from 'sonner';

export function checkRepeatWhileConflict<T>(operation: () => T): T | undefined {
  const { data, error } = tryCatchSync(operation);
  if (!error) {
    return data;
  }
  if (!(error instanceof RepeatWhileConflictError)) {
    throw error;
  }
  toast.error(
    error.reason === 'PARTIAL_COPY'
      ? t('Select all steps in the Repeat While loop to copy it.')
      : t(
          'This change would break a Repeat While edge. Edit or remove the edge first.',
        ),
  );
  return undefined;
}
