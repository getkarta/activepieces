import { FlowAction, RepeatWhileRegion, RepeatWhileStepOutput, repeatWhileValidator } from '@activepieces/core-execution'
import { FlowExecutorContext } from './context/flow-execution-context'

function prepare({ executionState, action, triggerName }: PrepareParams): FlowExecutorContext {
    if (executionState.repeatWhile || !action) {
        return executionState
    }
    const { regions } = repeatWhileValidator.planForExecution({ firstAction: action, triggerName })
    return new FlowExecutorContext({
        ...executionState,
        repeatWhile: {
            byTarget: new Map(regions.map(region => [region.settings.targetStepName, region])),
        },
    })
}

function regionAtTarget({ action, executionState }: TargetParams): RepeatWhileRegion | undefined {
    return executionState.currentPath.path.length === 0 ? executionState.repeatWhile?.byTarget.get(action.name) : undefined
}

function returningEdgeId(state: FlowExecutorContext): string | undefined {
    const edgeId = state.currentPath.path[0]?.[0]
    if (!edgeId || !state.repeatWhile?.byTarget.size) {
        return undefined
    }
    const edge = state.getStepOutput(edgeId, [])
    return edge instanceof RepeatWhileStepOutput && edge.pendingReturn ? edgeId : undefined
}

export const repeatWhileControl = { prepare, regionAtTarget, returningEdgeId }

export type RepeatWhileControl = {
    byTarget: ReadonlyMap<string, RepeatWhileRegion>
}

type PrepareParams = {
    executionState: FlowExecutorContext
    action: FlowAction | null | undefined
    triggerName: string
}
type TargetParams = { action: FlowAction, executionState: FlowExecutorContext }
