import { apiOutputFieldChanges, ApiOutputNode, apiOutputPaths, ApiOutputTreeResolution, deepEquals, isNil, isObject, kartaLlm, outputFieldProjector, outputFieldValidator, projectOutput, ResolvedLlmOutputField, tryCatchSync, validateOutput } from '@activepieces/core-utils'
import { FlowActionType, PieceAction } from '../actions/action'
import type { Step } from '../util/flow-structure-util'
import type { SampleDataSettings } from '.'

function isLlmStep(step: Step | undefined): step is LlmStep {
    return step?.type === FlowActionType.PIECE && step.settings.pieceName === kartaLlm.pieceName && step.settings.actionName === kartaLlm.actionName
}

function isApiStep(step: Step | undefined): step is ApiStep {
    return step?.type === FlowActionType.PIECE && apiOutputPaths.isApiCall(step.settings)
}

function isManagedStep(step: Step | undefined): step is ApiStep | LlmStep {
    return isApiStep(step) || isLlmStep(step)
}

function apiConfiguration(step: ApiStep): ApiOutputTreeResolution {
    return apiOutputPaths.resolveApiConfiguration({
        outputFields: step.settings.input?.['outputFields'],
        propertySettings: step.settings.propertySettings,
    })
}

function buildApiOutputSchema(step: Step): ApiOutputNode | undefined {
    if (!isApiStep(step)) {
        return undefined
    }
    const configuration = apiConfiguration(step)
    const selected = configuration.success ? configuration.fields.filter(field => field.includeInOutput) : []
    const result = apiOutputPaths.resolveApiOutputTree(selected)
    return result.success ? result.tree : undefined
}

function buildSelectedOutputSchema(step: Step): ResolvedLlmOutputField[] | undefined {
    if (!isLlmStep(step)) {
        return undefined
    }
    const result = kartaLlm.resolveLlmOutputFields(step.settings.input['fields'])
    return result.success ? result.resolvedFields.filter(field => field.includeInOutput) : []
}

function projectSample({ fields, output, partial }: {
    fields: readonly ResolvedLlmOutputField[]
    output: unknown
    partial: boolean
}): Record<string, string | number | boolean> | undefined {
    const { data, error } = tryCatchSync(() => validateOutput({
        fields: partial ? fields.map(field => ({ ...field, required: false })) : fields,
        output,
    }))
    return error ? undefined : projectOutput(data)
}

function projectApiSample({ step, output }: { step: ApiStep, output: unknown }): Record<string, unknown> | undefined {
    if (!isObject(output)) {
        return undefined
    }
    const configuration = apiConfiguration(step)
    if (!configuration.success) {
        return undefined
    }
    const headers = output['headers']
    const envelope = isObject(headers)
        ? { ...output, headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])) }
        : output
    const result = tryCatchSync(() => outputFieldValidator.validateApiOutputStructure({ tree: configuration.tree, output: envelope }))
    return result.error ? undefined : outputFieldProjector.projectApiOutput(result.data)
}

function filterSample({ step, output, partial = true }: { step: Step, output: unknown, partial?: boolean }): unknown {
    if (isApiStep(step)) {
        return projectApiSample({ step, output })
    }
    const fields = buildSelectedOutputSchema(step)
    return fields ? projectSample({ fields, output, partial }) : output
}

function apiRequest(step: ApiStep): Record<string, unknown> {
    const { outputFields: _fields, ...input } = step.settings.input ?? {}
    const { outputFields: _mode, ...propertySettings } = step.settings.propertySettings ?? {}
    return { pieceVersion: step.settings.pieceVersion, input, propertySettings }
}

function apiRequestChanged({ previous, current }: { previous: Step | undefined, current: Step | undefined }): boolean {
    if (!isApiStep(previous) || !isApiStep(current)) {
        return isApiStep(previous) || isApiStep(current)
    }
    return !deepEquals({ a: apiRequest(previous), b: apiRequest(current) })
}

function compare({ previous, current }: { previous: Step | undefined, current: Step | undefined }): OutputChange {
    if (isApiStep(previous) || isApiStep(current)) {
        if (!isApiStep(previous) || !isApiStep(current) || apiRequestChanged({ previous, current })) {
            return 'structure'
        }
        const before = apiConfiguration(previous)
        const after = apiConfiguration(current)
        if (!before.success || !after.success) {
            return 'structure'
        }
        const { kind } = apiOutputFieldChanges.compareApiOutputFields({ previous: before.fields, candidate: after.fields })
        return kind === 'order' ? 'unchanged' : kind
    }
    if (!isLlmStep(previous) || !isLlmStep(current)) {
        return isLlmStep(previous) || isLlmStep(current) ? 'structure' : 'unchanged'
    }
    const { fields: before, ...previousInputs } = previous.settings.input
    const { fields: after, ...currentInputs } = current.settings.input
    if (previous.settings.pieceVersion !== current.settings.pieceVersion || !deepEquals({ a: previousInputs, b: currentInputs })) {
        return 'structure'
    }
    const original = kartaLlm.resolveLlmOutputFields(before)
    const edited = kartaLlm.resolveLlmOutputFields(after)
    if (!original.success || !edited.success || original.fields.length !== edited.fields.length) {
        return 'structure'
    }
    const byName = new Map(original.fields.map(field => [field.name, field]))
    let visibilityChanged = false
    for (const field of edited.fields) {
        const old = byName.get(field.name)
        if (!old || old.type !== field.type || Boolean(old.isRequired) !== Boolean(field.isRequired) || old.description !== field.description) {
            return 'structure'
        }
        visibilityChanged ||= old.includeInOutput !== field.includeInOutput
    }
    return visibilityChanged ? 'visibility' : 'unchanged'
}

function withoutOutput(sample: SampleDataSettings | undefined): SampleDataSettings | undefined {
    return isNil(sample?.sampleDataInputFileId) ? undefined : { sampleDataInputFileId: sample.sampleDataInputFileId }
}

export const selectedOutputSchema = {
    isLlmStep, isApiStep, isManagedStep, buildApiOutputSchema, buildSelectedOutputSchema,
    projectSample, filterSample, apiRequestChanged, compare, withoutOutput,
}

type ApiStep = PieceAction & { settings: { actionName: 'api_call' } }

type LlmStep = PieceAction & { settings: { actionName: 'llm_call' } }
type OutputChange = 'structure' | 'visibility' | 'unchanged'
