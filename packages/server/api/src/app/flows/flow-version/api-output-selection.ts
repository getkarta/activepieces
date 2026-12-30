import {
    ActivepiecesError, ApiOutputField, apiOutputFieldChanges, apiOutputPaths, ErrorCode, FlowActionType, flowStructureUtil, FlowTrigger, FlowVersion, isObject, MappingProperties,
    OutputMappingIssue, OutputReference, outputReferenceCollector, OutputReferenceLocation, outputReferenceValidator, PieceAction, PieceActionSettings, PropertyExecutionType, Step,
} from '@activepieces/shared'

function requireFields({ name, settings }: Pick<PieceAction, 'name' | 'settings'>): ApiOutputField[] {
    const result = apiOutputPaths.validateApiConfiguration({
        outputFields: settings.input?.['outputFields'],
        propertySettings: settings.propertySettings,
    })
    if (!result.success) {
        const message = result.issues.map(issue => {
            const row = issue.line ? `[${issue.line - 1}]` : ''
            return `${name}.outputFields${row} · ${issue.message}`
        }).join('\n')
        throw new ActivepiecesError({ code: ErrorCode.FLOW_OPERATION_INVALID, params: { message } }, message)
    }
    return result.fields
}

function prepareFields({ name, settings, previous }: { name: string, settings: PieceActionSettings, previous?: Step }): ApiOutputField[] {
    const candidate = requireFields({ name, settings })
    if (!previous || !isApiCall(previous)) {
        return candidate
    }
    const fields = requireFields(previous)
    const change = apiOutputFieldChanges.compareApiOutputFields({ previous: fields, candidate })
    return change.kind === 'unchanged' ? fields : candidate
}

function backfillExistingSteps({ projectId, version, properties }: BackfillInput): { trigger: FlowTrigger, report: BackfillReport } {
    const trigger = structuredClone(version.trigger)
    const steps = flowStructureUtil.getAllSteps(trigger)
    const producers = steps.filter(isApiCall)
    const scope = { projectId, flowId: version.flowId, versionId: version.id }
    const { references, unresolved } = outputReferenceCollector.collectReferences({ trigger, steps, producers, properties })
    const review: ReviewItem[] = [...unresolved]
    if (producers.length && new Set(steps.map(step => step.name)).size !== steps.length) {
        review.push({ reason: 'duplicateStep' })
    }
    const uses: FieldUse[] = []
    const bySource = new Map<string, FieldUse[]>()
    for (const reference of references) {
        const { source, consumer, input, edgeId } = reference
        const { path, reason } = resolveReference(reference)
        if (reason) {
            review.push({ source, consumer, input, edgeId, path, reason })
            continue
        }
        const use = { source, consumer, input, edgeId, path }
        uses.push(use)
        const sourceUses = bySource.get(source) ?? []
        sourceUses.push(use)
        bySource.set(source, sourceUses)
    }
    const proposals: Proposal[] = []
    for (const step of producers) {
        const { issues, fields } = proposeFields({ step, uses: bySource.get(step.name) ?? [] })
        review.push(...issues)
        if (fields) {
            proposals.push({ source: step.name, outputFields: fields })
            step.settings.input = { ...step.settings.input, outputFields: fields }
            step.settings.propertySettings = { ...step.settings.propertySettings, outputFields: { ...manual } }
        }
    }
    const dependencies = checkDependencies({ previous: version.trigger, trigger, properties })
    review.push(...dependencies.review.filter(issue => !alreadyReported({ issue, review })))
    const held = review.length > 0
    return {
        trigger: held ? structuredClone(version.trigger) : trigger,
        report: {
            ...scope, held, uses, review, preExisting: dependencies.preExisting,
            changes: held ? [] : structuredClone(proposals),
            counts: {
                producers: producers.length,
                references: references.length,
                changes: held ? 0 : proposals.length,
                selected: held ? 0 : proposals.reduce((sum, proposal) => sum + proposal.outputFields.length, 0),
                review: review.length,
            },
        },
    }
}

function alreadyReported({ issue, review }: { issue: ReviewItem, review: ReviewItem[] }): boolean {
    if (issue.reason === 'modifiedExpression') {
        return false
    }
    return review.some(item => {
        if (item.reason === 'duplicateStep') {
            return true
        }
        if (item.source !== issue.source) {
            return false
        }
        return item.reason === 'configuration' || (item.consumer === issue.consumer && item.input === issue.input && item.edgeId === issue.edgeId)
    })
}

