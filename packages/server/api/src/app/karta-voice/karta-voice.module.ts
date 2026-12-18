import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { securityAccess } from '../core/security/authorization/fastify-security'
import { kartaCalls } from './karta-call.entity'
import { kartaClient } from './karta-client'
import { DispatchInput, dispatchKartaCall } from './karta-dispatch'
import { kartaWebhook } from './karta-webhook'

const controller: FastifyPluginAsyncZod = async (app) => {
    const engine = { security: securityAccess.engine() }
    app.post(
        '/projects/:projectId/events',
        {
            config: { security: securityAccess.public(), rawBody: true },
            schema: { params: z.object({ projectId: z.string().length(21) }) },
        },
        async (request, reply) => {
            const { projectId } = request.params
            const binding = kartaClient.binding(projectId)
            if (
                !binding ||
                !request.rawBody ||
                !kartaWebhook.authentic({
                    rawBody: request.rawBody,
                    timestamp: request.headers['x-webhook-timestamp'],
                    signature: request.headers['x-webhook-signature'],
                    secret: binding.signingSecret,
                    now: Date.now(),
                })
            ) {
                return reply.code(401).send()
            }
            await kartaWebhook.receive({ projectId, body: request.body, rawBody: request.rawBody, log: request.log })
            return reply.code(204).send()
        },
    )
    app.get('/agents', { config: engine }, async (request) => {
        const tenant = await kartaClient.tenant({ projectId: request.principal.projectId, log: request.log })
        return kartaClient.agents(tenant)
    })
    app.post('/dispatches', { config: engine, schema: { body: DispatchInput } }, async (request, reply) => {
        await dispatchKartaCall({ projectId: request.principal.projectId, input: request.body, log: request.log })
        return reply.code(204).send()
    })
    app.get(
        '/runs/:runId/calls/:callId',
        { config: engine, schema: { params: z.object({ runId: z.string().length(21), callId: z.string().uuid() }) } },
        async (request, reply) => {
            const call = await kartaCalls().findOneBy({
                id: request.params.callId,
                flowRunId: request.params.runId,
                projectId: request.principal.projectId,
            })
            if (!call?.body || call.dispatchStatus === 'rejected') return reply.code(404).send()
            return {
                status: 'received',
                call_id: call.id,
                dispatch_status: call.dispatchStatus,
                body: JSON.parse(call.body.toString()),
            }
        },
    )
}

export const kartaVoiceModule: FastifyPluginAsyncZod = async (app) => {
    await app.register(controller, { prefix: '/v1/karta-voice' })
}
