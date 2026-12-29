import { deepEquals, isNil, kartaLlm, projectOutput, ResolvedLlmOutputField, tryCatchSync, validateOutput } from '@activepieces/core-utils'
import { FlowActionType, PieceAction } from '../actions/action'
import type { Step } from '../util/flow-structure-util'
import type { SampleDataSettings } from '.'

function isLlmStep(step: Step | undefined): step is LlmStep {
    return step?.type === FlowActionType.PIECE && step.settings.pieceName === kartaLlm.pieceName && step.settings.actionName === kartaLlm.actionName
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

function filterSample({ step, output }: { step: Step, output: unknown }): unknown {
    const fields = buildSelectedOutputSchema(step)
    return fields ? projectSample({ fields, output, partial: true }) : output
}

function compare({ previous, current }: { previous: Step | undefined, current: Step | undefined }): OutputChange {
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

export const selectedOutputSchema = { isLlmStep, buildSelectedOutputSchema, projectSample, filterSample, compare, withoutOutput }

type LlmStep = PieceAction & { settings: { actionName: 'llm_call' } }
type OutputChange = 'structure' | 'visibility' | 'unchanged'
