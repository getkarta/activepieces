import { FlowTrigger, OutputMappingIssue } from '@activepieces/shared';
import { t } from 'i18next';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import { OutputMappingIssues } from '../step-settings/output-mapping-issues';

export function OutputChangeImpactDialog({
  issues,
  trigger,
  onApply,
  onCancel,
}: {
  issues: OutputMappingIssue[];
  trigger: FlowTrigger;
  onApply: () => void;
  onCancel: () => void;
}) {
  const blocking = issues.some((issue) => issue.severity === 'error');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t('Output changes affect downstream mappings')}
          </DialogTitle>
          <DialogDescription>
            {blocking
              ? t(
                  'Existing expressions will be kept. Repair the affected mappings before publishing.',
                )
              : t(
                  'Review the expressions that use this output before applying your changes.',
                )}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-72 overflow-y-auto">
          <OutputMappingIssues issues={issues} trigger={trigger} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            {t('Cancel')}
          </Button>
          <Button type="button" onClick={onApply}>
            {t('Apply changes')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
