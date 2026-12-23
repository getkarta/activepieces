import { performance } from 'node:perf_hooks'
import { EngineGenericError, ExecutionType, FlowAction, FlowActionType, FlowRunStatus, FlowTrigger, GenericStepOutput, StepOutputStatus } from '@activepieces/core-execution'
import { isNil } from '@activepieces/core-utils'
import dayjs from 'dayjs'
import { flowRunProgressReporter } from '../helper/flow-run-progress-reporter'
import { loggingUtils } from '../helper/logging-utils'
import { triggerHelper } from '../helper/trigger-helper'
import { aiRouterExecuter } from './ai-router-executor'
import { BaseExecutor } from './base-executor'
import { codeExecutor } from './code-executor'
import { EngineConstants, ResolvedExecuteFlowOperation } from './context/engine-constants'
import { FlowExecutorContext } from './context/flow-execution-context'
import { loopExecutor } from './loop-executor'
import { pieceExecutor } from './piece-executor'
import { processInBatchesExecutor } from './process-in-batches-executor'
import { repeatWhileControl } from './repeat-while-control'
import { repeatWhileExecutor } from './repeat-while-executor'
import { routerExecuter } from './router-executor'

let executors: Record<FlowActionType, BaseExecutor<FlowAction>> | null = null

// ponytail: lazy because router-executor imports this module back; a module-level
// const would hit the circular import in TDZ depending on bundle order.
function getExecutors(): Record<FlowActionType, BaseExecutor<FlowAction>> {
    executors ??= {
        [FlowActionType.CODE]: codeExecutor,
        [FlowActionType.LOOP_ON_ITEMS]: loopExecutor,
        [FlowActionType.PIECE]: pieceExecutor,
        [FlowActionType.PROCESS_IN_BATCHES]: processInBatchesExecutor,
        [FlowActionType.ROUTER]: routerExecuter,
        [FlowActionType.AI_ROUTER]: aiRouterExecuter,
    }
    return executors
}

export const flowExecutor = {
    getExecutorForAction(type: FlowActionType): BaseExecutor<FlowAction> {
        const executor = getExecutors()[type]
        if (isNil(executor)) {
            throw new EngineGenericError('ExecutorNotFoundError', `Executor not found for action type: ${type}`)
        }
        return executor
    },
    async executeFromTrigger({ executionState, constants, input }: {
        executionState: FlowExecutorContext
        constants: EngineConstants
        input: ResolvedExecuteFlowOperation
    }): Promise<FlowExecutorContext> {
        const trigger = input.flowVersion.trigger
        if (input.executionType === ExecutionType.BEGIN) {
            await flowRunProgressReporter.sendUpdate({
                engineConstants: constants,
                flowExecutorContext: executionState,
            })
            void flowRunProgressReporter.backup().catch((err) => {
                console.error('[Progress] Initial payload upload failed', err)
            })
            await triggerHelper.executeOnStart(trigger, constants, input.triggerPayload)
            await flowRunProgressReporter.sendUpdate({
                engineConstants: constants,
                flowExecutorContext: executionState,
                stepNameToUpdate: trigger.name,
                startTime: dayjs().toISOString(),
            })
            executionState = await applyLogSizeLimitIfExceeded(executionState, trigger)
            if (executionState.verdict.status !== FlowRunStatus.RUNNING) {
                return executionState
            }
        }
        return flowExecutor.execute({
            action: trigger.nextAction,
            triggerName: trigger.name,
            executionState,
            constants,
        })
    },
    async execute({ action, constants, executionState, triggerName = 'trigger', stopBefore }: ExecuteParams): Promise<FlowExecutorContext> {
        const flowStartTime = performance.now()
        const testSingleStepMode = !isNil(constants.stepNameToTest)
        let flowExecutionContext = testSingleStepMode
            ? executionState
            : repeatWhileControl.prepare({ executionState, action, triggerName })
        let previousStepName = action?.name
        let currentAction: FlowAction | null | undefined = action

        while (!isNil(currentAction) && currentAction.name !== stopBefore) {
            if (currentAction.skip && !testSingleStepMode) {
                currentAction = currentAction.nextAction
                continue
            }
            await flowRunProgressReporter.sendUpdate({
                engineConstants: constants,
                flowExecutorContext: flowExecutionContext,
                stepNameToUpdate: previousStepName,
            }).catch(error => {
                console.error('Error sending update:', error)
            })

            const request = { action: currentAction, executionState: flowExecutionContext, constants }
            const region = testSingleStepMode ? undefined : repeatWhileControl.regionAtTarget(request)
            if (region) {
                flowExecutionContext = await repeatWhileExecutor.execute({ ...request, region })
                previousStepName = region.settings.id
                currentAction = region.continuation
            }
            else {
                flowExecutionContext = await executeAction(request)
                previousStepName = currentAction.name
                currentAction = currentAction.nextAction
            }
            if (testSingleStepMode || flowExecutionContext.verdict.status !== FlowRunStatus.RUNNING || repeatWhileControl.returningEdgeId(flowExecutionContext)) {
                break
            }
        }

        await flowRunProgressReporter.sendUpdate({
            engineConstants: constants,
            flowExecutorContext: flowExecutionContext,
            stepNameToUpdate: previousStepName,
        }).catch(error => {
            console.error('Error sending update:', error)
        })

        const flowEndTime = performance.now()
        return flowExecutionContext.setDuration(flowEndTime - flowStartTime)
    },
}

