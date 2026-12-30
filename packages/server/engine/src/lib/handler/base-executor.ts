import { BaseStepOutput, FlowAction, FlowRunStatus, StepOutputStatus } from '@activepieces/core-execution'
import { ApiOutputValidationError, isNil, spreadIfDefined } from '@activepieces/core-utils'
import { utils } from '../utils'
import { EngineConstants } from './context/engine-constants'
import { FlowExecutorContext, StepFailureType } from './context/flow-execution-context'

export async function failStep({ action, executionState, stepOutput, error, durationMs, failureType }: FailStepParams): Promise<FlowExecutorContext> {
    const message = failureType === 'OUTPUT_VALIDATION' && ApiOutputValidationError.is(error)
        ? JSON.stringify({ code: error.code, errors: error.errors })
        : utils.formatError(error)
    const failed = stepOutput.setStatus(StepOutputStatus.FAILED).setErrorMessage(message)
    const withDuration = isNil(durationMs) ? failed : failed.setDuration(durationMs)
    return (await executionState.upsertStep(action.name, withDuration)).setVerdict({
        status: FlowRunStatus.FAILED,
        ...spreadIfDefined('failureType', failureType),
        failedStep: {
            name: action.name,
            displayName: action.displayName ?? action.name,
            message,
        },
    })
}

export type ActionHandler<T extends FlowAction> = (request: { action: T, executionState: FlowExecutorContext, constants: EngineConstants }) => Promise<FlowExecutorContext>

export type BaseExecutor<T extends FlowAction> = {
    handle(request: {
        action: T
        executionState: FlowExecutorContext
        constants: EngineConstants
    }): Promise<FlowExecutorContext>
}

type FailStepParams = {
    action: Pick<FlowAction, 'name' | 'displayName'>
    executionState: FlowExecutorContext
    stepOutput: BaseStepOutput
    error: Error
    failureType?: StepFailureType
    durationMs?: number
}
