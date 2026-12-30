import { FlowAction } from '../actions/action'
import { FlowVersion } from '../flow-version'
import { flowStructureUtil } from '../util/flow-structure-util'
import { addActionUtils } from './add-action-util'

export function _getActionsForCopy(selectedSteps: string[], flowVersion: FlowVersion): FlowAction[] {
    const selected = new Set(selectedSteps)
    const steps = flowStructureUtil.getAllSteps(flowVersion.trigger)
        .filter(flowStructureUtil.isStepAction)
        .filter(step => selected.has(step.name))
    const actions = steps
        .filter(step => !steps.some(parent => parent.name !== step.name && flowStructureUtil.isChildOf(parent, step.name)))
        .map(step => structuredClone({ ...step, nextAction: undefined }))
    addActionUtils.assertCompleteCopy({ actions, flowVersion })
    return actions
}
