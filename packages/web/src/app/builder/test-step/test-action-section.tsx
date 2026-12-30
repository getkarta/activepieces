import { isNil } from '@activepieces/core-utils';
import {
  FlowAction,
  FlowActionType,
  PieceAudienceFilter,
  selectedOutputSchema,
  Step,
  flowStructureUtil,
} from '@activepieces/shared';
import { t } from 'i18next';
import { FlaskConical, Play } from 'lucide-react';
import React, { useContext } from 'react';

import { Button } from '@/components/ui/button';
import { piecesHooks } from '@/features/pieces';

import { useBuilderStateContext } from '../builder-hooks';
import { stepPropertiesSnapshotUtils } from '../data-display/build-step-properties-snapshot';
import { ErrorExplanationContext } from '../data-display/explanation-prompt';
import { DynamicPropertiesContext } from '../piece-properties/dynamic-properties-context';
import { StepDataPanelHeader } from '../step-data/step-data-panel-header';
import { StepDataPanelViewToggle } from '../step-data/step-data-panel-view-toggle';

import { useActionTestRunner } from './test-runner-context';
import { TestSampleDataViewer } from './test-sample-data-viewer';
import { TestButtonTooltip } from './test-step-tooltip';

const TestStepSectionImplementation = React.memo(
  ({
    isSaving,
    currentStep,
  }: TestActionComponentProps & { currentStep: FlowAction }) => {
    const [
      sampleData,
      sampleDataInput,
      apiTestInfo,
      errorMessage,
      consoleLogs,
      isStepBeingTested,
      removeStepTestListener,
      revertSampleDataLocally,
    ] = useBuilderStateContext((state) => {
      return [
        state.outputSampleData[currentStep.name],
        state.inputSampleData[currentStep.name],
        state.apiTestInfo[currentStep.name],
        state.errorLogs[currentStep.name],
        currentStep.type === FlowActionType.CODE
          ? state.consoleLogs[currentStep.name]
          : null,
        state.isStepBeingTested,
        state.removeStepTestListener,
        state.revertSampleDataLocallyCallbacks[currentStep.name],
      ];
    });

    const runner = useActionTestRunner();
    const testable = runner?.isValid ?? currentStep.valid;
    const onTestButtonClick = () => runner?.fireTest();

    const lastTestDate = currentStep.settings.sampleData?.lastTestDate;

    const missingPaths =
      apiTestInfo &&
      apiTestInfo !== 'retest' &&
      selectedOutputSchema.isApiStep(currentStep) &&
      apiTestInfo.sampleId === currentStep.settings.sampleData?.sampleDataFileId
        ? apiTestInfo.missingPaths
        : [];
    const schemaChanged =
      selectedOutputSchema.isManagedStep(currentStep) &&
      isNil(lastTestDate) &&
      (apiTestInfo === 'retest' ||
        !isNil(currentStep.settings.sampleData?.sampleDataInputFileId));
    const sampleDataExists =
      !isNil(lastTestDate) ||
      !isNil(errorMessage) ||
      isStepBeingTested(currentStep.name);

    const isTesting = runner?.isTesting ?? false;
    const { isLoadingDynamicProperties } = useContext(DynamicPropertiesContext);

    const pieceName =
      currentStep.type === FlowActionType.PIECE
        ? currentStep.settings.pieceName
        : undefined;
    const pieceVersion =
      currentStep.type === FlowActionType.PIECE
        ? currentStep.settings.pieceVersion
        : undefined;
    const { pieceModel } = piecesHooks.usePiece({
      name: pieceName ?? '',
      version: pieceVersion,
      enabled: !isNil(pieceName),
      audience: PieceAudienceFilter.ALL,
    });
    const stepKind = 'action';
    const stepName =
      currentStep.type === FlowActionType.PIECE
        ? currentStep.settings.actionName
        : currentStep.type;
    const stepInput =
      currentStep.type === FlowActionType.PIECE
        ? (currentStep.settings.input as Record<string, unknown> | undefined)
        : undefined;
    const explanationContext: ErrorExplanationContext = {
      pieceName,
      pieceVersion,
      pieceDisplayName: pieceModel?.displayName,
      pieceAuthType: stepPropertiesSnapshotUtils.findAuthType(pieceModel),
      stepKind,
      stepName,
      stepDisplayName: currentStep.displayName,
      stepDescription: stepPropertiesSnapshotUtils.findDescription({
        pieceModel,
        stepKind,
        stepName,
      }),
      stepProperties: stepPropertiesSnapshotUtils.build({
        pieceModel,
        stepKind,
        stepName,
        input: stepInput,
      }),
    };

    return (
      <>
        {!sampleDataExists && !isTesting && (
          <div className="flex flex-col h-full">
            <StepDataPanelHeader status="idle" />
            <div className="flex justify-end px-3 py-2 shrink-0">
              <StepDataPanelViewToggle />
            </div>
            <div className="grow flex flex-col items-center justify-center w-full px-6 py-10 gap-4 text-center">
              <div className="flex items-center justify-center size-12 rounded-full bg-accent-3 text-accent-11">
                <FlaskConical className="size-6" />
              </div>
              <div className="flex flex-col gap-1.5 max-w-[280px]">
                <span className="text-sm font-medium text-gray-12">
                  {schemaChanged
                    ? t('Output schema changed')
                    : t('No sample data yet')}
                </span>
                <span className="text-xs text-gray-11 leading-relaxed">
                  {schemaChanged
                    ? t('Test this step again to refresh sample values.')
                    : t(
                        'Run this step to capture sample data. You can then use the result in following steps.',
                      )}
                </span>
              </div>
              <TestButtonTooltip saving={isSaving} invalid={!testable}>
                <Button
                  size="sm"
                  onClick={onTestButtonClick}
                  loading={isTesting || isSaving}
                  disabled={!testable || isLoadingDynamicProperties}
                  className="bg-accent-9 text-on-accent hover:bg-accent-9/90"
                >
                  <Play className="size-3.5 fill-current" />
                  {t('Test Step')}
                </Button>
              </TestButtonTooltip>
            </div>
          </div>
        )}
        {(sampleDataExists || isTesting) && (
          <TestSampleDataViewer
            isValid={testable && !isLoadingDynamicProperties}
            currentStep={currentStep}
            isTesting={isTesting}
            sampleData={sampleData}
            sampleDataInput={sampleDataInput ?? null}
            lastTestDate={lastTestDate}
            isSaving={isSaving}
            onRetest={onTestButtonClick}
            errorMessage={errorMessage}
            consoleLogs={consoleLogs}
            explanationContext={explanationContext}
            pieceDisplayName={pieceModel?.displayName}
            pieceSchema={
              pieceModel?.actions[stepName ?? '']?.outputSchema ?? null
            }
            onCancelTesting={() => {
              removeStepTestListener(currentStep.name);
              revertSampleDataLocally?.();
            }}
          >
            {missingPaths.length > 0 && !errorMessage && (
              <div
                role="status"
                className="mx-3 mb-2 rounded-md border border-gray-6 bg-gray-2 px-3 py-2 text-sm"
              >
                <p className="font-medium text-gray-12">
                  {t('Paths missing from this response')}
                </p>
                <ul className="mt-1 max-h-24 overflow-auto font-mono text-xs text-gray-11">
                  {missingPaths.map((path) => (
                    <li key={path} className="break-all">
                      {path}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </TestSampleDataViewer>
        )}
      </>
    );
  },
);

const isAction = (step: Step): step is FlowAction => {
  return flowStructureUtil.isAction(step.type);
};
const TestActionSection = React.memo((props: TestActionComponentProps) => {
  const currentStep = useBuilderStateContext((state) =>
    state.selectedStep
      ? flowStructureUtil.getStep(state.selectedStep, state.flowVersion.trigger)
      : null,
  );
  if (isNil(currentStep) || !isAction(currentStep)) {
    return null;
  }

  return <TestStepSectionImplementation {...props} currentStep={currentStep} />;
});

TestStepSectionImplementation.displayName = 'TestStepSectionImplementation';
TestActionSection.displayName = 'TestActionSection';

type TestActionComponentProps = {
  isSaving: boolean;
  flowVersionId: string;
  projectId: string;
};

export { TestActionSection };
