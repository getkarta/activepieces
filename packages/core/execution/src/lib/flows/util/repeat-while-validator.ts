import { ActivepiecesError, ErrorCode, extractMustacheTokens } from '@activepieces/core-utils'
import { z } from 'zod'
import { FlowAction, FlowActionType } from '../actions/action'
import { RepeatWhileSettings, RepeatWhileSettingsWithValidation } from '../actions/repeat-while-settings'
import { FlowTrigger } from '../triggers/trigger'
import { flowExpressionUtil } from './flow-expression-util'
import { repeatWhileExecutionPlan, RepeatWhileExecutionPlan, RepeatWhilePosition, RepeatWhileRegion } from './repeat-while-execution-plan'

export class RepeatWhileConflictError extends ActivepiecesError {
    readonly reason: RepeatWhileConflict['code']

    constructor({ sourceStepName, code, reference }: RepeatWhileConflict) {
        const message = `Repeat While on ${sourceStepName} (${code})${reference ? ` — ${reference}` : ''}`
        super({ code: ErrorCode.FLOW_OPERATION_INVALID, params: { message } }, message)
        this.reason = code
    }
}

function assertValid(params: ValidationParams): RepeatWhileExecutionPlan {
    return requirePlan(validate(params))
}

function planForExecution({ firstAction, triggerName }: ExecutionParams): RepeatWhileExecutionPlan {
    return requirePlan(validateRegions({ firstAction, triggerName, mode: 'publish', skipDisabledSources: true }))
}

function requirePlan(result: RepeatWhileValidationResult): RepeatWhileExecutionPlan {
    if (!result.valid) {
        throw new RepeatWhileConflictError(result.error)
    }
    return result.plan
}

function validate({ trigger, mode }: ValidationParams): RepeatWhileValidationResult {
    if ('repeatWhile' in trigger && trigger.repeatWhile !== undefined) {
        return invalid({ code: 'TRIGGER_SOURCE', sourceStepName: trigger.name })
    }
    return validateRegions({ firstAction: trigger.nextAction, triggerName: trigger.name, mode, skipDisabledSources: false })
}

function validateRegions({ firstAction, triggerName, mode, skipDisabledSources }: RegionValidationParams): RepeatWhileValidationResult {
    const positions = repeatWhileExecutionPlan.index(firstAction)
    const sources = positions.filter(position => position.action.repeatWhile !== undefined && !(skipDisabledSources && position.disabled))
    const regions: RepeatWhileRegion[] = []
    if (!sources.length) {
        return { valid: true, plan: { firstAction, regions } }
    }

    const stepByName = new Map(positions.map(position => [position.action.name, position]))
    if (stepByName.size !== positions.length || stepByName.has(triggerName)) {
        return invalid({ code: 'DUPLICATE_STEP_NAME', sourceStepName: sources[0].action.name })
    }

    const edgeIds = new Set<string>()
    const occupiedStepNames = new Set<string>()
    const context = { triggerName, mode, positions, stepByName, edgeIds, occupiedStepNames }
    for (const source of sources) {
        const region = validateEdge({ source, context })
        if ('code' in region) {
            return invalid(region)
        }
        edgeIds.add(region.settings.id)
        region.bodyStepNames.forEach(name => occupiedStepNames.add(name))
        regions.push(region)
    }
    return { valid: true, plan: { firstAction, regions } }
}

function validateEdge({ source, context }: EdgeParams): RepeatWhileRegion | RepeatWhileValidationError {
    const { mode, stepByName, edgeIds, triggerName } = context
    const sourceStepName = source.action.name
    const schema = mode === 'publish' ? RepeatWhileSettingsWithValidation : RepeatWhileSettings
    const parsed = schema.safeParse(source.action.repeatWhile)
    if (!parsed.success) {
        return { sourceStepName, code: settingsError(parsed.error.issues[0]?.path[0]) }
    }
    const settings = parsed.data
    if (edgeIds.has(settings.id) || stepByName.has(settings.id) || settings.id === triggerName) {
        return { code: 'DUPLICATE_EDGE_ID', sourceStepName }
    }
    const path = repeatWhileExecutionPlan.pathTo(source)
    const region = validateRegion({ source, settings, path, context })
    if ('code' in region) {
        return region
    }
    const availableStepNames = new Set(path.filter(position => !position.disabled).map(position => position.action.name))
    availableStepNames.add(triggerName)
    return validateExpressions({ settings, sourceStepName, availableStepNames, stepByName, mode }) ?? region
}

