import { ExecutionType, REPEAT_WHILE_DELAY_STEP_NAME, REPEAT_WHILE_STEP_TYPE, RepeatWhileReturn, RepeatWhileSettings, ResumeReason } from '@activepieces/core-execution'
import { LATEST_CONTEXT_VERSION } from '@activepieces/pieces-framework'
import { z } from 'zod'
import { waitpointClient } from '../piece-context/waitpoint-client'
import type { EngineConstants, ResolvedExecuteFlowOperation } from './context/engine-constants'
import type { FlowExecutorContext } from './context/flow-execution-context'

async function prepareWait({ delay, executionState, constants }: PrepareWaitParams): Promise<{ deadline: string, waitpointId: string } | undefined> {
    const { resolvedInput } = await constants.getPropsResolver({ contextVersion: LATEST_CONTEXT_VERSION }).resolve({
        unresolvedInput: delay.value,
        executionState,
    })
    const now = Date.now()
    const deadline = resolveDeadline({ delay, value: resolvedInput, now })
    if (deadline <= now) {
        return undefined
    }
    const resumeDateTime = new Date(deadline).toISOString()
    const waitpoint = await waitpointClient.create({
        apiUrl: constants.internalApiUrl,
        engineToken: constants.engineToken,
        flowRunId: constants.flowRunId,
        projectId: constants.projectId,
        stepName: executionState.currentPath.waitpointKeyFor({ stepName: REPEAT_WHILE_DELAY_STEP_NAME }),
        type: 'DELAY',
        version: 'V1',
        resumeDateTime,
        workerHandlerId: constants.workerHandlerId ?? undefined,
        httpRequestId: constants.httpRequestId ?? undefined,
    })
    return { deadline: waitpoint.resumeDateTime ?? resumeDateTime, waitpointId: waitpoint.id }
}

function resolveDeadline({ delay, value, now }: DeadlineParams): number {
    if (delay.type === 'TIMESTAMP') {
        const timestamp = timestampSchema.safeParse(value)
        if (!timestamp.success) {
            throw new Error('Repeat While requires an ISO timestamp with a time zone')
        }
        return Date.parse(timestamp.data)
    }
    const amount = typeof value === 'string' ? Number(value) : value
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
        throw new Error('Repeat While requires a positive duration')
    }
    const deadline = now + Math.ceil(amount * millisecondsPerUnit[delay.unit])
    if (!Number.isFinite(new Date(deadline).getTime())) {
        throw new Error('Repeat While duration exceeds the supported date range')
    }
    return deadline
}

function canResume({ pending, constants }: CanResumeParams): boolean {
    return pending.waitpointId !== undefined && pending.waitpointId === constants.resumeWaitpointId
}

function isConsumedTimer(input: ResolvedExecuteFlowOperation): boolean {
    if (input.executionType !== ExecutionType.RESUME || input.resumeReason !== ResumeReason.WAITPOINT || !input.resumeWaitpointId) {
        return false
    }
    return Object.values(input.executionState.steps).some(step => {
        if (step.type !== REPEAT_WHILE_STEP_TYPE || !step.output) {
            return false
        }
        const { iterations, returns } = step.output
        return returns.some(decision => decision.waitpointId === input.resumeWaitpointId && decision.destinationPass < iterations.length)
    })
}

const millisecondsPerUnit = { seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000 }
const timestampSchema = z.string().trim().pipe(z.iso.datetime({ offset: true }))

export const repeatWhileDelayHandler = { prepareWait, canResume, isConsumedTimer }

type PrepareWaitParams = {
    delay: Exclude<RepeatWhileSettings['delayBeforeIteration'], { type: 'NONE' }>
    executionState: FlowExecutorContext
    constants: EngineConstants
}
type CanResumeParams = { pending: RepeatWhileReturn, constants: EngineConstants }
type DeadlineParams = { delay: PrepareWaitParams['delay'], value: unknown, now: number }
