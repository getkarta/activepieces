import { FlowAction } from '../actions/action'
import { FlowVersion } from '../flow-version'
import { repeatWhileExecutionPlan } from '../util/repeat-while-execution-plan'
import { addActionUtils } from './add-action-util'
import { _getImportOperations } from './import-flow'
import { FlowOperationRequest, flowOperations, FlowOperationType, StepLocationRelativeToParent } from './index'


export type InsideBranchPasteLocation = {
    branchIndex: number
    stepLocationRelativeToParent: StepLocationRelativeToParent.INSIDE_BRANCH
    parentStepName: string
}

export type OutsideBranchPasteLocation = {
    parentStepName: string
    stepLocationRelativeToParent:
    | StepLocationRelativeToParent.AFTER
    | StepLocationRelativeToParent.INSIDE_LOOP
    | StepLocationRelativeToParent.INSIDE_BATCH
    | StepLocationRelativeToParent.INSIDE_ON_SUCCESS_BRANCH
    | StepLocationRelativeToParent.INSIDE_ON_FAILURE_BRANCH
}

export type PasteLocation = InsideBranchPasteLocation | OutsideBranchPasteLocation

export const _getOperationsForPaste = (
    actions: FlowAction[],
    flowVersion: FlowVersion,
    pastingDetails: PasteLocation,
) => {
    const clonedActions = addActionUtils.cloneActions({ flowVersion, actions })
    const operations: FlowOperationRequest[] = []
    for (let i = 0; i < clonedActions.length; i++) {
        if (i === 0) {
            operations.push({
                type: FlowOperationType.ADD_ACTION,
                request: {
                    action: clonedActions[i],
                    parentStep: pastingDetails.parentStepName,
                    stepLocationRelativeToParent: pastingDetails.stepLocationRelativeToParent,
                    branchIndex: pastingDetails.stepLocationRelativeToParent === StepLocationRelativeToParent.INSIDE_BRANCH ? pastingDetails.branchIndex : undefined,
                },
            })
        }
        else {
            operations.push({
                type: FlowOperationType.ADD_ACTION,
                request: {
                    action: clonedActions[i],
                    parentStep: clonedActions[i - 1].name,
                    stepLocationRelativeToParent: StepLocationRelativeToParent.AFTER,
                },
            })
        }
        const importOperations = _getImportOperations(clonedActions[i])
        operations.push(...importOperations)
    }
    const hasEdge = (root: FlowAction | undefined): boolean =>
        repeatWhileExecutionPlan.index(root).some(({ action }) => action.repeatWhile !== undefined)
    if (clonedActions.some(hasEdge) || hasEdge(flowVersion.trigger.nextAction)) {
        operations.reduce((version, operation) => flowOperations.apply(version, operation), flowVersion)
    }
    return operations
}
