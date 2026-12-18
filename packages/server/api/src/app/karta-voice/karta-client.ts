import { randomUUID } from 'node:crypto'
import { tryCatchSync } from '@activepieces/core-utils'
import { safeHttp } from '@activepieces/server-utils'
import { FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { domainHelper } from '../helper/domain-helper'
import { variableService } from '../variable/variable.service'

const bindingSchema = z.object({
    clientId: z.string().min(1),
    workspaceId: z.string().regex(/^[A-Z0-9]{6}$/),
    signingSecret: z.string().regex(/^[a-f\d]{64}$/i),
})
const pageSchema = z.object({
    client_code: z.string(),
    data: z.array(z.object({ agent_code: z.string().min(1), name: z.string(), type: z.string() })),
    pagination: z.object({ hasMore: z.boolean(), nextOffset: z.number().int().nullable() }),
})

function configuration() {
    const { data, error } = tryCatchSync(() =>
        z.record(z.string(), bindingSchema).parse(JSON.parse(process.env.AP_KARTA_PROJECT_BINDINGS ?? '{}')),
    )
    if (error) throw new Error('Invalid Karta project bindings configuration.')
    const secrets = Object.values(data).map((binding) => binding.signingSecret.toLowerCase())
    if (new Set(secrets).size !== secrets.length)
        throw new Error('Each Karta project requires its own Relay endpoint signing secret.')
    return data
}

function binding(projectId: string) {
    const bindings = configuration()
    if (!Object.hasOwn(bindings, projectId)) return undefined
    return bindings[projectId]
}

async function tenant({ projectId, log }: { projectId: string, log: FastifyBaseLogger }) {
    const configured = binding(projectId)
    if (!configured) throw new Error('This project has no Karta tenant binding.')
    const variable = (name: string) => variableService(log).getDecryptedValueForWorker({ projectId, name })
    const [client, workspace, receiver, expectedReceiver] = await Promise.all([
        variable('KARTA_CLIENT_ID'),
        variable('KARTA_WORKSPACE_ID'),
        variable('KARTA_VOICE_WEBHOOK_URL'),
        domainHelper.getPublicApiUrl({ path: `v1/karta-voice/projects/${projectId}/events` }),
    ])
    if (client !== configured.clientId || workspace !== configured.workspaceId || receiver !== expectedReceiver) {
        throw new Error('The Karta project variables do not match the authorized tenant and webhook URL.')
    }
    return { clientId: client, workspaceId: workspace }
}

function endpoint({ base, path }: { base: string | undefined, path: string }): string {
    if (!base) throw new Error('The Karta service URL is missing.')
    return new URL(path, base.endsWith('/') ? base : base + '/').href
}

function headers(tenant: Tenant) {
    return {
        'X-Client-ID': tenant.clientId,
        'X-Workspace-ID': tenant.workspaceId,
        'X-Workspace-Permissions': 'editor',
        'X-Request-ID': randomUUID(),
    }
}

async function agents(tenant: Tenant) {
    const options = new Map<string, string>()
    let offset = 0
    for (;;) {
        const response = await safeHttp.axios.get<unknown>(
            endpoint({ base: process.env.AP_KARTA_SERVER_URL, path: 'private/v1/client/agents' }),
            {
                headers: headers(tenant),
                params: { type: 'voice', status: 'live', limit: 100, offset },
                maxRedirects: 0,
                timeout: 15000,
            },
        )
        const page = pageSchema.parse(response.data)
        if (page.client_code !== tenant.clientId) throw new Error('Unexpected Karta client.')
        for (const agent of page.data) {
            if (agent.type.toLowerCase() === 'voice') options.set(agent.agent_code, `${agent.name} (${agent.agent_code})`)
        }
        if (!page.pagination.hasMore) return Array.from(options, ([value, label]) => ({ value, label }))
        const next = page.pagination.nextOffset
        if (next === null || next <= offset) throw new Error('Invalid Karta agent pagination.')
        offset = next
    }
}

export const kartaClient = {
    binding,
    configuredProjects: () => Object.keys(configuration()),
    tenant,
    agents,
    headers,
    dispatchUrl: () => endpoint({ base: process.env.AP_KARTA_VOICE_URL, path: 'voice/internal/v1/dispatches' }),
}
type Tenant = { clientId: string, workspaceId: string }
