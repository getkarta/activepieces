import { PieceMetadataModel } from '@activepieces/pieces-framework';
import {
  ApEdition,
  ApFlagId,
  communityFlowActions,
  FlowActionType,
  FlowOperationType,
  PieceAction,
} from '@activepieces/shared';
import { t } from 'i18next';
import { useId } from 'react';

import { useBuilderStateContext } from '@/app/builder/builder-hooks';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { stepUtils } from '@/features/pieces';
import { flagsHooks } from '@/hooks/flags-hooks';

export function KartaActionSelect({
  step,
  piece,
  disabled,
}: KartaActionSelectProps) {
  const id = useId();
  const { data: edition } = flagsHooks.useFlag<ApEdition>(ApFlagId.EDITION);
  const choices = Object.values(piece.actions).filter(
    (action) =>
      edition !== ApEdition.COMMUNITY ||
      communityFlowActions.isAllowed({
        type: FlowActionType.PIECE,
        pieceName: piece.name,
        actionName: action.name,
      }),
  );
  const [replaceStep] = useBuilderStateContext((state) => [
    state.handleAddingOrUpdatingStep,
  ]);

  function changeAction(name: string) {
    const action = piece.actions[name];
    if (!action || name === step.settings.actionName) return;
    replaceStep({
      operation: { type: FlowOperationType.UPDATE_ACTION, stepName: step.name },
      pieceSelectorItem: {
        type: FlowActionType.PIECE,
        pieceMetadata: stepUtils.mapPieceToMetadata({ piece, type: 'action' }),
        actionOrTrigger: action,
      },
      selectStepAfter: true,
      customLogoUrl: step.settings.customLogoUrl,
    });
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{t('Action')}</Label>
      <Select
        value={step.settings.actionName}
        onValueChange={changeAction}
        disabled={disabled}
      >
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map((action) => (
            <SelectItem key={action.name} value={action.name}>
              {action.displayName}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

type KartaActionSelectProps = {
  step: PieceAction;
  piece: PieceMetadataModel;
  disabled: boolean;
};
