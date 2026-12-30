import { ActivepiecesError, ApiOutputField, ApiOutputNode, apiOutputPaths, ErrorCode, kartaLlm, OutputScalar } from '@activepieces/core-utils'
import { FlowActionType, PieceAction } from '../actions/action'
import { selectedOutputSchema } from '../sample-data/selected-output-schema'
import type { FlowTrigger } from '../triggers/trigger'
import { flowStructureUtil, Step } from './flow-structure-util'
import { MappingProperties, OutputReference, outputReferenceCollector } from './output-reference-collector'

function inspect({ trigger, properties }: Graph): MappingResult {
    const steps = flowStructureUtil.getAllSteps(trigger)
    const producers = steps.filter(selectedOutputSchema.isManagedStep)
    return inspectProducers({ trigger, properties, steps, producers })
}

function inspectLlm({ trigger, properties }: Graph): MappingResult {
    const steps = flowStructureUtil.getAllSteps(trigger)
    return inspectProducers({ trigger, properties, steps, producers: steps.filter(selectedOutputSchema.isLlmStep) })
}

function inspectProducers({ trigger, properties, steps, producers }: Graph & { steps: Step[], producers: PieceAction[] }): MappingResult {
    const fields = new Map<string, Map<string, OutputScalar>>()
    const trees = new Map<string, ApiOutputNode | undefined>()
    for (const step of producers) {
        if (selectedOutputSchema.isApiStep(step)) {
            trees.set(step.name, selectedOutputSchema.buildApiOutputSchema(step))
        }
        else {
            fields.set(step.name, new Map(selectedOutputSchema.buildSelectedOutputSchema(step)?.map(field => [field.segments[0].key, field.type])))
        }
    }
    const { references } = outputReferenceCollector.collectReferences({ trigger, steps, producers, properties })
    const issues: OutputMappingIssue[] = []
    const inputs = new Set<string>()
    for (const reference of references) {
        const { source, consumer, input, edgeId, expected, skipped } = reference
        if (skipped) {
            continue
        }
        if (trees.has(source)) {
            const issue = checkApiReference({ reference, tree: trees.get(source) })
            if (issue) {
                issues.push(issue)
            }
            continue
        }
        if (!edgeId) {
            inputs.add(consumer)
        }
        const issue = checkLlmReference({ ...reference, fields: fields.get(source) })
        if (issue) {
            issues.push({ ...issue, source, consumer, input, edgeId, expected })
        }
    }
    const consumers = steps.filter((step): step is PieceAction => step.type === FlowActionType.PIECE && inputs.has(step.name))
    return { issues, consumers }
}

function resolveApiPath({ tree, path }: { tree?: ApiOutputNode, path: OutputReference['path'] }): ApiOutputNode | undefined {
    if (path[0] === undefined) {
        return tree
    }
    if (path[0] !== 'output') {
        return undefined
    }
    let node = tree
    for (const [index, segment] of path.slice(1).entries()) {
        if (segment === undefined) {
            break
        }
        if (node?.kind === 'each') {
            if (!/^(0|[1-9]\d*)$/.test(segment)) {
                return undefined
            }
            node = node.children.get('[]')
        }
        else {
            const key = index === 1 && path[1] === 'headers' ? segment.toLowerCase() : segment
            node = node?.children.get(key)
        }
        if (!node?.selected) {
            return undefined
        }
    }
    return node
}

function apiPathLabel(path: OutputReference['path']): string {
    const [root, envelope, ...keys] = path
    if (root !== 'output') {
        return root ?? '[?]'
    }
    const prefix = envelope === 'body' && keys.length ? '' : envelope ? `@${envelope}` : path.length === 1 ? 'output' : '[?]'
    return keys.reduce<string>((result, key) => {
        if (key === undefined || /^\d+$/.test(key)) {
            return `${result}[${key ?? '?'}]`
        }
        return result ? `${result}.${key}` : key
    }, prefix)
}

function checkApiReference({ reference, tree, previous }: {
    reference: OutputReference
    tree?: ApiOutputNode
    previous?: ApiOutputNode
}): OutputMappingIssue | undefined {
    const { source, consumer, input, edgeId, path, inScope, direct } = reference
    const location = { source, consumer, input, edgeId, field: apiPathLabel(path), path }
    if (!inScope) {
        return { ...location, severity: 'error', reason: 'scope' }
    }
    const node = resolveApiPath({ tree, path })
    if (!node) {
        return { ...location, severity: 'error', reason: 'unavailable' }
    }
    const computed = !direct || !path.length || path.includes(undefined)
    if (previous) {
        const old = resolveApiPath({ tree: previous, path })
        if (old && sameShape({ previous: old, current: node })) {
            return undefined
        }
        if (!computed) {
            return { ...location, severity: 'warning', reason: 'shape' }
        }
    }
    return computed ? { ...location, severity: 'warning', reason: 'computed' } : undefined
}

