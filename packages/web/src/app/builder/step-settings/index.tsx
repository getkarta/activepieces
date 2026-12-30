import { apiOutputPaths, isNil, kartaLlm } from '@activepieces/core-utils';
import {
  FlowAction,
  FlowActionType,
  PieceAction,
  OutputMappingIssue,
  outputReferenceValidator,
  selectedOutputSchema,
  FlowOperationType,
  FlowTrigger,
  FlowTriggerType,
  flowPieceUtil,
  flowStructureUtil,
} from '@activepieces/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import deepEqual from 'deep-equal';
import { t } from 'i18next';
import { useEffect, useRef, useState } from 'react';
import { useForm, Resolver } from 'react-hook-form';

import {
  useBuilderStateContext,
  useBuilderStore,
} from '@/app/builder/builder-hooks';
import { Button } from '@/components/ui/button';
import { Form } from '@/components/ui/form';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  stepsHooks,
  pieceSelectorUtils,
  formUtils,
  PieceIcon,
  PieceStepMetadata,
} from '@/features/pieces';
import { projectCollectionUtils } from '@/features/projects';
import { cn, GAP_SIZE_FOR_STEP_SETTINGS } from '@/lib/utils';

import { ActionErrorHandlingForm } from '../piece-properties/action-error-handling';
import { DynamicPropertiesProvider } from '../piece-properties/dynamic-properties-context';
import { OutputChangeImpactDialog } from '../piece-properties/output-change-impact-dialog';
import { SidebarHeader } from '../sidebar-header';
import { StepDataPanelHost } from '../step-data/step-data-panel-host';
import {
  ActionTestRunnerProvider,
  TriggerTestRunnerProvider,
} from '../test-step/test-runner-context';
import { TestStepCTAButton } from '../test-step/test-step-cta-button';

import { AgentSettings } from './agent-settings';
import { AiRouterSettings } from './ai-router-settings';
import { CodeSettings } from './code-settings';
import EditableStepName from './editable-step-name';
import { LoopsSettings } from './loops-settings';
import {
  OperandIssueContext,
  OutputMappingIssues,
} from './output-mapping-issues';
import { PieceSettings } from './piece-settings';
import { ProcessInBatchesSettings } from './process-in-batches-settings';
import { RouterSettings } from './router-settings';
import { StepNavigationButtons } from './step-navigation-buttons';
import { useStepSettingsContext } from './step-settings-context';
import { UpdatePieceVersionDialog } from './update-piece-version-dialog/update-piece-version-dialog';
import { useOutputMappings, outputImpact } from './use-output-mappings';

