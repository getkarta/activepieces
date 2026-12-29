import { ActivepiecesError, ErrorCode, extractMustacheTokens, isObject, kartaLlm, OutputScalar } from '@activepieces/core-utils'
import { BranchCondition, BranchOperator, FlowAction, FlowActionType, PieceAction } from '../actions/action'
import { selectedOutputSchema } from '../sample-data/selected-output-schema'
import type { FlowTrigger } from '../triggers/trigger'
import { flowCanvasUtils } from './flow-canvas-util'
import { flowExpressionUtil } from './flow-expression-util'
import { flowStructureUtil, Step } from './flow-structure-util'

function inspect({ trigger, properties }: { trigger: FlowTrigger, properties?: MappingProperties }): MappingResult {
    const steps = flowStructureUtil.getAllSteps(trigger)
    const producers = steps.filter(selectedOutputSchema.isLlmStep)
    if (!producers.length) {
        return { issues: [], consumers: [] }
    }
    const skipped = flowStructureUtil.getSkippedStepNames({ trigger })
    const sources = new Map(producers.map(step => [step.name, {
        step,
        fields: new Map(selectedOutputSchema.buildSelectedOutputSchema(step)?.map(field => [field.segments[0].key, field.type])),
    }]))
    const successors = new Map<string, Set<string>>()
    const issues: LlmMappingIssue[] = []
    const consumers: PieceAction[] = []
    for (const step of steps) {
        if (!flowStructureUtil.isStepAction(step) || skipped.has(step.name)) {
            continue
        }
        let usesInput = false
        for (const binding of bindings({ step, props: properties?.get(step.name) })) {
            for (const { inner, token } of extractMustacheTokens(binding.value)) {
                const parsed = flowExpressionUtil.parse(inner)
                if (!parsed) {
                    continue
                }
                for (const reference of parsed.references) {
                    const source = sources.get(reference.name)
                    if (!source || reference.path[0] === 'error') {
                        continue
                    }
                    usesInput ||= !binding.edgeId
                    if (!successors.has(reference.name)) {
                        successors.set(reference.name, new Set(flowStructureUtil.getAllSteps(source.step).map(child => child.name)))
                    }
                    const inScope = !skipped.has(reference.name) && (reference.name === step.name
                        ? Boolean(binding.edgeId)
                        : successors.get(reference.name)?.has(step.name) === true && flowCanvasUtils.getStepBranchRelativeTo(source.step, step.name) !== 'on-failure')
                    const issue = checkReference({
                        source, inScope, binding, path: reference.path, direct: reference.direct,
                        template: binding.value !== token,
                    })
                    if (issue) {
                        issues.push({
                            ...issue, source: reference.name, consumer: step.name, input: binding.input, edgeId: binding.edgeId,
                            expected: binding.expected,
                        })
                    }
                }
            }
        }
        if (usesInput && step.type === FlowActionType.PIECE) {
            consumers.push(step)
        }
    }
    return { issues, consumers }
}

function checkReference({ source, inScope, binding, path, direct, template }: CheckReferenceParams): Problem | undefined {
    const [root, key] = path
    const field = root === 'output' ? key : root
    if (!inScope) {
        return { field, reason: 'scope', severity: 'error' }
    }
    if (root === undefined || (path.length > 1 && key === undefined)) {
        return { reason: 'computed', severity: 'warning' }
    }
    const whole = root === 'output' && path.length === 1
    const actual = whole ? 'object' : source.fields.get(key ?? '')
    if (root !== 'output' || !actual) {
        return { field, reason: 'unavailable', severity: 'error' }
    }
    if (!direct || path.length > 2) {
        return { field, reason: 'computed', severity: 'warning' }
    }
    const result = template ? 'string' : actual
    if (binding.expected && binding.expected !== result) {
        return { field, actual: result, reason: 'type', severity: 'error' }
    }
    return whole ? { reason: 'shape', severity: 'warning' } : undefined
}

function bindings({ step, props }: { step: FlowAction, props?: InputProperties }): Binding[] {
    const values: Binding[] = []
    if (step.type === FlowActionType.ROUTER) {
        step.settings.branches.forEach((branch, index) => {
            if ('conditions' in branch && branch.conditions) {
                values.push(...conditionBindings({ conditions: branch.conditions, prefix: `settings.branches[${index}]` }))
            }
        })
    }
    else if (step.type === FlowActionType.LOOP_ON_ITEMS || step.type === FlowActionType.PROCESS_IN_BATCHES) {
        values.push({ input: 'settings.items', value: step.settings.items, expected: 'list' })
    }
    else if (step.type === FlowActionType.AI_ROUTER) {
        values.push(...inputBindings({ input: 'settings.text', value: step.settings.text, expected: 'string' }))
        values.push(...inputBindings({ input: 'settings.question', value: step.settings.question, expected: 'string' }))
    }
    else {
        for (const [key, value] of Object.entries(step.settings.input ?? {})) {
            const property = props?.[key]
            const expected = propertyType(property?.type) ?? knownInputType({ step, key })
            values.push(...inputBindings({ input: `settings.input.${key}`, value, expected, properties: property?.properties }))
        }
    }
    const edge = step.repeatWhile
    if (edge) {
        values.push(...conditionBindings({ conditions: edge.conditions, prefix: 'repeatWhile', edgeId: edge.id }))
        const delay = edge.delayBeforeIteration
        if (delay.type !== 'NONE' && typeof delay.value === 'string') {
            values.push({
                input: 'repeatWhile.delayBeforeIteration.value', edgeId: edge.id,
                value: delay.value, expected: delay.type === 'DURATION' ? 'number' : 'string',
            })
        }
    }
    return values
}

