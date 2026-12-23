import { FlowAction, FlowActionType } from '../actions/action'
import { RepeatWhileSettings } from '../actions/repeat-while-settings'
import { flowStructureUtil } from './flow-structure-util'

function index(firstAction: FlowAction | undefined): RepeatWhilePosition[] {
    const positions: RepeatWhilePosition[] = []

    function visit({ first, parent }: { first: FlowAction, parent?: RepeatWhilePosition }): void {
        let previous = parent
        for (const action of [first, ...flowStructureUtil.getAllNextActionsWithoutChildren(first)]) {
            const position: RepeatWhilePosition = {
                action,
                parent,
                previous,
                disabled: action.skip === true || parent?.disabled === true,
                index: positions.length,
                subtreeEnd: positions.length + 1,
            }
            positions.push(position)
            for (const child of children(action)) {
                if (child) {
                    visit({ first: child, parent: position })
                }
            }
            position.subtreeEnd = positions.length
            previous = position
        }
    }

    if (firstAction) {
        visit({ first: firstAction })
    }
    return positions
}

function children(action: FlowAction): (FlowAction | null | undefined)[] {
    if (flowStructureUtil.isBranchedAction(action)) {
        return action.children
    }
    if (action.type === FlowActionType.LOOP_ON_ITEMS || action.type === FlowActionType.PROCESS_IN_BATCHES) {
        return [action.firstLoopAction]
    }
    if (action.type === FlowActionType.CODE || action.type === FlowActionType.PIECE) {
        return [action.continueOnFailureBranches?.onSuccess, action.continueOnFailureBranches?.onFailure]
    }
    return []
}

function pathTo(source: RepeatWhilePosition): RepeatWhilePosition[] {
    const path: RepeatWhilePosition[] = []
    let current: RepeatWhilePosition | undefined = source
    while (current) {
        path.push(current)
        current = current.previous
    }
    return path.reverse()
}

function region({ positions, source, target, settings }: RegionParams): RepeatWhileRegion {
    let boundary = source
    while (boundary.parent && boundary.parent !== target.parent) {
        boundary = boundary.parent
    }
    return {
        settings,
        sourceStepName: source.action.name,
        bodyStepNames: positions.slice(target.index, boundary.subtreeEnd).map(position => position.action.name),
        continuation: boundary.action.nextAction,
    }
}

export const repeatWhileExecutionPlan = { index, pathTo, region }

export type RepeatWhileExecutionPlan = {
    firstAction?: FlowAction
    regions: RepeatWhileRegion[]
}

export type RepeatWhileRegion = {
    settings: RepeatWhileSettings
    sourceStepName: string
    bodyStepNames: string[]
    continuation?: FlowAction
}

export type RepeatWhilePosition = {
    action: FlowAction
    previous?: RepeatWhilePosition
    parent?: RepeatWhilePosition
    disabled: boolean
    index: number
    subtreeEnd: number
}

type RegionParams = {
    positions: RepeatWhilePosition[]
    source: RepeatWhilePosition
    target: RepeatWhilePosition
    settings: RepeatWhileSettings
}
