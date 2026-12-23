import { applyFunctionToValuesSync, extractMustacheTokens, MustacheToken, tryCatchSync } from '@activepieces/core-utils'
import { parseExpressionAt } from 'acorn'
import dayjs from 'dayjs'
import { FlowAction } from '../actions/action'
import { RepeatWhileSettings } from '../actions/repeat-while-settings'
import { FlowVersion } from '../flow-version'
import { flowExpressionUtil } from '../util/flow-expression-util'
import { flowStructureUtil } from '../util/flow-structure-util'
import { RepeatWhileConflictError, repeatWhileValidator } from '../util/repeat-while-validator'

function assertCompleteCopy({ flowVersion, actions }: CopyParams): void {
    const { regions } = repeatWhileValidator.assertValid({ trigger: flowVersion.trigger, mode: 'draft' })
    if (regions.length === 0) {
        return
    }
    const selectedStepNames = new Set(actions.flatMap(action => flowStructureUtil.getAllSteps(action).map(step => step.name)))
    for (const { sourceStepName, bodyStepNames } of regions) {
        if (bodyStepNames.some(name => selectedStepNames.has(name)) && !bodyStepNames.every(name => selectedStepNames.has(name))) {
            throw new RepeatWhileConflictError({ code: 'PARTIAL_COPY', sourceStepName })
        }
    }
}

function cloneActions({ flowVersion, actions }: CopyParams): FlowAction[] {
    const copies = structuredClone(actions)
    const copiedSteps = copies.flatMap(action => flowStructureUtil.getAllSteps(action)).filter(flowStructureUtil.isStepAction)
    const existingSteps = flowStructureUtil.getAllSteps(flowVersion.trigger)
    const existingNames = flowStructureUtil.getReservedStepNames(existingSteps)
    const { stepNameMap, remappedExpressions, recoveredInputs } = prepareCopy({ existingNames, copiedSteps })
    const usedEdgeIds = new Set([...existingSteps, ...copiedSteps].flatMap(step =>
        'repeatWhile' in step && step.repeatWhile ? [step.repeatWhile.id] : [],
    ))
    for (const step of copiedSteps) {
        const newStepName = stepNameMap.get(step.name) ?? step.name
        step.settings = cloneActionSettings({ settings: step.settings, remappedExpressions, recoveredInputs })
        if (step.repeatWhile) {
            const id = nextEdgeId({ newStepName, usedEdgeIds })
            usedEdgeIds.add(id)
            step.repeatWhile = cloneRepeatWhileEdge({ settings: step.repeatWhile, sourceStepName: step.name, id, stepNameMap, remappedExpressions })
        }
        step.name = newStepName
        step.displayName = `${step.displayName} Copy`
        step.lastUpdatedDate = dayjs().toISOString()
    }
    return copies
}

function prepareCopy({ existingNames, copiedSteps }: PrepareCopyParams): CopyPlan {
    const copiedNames = new Set(copiedSteps.map(step => step.name))
    const { parsedExpressions, recovered } = parseCopyExpressions({ copiedSteps, copiedNames })
    const reservedNames = [...parsedExpressions, ...recovered.map(input => input.parsed)].flatMap(({ localNames, references }) => [
        ...localNames,
        ...references.map(reference => reference.name).filter(name => !copiedNames.has(name)),
    ])
    const newNames = flowStructureUtil.findUnusedNames([...existingNames, ...reservedNames], copiedSteps.length)
    const stepNameMap = new Map(copiedSteps.map((step, index) => [step.name, newNames[index]]))
    const remappedExpressions = new Map(parsedExpressions.map(parsed =>
        [parsed.expression, flowExpressionUtil.remapReferences({ parsed, stepNameMap })],
    ))
    const recoveredInputs = new Map<string, Map<number, string>>()
    for (const { text, index, parsed } of recovered) {
        const replacements = recoveredInputs.get(text) ?? new Map<number, string>()
        replacements.set(index, flowExpressionUtil.remapReferences({ parsed, stepNameMap }))
        recoveredInputs.set(text, replacements)
    }
    return { stepNameMap, remappedExpressions, recoveredInputs }
}

function parseCopyExpressions({ copiedSteps, copiedNames }: ParseCopyParams) {
    const settingTexts = new Set(copiedSteps.flatMap(stepSettingTexts))
    const edgeTexts = copiedSteps.flatMap(step => collectExpressionTexts(step.repeatWhile))
    const expressions = new Map<string, ParsedExpression | undefined>()
    const recovered: RecoveredInput[] = []
    for (const text of new Set([...settingTexts, ...edgeTexts])) {
        const tokens = extractMustacheTokens(text)
        for (const [index, token] of tokens.entries()) {
            if (!expressions.has(token.inner)) {
                expressions.set(token.inner, flowExpressionUtil.parse(token.inner))
            }
            if (expressions.get(token.inner) || !settingTexts.has(text)) {
                continue
            }
            const input = text.slice(token.index + 2, tokens[index + 1]?.index)
            const parsed = recoverInputReferences({ input, token })
            if (parsed?.references.some(reference => copiedNames.has(reference.name))) {
                recovered.push({ text, index: token.index, parsed })
            }
        }
    }
    const parsedExpressions = [...expressions.values()].filter(parsed => parsed !== undefined)
    return { parsedExpressions, recovered }
}

