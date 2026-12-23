import { BranchCondition } from '@activepieces/core-execution'
import { LATEST_CONTEXT_VERSION } from '@activepieces/pieces-framework'
import { EngineConstants } from './context/engine-constants'
import { FlowExecutorContext } from './context/flow-execution-context'
import { evaluateConditions } from './router-executor'

export async function evaluateRepeatWhileConditions({ conditions = [], executionState, constants }: EvaluateParams): Promise<boolean> {
    if (conditions.length === 0) {
        return true
    }
    const { resolvedInput } = await constants.getPropsResolver({ contextVersion: LATEST_CONTEXT_VERSION }).resolve<BranchCondition[][]>({
        unresolvedInput: conditions,
        executionState,
    })
    return evaluateConditions(resolvedInput)
}

type EvaluateParams = {
    conditions?: BranchCondition[][]
    executionState: FlowExecutorContext
    constants: EngineConstants
}
