import { randomUUID } from 'node:crypto'
import { tryCatch } from '@activepieces/core-utils'
import { safeHttp } from '@activepieces/server-utils'
import { FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { waitpointService } from '../waitpoints/waitpoint-service'
import { kartaCalls } from './karta-call.entity'
import { kartaClient } from './karta-client'

export async function dispatchKartaCall({
    projectId,
    input,
    log,
}: {
    projectId: string
    input: z.infer<typeof DispatchInput>
    log: FastifyBaseLogger
}): Promise<void> {
    const { runId: flowRunId, waitpointId } = input
    const waitpoint = await waitpointService(log).findByIdAndFlowRunId({ projectId, flowRunId, waitpointId })
    if (!waitpoint?.kartaVoice) throw new Error('A Karta Voice Call flow waitpoint is required.')
    const scope = { projectId, flowRunId, stepName: waitpoint.stepName }
    const prior = await kartaCalls().findOneBy(scope)
    if (prior) {
        assertReusable({ prior, waitpointId })
        return
    }
    const tenant = await kartaClient.tenant({ projectId, log })
    const url = kartaClient.dispatchUrl()
    const liveAgents = await kartaClient.agents(tenant)
    if (!liveAgents.some((agent) => agent.value === input.agentId))
        throw new Error('The selected voice agent is unavailable in this workspace.')
    const id = randomUUID()
    await kartaCalls()
        .createQueryBuilder()
        .insert()
        .values({ ...scope, ...tenant, id, waitpointId, dispatchStatus: 'unknown' })
        .orIgnore()
        .execute()
    const call = await kartaCalls().findOneByOrFail(scope)
    if (call.id !== id) {
        assertReusable({ prior: call, waitpointId })
        return
    }
    const { data: response, error } = await tryCatch(() =>
        safeHttp.axios.post<unknown>(
            url,
            {
                metadata: {
                    agent_id: input.agentId,
                    client_id: `${tenant.clientId}_${input.agentId}`,
                    request_id: id,
                    call_config: {
                        call_type: 'sip_call',
                        from_number: input.fromNumber,
                        outbound_phone_number: input.toNumber,
                        dynamic_variables_values: input.dynamicVariables,
                        transit_data: input.transitData,
                    },
                },
                branch_id: input.branchId,
            },
            { headers: kartaClient.headers(tenant), maxRedirects: 0, timeout: 15000, validateStatus: () => true },
        ),
    )
    if (error) {
        if (safeHttp.isSsrfFilterError(error)) {
            await kartaCalls().update({ projectId, id }, { dispatchStatus: 'rejected' })
            throw new Error('The Karta dispatch URL was blocked by the outbound network policy.')
        }
        return
    }
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        await kartaCalls().update({ projectId, id }, { dispatchStatus: 'rejected' })
        throw new Error(`Karta rejected the call (HTTP ${response.status}).`)
    }
    const result = z.object({ success: z.literal(true), deferred: z.boolean().optional() }).safeParse(response.data)
    if (response.status >= 200 && response.status < 300 && result.success) {
        await kartaCalls().update({ projectId, id }, { dispatchStatus: result.data.deferred ? 'deferred' : 'accepted' })
    }
}

function assertReusable({
    prior,
    waitpointId,
}: {
    prior: { dispatchStatus: string, waitpointId: string }
    waitpointId: string
}) {
    if (prior.dispatchStatus === 'rejected') throw new Error('Karta rejected the original dispatch.')
    if (prior.waitpointId !== waitpointId) throw new Error('This call already belongs to another waitpoint.')
}

export const DispatchInput = z.object({
    runId: z.string().length(21),
    waitpointId: z.string().length(21),
    agentId: z.string().min(1),
    toNumber: z.string().regex(/^\+[1-9]\d{1,14}$/),
    fromNumber: z
        .string()
        .regex(/^\+[1-9]\d{1,14}$/)
        .optional(),
    branchId: z.string().min(1),
    dynamicVariables: z.record(z.string(), z.unknown()),
    transitData: z.record(z.string(), z.unknown()),
})
