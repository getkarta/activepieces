import { formErrors } from './form-errors'
import type { PathSegment } from './llm-output-fields'
import { isObject } from './object-utils'

const reserved = new Set(['__proto__', 'prototype', 'constructor'])
const keyPattern = /^[A-Za-z0-9_-]+$/
const headerPattern = /^[!#$%&'+.^_`|~A-Za-z0-9-]+$/

function isApiCall({ pieceName, actionName }: { pieceName: string, actionName?: string }): boolean {
    return pieceName === apiOutputPaths.pieceName && actionName === apiOutputPaths.actionName
}

function keySegment(key: string): PathSegment {
    return { kind: 'key', key }
}

function isBodyKey(key: string): boolean {
    return keyPattern.test(key) && !reserved.has(key)
}

function isHeaderKey(key: string): boolean {
    return headerPattern.test(key) && !reserved.has(key.toLowerCase())
}

function parsePath(path: string): ParsedPath {
    if (path.includes(':')) {
        const prefix = path.slice(0, path.indexOf(':')).trim()
        const candidate = parsePath(prefix)
        return { message: formErrors.apiOutputSuffix, segment: path.slice(path.indexOf(':')), suggestion: 'path' in candidate ? candidate.path : undefined }
    }
    if (path === '@status') {
        return { path, segments: [keySegment('status')] }
    }
    if (path.startsWith('@headers.')) {
        const name = path.slice('@headers.'.length)
        if (!isHeaderKey(name)) {
            return { message: reserved.has(name.toLowerCase()) ? formErrors.apiOutputReserved : formErrors.apiOutputHeader, segment: name }
        }
        const header = name.toLowerCase()
        return { path: `@headers.${header}`, segments: [keySegment('headers'), keySegment(header)] }
    }

    const segments = [keySegment('body')]
    if (path === '@body') {
        return { path, segments }
    }
    const parts = path.split('.')
    if (parts[0] === '@body[]') {
        segments.push({ kind: 'each' })
        parts.shift()
    }
    for (const part of parts) {
        const array = part.endsWith('[]')
        const key = array ? part.slice(0, -2) : part
        if (!keyPattern.test(key)) {
            return { message: formErrors.apiOutputPath, segment: part }
        }
        if (reserved.has(key)) {
            return { message: formErrors.apiOutputReserved, segment: part }
        }
        segments.push(keySegment(key))
        if (array) {
            segments.push({ kind: 'each' })
        }
    }
    return { path, segments }
}

function parseApiDeclarations(text: string): ApiOutputResolution {
    const rows = text.split(/\r\n?|\n/).flatMap((line, index) => {
        const path = line.trim()
        return path ? [{ line: index + 1, value: { path, includeInOutput: false } }] : []
    })
    return declarationsOnly(resolveRows({ rows, canonicalOnly: false }))
}

function validateApiConfiguration(configuration: ApiConfiguration): ApiOutputResolution {
    return declarationsOnly(resolveApiConfiguration(configuration))
}

function resolveApiConfiguration({ outputFields, propertySettings }: ApiConfiguration): ApiOutputTreeResolution {
    const setting = isObject(propertySettings) && Object.hasOwn(propertySettings, 'outputFields') ? propertySettings['outputFields'] : undefined
    if (!isObject(setting) || !Object.hasOwn(setting, 'type') || setting['type'] !== 'MANUAL') {
        return { success: false, issues: [{ message: formErrors.apiOutputManual }] }
    }
    return resolveApiOutputTree(outputFields)
}

function resolveApiOutputFields(value: unknown): ApiOutputResolution {
    return declarationsOnly(resolveApiOutputTree(value))
}

function declarationsOnly(result: ApiOutputTreeResolution): ApiOutputResolution {
    return result.success ? { success: true, fields: result.fields, resolvedFields: result.resolvedFields } : result
}

function resolveApiOutputTree(value: unknown): ApiOutputTreeResolution {
    if (!Array.isArray(value)) {
        return { success: false, issues: [{ message: formErrors.apiOutputRecord }] }
    }
    return resolveRows({ rows: Array.from(value, (item: unknown, offset) => ({ line: offset + 1, value: item })), canonicalOnly: true })
}

function resolveRows({ rows, canonicalOnly }: { rows: { line: number, value: unknown }[], canonicalOnly: boolean }): ApiOutputTreeResolution {
    const { root, registerPath } = createPathIndex()
    const fields: ApiOutputField[] = []
    const resolvedFields: ResolvedApiOutputField[] = []
    const issues: ApiOutputIssue[] = []
    for (const { line, value } of rows) {
        if (!isField(value)) {
            issues.push({ line, message: formErrors.apiOutputRecord })
            continue
        }
        const parsed = parsePath(value.path.trim())
        if ('message' in parsed) {
            issues.push({ line, ...parsed })
            continue
        }
        if (canonicalOnly && value.path !== parsed.path) {
            issues.push({ line, message: formErrors.apiOutputCanonical, segment: value.path, suggestion: parsed.path })
            continue
        }
        const issue = registerPath({ ...parsed, line, includeInOutput: value.includeInOutput })
        if (issue) {
            issues.push(issue)
            continue
        }
        fields.push({ path: parsed.path, includeInOutput: value.includeInOutput })
        resolvedFields.push({ segments: parsed.segments, includeInOutput: value.includeInOutput })
    }
    return issues.length ? { success: false, issues } : { success: true, fields, resolvedFields, tree: root }
}

function createPathIndex() {
    const root: PathNode = { children: new Map(), line: 0, selected: false }
    const registerPath = ({ path, segments, line, includeInOutput }: ApiOutputField & { segments: PathSegment[], line: number }): ApiOutputIssue | undefined => {
        let node = root
        for (const segment of segments) {
            const key = segment.kind === 'each' ? '[]' : segment.key
            if (node.kind && node.kind !== segment.kind) {
                return { message: formErrors.apiOutputConflict, line, relatedLine: node.line, segment: key }
            }
            node.selected ||= includeInOutput
            node.kind = segment.kind
            const child: PathNode = node.children.get(key) ?? { children: new Map(), line, selected: false }
            node.children.set(key, child)
            node = child
        }
        if (node.kind) {
            const message = node.kind === 'leaf' ? formErrors.apiOutputDuplicate : formErrors.apiOutputConflict
            return { message, line, relatedLine: node.line, segment: path }
        }
        node.kind = 'leaf'
        node.path = path
        node.selected = includeInOutput
        return undefined
    }
    return { root, registerPath }
}

function isField(value: unknown): value is ApiOutputField {
    return isObject(value) && Object.keys(value).length === 2 &&
        Object.hasOwn(value, 'path') && typeof value['path'] === 'string' &&
        Object.hasOwn(value, 'includeInOutput') && typeof value['includeInOutput'] === 'boolean'
}

type ApiConfiguration = { outputFields: unknown, propertySettings: unknown }
type PathNode = { kind?: PathSegment['kind'] | 'leaf', children: Map<string, PathNode>, line: number, selected: boolean, path?: string }
type ParsedPath = { path: string, segments: PathSegment[] } | ApiOutputIssue

export const apiOutputPaths = {
    pieceName: '@activepieces/piece-karta-action',
    actionName: 'api_call',
    isApiCall,
    isBodyKey,
    isHeaderKey,
    parseApiDeclarations,
    resolveApiOutputFields,
    resolveApiOutputTree,
    resolveApiConfiguration,
    validateApiConfiguration,
}

export type ApiOutputNode = {
    readonly line: number
    readonly kind?: PathSegment['kind'] | 'leaf'
    readonly children: ReadonlyMap<string, ApiOutputNode>
    readonly selected: boolean
    readonly path?: string
}
export type ApiOutputTreeResolution =
    | { success: true, tree: ApiOutputNode, fields: ApiOutputField[], resolvedFields: ResolvedApiOutputField[] }
    | { success: false, issues: ApiOutputIssue[] }
export type ApiOutputField = { path: string, includeInOutput: boolean }
export type ResolvedApiOutputField = { segments: readonly PathSegment[], includeInOutput: boolean }
export type ApiOutputIssue = {
    line?: number
    relatedLine?: number
    segment?: string
    message: keyof typeof formErrors
    suggestion?: string
}
export type ApiOutputResolution =
    | { success: true, fields: ApiOutputField[], resolvedFields: ResolvedApiOutputField[] }
    | { success: false, issues: ApiOutputIssue[] }
