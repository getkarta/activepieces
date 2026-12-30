import { formulaEvaluator } from '@activepieces/core-formula'
import { ActivepiecesError, ErrorCode, extractMustacheTokens, kartaLlm, LlmExtractionField } from '@activepieces/core-utils'
import { FlowActionType, flowStructureUtil, FlowTrigger, PieceActionSettings, Step } from '@activepieces/shared'

function isLlmCall(settings: PieceActionSettings): boolean {
    return settings.pieceName === kartaLlm.pieceName && settings.actionName === kartaLlm.actionName
}

function backfillExistingFields(trigger: FlowTrigger): FlowTrigger {
    const copy = structuredClone(trigger)
    for (const step of flowStructureUtil.getAllSteps(copy)) {
        if (step.type !== FlowActionType.PIECE || !isLlmCall(step.settings)) {
            continue
        }
        const { input } = step.settings
        if (Object.keys(input).length === 0 || (!step.valid && isEmptyList(input.fields))) {
            continue
        }
        const fields = fillMissingFlags({ fields: input.fields, defaultForName: () => true })
        validateFields({ fields, stepName: step.name })
        step.settings.input = { ...input, fields }
    }
    return copy
}

function prepareInput({ settings, previous, stepName, allowEmpty }: PrepareInputParams): Record<string, unknown> {
    if (!isLlmCall(settings) || (allowEmpty && isEmptyList(settings.input.fields))) {
        return settings.input
    }
    const choices = new Map<string, boolean>()
    if (previous?.type === FlowActionType.PIECE && isLlmCall(previous.settings)) {
        const prior = fillMissingFlags({ fields: previous.settings.input.fields, defaultForName: () => true })
        const resolved = kartaLlm.resolveLlmOutputFields(prior)
        if (resolved.success) {
            for (const field of resolved.fields) {
                choices.set(field.name, field.includeInOutput)
            }
        }
    }
    const fields = fillMissingFlags({ fields: settings.input.fields, defaultForName: name => choices.get(name) ?? false })
    return { ...settings.input, fields: validateFields({ fields, stepName }) }
}

function isEmptyList(fields: unknown): boolean {
    return Array.isArray(fields) && fields.length === 0
}

function fillMissingFlags({ fields, defaultForName }: { fields: unknown, defaultForName: (name: string) => boolean }): unknown {
    if (!Array.isArray(fields)) {
        return fields
    }
    return fields.map((row: unknown) => {
        if (typeof row !== 'object' || row === null || !('name' in row) || typeof row.name !== 'string' || 'includeInOutput' in row) {
            return row
        }
        return { ...row, includeInOutput: defaultForName(row.name.trim()) }
    })
}

function validateFields({ fields, stepName }: { fields: unknown, stepName: string }): LlmExtractionField[] {
    const result = kartaLlm.resolveLlmOutputFields(fields)
    if (!result.success) {
        const errors = result.issues.map(({ path, message }) => {
            const location = path.map(key => typeof key === 'number' ? `[${key}]` : `.${String(key)}`).join('')
            return `${stepName}.fields${location}: ${message}`
        })
        throw new ActivepiecesError({
            code: ErrorCode.FLOW_OPERATION_INVALID,
            params: { message: errors.join(', ') },
        })
    }
    const dynamicName = result.fields.findIndex(({ name }) => formulaEvaluator.containsWrapper(name) || extractMustacheTokens(name).length > 0)
    if (dynamicName !== -1) {
        throw new ActivepiecesError({
            code: ErrorCode.FLOW_OPERATION_INVALID,
            params: { message: `${stepName}.fields[${dynamicName}].name must be a literal field name.` },
        })
    }
    return result.fields
}

export const llmOutputSelection = { backfillExistingFields, prepareInput }

type PrepareInputParams = {
    settings: PieceActionSettings
    previous?: Step
    stepName: string
    allowEmpty?: boolean
}
