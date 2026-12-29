import type { OutputScalar, ResolvedLlmOutputField } from './llm-output-fields'
import { isObject } from './object-utils'

export class OutputValidationError extends Error {
    override readonly name = 'OutputValidationError'
    readonly code = 'OUTPUT_VALIDATION_FAILED'

    constructor({ field, expected, observed }: ValidationIssue) {
        super(`Invalid output for "${field}". Expected ${expected}, received ${observed}.`)
    }

    static is(error: unknown): boolean {
        return isObject(error) && error['name'] === 'OutputValidationError' && error['code'] === 'OUTPUT_VALIDATION_FAILED'
    }
}

export function validateOutput({ fields, output }: {
    fields: readonly ResolvedLlmOutputField[]
    output: unknown
}): ValidatedOutputField[] {
    if (!isObject(output)) {
        throw new OutputValidationError({ field: 'answer', expected: 'object', observed: observedType(output) })
    }
    const validated: ValidatedOutputField[] = []
    for (const { segments: [{ key }], type, required, includeInOutput } of fields) {
        if (!Object.hasOwn(output, key)) {
            if (required) {
                throw new OutputValidationError({ field: key, expected: type, observed: 'missing' })
            }
            continue
        }
        const value = output[key]
        if (!isOutputScalar(value) || typeof value !== type) {
            throw new OutputValidationError({ field: key, expected: type, observed: observedType(value) })
        }
        validated.push({ key, value, includeInOutput })
    }
    return validated
}

function isOutputScalar(value: unknown): value is string | number | boolean {
    return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
}

function observedType(value: unknown): string {
    if (value === null) {
        return 'null'
    }
    if (Array.isArray(value)) {
        return 'array'
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
        return 'non-finite number'
    }
    return typeof value
}

export type ValidatedOutputField = {
    key: string
    value: string | number | boolean
    includeInOutput: boolean
}

type ValidationIssue = {
    field: string
    expected: OutputScalar | 'object'
    observed: string
}