function recoverInputReferences({ input, token }: { input: string, token: MustacheToken }): ParsedExpression | undefined {
    if (!input.includes('}}', token.inner.length + 1)) {
        return undefined
    }
    const { data: expression } = tryCatchSync(() => parseExpressionAt(input, 0, { ecmaVersion: 2024, preserveParens: true }))
    if (!expression || expression.end <= token.inner.length || !input.slice(expression.end).trimStart().startsWith('}}')) {
        return undefined
    }
    const parsed = flowExpressionUtil.parse(input.slice(0, expression.end))
    if (!parsed) {
        return undefined
    }
    const references = parsed.references.filter(reference => reference.end <= token.inner.length)
    return { expression: token.inner, references, localNames: parsed.localNames }
}

function stepSettingTexts(step: FlowAction): string[] {
    const settings = Object.entries(step.settings)
        .filter(([key]) => key !== 'sourceCode' && key !== 'sampleData')
        .map(([, value]) => value)
    return collectExpressionTexts(settings)
}

function collectExpressionTexts(value: unknown): string[] {
    if (typeof value === 'string') {
        return value.includes('{{') ? [value] : []
    }
    if (value && typeof value === 'object') {
        return Object.values(value).flatMap(collectExpressionTexts)
    }
    return []
}

function cloneActionSettings({ settings, remappedExpressions, recoveredInputs }: CloneSettingsParams): FlowAction['settings'] {
    const remap = (text: string): string => remapStepReferences({ text, remappedExpressions, recovered: recoveredInputs.get(text) })
    const settingsToCopy = settings.sampleData ? { ...settings, sampleData: {} } : settings
    if ('sourceCode' in settingsToCopy) {
        const { sourceCode, ...inputs } = settingsToCopy
        return { ...applyFunctionToValuesSync<typeof inputs>(inputs, remap), sourceCode }
    }
    return applyFunctionToValuesSync(settingsToCopy, remap)
}

function nextEdgeId({ newStepName, usedEdgeIds }: { newStepName: string, usedEdgeIds: ReadonlySet<string> }): string {
    const base = `repeat-while-${newStepName}`
    let id = base
    let suffix = 1
    while (usedEdgeIds.has(id)) {
        id = `${base}-${suffix++}`
    }
    return id
}

function cloneRepeatWhileEdge({ settings, sourceStepName, id, stepNameMap, remappedExpressions }: CloneEdgeParams): RepeatWhileSettings {
    const targetStepName = stepNameMap.get(settings.targetStepName)
    if (!targetStepName) {
        throw new RepeatWhileConflictError({ code: 'PARTIAL_COPY', sourceStepName })
    }
    const remap = (text: string): string => remapStepReferences({ text, remappedExpressions, sourceStepName })
    const delay = settings.delayBeforeIteration
    return {
        ...settings,
        id,
        targetStepName,
        conditions: settings.conditions.map(group => group.map(condition => ({
            ...condition,
            firstValue: remap(condition.firstValue),
            ...('secondValue' in condition && { secondValue: remap(condition.secondValue) }),
        }))),
        delayBeforeIteration: delay.type === 'NONE' || typeof delay.value !== 'string'
            ? delay
            : { ...delay, value: remap(delay.value) },
    }
}

function remapStepReferences({ text, remappedExpressions, sourceStepName, recovered }: RemapParams): string {
    let result = text
    for (const { inner, token, index } of extractMustacheTokens(text).reverse()) {
        const expression = remappedExpressions.get(inner) ?? recovered?.get(index)
        if (expression === undefined) {
            if (sourceStepName) {
                throw new RepeatWhileConflictError({ code: 'INVALID_EXPRESSION', sourceStepName })
            }
            continue
        }
        result = result.slice(0, index) + `{{${expression}}}` + result.slice(index + token.length)
    }
    return result
}

export const addActionUtils = { cloneActions, assertCompleteCopy }

type CopyParams = { flowVersion: FlowVersion, actions: FlowAction[] }
type PrepareCopyParams = { existingNames: string[], copiedSteps: FlowAction[] }
type ParsedExpression = NonNullable<ReturnType<typeof flowExpressionUtil.parse>>
type ParseCopyParams = { copiedSteps: FlowAction[], copiedNames: ReadonlySet<string> }
type RecoveredInput = { text: string, index: number, parsed: ParsedExpression }
type CopyPlan = {
    stepNameMap: ReadonlyMap<string, string>
    remappedExpressions: ReadonlyMap<string, string>
    recoveredInputs: ReadonlyMap<string, ReadonlyMap<number, string>>
}
type CloneSettingsParams = Omit<CopyPlan, 'stepNameMap'> & { settings: FlowAction['settings'] }
type RemapParams = { text: string, remappedExpressions: CopyPlan['remappedExpressions'], sourceStepName?: string, recovered?: ReadonlyMap<number, string> }
type CloneEdgeParams = Omit<CopyPlan, 'recoveredInputs'> & { settings: RepeatWhileSettings, sourceStepName: string, id: string }