function inputBindings({ input, value, expected, properties }: {
    input: string, value: unknown, expected?: Expected, properties?: InputProperties
}): Binding[] {
    if (typeof value === 'string') {
        return value.includes('{{') ? [{ input, value, expected }] : []
    }
    if (Array.isArray(value)) {
        return value.flatMap((item, index) => inputBindings({ input: `${input}[${index}]`, value: item, properties }))
    }
    if (isObject(value)) {
        return Object.entries(value).flatMap(([key, item]) => inputBindings({
            input: `${input}.${key}`, value: item, expected: propertyType(properties?.[key]?.type),
        }))
    }
    return []
}

function conditionBindings({ conditions, prefix, edgeId }: {
    conditions: BranchCondition[][], prefix: string, edgeId?: string
}): Binding[] {
    return conditions.flatMap((group, groupIndex) => group.flatMap((condition, index) => {
        const path = `${prefix}.conditions[${groupIndex}][${index}]`
        const expected = operandType(condition.operator)
        const first = { input: `${path}.firstValue`, value: condition.firstValue, expected, edgeId }
        if (!('secondValue' in condition)) {
            return [first]
        }
        return [first, {
            input: `${path}.secondValue`, value: condition.secondValue,
            expected: expected === 'list' ? undefined : expected, edgeId,
        }]
    }))
}

function operandType(operator: BranchOperator | undefined): Expected | undefined {
    if (operator?.startsWith('NUMBER_')) {
        return 'number'
    }
    if (operator?.startsWith('BOOLEAN_')) {
        return 'boolean'
    }
    if (operator?.startsWith('TEXT_') || operator?.startsWith('DATE_')) {
        return 'string'
    }
    return operator?.startsWith('LIST_') ? 'list' : undefined
}

function propertyType(type?: string): Expected | undefined {
    switch (type) {
        case 'NUMBER': return 'number'
        case 'CHECKBOX': return 'boolean'
        case 'SHORT_TEXT':
        case 'LONG_TEXT':
        case 'DATE_TIME': return 'string'
        case 'MULTI_SELECT_DROPDOWN':
        case 'STATIC_MULTI_SELECT_DROPDOWN':
        case 'ARRAY': return 'list'
        case 'OBJECT': return 'object'
        default: return undefined
    }
}

function knownInputType({ step, key }: { step: FlowAction, key: string }): Expected | undefined {
    if (selectedOutputSchema.isLlmStep(step) && (key === 'text' || key === 'instructions')) {
        return 'string'
    }
    if (step.type === FlowActionType.PIECE && step.settings.pieceName === '@activepieces/piece-delay') {
        if (step.settings.actionName === 'delayFor' && key === 'delayFor') {
            return 'number'
        }
        if (step.settings.actionName === 'delay_until' && key === 'delayUntilTimestamp') {
            return 'string'
        }
    }
    return undefined
}

function hasInvalidDeclaration(step: Step): boolean {
    return selectedOutputSchema.isLlmStep(step) && !kartaLlm.resolveLlmOutputFields(step.settings.input['fields']).success
}

function invalidConsumers(issues: LlmMappingIssue[]): Set<string> {
    return new Set(issues.filter(issue => issue.severity === 'error').map(issue => issue.consumer))
}

function assertPublishable(issues: LlmMappingIssue[]): void {
    const failures = issues.filter(issue => issue.severity === 'error')
    if (!failures.length) {
        return
    }
    const message = failures.map(({ source, field, consumer, input, edgeId, reason, actual, expected }) => {
        const origin = field ? `${source}.output[${JSON.stringify(field)}]` : `${source}.output`
        const target = edgeId ? `${consumer} (Repeat While ${edgeId})` : consumer
        const detail = reason === 'type' ? `expected ${expected}, got ${actual}` : 'output is unavailable'
        return `${target} · ${input} requires ${origin} (${detail})`
    }).join('\n')
    throw new ActivepiecesError({ code: ErrorCode.FLOW_OPERATION_INVALID, params: { message } }, message)
}

export const llmOutputMappings = { inspect, invalidConsumers, hasInvalidDeclaration, assertPublishable }

type Expected = OutputScalar | 'object' | 'list'
type InputProperties = Readonly<Record<string, { type: string, properties?: Readonly<Record<string, { type: string }>> }>>
type Binding = { input: string, value: string, expected?: Expected, edgeId?: string }
type CheckReferenceParams = {
    source: { fields: ReadonlyMap<string, OutputScalar> }
    path: (string | undefined)[]
    binding: Binding
    inScope: boolean
    direct: boolean
    template: boolean
}
type Problem = {
    severity: 'warning' | 'error'
    reason: 'unavailable' | 'scope' | 'computed' | 'type' | 'shape'
    field?: string
    actual?: Expected
}
type MappingResult = { issues: LlmMappingIssue[], consumers: PieceAction[] }
export type MappingProperties = ReadonlyMap<string, InputProperties>
export type LlmMappingIssue = Problem & { source: string, consumer: string, input: string, edgeId?: string, expected?: Expected }
