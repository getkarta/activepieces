import { createHmac, timingSafeEqual } from 'node:crypto'
import { tryCatch } from '@activepieces/core-utils'
import { FastifyBaseLogger } from 'fastify'
import { IsNull, Not } from 'typeorm'
import { z } from 'zod'
import { resumeService } from '../waitpoints/resume-service'
import { kartaCalls } from './karta-call.entity'
import { kartaClient } from './karta-client'

function authentic({
    rawBody,
    timestamp,
    signature,
    secret,
    now,
}: {
    rawBody: string | Buffer | undefined
    timestamp: unknown
    signature: unknown
    secret: string
    now: number
}): boolean {
    if (
        !rawBody ||
        typeof timestamp !== 'string' ||
        !/^\d{1,12}$/.test(timestamp) ||
        Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300 ||
        typeof signature !== 'string' ||
        !/^v1=[a-f\d]{64}$/.test(signature)
    )
        return false
    const expected = createHmac('sha256', Buffer.from(secret, 'hex'))
        .update(timestamp + '.')
        .update(rawBody)
        .digest()
    return timingSafeEqual(expected, Buffer.from(signature.slice(3), 'hex'))
}

async function receive({
    projectId,
    body,
    rawBody,
    log,
}: {
    projectId: string
    body: unknown
    rawBody: string | Buffer
    log: FastifyBaseLogger
}): Promise<void> {
    const event = EventBody.safeParse(body)
    if (!event.success) return
    const { call } = event.data
    const binding = kartaClient.binding(projectId)
    if (!binding) return
    const { clientId, workspaceId } = binding
    const eventClient = call.client_id?.trim() || call.customer_id?.trim()
    if ((eventClient && eventClient !== clientId) || (call.workspace_id !== undefined && call.workspace_id !== workspaceId))
        return
    const scope = { projectId, id: call.call_id, clientId, workspaceId }
    await kartaCalls()
        .createQueryBuilder()
        .update()
        .set({ body: () => ':event' })
        .where({ ...scope, body: IsNull(), dispatchStatus: Not('rejected') })
        .setParameter('event', Buffer.from(rawBody))
        .execute()
    const received = await kartaCalls().findOne({
        select: ['id', 'waitpointId', 'flowRunId'],
        where: { ...scope, body: Not(IsNull()), dispatchStatus: Not('rejected') },
    })
    if (received) await deliver({ call: received, log })
}

async function deliver({
    call,
    log,
}: {
    call: { id: string, flowRunId: string, waitpointId: string }
    log: FastifyBaseLogger
}) {
    await resumeService(log).resumeTrusted({
        flowRunId: call.flowRunId,
        waitpointId: call.waitpointId,
        resumePayload: { body: call.id },
    })
}

async function redeliver(log: FastifyBaseLogger) {
    for (const projectId of kartaClient.configuredProjects()) {
        let cursor: string | undefined
        do {
            const query = kartaCalls()
                .createQueryBuilder('call')
                .select(['call.id', 'call.flowRunId', 'call.waitpointId'])
                .innerJoin('waitpoint', 'w', 'w.id = call."waitpointId" AND w."projectId" = call."projectId"')
                .innerJoin('flow_run', 'r', 'r.id = call."flowRunId" AND r."projectId" = call."projectId"')
                .where('call."projectId" = :projectId AND call.body IS NOT NULL AND r.status = :paused', {
                    projectId,
                    paused: 'PAUSED',
                })
                .andWhere('call."dispatchStatus" <> :rejected', { rejected: 'rejected' })
                .orderBy('call.id', 'ASC')
                .limit(100)
            if (cursor) query.andWhere('call.id > :cursor', { cursor })
            const calls = await query.getMany()
            cursor = calls.length === 100 ? calls.at(-1)?.id : undefined
            for (const call of calls) {
                const { error } = await tryCatch(() => deliver({ call, log }))
                if (error)
                    log.error(
                        { error, project: { id: projectId }, flowRun: { id: call.flowRunId } },
                        'Could not resume Karta voice call',
                    )
            }
        } while (cursor)
    }
}

const EventBody = z
    .object({
        event: z.literal('call_ended'),
        call: z
            .object({
                call_id: z.string().uuid(),
                client_id: z.string().optional(),
                customer_id: z.string().optional(),
                workspace_id: z.string().optional(),
            })
            .passthrough(),
    })
    .passthrough()

export const kartaWebhook = { authentic, receive, redeliver }
