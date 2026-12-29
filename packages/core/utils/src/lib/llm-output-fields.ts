import { z } from 'zod'
import { formErrors } from './form-errors'

const flag = z.boolean({ error: formErrors.invalidExtractionFieldFlag })
const extractionField = z.object({
    name: z.string({ error: formErrors.invalidExtractionField }).trim().min(1, formErrors.required),
    type: z.enum(['string', 'number', 'boolean'], { error: formErrors.invalidExtractionFieldType }),
    description: z.string({ error: formErrors.invalidExtractionField }).optional(),
    isRequired: flag.optional(),
}, { error: formErrors.invalidExtractionField })
const outputFields = z.array(extractionField.extend({
    includeInOutput: flag.default(false),
}), { error: formErrors.invalidExtractionField }).min(1, formErrors.required)

function findInvalidNameIndex(fields: readonly { name: string }[]): number {
    const names = new Set<string>()
    return fields.findIndex(({ name }) => {
        const key = name.replace(/[^a-zA-Z0-9_.-]/g, '_')
        if (key === '__proto__' || names.has(key)) {
            return true
        }
        names.add(key)
        return false
    })
}

function resolveLlmOutputFields(value: unknown): LlmFieldResolution {
    const parsed = outputFields.safeParse(value)
    if (!parsed.success) {
        return { success: false, issues: parsed.error.issues.map(({ path, message }) => ({ path, message })) }
    }
    const fields = parsed.data
    const index = findInvalidNameIndex(fields)
    if (index !== -1) {
        return { success: false, issues: [{ path: [index, 'name'], message: formErrors.invalidExtractionFieldName }] }
    }
    return {
        success: true,
        fields,
        resolvedFields: fields.map(field => ({
            segments: [{ kind: 'key', key: field.name }],
            type: field.type,
            required: field.isRequired ?? false,
            includeInOutput: field.includeInOutput,
        })),
    }
}

function toExtractionFields(fields: readonly LlmExtractionField[]) {
    return fields.map(({ includeInOutput: _, ...field }) => field)
}

export const kartaLlm = {
    pieceName: '@activepieces/piece-karta-action',
    actionName: 'llm_call',
    toExtractionFields,
    resolveLlmOutputFields,
}

export type LlmExtractionField = z.infer<typeof outputFields>[number]
export type OutputScalar = LlmExtractionField['type']
export type PathSegment = { kind: 'key', key: string } | { kind: 'each' }
export type ResolvedOutputField = {
    segments: readonly PathSegment[]
    type: OutputScalar
    required: boolean
    includeInOutput: boolean
}
export type ResolvedLlmOutputField = ResolvedOutputField & {
    segments: readonly [{ kind: 'key', key: string }]
}

type LlmFieldResolution =
    | { success: true, fields: LlmExtractionField[], resolvedFields: ResolvedLlmOutputField[] }
    | { success: false, issues: { path: PropertyKey[], message: string }[] }