function validateRegion({ source, settings, path, context }: RegionParams): RepeatWhileRegion | RepeatWhileValidationError {
    const { positions, stepByName, occupiedStepNames } = context
    const sourceStepName = source.action.name
    const target = resolveTarget({ source, targetStepName: settings.targetStepName, path, context })
    if ('code' in target) {
        return target
    }
    const region = repeatWhileExecutionPlan.region({ positions, source, target, settings })
    if (insideLoop(source) || region.bodyStepNames.some(name => isLoop(stepByName.get(name)?.action))) {
        return { code: 'LOOP_BOUNDARY', sourceStepName }
    }
    if (region.bodyStepNames.some(name => occupiedStepNames.has(name))) {
        return { code: 'OVERLAPPING_REGIONS', sourceStepName }
    }
    return region
}

function getTargets({ trigger, sourceStepName, settings }: TargetOptionsParams): RepeatWhileTarget[] {
    const positions = repeatWhileExecutionPlan.index(trigger.nextAction)
    const stepByName = new Map(positions.map(position => [position.action.name, position]))
    const source = stepByName.get(sourceStepName)
    if (!source) {
        return []
    }
    const plan = validate({ trigger, mode: 'draft' })
    if (!plan.valid) {
        return []
    }
    const occupiedStepNames = new Set(plan.plan.regions
        .filter(region => region.sourceStepName !== sourceStepName)
        .flatMap(region => region.bodyStepNames))
    const context = { triggerName: trigger.name, positions, stepByName, occupiedStepNames }
    const path = repeatWhileExecutionPlan.pathTo(source)
    return path.slice(0, -1).map(target => {
        const targetStepName = target.action.name
        const result = validateRegion({ source, settings: { ...settings, targetStepName }, path, context })
        return {
            targetStepName,
            displayName: target.action.displayName,
            stepNumber: target.index + 2,
            reason: 'code' in result ? result.code : undefined,
        }
    })
}

function resolveTarget({ source, targetStepName, path, context }: TargetParams): RepeatWhilePosition | RepeatWhileValidationError {
    const sourceStepName = source.action.name
    if (targetStepName === context.triggerName) {
        return { code: 'TRIGGER_TARGET', sourceStepName }
    }
    const target = context.stepByName.get(targetStepName)
    if (!target) {
        return { code: 'TARGET_NOT_FOUND', sourceStepName }
    }
    if (target === source) {
        return { code: 'SELF_LINK', sourceStepName }
    }
    if (source.disabled || target.disabled) {
        return { code: source.disabled ? 'SOURCE_DISABLED' : 'TARGET_DISABLED', sourceStepName }
    }
    if (!path.includes(target)) {
        return { code: 'TARGET_NOT_UPSTREAM', sourceStepName }
    }
    return target
}

function invalid(error: RepeatWhileValidationError): RepeatWhileValidationResult {
    return { valid: false, error }
}

function settingsError(field: PropertyKey | undefined): RepeatWhileValidationError['code'] {
    switch (field) {
        case 'conditions': return 'INCOMPLETE_CONDITIONS'
        case 'maxIterations': return 'INVALID_MAX_ITERATIONS'
        case 'delayBeforeIteration': return 'INVALID_DELAY'
        default: return 'INVALID_SETTINGS'
    }
}

function isLoop(action: FlowAction | undefined): boolean {
    return action?.type === FlowActionType.LOOP_ON_ITEMS || action?.type === FlowActionType.PROCESS_IN_BATCHES
}

function insideLoop(source: RepeatWhilePosition): boolean {
    let parent = source.parent
    while (parent) {
        if (isLoop(parent.action)) {
            return true
        }
        parent = parent.parent
    }
    return false
}

function validateExpressions({ settings, ...context }: ExpressionParams): RepeatWhileValidationError | undefined {
    const values = settings.conditions.flat().flatMap(condition =>
        'secondValue' in condition ? [condition.firstValue, condition.secondValue] : [condition.firstValue],
    )
    const delay = settings.delayBeforeIteration
    if (delay.type !== 'NONE') {
        if (context.mode === 'publish' && !isValidDelay(delay)) {
            return { code: 'INVALID_DELAY', sourceStepName: context.sourceStepName }
        }
        values.push(String(delay.value).trim())
    }
    for (const value of values) {
        const error = validateReferences({ value, ...context })
        if (error) {
            return error
        }
    }
    return undefined
}