const StepSettingsContainer = () => {
  const builder = useBuilderStore();
  const { selectedStep, pieceModel, formSchema } = useStepSettingsContext();
  const { project } = projectCollectionUtils.useCurrentProject();
  const [
    readonly,
    exitStepSettings,
    applyOperation,
    saving,
    flowVersion,
    selectedBranchIndex,
    setSelectedBranchIndex,
    run,
    stepDataPanelView,
    isStepDataPanelOpen,
  ] = useBuilderStateContext((state) => [
    state.readonly,
    state.exitStepSettings,
    state.applyOperation,
    state.saving,
    state.flowVersion,
    state.selectedBranchIndex,
    state.setSelectedBranchIndex,
    state.run,
    state.stepDataPanelView,
    state.isStepDataPanelOpen,
  ]);

  const { stepMetadata } = stepsHooks.useStepMetadata({
    step: selectedStep,
  });

  const mappings = useOutputMappings({
    version: flowVersion,
    step: selectedStep,
    pieceModel,
  });
  const [pending, setPending] = useState<{
    candidate: PieceAction;
    issues: OutputMappingIssue[];
  }>();
  const edgeIssues = mappings.issues.filter((issue) => issue.edgeId);
  const hasMappingErrors = mappings.issues.some(
    (issue) => issue.severity === 'error',
  );
  const testStep =
    !selectedStep.valid &&
    selectedOutputSchema.isApiStep(selectedStep) &&
    edgeIssues.some((issue) => issue.severity === 'error') &&
    !mappings.issues.some(
      (issue) => !issue.edgeId && issue.severity === 'error',
    ) &&
    pieceModel?.actions[selectedStep.settings.actionName] &&
    !outputReferenceValidator.hasInvalidDeclaration(selectedStep) &&
    formSchema.safeParse(selectedStep).success
      ? { ...selectedStep, valid: true }
      : selectedStep;

  const currentValuesRef = useRef<FlowAction | FlowTrigger>(selectedStep);
  const form = useForm<FlowAction | FlowTrigger>({
    mode: 'all',
    disabled: readonly,
    reValidateMode: 'onChange',
    defaultValues: selectedStep,
    resetOptions: {
      keepDefaultValues: false,
      keepDirtyValues: true,
    },
    resolver: async (values, context, options) => {
      const result = await (
        zodResolver(formSchema) as unknown as Resolver<FlowAction | FlowTrigger>
      )(values, context, options);

      const cleanedNewValues = formUtils.removeUndefinedFromInput(values);
      const cleanedCurrentValues = formUtils.removeUndefinedFromInput(
        currentValuesRef.current,
      );
      const valid = Object.keys(result.errors).length === 0;
      cleanedNewValues.valid = valid && !hasMappingErrors;
      if (
        cleanedNewValues.type === FlowTriggerType.EMPTY ||
        (isNil(pieceModel) &&
          (cleanedNewValues.type === FlowActionType.PIECE ||
            cleanedNewValues.type === FlowTriggerType.PIECE))
      ) {
        return result;
      }
      if (
        deepEqual(
          stripSampleData(cleanedNewValues),
          stripSampleData(cleanedCurrentValues),
        )
      ) {
        return result;
      }
      if (selectedStep.type === FlowActionType.PIECE) {
        const currentStep = flowStructureUtil.getStep(
          selectedStep.name,
          builder.getState().flowVersion.trigger,
        );
        if (
          currentStep?.type !== FlowActionType.PIECE ||
          currentStep.settings.pieceName !== selectedStep.settings.pieceName ||
          currentStep.settings.pieceVersion !==
            selectedStep.settings.pieceVersion ||
          currentStep.settings.actionName !== selectedStep.settings.actionName
        ) {
          return result;
        }
      }
      if (
        cleanedNewValues.type === FlowActionType.PIECE &&
        apiOutputPaths.isApiCall(cleanedNewValues.settings) &&
        !apiOutputPaths.validateApiConfiguration({
          outputFields: cleanedNewValues.settings.input.outputFields,
          propertySettings: cleanedNewValues.settings.propertySettings,
        }).success
      ) {
        return result;
      }
      if (selectedOutputSchema.isLlmStep(cleanedNewValues)) {
        if (
          !kartaLlm.resolveLlmOutputFields(
            cleanedNewValues.settings.input.fields,
          ).success
        ) {
          return result;
        }
        const issues = outputImpact({
          version: builder.getState().flowVersion,
          candidate: cleanedNewValues,
          properties: mappings.properties,
        });
        if (issues.length) {
          setPending({ candidate: structuredClone(cleanedNewValues), issues });
          return result;
        }
      }
      //We need to copy the object because the form is using the same object reference
      currentValuesRef.current = JSON.parse(JSON.stringify(cleanedNewValues));
      if (cleanedNewValues.type === FlowTriggerType.PIECE) {
        applyOperation({
          type: FlowOperationType.UPDATE_TRIGGER,
          request: {
            ...cleanedNewValues,
            valid,
          },
        });
      } else {
        applyOperation({
          type: FlowOperationType.UPDATE_ACTION,
          request: {
            ...cleanedNewValues,
            valid,
          },
        });
      }
      return result;
    },
  });

  const sidebarHeaderContainerRef = useRef<HTMLDivElement>(null);
  const modifiedStep = form.getValues();
  const isManualTrigger =
    modifiedStep.type === FlowTriggerType.PIECE &&
    pieceSelectorUtils.isManualTrigger({
      pieceName: modifiedStep.settings.pieceName,
      triggerName: modifiedStep.settings.triggerName ?? '',
    });
  const isEmptyTrigger = modifiedStep.type === FlowTriggerType.EMPTY;
  const showGenerateSampleData =
    !readonly && !isManualTrigger && !isEmptyTrigger;
  const showStepInputOutFromRun =
    !isNil(run) && !isManualTrigger && !isEmptyTrigger;

  const [isEditingStepOrBranchName, setIsEditingStepOrBranchName] =
    useState(false);
  const runAgentStep =
    modifiedStep.settings.pieceName === '@activepieces/piece-ai' &&
    modifiedStep.settings.actionName === 'run_agent';

  const showActionErrorHandlingForm =
    !isNil(stepMetadata) &&
    (modifiedStep.type === FlowActionType.CODE ||
      (modifiedStep.type === FlowActionType.PIECE && runAgentStep));

  useEffect(() => {
    //RHF doesn't automatically trigger validation when the form is rendered, so we need to trigger it manually
    form.trigger();
  }, []);

  const showTestPanel = showGenerateSampleData || showStepInputOutFromRun;

  const settingsForm = (
    <ScrollArea className="h-full">
      <div
        className={cn(
          'flex flex-col px-4 pb-6 pt-3',
          GAP_SIZE_FOR_STEP_SETTINGS,
        )}
      >
        <OutputMappingIssues
          issues={mappings.issues.filter(
            (issue) =>
              issue.edgeId ||
              modifiedStep.type !== FlowActionType.ROUTER ||
              !issue.input.startsWith(
                `settings.branches[${selectedBranchIndex}].`,
              ),
          )}
        />
        {edgeIssues.length > 0 && !readonly && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              builder
                .getState()
                .openRepeatWhile({ sourceStepName: selectedStep.name })
            }
          >
            {t('Review Repeat While')}
          </Button>
        )}
        {modifiedStep.type === FlowActionType.LOOP_ON_ITEMS && (
          <LoopsSettings readonly={readonly}></LoopsSettings>
        )}
        {modifiedStep.type === FlowActionType.PROCESS_IN_BATCHES && (
          <ProcessInBatchesSettings
            readonly={readonly}
          ></ProcessInBatchesSettings>
        )}
        {modifiedStep.type === FlowActionType.CODE && (
          <CodeSettings readonly={readonly}></CodeSettings>
        )}
        {modifiedStep.type === FlowActionType.PIECE &&
          runAgentStep &&
          modifiedStep && (
            <AgentSettings
              step={modifiedStep}
              flowId={flowVersion.flowId}
              readonly={readonly}
            />
          )}
        {modifiedStep.type === FlowActionType.PIECE &&
          !runAgentStep &&
          modifiedStep && (
            <PieceSettings
              step={modifiedStep}
              flowId={flowVersion.flowId}
              readonly={readonly}
            ></PieceSettings>
          )}
        {modifiedStep.type === FlowActionType.ROUTER && modifiedStep && (
          <OperandIssueContext.Provider value={mappings.issues}>
            <RouterSettings readonly={readonly} />
          </OperandIssueContext.Provider>
        )}
        {modifiedStep.type === FlowActionType.AI_ROUTER && modifiedStep && (
          <AiRouterSettings readonly={readonly}></AiRouterSettings>
        )}
        {modifiedStep.type === FlowTriggerType.PIECE && modifiedStep && (
          <PieceSettings
            step={modifiedStep}
            flowId={flowVersion.flowId}
            readonly={readonly}
          ></PieceSettings>
        )}
        {showActionErrorHandlingForm && (
          <ActionErrorHandlingForm
            hideContinueOnFailure={
              stepMetadata.type === FlowActionType.PIECE
                ? stepMetadata.errorHandlingOptions?.continueOnFailure?.hide
                : false
            }
            disabled={readonly}
            hideRetryOnFailure={
              stepMetadata.type === FlowActionType.PIECE
                ? stepMetadata.errorHandlingOptions?.retryOnFailure?.hide
                : false
            }
          ></ActionErrorHandlingForm>
        )}
      </div>
    </ScrollArea>
  );

  return (
    <Form {...form}>
      <form
        onSubmit={(e) => e.preventDefault()}
        onChange={(e) => e.preventDefault()}
        className="w-full h-full flex flex-col"
      >
        <div
          ref={sidebarHeaderContainerRef}
          className="relative z-10 bg-gray-1"
        >
          <SidebarHeader
            onClose={() => exitStepSettings()}
            leadingIcon={
              stepMetadata ? (
                <PieceIcon
                  logoUrl={stepMetadata.logoUrl}
                  displayName={stepMetadata.displayName}
                  showTooltip={false}
                  border={false}
                  size="md"
                />
              ) : null
            }
            actions={
              <div className="flex items-center gap-1">
                {isPieceMetadata(stepMetadata) &&
                  stepMetadata.pieceVersion &&
                  (modifiedStep.type === FlowActionType.PIECE ||
                    modifiedStep.type === FlowTriggerType.PIECE) && (
                    <PieceVersionInHeader
                      step={modifiedStep}
                      pieceVersion={stepMetadata.pieceVersion}
                      readonly={readonly}
                    />
                  )}
                <StepNavigationButtons />
              </div>
            }
          >
            <EditableStepName
              selectedBranchIndex={selectedBranchIndex}
              stepIndex={flowStructureUtil.getStepNumber(
                flowVersion.trigger,
                selectedStep.name,
              )}
              setDisplayName={(value) => {
                form.setValue('displayName', value, {
                  shouldValidate: true,
                });
              }}
              readonly={readonly}
              displayName={modifiedStep.displayName}
              branchName={
                !isNil(selectedBranchIndex)
                  ? modifiedStep.settings.branches?.[selectedBranchIndex]
                      ?.branchName
                  : undefined
              }
              setBranchName={(value) => {
                if (!isNil(selectedBranchIndex)) {
                  form.setValue(
                    `settings.branches[${selectedBranchIndex}].branchName`,
                    value,
                    {
                      shouldValidate: true,
                    },
                  );
                }
              }}
              setSelectedBranchIndex={setSelectedBranchIndex}
              isEditingStepOrBranchName={isEditingStepOrBranchName}
              setIsEditingStepOrBranchName={setIsEditingStepOrBranchName}
              tooltipTitle={
                stepMetadata?.actionOrTriggerOrAgentDisplayName ||
                stepMetadata?.displayName
              }
              tooltipDescription={
                stepMetadata?.actionOrTriggerOrAgentDescription ||
                stepMetadata?.description
              }
              pieceVersion={
                isPieceMetadata(stepMetadata)
                  ? stepMetadata.pieceVersion
                  : undefined
              }
            ></EditableStepName>
          </SidebarHeader>
          <div
            aria-hidden
            className="pointer-events-none absolute -bottom-3 left-0 right-0 h-3 bg-gradient-to-b from-gray-1 to-transparent"
          />
        </div>

        <DynamicPropertiesProvider
          key={`${selectedStep.name}-${selectedStep.type}`}
        >
          <StepTestRunnerProvider step={testStep}>
            <StepSettingsLayout
              isSplit={
                showTestPanel &&
                isStepDataPanelOpen &&
                stepDataPanelView === 'split'
              }
              showTestPanel={showTestPanel}
              isStepDataPanelOpen={isStepDataPanelOpen}
              settingsForm={settingsForm}
              testPanelHost={
                showTestPanel ? (
                  <StepDataPanelHost
                    mode={stepDataPanelView === 'split' ? 'split' : 'drawer'}
                    flowId={flowVersion.flowId}
                    flowVersionId={flowVersion.id}
                    projectId={project?.id}
                    stepType={modifiedStep.type}
                    showGenerateSampleData={showGenerateSampleData}
                    showStepInputOutFromRun={showStepInputOutFromRun}
                    saving={saving}
                  />
                ) : null
              }
            />
          </StepTestRunnerProvider>
        </DynamicPropertiesProvider>
      </form>
      {pending && (
        <OutputChangeImpactDialog
          trigger={flowVersion.trigger}
          issues={pending.issues}
          onCancel={() => {
            setPending(undefined);
            form.reset(currentValuesRef.current, { keepDirtyValues: false });
          }}
          onApply={() => {
            currentValuesRef.current = structuredClone(pending.candidate);
            setPending(undefined);
            applyOperation({
              type: FlowOperationType.UPDATE_ACTION,
              request: pending.candidate,
            });
          }}
        />
      )}
    </Form>
  );
};
StepSettingsContainer.displayName = 'StepSettingsContainer';
export { StepSettingsContainer };

