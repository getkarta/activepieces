import { FlowVersion } from '../flow-version'
import { flowStructureUtil } from '../util/flow-structure-util'
import { RepeatWhileConflictError } from '../util/repeat-while-validator'
import type { UpsertRepeatWhileEdgeRequest } from './index'

export function _upsertRepeatWhileEdge({ flowVersion, request }: { flowVersion: FlowVersion, request: UpsertRepeatWhileEdgeRequest }): FlowVersion {
    const { sourceStepName, settings } = request
    if (sourceStepName === flowVersion.trigger.name) {
        throw new RepeatWhileConflictError({ code: 'TRIGGER_SOURCE', sourceStepName })
    }
    const source = flowStructureUtil.getStep(sourceStepName, flowVersion.trigger)
    if (!source) {
        throw new RepeatWhileConflictError({ code: 'SOURCE_NOT_FOUND', sourceStepName })
    }
    if ('repeatWhile' in source && source.repeatWhile && source.repeatWhile.id !== settings.id) {
        throw new RepeatWhileConflictError({ code: 'EDGE_ID_MISMATCH', sourceStepName })
    }
    return flowStructureUtil.transferFlow(flowVersion, step =>
        step.name === sourceStepName ? { ...step, repeatWhile: settings } : step,
    )
}
