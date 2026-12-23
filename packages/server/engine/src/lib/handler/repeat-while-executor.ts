import { setImmediate } from 'node:timers/promises'
import { EngineGenericError, FlowAction, FlowRunStatus, RepeatWhileExitReason, RepeatWhileRegion, RepeatWhileSettings, RepeatWhileStepOutput, StepOutputStatus } from '@activepieces/core-execution'
import { loggingUtils } from '../helper/logging-utils'
import { utils } from '../utils'
import { EngineConstants } from './context/engine-constants'
import { FlowExecutorContext } from './context/flow-execution-context'
import { flowExecutor } from './flow-executor'
import { evaluateRepeatWhileConditions } from './repeat-while-condition-evaluator'
import { repeatWhileDelayHandler } from './repeat-while-delay-handler'

async function execute({ region, action, executionState, constants }: ExecuteParams): Promise<FlowExecutorContext> {
    const edgeId = region.settings.id
    const parent = executionState.currentPath
    const saved = executionState.getRepeatWhileStepOutput({ edgeId })
    if (saved?.status === StepOutputStatus.SUCCEEDED) {
        return executionState
    }
    let edge = saved ?? RepeatWhileStepOutput.init()
    let state = saved ? executionState : await executionState.upsertStep(edgeId, edge)
    let completed = false
    while (!completed) {
        const pending = edge.pendingReturn
        if (pending) {
            if (pending.waitpointId && !repeatWhileDelayHandler.canResume({ pending, constants })) {
                return state.setVerdict({ status: FlowRunStatus.PAUSED })
            }
            await setImmediate()
            edge = edge.startPass({ destinationPass: pending.destinationPass })
            state = await state.upsertStep(edgeId, edge)
        }
        const path = parent.loopIteration({ loopName: edgeId, iteration: edge.currentPass })
        const pass = await flowExecutor.execute({
            action,
            executionState: state.setCurrentPath(path),
            constants,
            stopBefore: region.continuation?.name,
        })
        state = pass.setCurrentPath(parent)
        if (state.verdict.status !== FlowRunStatus.RUNNING) {
            return state
        }
        const updated = state.getRepeatWhileStepOutput({ edgeId })
        if (!updated) {
            throw new EngineGenericError('MissingRepeatWhileOutput', `Missing Repeat While journal for ${edgeId}`)
        }
        edge = updated
        completed = !edge.pendingReturn
    }
    const exitReason = getExitReason({ region, edge })
    return state.upsertStep(edgeId, edge.complete(exitReason))
}

function getExitReason({ region, edge }: { region: RepeatWhileRegion, edge: RepeatWhileStepOutput }): RepeatWhileExitReason {
    if (!Object.hasOwn(edge.output.iterations[edge.currentPass], region.sourceStepName)) {
        return 'SOURCE_NOT_REACHED'
    }
    return edge.output.iterationsUsed >= region.settings.maxIterations ? 'MAX_ITERATIONS' : 'CONDITION_FALSE'
}

async function evaluateReturn({ action, executionState, constants }: ActionParams): Promise<FlowExecutorContext> {
    const settings = action.repeatWhile
    if (!settings || executionState.currentPath.path[0]?.[0] !== settings.id) {
        return executionState
    }
    const edge = executionState.getRepeatWhileStepOutput({ edgeId: settings.id })
    if (!edge || edge.output.iterationsUsed >= settings.maxIterations) {
        return executionState
    }
    const { data: accepted, error } = await utils.tryCatchAndThrowOnEngineError(() =>
        decideReturn({ settings, edge, executionState, constants }),
    )
    if (error) {
        return executionState.setVerdict({
            status: FlowRunStatus.FAILED,
            failedStep: { name: action.name, displayName: action.displayName, message: utils.formatError(error) },
        })
    }
    if (!accepted) {
        return executionState
    }
    const path = executionState.currentPath
    const updated = await executionState.setCurrentPath(path.removeLast()).upsertStep(settings.id, accepted)
    const state = updated.setCurrentPath(path)
    if (!loggingUtils.isWithinSizeLimit(state.logSizeBytes)) {
        return state.setVerdict({
            status: FlowRunStatus.LOG_SIZE_EXCEEDED,
            failedStep: { name: action.name, displayName: action.displayName, message: 'Flow run logs size exceeded' },
        })
    }
    return accepted.status === StepOutputStatus.PAUSED ? state.setVerdict({ status: FlowRunStatus.PAUSED }) : state
}

async function decideReturn({ settings, edge, executionState, constants }: DecisionParams): Promise<RepeatWhileStepOutput | undefined> {
    const matches = await evaluateRepeatWhileConditions({ conditions: settings.conditions, executionState, constants })
    if (!matches) {
        return undefined
    }
    const delay = settings.delayBeforeIteration
    const sourcePass = edge.currentPass
    if (delay.type === 'NONE') {
        return edge.acceptReturn({ sourcePass })
    }
    const wait = await repeatWhileDelayHandler.prepareWait({ delay, executionState, constants })
    return edge.acceptReturn({ sourcePass, wait })
}

export const repeatWhileExecutor = { execute, evaluateReturn }

type ActionParams = {
    action: FlowAction
    executionState: FlowExecutorContext
    constants: EngineConstants
}
type ExecuteParams = ActionParams & { region: RepeatWhileRegion }
type DecisionParams = Omit<ActionParams, 'action'> & {
    settings: RepeatWhileSettings
    edge: RepeatWhileStepOutput
}