function sameShape({ previous, current }: { previous: ApiOutputNode, current: ApiOutputNode }): boolean {
    if (previous.kind !== current.kind || previous.children.size !== current.children.size) {
        return false
    }
    for (const [key, child] of current.children) {
        const old = previous.children.get(key)
        if (!old || !sameShape({ previous: old, current: child })) {
            return false
        }
    }
    return true
}

function apiImpacts({ trigger, name, previous, candidate }: {
    trigger: FlowTrigger
    name: string
    previous: ApiOutputField[]
    candidate: ApiOutputField[]
}): OutputMappingIssue[] {
    const before = apiOutputPaths.resolveApiOutputTree(previous.filter(field => field.includeInOutput))
    const after = apiOutputPaths.resolveApiOutputTree(candidate.filter(field => field.includeInOutput))
    if (!before.success || !after.success || sameShape({ previous: before.tree, current: after.tree })) {
        return []
    }
    const steps = flowStructureUtil.getAllSteps(trigger)
    const source = steps.find(step => step.name === name)
    if (!selectedOutputSchema.isApiStep(source)) {
        return []
    }
    const { references } = outputReferenceCollector.collectReferences({ trigger, steps, producers: [source] })
    return references.flatMap(reference => {
        if (reference.skipped || checkApiReference({ reference, tree: before.tree })?.severity === 'error') {
            return []
        }
        const issue = checkApiReference({ reference, tree: after.tree, previous: before.tree })
        return issue ? [issue] : []
    })
}

function checkLlmReference({ fields, inScope, expected, path, direct, template }: CheckReferenceParams): Problem | undefined {
    const [root, key] = path
    const field = root === 'output' ? key : root
    if (!inScope) {
        return { field, reason: 'scope', severity: 'error' }
    }
    if (root === undefined || (path.length > 1 && key === undefined)) {
        return { reason: 'computed', severity: 'warning' }
    }
    const whole = root === 'output' && path.length === 1
    const actual = whole ? 'object' : fields?.get(key ?? '')
    if (root !== 'output' || !actual) {
        return { field, reason: 'unavailable', severity: 'error' }
    }
    if (!direct || path.length > 2) {
        return { field, reason: 'computed', severity: 'warning' }
    }
    const result = template ? 'string' : actual
    if (expected && expected !== result) {
        return { field, actual: result, reason: 'type', severity: 'error' }
    }
    return whole ? { reason: 'shape', severity: 'warning' } : undefined
}

function hasInvalidDeclaration(step: Step): boolean {
    if (selectedOutputSchema.isApiStep(step)) {
        return !apiOutputPaths.validateApiConfiguration({
            outputFields: step.settings.input?.['outputFields'],
            propertySettings: step.settings.propertySettings,
        }).success
    }
    return selectedOutputSchema.isLlmStep(step) && !kartaLlm.resolveLlmOutputFields(step.settings.input['fields']).success
}

function invalidConsumers(issues: OutputMappingIssue[]): Set<string> {
    return new Set(issues.filter(issue => issue.severity === 'error').map(issue => issue.consumer))
}

function origin({ source, field, path }: OutputMappingIssue): string {
    if (path) {
        return `${source} · ${field}`
    }
    return field ? `${source}.output[${JSON.stringify(field)}]` : `${source}.output`
}

function assertPublishable(issues: OutputMappingIssue[]): void {
    const failures = issues.filter(issue => issue.severity === 'error')
    if (!failures.length) {
        return
    }
    const message = failures.map(issue => {
        const { consumer, input, edgeId, reason, actual, expected } = issue
        const target = edgeId ? `${consumer} (Repeat While ${edgeId})` : consumer
        const detail = reason === 'type' ? `expected ${expected}, got ${actual}` : reason === 'scope' ? 'output is out of scope' : 'output is unavailable'
        return `${target} · ${input} requires ${origin(issue)} (${detail})`
    }).join('\n')
    throw new ActivepiecesError({ code: ErrorCode.FLOW_OPERATION_INVALID, params: { message } }, message)
}

export const outputReferenceValidator = { inspect, inspectLlm, apiImpacts, invalidConsumers, hasInvalidDeclaration, assertPublishable, origin }

type Graph = { trigger: FlowTrigger, properties?: MappingProperties }

type Expected = OutputScalar | 'object' | 'list'
type CheckReferenceParams = OutputReference & { fields?: ReadonlyMap<string, OutputScalar> }
type Problem = {
    severity: 'warning' | 'error'
    reason: 'unavailable' | 'scope' | 'computed' | 'type' | 'shape'
    field?: string
    actual?: Expected
}
type MappingResult = { issues: OutputMappingIssue[], consumers: PieceAction[] }
export type OutputMappingIssue = Problem & { path?: OutputReference['path'], source: string, consumer: string, input: string, edgeId?: string, expected?: Expected }
