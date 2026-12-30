import dayjs from 'dayjs'
import { deepEquals, extractMustacheTokens, isNil } from '@activepieces/core-utils'
import { FlowAction, FlowActionType, SingleActionSchema } from '../actions/action'
import { FlowVersion } from '../flow-version'
import { selectedOutputSchema } from '../sample-data/selected-output-schema'
import { flowExpressionUtil } from '../util/flow-expression-util'
import { flowStructureUtil } from '../util/flow-structure-util'
import { RepeatWhileConflictError } from '../util/repeat-while-validator'
import { UpdateActionRequest } from './index'
import { updateStepUtil } from './update-step-util'

function _updateAction(flowVersion: FlowVersion, request: UpdateActionRequest): FlowVersion {
    let invalidateSamples = false
    const next = flowStructureUtil.transferFlow(flowVersion, (stepToUpdate) => {
        if (stepToUpdate.name !== request.name) {
            return stepToUpdate
        }

        const repeatWhile = 'repeatWhile' in stepToUpdate ? stepToUpdate.repeatWhile : undefined
        if (request.repeatWhile && !deepEquals({ a: repeatWhile, b: request.repeatWhile })) {
            throw new RepeatWhileConflictError({ code: 'USE_EDGE_OPERATION', sourceStepName: request.name })
        }
        const baseProps: Omit<FlowAction, 'type'> = {
            ...(repeatWhile && { repeatWhile }),
            displayName: request.displayName,
            name: request.name,
            valid: false,
            skip: request.skip ?? ('skip' in stepToUpdate ? stepToUpdate.skip : undefined),
            lastUpdatedDate: dayjs().toISOString(),
            settings: {
                ...stepToUpdate.settings,
                customLogoUrl: request.settings.customLogoUrl,
            },
        }

        const firstLoopAction = stepToUpdate.type === FlowActionType.LOOP_ON_ITEMS || stepToUpdate.type === FlowActionType.PROCESS_IN_BATCHES ? stepToUpdate.firstLoopAction : undefined

        let updatedAction: FlowAction
        switch (request.type) {
            case FlowActionType.CODE: {
                const existingContinueOnFailureBranches = stepToUpdate.type === FlowActionType.CODE || stepToUpdate.type === FlowActionType.PIECE ? stepToUpdate.continueOnFailureBranches : undefined
                const existingSampleData = stepToUpdate.type === FlowActionType.CODE ? stepToUpdate.settings.sampleData : undefined
                updatedAction = {
                    ...baseProps,
                    settings: { ...request.settings, sampleData: existingSampleData },
                    type: FlowActionType.CODE,
                    nextAction: stepToUpdate.nextAction,
                    continueOnFailureBranches: existingContinueOnFailureBranches,
                }
                break
            }
            case FlowActionType.PIECE: {
                const existingContinueOnFailureBranches = stepToUpdate.type === FlowActionType.CODE || stepToUpdate.type === FlowActionType.PIECE ? stepToUpdate.continueOnFailureBranches : undefined
                const existingSampleData = stepToUpdate.type === FlowActionType.PIECE ? stepToUpdate.settings.sampleData : undefined
                updatedAction = {
                    ...baseProps,
                    settings: { ...request.settings, sampleData: existingSampleData },
                    type: FlowActionType.PIECE,
                    nextAction: stepToUpdate.nextAction,
                    continueOnFailureBranches: existingContinueOnFailureBranches,
                }
                if (selectedOutputSchema.compare({ previous: stepToUpdate, current: updatedAction }) !== 'unchanged') {
                    invalidateSamples = true
                    updatedAction.settings.sampleData = selectedOutputSchema.apiRequestChanged({ previous: stepToUpdate, current: updatedAction })
                        ? undefined
                        : selectedOutputSchema.withoutOutput(existingSampleData)
                }
                break
            }
            case FlowActionType.LOOP_ON_ITEMS: {
                const existingSampleData = stepToUpdate.type === FlowActionType.LOOP_ON_ITEMS ? stepToUpdate.settings.sampleData : undefined
                updatedAction = {
                    ...baseProps,
                    settings: { ...request.settings, sampleData: existingSampleData },
                    type: FlowActionType.LOOP_ON_ITEMS,
                    firstLoopAction,
                    nextAction: stepToUpdate.nextAction,
                }
                break
            }

            case FlowActionType.PROCESS_IN_BATCHES: {
                const existingSampleData = stepToUpdate.type === FlowActionType.PROCESS_IN_BATCHES ? stepToUpdate.settings.sampleData : undefined
                updatedAction = {
                    ...baseProps,
                    settings: { ...request.settings, sampleData: existingSampleData },
                    type: FlowActionType.PROCESS_IN_BATCHES,
                    firstLoopAction,
                    nextAction: stepToUpdate.nextAction,
                }
                break
            }

            case FlowActionType.ROUTER: {
                const existingSampleData = stepToUpdate.type === FlowActionType.ROUTER ? stepToUpdate.settings.sampleData : undefined
                const children = stepToUpdate.type === FlowActionType.ROUTER ? stepToUpdate.children : [null, null]
                updatedAction = {
                    ...baseProps,
                    settings: { ...request.settings, sampleData: existingSampleData },
                    type: FlowActionType.ROUTER,
                    nextAction: stepToUpdate.nextAction,
                    children,
                }
                break
            }

            case FlowActionType.AI_ROUTER: {
                const existingSampleData = stepToUpdate.type === FlowActionType.AI_ROUTER ? stepToUpdate.settings.sampleData : undefined
                const children = stepToUpdate.type === FlowActionType.AI_ROUTER ? stepToUpdate.children : [null, null]
                updatedAction = {
                    ...baseProps,
                    settings: { ...request.settings, sampleData: existingSampleData },
                    type: FlowActionType.AI_ROUTER,
                    nextAction: stepToUpdate.nextAction,
                    children,
                }
                break
            }
        }
        const parseResult = SingleActionSchema.safeParse(updatedAction)
        const valid = (isNil(request.valid) ? true : request.valid) && parseResult.success
        return {
            ...updateStepUtil.preserveLastUpdatedDate({ existingStep: stepToUpdate, updatedStep: updatedAction }),
            valid,
        }
    })
    if (!invalidateSamples) {
        return next
    }
    const stale = new Set([request.name])
    for (const step of flowStructureUtil.getAllSteps(next.trigger)) {
        if (step.name !== request.name && hasStaleInput({ value: step.settings, stale })) {
            stale.add(step.name)
        }
    }
    if (stale.size === 1) {
        return next
    }
    return flowStructureUtil.transferFlow(next, step => step.name !== request.name && stale.has(step.name)
        ? { ...step, settings: { ...step.settings, sampleData: undefined } }
        : step)
}

function hasStaleInput({ value, stale }: { value: unknown, stale: ReadonlySet<string> }): boolean {
    if (typeof value === 'string') {
        return extractMustacheTokens(value).some(({ inner }) => flowExpressionUtil.parse(inner)?.references.some(({ name }) => stale.has(name)))
    }
    return value !== null && typeof value === 'object' && Object.values(value).some(child => hasStaleInput({ value: child, stale }))
}

export { _updateAction }
