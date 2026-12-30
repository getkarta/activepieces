import { createHash } from 'node:crypto'
import { ActivepiecesError, apId, ErrorCode, FlowId, FlowVersionId, isNil, ProjectId, stringifyNullOrUndefined } from '@activepieces/core-utils'
import { DATA_TYPE_KEY_IN_FILE_METADATA, FileCompression, FileType, FlowAction, FlowActionType, flowStructureUtil, FlowTrigger, FlowVersion, SampleDataDataType, SampleDataFileType, SampleDataSettings, SaveSampleDataRequest, SaveSampleDataResponse, selectedOutputSchema, Step } from '@activepieces/shared'
import dayjs from 'dayjs'
import { FastifyBaseLogger } from 'fastify'
import { fileRepo, fileService } from '../../file/file.service'
import { flowVersionService } from '../flow-version/flow-version.service'
export const sampleDataService = (log: FastifyBaseLogger) => ({
    getTestRevision({ flowVersion, stepName }: { flowVersion: FlowVersion, stepName: string }): string | undefined {
        const step = flowStructureUtil.getStep(stepName, flowVersion.trigger)
        if (!selectedOutputSchema.isManagedStep(step)) {
            return undefined
        }
        return createHash('sha256').update(JSON.stringify([flowVersion.id, step.name, step.lastUpdatedDate, step.settings])).digest('hex')
    },
    assertCurrentTest({ flowVersion, request }: { flowVersion: FlowVersion, request: SaveSampleDataRequest }): void {
        const revision = this.getTestRevision({ flowVersion, stepName: request.stepName })
        const test = request.stepTest ?? request.llmTest
        const invalidLegacyTest = request.llmTest && (request.stepTest || !selectedOutputSchema.isLlmStep(flowStructureUtil.getStep(request.stepName, flowVersion.trigger)))
        if (invalidLegacyTest || revision !== test?.revision || (!isNil(revision) && request.type !== SampleDataFileType.OUTPUT)) {
            throw new ActivepiecesError({ code: ErrorCode.FLOW_OPERATION_INVALID, params: { message: 'Step settings changed. Test the step again.' } })
        }
    },
    async saveTestResult({ projectId, flowVersion, request }: { projectId: ProjectId, flowVersion: FlowVersion, request: SaveSampleDataRequest }): Promise<SampleDataSettings | undefined> {
        const step = flowStructureUtil.getStepOrThrow(request.stepName, flowVersion.trigger)
        if (!selectedOutputSchema.isManagedStep(step)) {
            return this.saveSampleDataFileIdsInStep({ projectId, flowVersionId: flowVersion.id, ...request })
        }
        const test = request.stepTest ?? request.llmTest
        if (!test?.success) {
            return selectedOutputSchema.withoutOutput(step.settings.sampleData)
        }
        const payload = selectedOutputSchema.filterSample({ step, output: request.payload, partial: false })
        if (isNil(payload)) {
            throw new ActivepiecesError({ code: ErrorCode.FLOW_OPERATION_INVALID, params: { message: 'Invalid output sample. Test the step again.' } })
        }
        const params = { projectId, flowVersion, step, log }
        const output = await storeSampleFile({ ...params, type: SampleDataFileType.OUTPUT, payload })
        const input = await storeSampleFile({ ...params, type: SampleDataFileType.INPUT, payload: test.input })
        return { sampleDataFileId: output.id, sampleDataInputFileId: input.id, lastTestDate: dayjs().toISOString() }
    },
    async projectDraftSample({ projectId, flowVersion, step }: { projectId: ProjectId, flowVersion: FlowVersion, step: Step }): Promise<SampleDataSettings | undefined> {
        const previous = flowStructureUtil.getStepOrThrow(step.name, flowVersion.trigger)
        const sampleData = previous.settings.sampleData
        if (isNil(sampleData?.sampleDataFileId)) {
            return selectedOutputSchema.withoutOutput(sampleData)
        }
        const output = await this.getOrReturnEmpty({ projectId, flowVersion, stepName: step.name, type: SampleDataFileType.OUTPUT })
        const payload = selectedOutputSchema.filterSample({ step, output })
        if (isNil(payload)) {
            return selectedOutputSchema.withoutOutput(sampleData)
        }
        const file = await storeSampleFile({ projectId, flowVersion, step, log, type: SampleDataFileType.OUTPUT, payload })
        return { ...sampleData, sampleDataFileId: file.id }
    },
    async saveSampleDataFileIdsInStep(params: SaveSampleDataParams): Promise<SampleDataSettings> {
        const flowVersion = await flowVersionService(log).getOneOrThrow(params.flowVersionId)
        const step = flowStructureUtil.getStepOrThrow(params.stepName, flowVersion.trigger)
        const sampleDataFile = await saveSampleData(params, log)
        const clonedStep: Step = JSON.parse(JSON.stringify(step))
        return {
            sampleDataFileId: params.type === SampleDataFileType.OUTPUT ? sampleDataFile.id : clonedStep.settings.sampleData?.sampleDataFileId,
            sampleDataInputFileId: params.type === SampleDataFileType.INPUT ? sampleDataFile.id : clonedStep.settings.sampleData?.sampleDataInputFileId,
            lastTestDate: dayjs().toISOString(),
        }
    },
    async getOrReturnEmpty(params: GetSampleDataParams): Promise<unknown> {
        const step = flowStructureUtil.getStepOrThrow(params.stepName, params.flowVersion.trigger)
        const fileType = params.type === SampleDataFileType.INPUT ? FileType.SAMPLE_DATA_INPUT : FileType.SAMPLE_DATA
        const fileId = params.type === SampleDataFileType.OUTPUT ? step.settings.sampleData?.sampleDataFileId : step.settings.sampleData?.sampleDataInputFileId
        if (isNil(fileId)) {
            return {}
        }
        const response = await fileService(log).getDataOrUndefined({
            projectId: params.projectId,
            fileId,
            type: fileType,
        })
        if (isNil(response)) {
            return undefined
        }
        const decodedData = new TextDecoder('utf-8').decode(response.data)
        const output: unknown = response.metadata?.[DATA_TYPE_KEY_IN_FILE_METADATA] === SampleDataDataType.STRING ? decodedData : JSON.parse(decodedData)
        return params.type === SampleDataFileType.OUTPUT ? selectedOutputSchema.filterSample({ step, output }) : output
    },
    async deleteForStep(params: DeleteSampleDataForStepParams): Promise<void> {
        await fileRepo().createQueryBuilder().delete().where({
            id: params.fileId,
            projectId: params.projectId,
            type: params.fileType,
        }).andWhere('metadata->>\'flowVersionId\' = :flowVersionId', { flowVersionId: params.flowVersionId }).execute()
    },
    async deleteForFlow(params: DeleteSampleDataParams): Promise<void> {
        await fileRepo().createQueryBuilder().delete().where({
            projectId: params.projectId,
            type: params.fileType,
        }).andWhere('metadata->>\'flowId\' = :flowId', { flowId: params.flowId }).execute()
    },
    async getSampleDataForFlow({ projectId, flowVersion, type, referencedBy }: GetSampleDataForFlowParams): Promise<Record<string, unknown>> {
        const allSteps = flowStructureUtil.getAllSteps(flowVersion.trigger)
        const steps = isNil(referencedBy) ? allSteps : selectReferencedSteps({ steps: allSteps, referencedBy })
        return Object.fromEntries(await Promise.all(steps.map(async (step) => [
            step.name,
            await this.getOrReturnEmpty({ projectId, flowVersion, stepName: step.name, type }),
        ])))
    },
})

