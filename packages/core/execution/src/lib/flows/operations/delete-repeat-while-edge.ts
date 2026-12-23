import { FlowVersion } from '../flow-version'
import { flowStructureUtil } from '../util/flow-structure-util'
import { RepeatWhileConflictError } from '../util/repeat-while-validator'
import type { DeleteRepeatWhileEdgeRequest } from './index'

export function _deleteRepeatWhileEdge({ flowVersion, request }: { flowVersion: FlowVersion, request: DeleteRepeatWhileEdgeRequest }): FlowVersion {
    const { sourceStepName, edgeId } = request
    const source = flowStructureUtil.getStep(sourceStepName, flowVersion.trigger)
    if (!source || !('repeatWhile' in source) || !source.repeatWhile) {
        throw new RepeatWhileConflictError({ code: 'EDGE_NOT_FOUND', sourceStepName })
    }
    if (source.repeatWhile.id !== edgeId) {
        throw new RepeatWhileConflictError({ code: 'EDGE_ID_MISMATCH', sourceStepName })
    }
    return flowStructureUtil.transferFlow(flowVersion, step => {
        if (step.name !== sourceStepName || !('repeatWhile' in step)) {
            return step
        }
        const { repeatWhile: _repeatWhile, ...action } = step
        return action
    })
}
