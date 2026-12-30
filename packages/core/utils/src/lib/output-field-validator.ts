import type { ApiOutputNode } from './api-output-paths'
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

export class ApiOutputValidationError extends Error {
    override readonly name = 'ApiOutputValidationError'
    readonly code = 'OUTPUT_SCHEMA_VALIDATION_FAILED'

    constructor(readonly errors: ApiStructureIssue[]) {
        super('API output does not match the declared structure.')
    }

    static is(error: unknown): error is ApiOutputValidationError {
        return isObject(error) && error['name'] === 'ApiOutputValidationError' &&
            error['code'] === 'OUTPUT_SCHEMA_VALIDATION_FAILED' && Array.isArray(error['errors'])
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

function validateApiOutputStructure({ tree, output, collectMissing = false }: {
    tree: ApiOutputNode
    output: Record<string, unknown>
    collectMissing?: boolean
}): ValidatedApiOutput {
    const errors: ApiStructureIssue[] = []
    const missingPaths = new Map<number, string>()

    function recordMissing(node: ApiOutputNode): void {
        if (node.path !== undefined) {
            missingPaths.set(node.line, node.path)
        }
        else {
            node.children.forEach(recordMissing)
        }
    }

    function visit({ node, value, path }: { node: ApiOutputNode, value: unknown, path: string }): void {
        const expectedShape = node.kind === 'leaf' ? 'scalar' : node.kind === 'each' ? 'array' : 'object'
        if (expectedShape === 'scalar' && isOutputScalar(value)) {
            return
        }
        if (expectedShape === 'array' && Array.isArray(value)) {
            const item = node.children.get('[]')
            if (item) {
                for (const [index, entry] of value.entries()) {
                    visit({ node: item, value: entry, path: `${path}[${index}]` })
                }
            }
            return
        }
        if (expectedShape === 'object' && isObject(value)) {
            for (const [key, child] of node.children) {
                if (!Object.hasOwn(value, key) || value[key] === undefined) {
                    if (collectMissing) {
                        recordMissing(child)
                    }
                    continue
                }
                visit({ node: child, value: value[key], path: childPath({ path, key }) })
            }
            return
        }
        const actualShape = value === null ? 'null' : Array.isArray(value) ? 'array' : isObject(value) ? 'object' : 'scalar'
        errors.push({ path, expectedShape, actualShape })
    }

    visit({ node: tree, value: output, path: '' })
    if (errors.length > 0) {
        throw new ApiOutputValidationError(errors)
    }
    return { tree, output, missingPaths: [...missingPaths].sort(([a], [b]) => a - b).map(([, path]) => path) }
}

function childPath({ path, key }: { path: string, key: string }): string {
    if (!path) {
        return `@${key}`
    }
    return path === '@body' ? key : `${path}.${key}`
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

export const outputFieldValidator = { validateApiOutputStructure, validateOutput }

export type ValidatedApiOutput = {
    tree: ApiOutputNode
    output: Record<string, unknown>
    missingPaths: string[]
}

type OutputShape = 'scalar' | 'array' | 'object'
type ApiStructureIssue = {
    path: string
    expectedShape: OutputShape
    actualShape: OutputShape | 'null'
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
