import { tryCatch } from '@activepieces/core-utils'
import { FileType, FlowActionType, REPEAT_WHILE_STEP_TYPE, StepOutputType } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { In } from 'typeorm'
import { fileRepo, fileService } from '../file/file.service'
import { filesService } from '../file/files-service'
import { domainHelper } from '../helper/domain-helper'
import { kartaCalls } from './karta-call.entity'

export async function pinKartaCheckpoint({
    projectId,
    flowRunId,
    fileId,
    log,
}: {
    projectId: string
    flowRunId: string
    fileId: string
    log: FastifyBaseLogger
}): Promise<void> {
    const scope = { projectId, flowRunId }
    if (!(await kartaCalls().existsBy(scope))) return
    const load = async ({ id, type }: { id: string, type: FileType }): Promise<Buffer> =>
        (await fileService(log).getDataOrThrow({ projectId, fileId: id, type })).data
    const checkpoint = await load({ id: fileId, type: FileType.FLOW_RUN_LOG })
    const manifest = JSON.parse(checkpoint.toString())
    const slices = collectSlices(manifest.executionState.steps)
    const files = new Set([fileId, ...slices])
    const prefix = await domainHelper.getPublicApiUrl({ path: 'v1/files/' })
    for (const id of filesInJson({ data: checkpoint, prefix }).values()) files.add(id)
    for (const id of slices) {
        const data = await load({ id, type: FileType.FLOW_RUN_LOG_SLICE })
        for (const attachment of filesInJson({ data, prefix }).values()) files.add(attachment)
    }
    await kartaCalls().update(scope, { pinnedFiles: [...files] })
}

function collectSlices(steps: unknown): string[] {
    if (!isRecord(steps)) return []
    return Object.values(steps).flatMap((step) => {
        if (!isRecord(step) || !isRecord(step.output)) return []
        if (step.outputType === StepOutputType.SLICE && typeof step.output.fileId === 'string') return [step.output.fileId]
        if ((step.type === FlowActionType.LOOP_ON_ITEMS || step.type === REPEAT_WHILE_STEP_TYPE) && Array.isArray(step.output.iterations))
            return step.output.iterations.flatMap(collectSlices)
        return []
    })
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function filesInJson({ data, prefix }: { data: Buffer, prefix: string }): Map<string, string> {
    const urls = new Map<string, string>()
    for (const match of data.toString().matchAll(/"(https?:\/\/[^"\\\s]+\/v1\/files\/([\w-]{21})\?token=[\w.-]+)"/g)) {
        if (match[1].startsWith(prefix + match[2] + '?token=')) urls.set(match[1], match[2])
    }
    return urls
}

export async function pinnedCheckpoint({
    projectId,
    fileId,
    type,
}: {
    projectId: string | undefined
    fileId: string
    type: FileType
}): Promise<{ id: string, pinnedFiles: string[] } | null> {
    if (
        !projectId ||
        !process.env.AP_KARTA_PROJECT_BINDINGS ||
        (type !== FileType.FLOW_RUN_LOG && type !== FileType.FLOW_RUN_LOG_SLICE)
    )
        return null
    return kartaCalls()
        .createQueryBuilder('call')
        .select(['call.id', 'call.pinnedFiles'])
        .innerJoin('flow_run', 'r', 'r.id = call."flowRunId" AND r."projectId" = call."projectId"')
        .where('call."projectId" = :projectId AND :fileId = ANY(call."pinnedFiles")', { projectId, fileId })
        .andWhere('r.status IN (:...active)', { active: ['PAUSED', 'RUNNING', 'QUEUED'] })
        .getOne()
}

export async function refreshCheckpointUrls({
    data,
    pinnedFiles,
    projectId,
}: {
    data: Buffer
    pinnedFiles: string[]
    projectId: string
}): Promise<Buffer> {
    const prefix = await domainHelper.getPublicApiUrl({ path: 'v1/files/' })
    const urls = filesInJson({ data, prefix })
    const allowed = new Set(pinnedFiles)
    const ids = Array.from(urls.values()).filter((id) => allowed.has(id))
    if (ids.length === 0) return data
    const files = await fileRepo().find({
        select: ['id', 'created', 'platformId', 'type'],
        where: { projectId, id: In(ids), type: FileType.FLOW_STEP_FILE },
    })
    const byId = new Map(files.map((file) => [file.id, file]))
    const replacements = new Map<string, string>()
    for (const [url, id] of urls) {
        const file = byId.get(id)
        if (!file) continue
        const token = new URL(url).searchParams.get('token')
        if (!token) continue
        const { data: original } = await tryCatch(() =>
            filesService.verifyCheckpointFileToken({ token, fileCreated: file.created }),
        )
        if (original?.fileId !== id || original.fileType !== file.type) continue
        replacements.set(
            url,
            await filesService.constructReadUrl({ fileId: id, fileType: file.type, platformId: file.platformId ?? undefined }),
        )
    }
    if (replacements.size === 0) return data
    return Buffer.from(
        JSON.stringify(JSON.parse(data.toString()), (_key, value: unknown) =>
            typeof value === 'string' ? replacements.get(value) ?? value : value,
        ),
    )
}

export async function deleteExpiredKartaCalls({
    projectId,
    retentionDateBoundary,
}: {
    projectId: string
    retentionDateBoundary: string
}): Promise<void> {
    await kartaCalls()
        .createQueryBuilder()
        .delete()
        .where('"projectId" = :projectId', { projectId })
        .andWhere(
            '"flowRunId" IN (SELECT id FROM flow_run WHERE "projectId" = :projectId AND "finishTime" <= :retentionDateBoundary AND status NOT IN (\'QUEUED\', \'RUNNING\', \'PAUSED\'))',
            { retentionDateBoundary },
        )
        .execute()
}
