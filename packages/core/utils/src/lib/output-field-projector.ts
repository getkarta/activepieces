import type { ApiOutputNode } from './api-output-paths'
import { isObject } from './object-utils'
import type { ValidatedApiOutput, ValidatedOutputField } from './output-field-validator'

export function projectOutput(fields: readonly ValidatedOutputField[]): Record<string, string | number | boolean> {
    return Object.fromEntries(fields
        .filter(field => field.includeInOutput)
        .map(({ key, value }) => [key, value]))
}

function projectApiOutput({ tree, output }: ValidatedApiOutput): Record<string, unknown> {
    return projectObject({ node: tree, value: output })
}

function projectObject({ node, value }: { node: ApiOutputNode, value: Record<string, unknown> }): Record<string, unknown> {
    const projected: Record<string, unknown> = {}
    for (const [key, child] of node.children) {
        if (!child.selected || !Object.hasOwn(value, key) || value[key] === undefined) {
            continue
        }
        const result = projectNode({ node: child, value: value[key] })
        if (result !== undefined && (!isObject(result) || Object.keys(result).length > 0)) {
            projected[key] = result
        }
    }
    return projected
}

function projectNode({ node, value }: { node: ApiOutputNode, value: unknown }): unknown {
    if (node.kind === 'leaf') {
        return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined
    }
    if (node.kind === 'each' && Array.isArray(value)) {
        const item = node.children.get('[]')
        return item ? value.map((entry: unknown) => projectNode({ node: item, value: entry })) : undefined
    }
    return isObject(value) ? projectObject({ node, value }) : undefined
}

export const outputFieldProjector = { projectApiOutput, projectOutput }