export async function saveSampleData({
    projectId,
    flowVersionId,
    stepName,
    payload,
    type,
}: SaveSampleDataParams, log: FastifyBaseLogger): Promise<SaveSampleDataResponse> {
    const flowVersion = await flowVersionService(log).getOneOrThrow(flowVersionId)
    const step = flowStructureUtil.getStepOrThrow(stepName, flowVersion.trigger)
    return storeSampleFile({ projectId, flowVersion, step, log, payload, type })
}

async function storeSampleFile({ projectId, flowVersion, step, log, payload, type }: {
    projectId: ProjectId
    flowVersion: FlowVersion
    step: Step
    log: FastifyBaseLogger
    payload: unknown
    type: SampleDataFileType
}): Promise<SaveSampleDataResponse> {
    const fileType = type === SampleDataFileType.INPUT ? FileType.SAMPLE_DATA_INPUT : FileType.SAMPLE_DATA
    const fileId = selectedOutputSchema.isManagedStep(step) ? apId() : await useExistingOrCreateNewSampleId(projectId, flowVersion, step, fileType, log)
    const payloadWithStringifiedNullOrUndefined = isNil(payload) ? stringifyNullOrUndefined(payload) : payload
    const data = typeof payloadWithStringifiedNullOrUndefined === 'string' ? Buffer.from(payloadWithStringifiedNullOrUndefined) : Buffer.from(JSON.stringify(payloadWithStringifiedNullOrUndefined))
    return fileService(log).save({
        projectId,
        fileId,
        data,
        size: data.length,
        type: fileType,
        compression: FileCompression.NONE,
        metadata: {
            flowId: flowVersion.flowId,
            flowVersionId: flowVersion.id,
            stepName: step.name,
            [DATA_TYPE_KEY_IN_FILE_METADATA]: typeof payloadWithStringifiedNullOrUndefined === 'string' ? SampleDataDataType.STRING : SampleDataDataType.JSON,
        },
    })
}