type StepSettingsLayoutProps = {
  isSplit: boolean;
  showTestPanel: boolean;
  isStepDataPanelOpen: boolean;
  settingsForm: React.ReactNode;
  testPanelHost: React.ReactNode;
};

const StepSettingsLayout = ({
  isSplit,
  showTestPanel,
  isStepDataPanelOpen,
  settingsForm,
  testPanelHost,
}: StepSettingsLayoutProps) => {
  if (isSplit) {
    return (
      <div className="relative flex-1 min-h-0 flex flex-row">
        <div className="w-1/2 min-w-0 min-h-0 h-full">{settingsForm}</div>
        {testPanelHost && (
          <div className="w-1/2 min-w-0 min-h-0 h-full pt-2 pl-1">
            {testPanelHost}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative flex-1 min-h-0 flex flex-col w-full">
      <div
        className={cn(
          'min-h-0',
          showTestPanel && isStepDataPanelOpen ? 'h-[40%]' : 'flex-1',
        )}
      >
        {settingsForm}
      </div>
      {showTestPanel && !isStepDataPanelOpen && (
        <div className="shrink-0">
          <TestStepCTAButton />
        </div>
      )}
      {testPanelHost && (
        <div
          className={cn(
            'absolute bottom-0 left-0 right-0 h-0 transition-all z-50',
            {
              'h-[60%]': isStepDataPanelOpen,
            },
          )}
        >
          {testPanelHost}
        </div>
      )}
    </div>
  );
};

type PieceVersionInHeaderProps = {
  step: FlowAction | FlowTrigger;
  pieceVersion: string;
  readonly: boolean;
};

const PieceVersionInHeader = ({
  step,
  pieceVersion,
  readonly,
}: PieceVersionInHeaderProps) => {
  const exactVersion = flowPieceUtil.getExactVersion(pieceVersion);
  const showSwitcher =
    !readonly &&
    (step.type === FlowActionType.PIECE || step.type === FlowTriggerType.PIECE);
  return (
    <div className="flex items-center gap-1 shrink-0">
      <span className="text-xs text-gray-11">v{exactVersion}</span>
      {showSwitcher && (
        <UpdatePieceVersionDialog step={step} currentVersion={exactVersion} />
      )}
    </div>
  );
};

const isFlowActionStep = (step: FlowAction | FlowTrigger): step is FlowAction =>
  flowStructureUtil.isAction(step.type);

const StepTestRunnerProvider = ({
  step,
  children,
}: {
  step: FlowAction | FlowTrigger;
  children: React.ReactNode;
}) => {
  if (isFlowActionStep(step)) {
    return (
      <ActionTestRunnerProvider step={step} key={step.name}>
        {children}
      </ActionTestRunnerProvider>
    );
  }
  return (
    <TriggerTestRunnerProvider step={step} key={step.name}>
      {children}
    </TriggerTestRunnerProvider>
  );
};

const stripSampleData = (step: FlowAction | FlowTrigger) => {
  const { sampleData: _, ...settingsWithoutSampleData } = step.settings;
  const { lastUpdatedDate: __, ...stepWithoutMetadata } = step;

  return { ...stepWithoutMetadata, settings: settingsWithoutSampleData };
};

const isPieceMetadata = (
  metadata: { type: FlowActionType | FlowTriggerType } | undefined,
): metadata is PieceStepMetadata =>
  metadata?.type === FlowActionType.PIECE ||
  metadata?.type === FlowTriggerType.PIECE;