function checkDependencies({ previous, trigger, properties }: {
    previous: FlowTrigger
    trigger: FlowTrigger
    properties?: MappingProperties
}): { review: ReviewItem[], preExisting: ReviewItem[] } {
    const unconfigured = new Set(flowStructureUtil.getAllSteps(previous).filter(isApiCall)
        .filter(step => !Object.hasOwn(step.settings.input ?? {}, 'outputFields')).map(step => step.name))
    const before = outputReferenceValidator.inspect({ trigger: previous, properties }).issues
        .filter(issue => issue.severity === 'error' && !unconfigured.has(issue.source))
    const preExisting = before.map(mappingProblem)
    const existing = new Set(preExisting.map(item => JSON.stringify(item)))
    const proposed = outputReferenceValidator.inspect({ trigger, properties }).issues
        .filter(issue => issue.severity === 'error').map(mappingProblem)
    const changes = outputReferenceCollector.changedExpressions({ previous, current: trigger })
    const review: ReviewItem[] = changes.map(location => ({ ...location, reason: 'modifiedExpression' }))
    for (const issue of proposed) {
        if (!existing.has(JSON.stringify(issue))) {
            review.push(issue)
        }
    }
    return { review, preExisting }
}

function mappingProblem({ source, consumer, input, edgeId, reason, field }: OutputMappingIssue): ReviewItem {
    return { source, consumer, input, edgeId, path: field, reason }
}

function proposeFields({ step, uses }: { step: PieceAction, uses: FieldUse[] }): { issues: ReviewItem[], fields?: ApiOutputField[] } {
    const source = step.name
    const { input, propertySettings } = step.settings
    if (!isObject(input) || !isObject(propertySettings)) {
        return { issues: [{ source, reason: 'configuration' }] }
    }
    const existing = Object.hasOwn(input, 'outputFields') || Object.hasOwn(propertySettings, 'outputFields')
    const paths = new Set(uses.map(use => use.path))
    const result = apiOutputPaths.validateApiConfiguration({
        outputFields: existing ? input['outputFields'] : Array.from(paths, path => ({ path, includeInOutput: true })),
        propertySettings: existing ? propertySettings : { outputFields: manual },
    })
    if (!result.success) {
        return { issues: result.issues.map(({ line, message, relatedLine }) => ({ source, reason: 'configuration', line, message, relatedLine })) }
    }
    if (!existing) {
        return { issues: [], fields: result.fields }
    }
    const enabled = new Set(result.fields.filter(field => field.includeInOutput).map(field => field.path))
    return { issues: uses.filter(use => !enabled.has(use.path)).map(use => ({ ...use, reason: 'unavailable' })) }
}

function isApiCall(step: Step): step is PieceAction {
    return step.type === FlowActionType.PIECE && apiOutputPaths.isApiCall(step.settings)
}

function resolveReference(reference: OutputReference): PathResolution {
    const { path, inScope, skipped, expected, direct } = reference
    if (skipped || !inScope) {
        return { reason: 'scope' }
    }
    if (path.includes(undefined) || !direct) {
        return { reason: 'computed' }
    }
    const [root, envelope, ...keys] = path
    if (root !== 'output' || !envelope) {
        return { reason: 'wholeOutput' }
    }
    if (expected === 'object' || expected === 'list') {
        return { reason: 'container' }
    }
    if (envelope === 'status' && keys.length === 0) {
        return { path: '@status' }
    }
    if (envelope === 'headers' && keys.length === 1 && keys[0] && apiOutputPaths.isHeaderKey(keys[0])) {
        return { path: `@headers.${keys[0].toLowerCase()}` }
    }
    if (envelope !== 'body') {
        return { reason: 'unsupported' }
    }
    if (!keys.length) {
        return { reason: 'container' }
    }
    let bodyPath = ''
    let indexed = false
    for (const key of keys) {
        if (!key || !apiOutputPaths.isBodyKey(key)) {
            return { reason: 'unsupported' }
        }
        if (/^\d+$/.test(key)) {
            if (bodyPath.endsWith('[]')) {
                return { reason: 'unsupported' }
            }
            bodyPath = (bodyPath || '@body') + '[]'
            indexed = true
        }
        else {
            bodyPath = bodyPath ? `${bodyPath}.${key}` : key
        }
    }
    return indexed ? { path: bodyPath, reason: 'index' } : { path: bodyPath }
}

const manual = { type: PropertyExecutionType.MANUAL }

type BackfillInput = { projectId: string, version: Pick<FlowVersion, 'id' | 'flowId' | 'trigger'>, properties?: MappingProperties }
type BackfillReport = {
    projectId: string
    flowId: string
    versionId: string
    held: boolean
    uses: FieldUse[]
    review: ReviewItem[]
    preExisting: ReviewItem[]
    changes: Proposal[]
    counts: { producers: number, references: number, changes: number, selected: number, review: number }
}
type Proposal = { source: string, outputFields: ApiOutputField[] }
type FieldUse = OutputReferenceLocation & { source: string, path: string }
type PathResolution = { path: string, reason?: never } | { path?: string, reason: 'scope' | 'computed' | 'wholeOutput' | 'unsupported' | 'container' | 'index' }
type ReviewItem = Partial<FieldUse> & {
    reason: NonNullable<PathResolution['reason']> | 'unparsed' | 'unknownSource' | 'configuration' | 'unavailable' | 'duplicateStep' | 'modifiedExpression' | 'type' | 'shape'
    line?: number
    relatedLine?: number
    message?: string
}

export const apiOutputSelection = { backfillExistingSteps, isApiCall, requireFields, prepareFields }