function isValidDelay(delay: Exclude<RepeatWhileSettings['delayBeforeIteration'], { type: 'NONE' }>): boolean {
    const value = String(delay.value).trim()
    if (value.includes('{{')) {
        return true
    }
    return delay.type === 'DURATION'
        ? Number.isFinite(Number(value)) && Number(value) > 0
        : timestamp.safeParse(value).success
}

function validateReferences({ value, mode, sourceStepName, availableStepNames, stepByName }: ReferenceParams): RepeatWhileValidationError | undefined {
    let offset = 0
    for (const { inner, index, token } of extractMustacheTokens(value)) {
        offset = index + token.length
        const parsed = flowExpressionUtil.parse(inner)
        if (!parsed) {
            if (mode === 'draft') {
                continue
            }
            return { code: 'INVALID_EXPRESSION', sourceStepName }
        }
        for (const { name: reference } of parsed.references) {
            if (!availableStepNames.has(reference) && (stepByName.has(reference) || !expressionGlobals.has(reference))) {
                return { code: 'UNAVAILABLE_REFERENCE', sourceStepName, reference }
            }
        }
    }
    if (mode === 'publish' && value.includes('{{', offset)) {
        return { code: 'INVALID_EXPRESSION', sourceStepName }
    }
    return undefined
}

const timestamp = z.iso.datetime({ offset: true })
const expressionGlobals = new Set([
    'variables', 'connections', 'flattenNestedKeys', 'Math', 'Number', 'String', 'Boolean', 'Array', 'Object',
    'JSON', 'Date', 'RegExp', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'undefined', 'NaN', 'Infinity',
])

export const repeatWhileValidator = { validate, assertValid, planForExecution, getTargets }

type ValidationParams = { trigger: FlowTrigger, mode: 'draft' | 'publish' }
type ExecutionParams = { firstAction: FlowAction, triggerName: string }
type RegionValidationParams = { firstAction?: FlowAction, triggerName: string, mode: ValidationParams['mode'], skipDisabledSources: boolean }
type RepeatWhileConflict = RepeatWhileValidationError | {
    sourceStepName: string
    reference?: string
    code: 'SOURCE_NOT_FOUND' | 'EDGE_ID_MISMATCH' | 'EDGE_NOT_FOUND' | 'PARTIAL_COPY' | 'EDGE_REMOVAL' | 'USE_EDGE_OPERATION'
}

export type RepeatWhileValidationResult =
    | { valid: true, plan: RepeatWhileExecutionPlan }
    | { valid: false, error: RepeatWhileValidationError }

export type RepeatWhileValidationError = {
    sourceStepName: string
    reference?: string
    code: 'INVALID_SETTINGS' | 'INCOMPLETE_CONDITIONS' | 'INVALID_MAX_ITERATIONS' | 'INVALID_DELAY'
        | 'DUPLICATE_STEP_NAME' | 'DUPLICATE_EDGE_ID' | 'TRIGGER_SOURCE' | 'TRIGGER_TARGET' | 'TARGET_NOT_FOUND'
        | 'SELF_LINK' | 'SOURCE_DISABLED' | 'TARGET_DISABLED' | 'TARGET_NOT_UPSTREAM' | 'LOOP_BOUNDARY'
        | 'OVERLAPPING_REGIONS' | 'INVALID_EXPRESSION' | 'UNAVAILABLE_REFERENCE'
}

type ValidationContext = {
    mode: ValidationParams['mode']
    triggerName: string
    positions: RepeatWhilePosition[]
    stepByName: ReadonlyMap<string, RepeatWhilePosition>
    edgeIds: ReadonlySet<string>
    occupiedStepNames: ReadonlySet<string>
}
type EdgeParams = { source: RepeatWhilePosition, context: ValidationContext }
type TargetOptionsParams = { trigger: FlowTrigger, sourceStepName: string, settings: RepeatWhileSettings }
type RegionParams = {
    source: RepeatWhilePosition
    settings: RepeatWhileSettings
    path: RepeatWhilePosition[]
    context: Pick<ValidationContext, 'triggerName' | 'positions' | 'stepByName' | 'occupiedStepNames'>
}
type TargetParams = Omit<RegionParams, 'settings'> & { targetStepName: string }
export type RepeatWhileTarget = {
    targetStepName: string
    displayName: string
    stepNumber: number
    reason?: RepeatWhileValidationError['code']
}
type ReferenceContext = Pick<ValidationContext, 'mode' | 'stepByName'> & {
    sourceStepName: string
    availableStepNames: ReadonlySet<string>
}
type ExpressionParams = ReferenceContext & { settings: RepeatWhileSettings }
type ReferenceParams = ReferenceContext & { value: string }