function selectReferencedSteps({ steps, referencedBy }: SelectReferencedStepsParams): Step[] {
    const referenced: Step[] = []
    let references = isNil(referencedBy) ? '' : JSON.stringify(referencedBy)
    for (const step of [...steps].reverse()) {
        if (!references.includes(step.name)) {
            continue
        }
        referenced.push(step)
        if (step.type === FlowActionType.LOOP_ON_ITEMS) {
            references += JSON.stringify(step.settings)
        }
    }
    return referenced.reverse()
}

async function useExistingOrCreateNewSampleId(projectId: ProjectId, flowVersion: FlowVersion, step: FlowAction | FlowTrigger, fileType: FileType, log: FastifyBaseLogger): Promise<string> {
    const sampleDataId = fileType === FileType.SAMPLE_DATA ? step.settings.sampleData?.sampleDataFileId : step.settings.sampleData?.sampleDataInputFileId
    if (isNil(sampleDataId)) {
        return apId()
    }
    const file = await fileService(log).getFile({
        projectId,
        fileId: sampleDataId,
        type: fileType,
    })
    const isNewVersion = file?.metadata?.flowVersionId !== flowVersion.id
    if (isNewVersion || isNil(file)) {
        return apId()
    }
    return file.id
}


type SelectReferencedStepsParams = {
    steps: Step[]
    referencedBy: unknown
}

type GetSampleDataForFlowParams = {
    projectId: ProjectId
    flowVersion: FlowVersion
    type: SampleDataFileType
    referencedBy?: unknown
}

type DeleteSampleDataForStepParams = {
    projectId: ProjectId
    fileId: string
    fileType: FileType
    flowVersionId: FlowVersionId
    flowId: FlowId
}

type DeleteSampleDataParams = {
    projectId: ProjectId
    flowId: FlowId
    fileType: FileType
}

type GetSampleDataParams = {
    projectId: ProjectId
    type: SampleDataFileType
    stepName: string
    flowVersion: FlowVersion
}

type SaveSampleDataParams = {
    projectId: ProjectId
    flowVersionId: FlowVersionId
    stepName: string
    payload: unknown
    type: SampleDataFileType
}
