import { extractMustacheTokens, isObject, OutputScalar } from '@activepieces/core-utils'
import { BranchCondition, BranchOperator, FlowAction, FlowActionType, PieceAction } from '../actions/action'
import { selectedOutputSchema } from '../sample-data/selected-output-schema'
import type { FlowTrigger } from '../triggers/trigger'
import { flowCanvasUtils } from './flow-canvas-util'
import { flowExpressionUtil } from './flow-expression-util'
import { flowStructureUtil, Step } from './flow-structure-util'

function collectReferences({ trigger, steps, producers, properties }: {
    trigger: FlowTrigger
    steps: readonly Step[]
    producers: readonly PieceAction[]
    properties?: MappingProperties
}): ReferenceScan {
    if (!producers.length) {
        return { references: [], unresolved: [] }
    }
    const sources = new Map(producers.map(step => [step.name, step]))
    const knownSteps = new Set(steps.map(step => step.name))
    const skipped = flowStructureUtil.getSkippedStepNames({ trigger })
    const successors = new Map<string, Set<string>>()
    const references: OutputReference[] = []
    const unresolved: ReferenceScan['unresolved'] = []
    for (const step of steps) {
        if (!flowStructureUtil.isStepAction(step)) {
            continue
        }
        for (const binding of bindings({ step, props: properties?.get(step.name) })) {
            const { input, edgeId, expected, value } = binding
            const location = { consumer: step.name, input, edgeId }
            const tokens = extractMustacheTokens(value)
            const last = tokens.at(-1)
            if (value.includes('{{', last ? last.index + last.token.length : 0)) {
                unresolved.push({ ...location, reason: 'unparsed' })
            }
            for (const { inner, token } of tokens) {
                const parsed = flowExpressionUtil.parse(inner)
                if (!parsed) {
                    unresolved.push({ ...location, reason: 'unparsed' })
                    continue
                }
                for (const { name, path, direct, methodCall } of parsed.references) {
                    const source = sources.get(name)
                    if (!source && !knownSteps.has(name) && (path[0] === 'output' || path[0] === 'item')) {
                        unresolved.push({ ...location, reason: 'unknownSource' })
                    }
                    if (!source || path[0] === 'error') {
                        continue
                    }
                    if (!successors.has(name)) {
                        successors.set(name, new Set(flowStructureUtil.getAllSteps(source).map(child => child.name)))
                    }
                    const inScope = !skipped.has(name) && (name === step.name
                        ? Boolean(edgeId)
                        : successors.get(name)?.has(step.name) === true && flowCanvasUtils.getStepBranchRelativeTo(source, step.name) !== 'on-failure')
                    references.push({
                        ...location, source: name, direct, expected, inScope,
                        path: methodCall && selectedOutputSchema.isApiStep(source) ? path.slice(0, -1) : path,
                        skipped: skipped.has(step.name), template: value !== token,
                    })
                }
            }
        }
    }
    return { references, unresolved }
}

function changedExpressions({ previous, current }: { previous: FlowTrigger, current: FlowTrigger }): OutputReferenceLocation[] {
    const before = expressionMap(previous)
    const after = expressionMap(current)
    const keys = new Set([...before.keys(), ...after.keys()])
    return Array.from(keys).flatMap(key => {
        const old = before.get(key)
        const next = after.get(key)
        const entry = old ?? next
        return entry && old?.value !== next?.value ? [entry.location] : []
    })
}

function expressionMap(trigger: FlowTrigger): Map<string, { location: OutputReferenceLocation, value: string }> {
    const expressions = new Map<string, { location: OutputReferenceLocation, value: string }>()
    for (const step of flowStructureUtil.getAllSteps(trigger)) {
        if (!flowStructureUtil.isStepAction(step)) {
            continue
        }
        for (const { input, edgeId, value } of bindings({ step })) {
            if (value.includes('{{')) {
                const location = { consumer: step.name, input, edgeId }
                expressions.set(JSON.stringify(location), { location, value })
            }
        }
    }
    return expressions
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

type InputProperties = Readonly<Record<string, { type: string, properties?: Readonly<Record<string, { type: string }>> }>>
type Binding = { input: string, value: string, expected?: Expected, edgeId?: string }
type Expected = OutputScalar | 'object' | 'list'
type ReferenceScan = {
    references: OutputReference[]
    unresolved: (OutputReferenceLocation & { reason: 'unparsed' | 'unknownSource' })[]
}

export const outputReferenceCollector = { collectReferences, changedExpressions }
export type MappingProperties = ReadonlyMap<string, InputProperties>
export type OutputReferenceLocation = { consumer: string, input: string, edgeId?: string }
export type OutputReference = OutputReferenceLocation & {
    source: string
    path: (string | undefined)[]
    direct: boolean
    template: boolean
    expected?: Expected
    inScope: boolean
    skipped: boolean
}
