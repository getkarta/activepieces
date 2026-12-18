import { FlowActionType, flowStructureUtil, FlowTrigger, FlowTriggerType, Step, UpdateActionRequest } from '@activepieces/core-execution'

function isAllowed({ type, pieceName, actionName }: ActionChoice): boolean {
    if (type !== FlowActionType.PIECE) {
        return type === FlowActionType.ROUTER
    }
    return pieceName !== undefined && actionName !== undefined && allowedActions.get(pieceName)?.includes(actionName) === true
}

function getViolation({ root, previousTrigger }: { root: Step, previousTrigger?: FlowTrigger }): string | undefined {
    const previousSteps = new Map(previousTrigger ? flowStructureUtil.getAllSteps(previousTrigger).map(step => [step.name, step]) : [])
    for (const step of flowStructureUtil.getAllSteps(root)) {
        if (step.type === FlowTriggerType.PIECE || step.type === FlowTriggerType.EMPTY) {
            continue
        }
        const message = getStepViolation({ step, previous: previousSteps.get(step.name) })
        previousSteps.delete(step.name)
        if (message) return message
    }
    return undefined
}

function getStepViolation({ step, previous }: { step: UpdateActionRequest, previous?: Step }): string | undefined {
    const { type, displayName, name } = step
    const piece = type === FlowActionType.PIECE ? step.settings : undefined
    if (communityFlowActions.isAllowed({ type, pieceName: piece?.pieceName, actionName: piece?.actionName })) return undefined
    if (previous?.type === type) {
        if (previous.type !== FlowActionType.PIECE) return undefined
        if (previous.settings.pieceName === piece?.pieceName && previous.settings.actionName === piece?.actionName) return undefined
    }
    const operation = piece ? `${piece.pieceName}/${piece.actionName ?? ''}` : type
    return `Step "${displayName}" (${name}) uses an unavailable action (${operation}). Choose Router, Delay, Karta Voice Call, or Action.`
}

const allowedActions = new Map<string, string[]>([
    ['@activepieces/piece-delay', ['delayFor', 'delay_until']],
    ['@activepieces/piece-karta-voice-call', ['make_voice_call']],
    ['@activepieces/piece-karta-action', ['api_call', 'llm_call']],
])

export const communityFlowActions = { isAllowed, getViolation, getStepViolation }

type ActionChoice = {
    type: FlowActionType | FlowTriggerType
    pieceName?: string
    actionName?: string
}