async function executeAction({ action, executionState, constants }: ActionParams): Promise<FlowExecutorContext> {
    const handler = flowExecutor.getExecutorForAction(action.type)
    const result = await handler.handle({ action, executionState, constants })
    if (!isNil(constants.stepNameToTest)) {
        return applyLogSizeLimitIfExceeded(result, action)
    }
    const state = await runContinueOnFailureBranchIfNeeded({ action, executionState: result, constants })
    if (repeatWhileControl.returningEdgeId(state)) {
        return state
    }
    const checked = await applyLogSizeLimitIfExceeded(state, action)
    if (checked.verdict.status !== FlowRunStatus.RUNNING || !action.repeatWhile) {
        return checked
    }
    return repeatWhileExecutor.evaluateReturn({ action, executionState: checked, constants })
}

async function runContinueOnFailureBranchIfNeeded({ action, executionState, constants }: ActionParams): Promise<FlowExecutorContext> {
    if (action.type !== FlowActionType.CODE && action.type !== FlowActionType.PIECE) {
        return executionState
    }
    const cofEnabled = action.settings.errorHandlingOptions?.continueOnFailure?.value
    if (!cofEnabled) {
        return executionState
    }
    const branches = action.continueOnFailureBranches
    if (isNil(branches?.onSuccess) && isNil(branches?.onFailure)) {
        return executionState
    }
    if (executionState.verdict.status !== FlowRunStatus.RUNNING) {
        return executionState
    }
    const stepOutput = executionState.getStepOutput(action.name)
    const stepFailed = stepOutput?.status === StepOutputStatus.FAILED
    const branchHead = stepFailed ? branches?.onFailure : branches?.onSuccess
    if (isNil(branchHead)) {
        return executionState
    }
    return flowExecutor.execute({
        action: branchHead,
        executionState,
        constants,
    })
}

const applyLogSizeLimitIfExceeded = async (
    flowExecutionContext: FlowExecutorContext,
    action: FlowAction | FlowTrigger,
): Promise<FlowExecutorContext> => {
    if (loggingUtils.isWithinSizeLimit(flowExecutionContext.logSizeBytes)) {
        return flowExecutionContext
    }
    const failed = await flowExecutionContext
        .upsertStep(action.name, GenericStepOutput.create({
            input: flowExecutionContext.getStepOutput(action.name)?.input,
            type: action.type,
            status: StepOutputStatus.FAILED,
            output: undefined,
        })
            .setErrorMessage(`Flow run data size exceeded the maximum allowed size of ${loggingUtils.maxLogSizeMb} MB`))
    return failed.setVerdict({
        status: FlowRunStatus.LOG_SIZE_EXCEEDED,
        failedStep: {
            name: action.name,
            displayName: action.displayName ?? action.name,
            message: 'Flow run logs size exceeded',
        },
    })
}

type ExecuteParams = {
    action: FlowAction | null | undefined
    executionState: FlowExecutorContext
    constants: EngineConstants
    triggerName?: string
    stopBefore?: string
}
type ActionParams = {
    action: FlowAction
    executionState: FlowExecutorContext
    constants: EngineConstants
}
