import { ActivepiecesError, apiOutputPaths, ErrorCode, isNil, PlatformId, STEP_NAME_REGEX, unique, UserId } from '@activepieces/core-utils'
import {
    PieceAuthProperty,
    piecePropertiesUtils,
    PiecePropertyMap,
} from '@activepieces/pieces-framework'
import { AiRouterActionSettingsWithValidation, CodeActionSettings, FlowActionType, FlowOperationRequest, FlowOperationType, flowPieceUtil, flowStructureUtil, FlowTrigger, FlowTriggerType, FlowVersion, LoopOnItemsActionSettings, MappingProperties, OutputMappingIssue, outputReferenceValidator, PieceActionSettings, PieceTriggerSettings, ProcessInBatchesActionSettingsWithValidation, repeatWhileValidator, RouterActionSettingsWithValidation, SourceCode, Step } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { pieceMetadataService } from '../../pieces/metadata/piece-metadata-service'
import { apiOutputSelection } from './api-output-selection'
import { llmOutputSelection } from './llm-output-selection'

const loopSettingsValidator = LoopOnItemsActionSettings.and(z.object({
    items: z.string().min(1),
}))
const processInBatchesSettingsValidator = ProcessInBatchesActionSettingsWithValidation
const routerSettingsValidator = RouterActionSettingsWithValidation
const aiRouterSettingsValidator = AiRouterActionSettingsWithValidation
const codeSettingsValidator = CodeActionSettings.and(z.object({
    sourceCode: SourceCode.and(z.object({
        code: z.string().min(1),
        packageJson: z.string().min(1),
    })),
}))

type ValidationResult = {
    valid: boolean
    cleanInput?: Record<string, unknown>
    invalidInputs?: string[]
}

export const flowVersionValidationUtil = (log: FastifyBaseLogger) => ({
    async prepareRequest({ platformId, request, userId, previous }: PrepareRequestParams): Promise<FlowOperationRequest> {
        const clonedRequest: FlowOperationRequest = JSON.parse(JSON.stringify(request))

        switch (clonedRequest.type) {
            case FlowOperationType.ADD_ACTION:
                switch (clonedRequest.request.action.type) {
                    case FlowActionType.LOOP_ON_ITEMS:
                        clonedRequest.request.action.valid = loopSettingsValidator.safeParse(
                            clonedRequest.request.action.settings,
                        ).success
                        break
                    case FlowActionType.PROCESS_IN_BATCHES:
                        clonedRequest.request.action.valid = processInBatchesSettingsValidator.safeParse(
                            clonedRequest.request.action.settings,
                        ).success
                        break
                    case FlowActionType.PIECE: {
                        clonedRequest.request.action.settings.pieceVersion = flowPieceUtil.getExactVersion(clonedRequest.request.action.settings.pieceVersion)
                        const { name, settings, valid } = clonedRequest.request.action
                        const result = await validateAction(
                            { settings, stepName: name, allowEmpty: !valid, platformId, log },
                        )
                        clonedRequest.request.action.valid = result.valid
                        if (!isNil(result.cleanInput)) {
                            clonedRequest.request.action.settings.input = result.cleanInput
                        }
                        break
                    }
                    case FlowActionType.ROUTER:
                        clonedRequest.request.action.valid = routerSettingsValidator.safeParse(
                            clonedRequest.request.action.settings,
                        ).success
                        break
                    case FlowActionType.AI_ROUTER:
                        clonedRequest.request.action.valid = aiRouterSettingsValidator.safeParse(
                            clonedRequest.request.action.settings,
                        ).success
                        break
                    case FlowActionType.CODE:
                        clonedRequest.request.action.valid = codeSettingsValidator.safeParse(
                            clonedRequest.request.action.settings,
                        ).success
                        break
                }
                break
            case FlowOperationType.UPDATE_ACTION:
                switch (clonedRequest.request.type) {
                    case FlowActionType.LOOP_ON_ITEMS:
                        clonedRequest.request.valid = loopSettingsValidator.safeParse(
                            clonedRequest.request.settings,
                        ).success
                        break
                    case FlowActionType.PROCESS_IN_BATCHES:
                        clonedRequest.request.valid = processInBatchesSettingsValidator.safeParse(
                            clonedRequest.request.settings,
                        ).success
                        break
                    case FlowActionType.PIECE: {
                        clonedRequest.request.settings.pieceVersion = flowPieceUtil.getExactVersion(clonedRequest.request.settings.pieceVersion)
                        const result = await validateAction(
                            { settings: clonedRequest.request.settings, stepName: clonedRequest.request.name, previous, platformId, log },
                        )
                        clonedRequest.request.valid = result.valid
                        if (!isNil(result.cleanInput)) {
                            clonedRequest.request.settings.input = result.cleanInput
                        }
                        break
                    }
                    case FlowActionType.ROUTER:
                        clonedRequest.request.valid = routerSettingsValidator.safeParse(
                            clonedRequest.request.settings,
                        ).success
                        break
                    case FlowActionType.AI_ROUTER:
                        clonedRequest.request.valid = aiRouterSettingsValidator.safeParse(
                            clonedRequest.request.settings,
                        ).success
                        break
                    case FlowActionType.CODE:
                        clonedRequest.request.valid = codeSettingsValidator.safeParse(
                            clonedRequest.request.settings,
                        ).success
                        break
                }
                break
            case FlowOperationType.UPDATE_TRIGGER:
                switch (clonedRequest.request.type) {
                    case FlowTriggerType.EMPTY:
                        clonedRequest.request.valid = false
                        break
                    case FlowTriggerType.PIECE: {
                        clonedRequest.request.settings.pieceVersion = flowPieceUtil.getExactVersion(clonedRequest.request.settings.pieceVersion)
                        const result = await validateTrigger(
                            { settings: clonedRequest.request.settings, platformId, log },
                        )
                        clonedRequest.request.valid = result.valid
                        if (result.valid && result.cleanInput) {
                            clonedRequest.request.settings.input = result.cleanInput
                        }
                        break
                    }
                }
                break
            case FlowOperationType.IMPORT_FLOW:{
                const { trigger } = clonedRequest.request
                const steps = flowStructureUtil.getAllSteps(trigger)
                assertImportedStepNamesAreSafe(steps)
                const apiSteps = steps.filter(apiOutputSelection.isApiCall)
                assertApiDeclarations(trigger)
                const versions = unique(apiSteps.map(step => step.settings.pieceVersion))
                const pieces = new Map(await Promise.all(versions.map(async version => {
                    const piece = await pieceMetadataService(log).get({
                        platformId, name: apiOutputPaths.pieceName, version: flowPieceUtil.getExactVersion(version),
                    })
                    return [version, piece] satisfies [string, typeof piece]
                })))
                for (const step of apiSteps) {
                    const piece = pieces.get(step.settings.pieceVersion)
                    const action = piece?.actions[apiOutputPaths.actionName]
                    step.valid = !!action && validateProps(action.props, step.settings.input, piece?.auth, action.requireAuth).valid
                }
                clonedRequest.request.trigger = llmOutputSelection.backfillExistingFields(trigger)
                const notes = clonedRequest.request.notes
                if (!isNil(notes)) {
                    clonedRequest.request.notes = notes.map(note => ({
                        ...note,
                        ownerId: userId,
                    }))
                }
                break
            }
            default:
                break
        }
        return clonedRequest
    },
    async assertMappingsPublishable({ trigger, platformId }: { trigger: FlowTrigger, platformId: PlatformId }): Promise<void> {
        assertApiDeclarations(trigger)
        const issues = await inspectMappings({ trigger, platformId, log })
        outputReferenceValidator.assertPublishable(issues)
    },
    async validateMappings({ previous, current, platformId, userId, operation }: {
        previous: FlowVersion
        current: FlowVersion
        platformId: PlatformId
        userId: UserId | null
        operation: FlowOperationRequest
    }): Promise<FlowVersion> {
        assertApiDeclarations(current.trigger)
        const issues = await inspectMappings({ trigger: current.trigger, platformId, log })
        if (operation.type === FlowOperationType.LOCK_FLOW) {
            outputReferenceValidator.assertPublishable(issues)
        }
        const invalid = outputReferenceValidator.invalidConsumers(issues)
        const repaired = outputReferenceValidator.invalidConsumers(await inspectMappings({ trigger: previous.trigger, platformId, log }))
        if (!invalid.size && !repaired.size) {
            return current
        }
        const skipped = flowStructureUtil.getSkippedStepNames({ trigger: current.trigger })
        const revalidated = new Map<string, boolean>()
        for (const step of flowStructureUtil.getAllSteps(current.trigger)) {
            if (!flowStructureUtil.isStepAction(step) || !repaired.has(step.name) || invalid.has(step.name) || skipped.has(step.name)) {
                continue
            }
            if (outputReferenceValidator.hasInvalidDeclaration(step)) {
                revalidated.set(step.name, false)
                continue
            }
            const prepared = await this.prepareRequest({
                platformId, userId,
                request: { type: FlowOperationType.UPDATE_ACTION, request: step },
            })
            revalidated.set(step.name, prepared.type === FlowOperationType.UPDATE_ACTION && prepared.request.valid === true)
        }
        const version = flowStructureUtil.transferFlow(current, step => ({
            ...step, valid: !invalid.has(step.name) && (revalidated.get(step.name) ?? step.valid),
        }))
        version.valid = flowStructureUtil.getAllSteps(version.trigger).every(step => step.valid || skipped.has(step.name))
            && repeatWhileValidator.validate({ trigger: version.trigger, mode: 'publish' }).valid
        return version
    },
    async invalidPieceInputs({ platformId, step }: { platformId: PlatformId, step: Step }): Promise<string[]> {
        if (step.type === FlowActionType.PIECE) {
            return (await validateAction({ settings: step.settings, stepName: step.name, platformId, log })).invalidInputs ?? []
        }
        if (step.type === FlowTriggerType.PIECE) {
            return (await validateTrigger({ settings: step.settings, platformId, log })).invalidInputs ?? []
        }
        return []
    },
})

function assertApiDeclarations(trigger: FlowTrigger): void {
    for (const step of flowStructureUtil.getAllSteps(trigger).filter(apiOutputSelection.isApiCall)) {
        apiOutputSelection.requireFields(step)
    }
}

async function inspectMappings({ trigger, platformId, log }: {
    trigger: FlowTrigger
    platformId: PlatformId
    log: FastifyBaseLogger
}): Promise<OutputMappingIssue[]> {
    const { issues, consumers } = outputReferenceValidator.inspect({ trigger })
    if (!consumers.length) {
        return issues
    }
    const properties: MappingProperties = new Map(await Promise.all(consumers.map(async ({ name, settings }): Promise<[string, PiecePropertyMap]> => {
        const piece = await pieceMetadataService(log).get({
            platformId, name: settings.pieceName, version: settings.pieceVersion,
        })
        return [name, piece?.actions[settings.actionName ?? '']?.props ?? {}]
    })))
    return outputReferenceValidator.inspect({ trigger, properties }).issues
}

function assertImportedStepNamesAreSafe(steps: Step[]): void {
    const invalidStep = steps.find((step) => !STEP_NAME_REGEX.test(step.name))
    if (!isNil(invalidStep)) {
        throw new ActivepiecesError({
            code: ErrorCode.VALIDATION,
            params: { message: `Invalid step name: "${invalidStep.name}"` },
        })
    }
}

async function validateAction({ settings, stepName, previous, allowEmpty, platformId, log }: ValidateActionParams): Promise<ValidationResult> {
    const outputFields = apiOutputPaths.isApiCall(settings)
        ? apiOutputSelection.prepareFields({ name: stepName, settings, previous })
        : undefined
    if (
        isNil(settings.pieceName) ||
        isNil(settings.pieceVersion) ||
        isNil(settings.actionName) ||
        isNil(settings.input)
    ) {
        return { valid: false }
    }

    const input = llmOutputSelection.prepareInput({ settings, stepName, previous, allowEmpty })
    const piece = await pieceMetadataService(log).getOrThrow({
        platformId,
        name: settings.pieceName,
        version: settings.pieceVersion,
    })

    if (isNil(piece)) {
        return { valid: false }
    }

    const action = piece.actions[settings.actionName]
    if (isNil(action)) {
        return { valid: false }
    }

    const props = { ...action.props }

    const result = validateProps(props, input, piece.auth, action.requireAuth)
    if (outputFields) {
        return { ...result, cleanInput: { ...result.cleanInput, outputFields } }
    }
    return result
}

async function validateTrigger({ settings, platformId, log }: ValidateTriggerParams): Promise<ValidationResult> {
    if (
        isNil(settings.pieceName) ||
        isNil(settings.pieceVersion) ||
        isNil(settings.triggerName) ||
        isNil(settings.input)
    ) {
        return { valid: false }
    }

    const piece = await pieceMetadataService(log).getOrThrow({
        platformId,
        name: settings.pieceName,
        version: settings.pieceVersion,
    })
    if (isNil(piece)) {
        return { valid: false }
    }
    const trigger = piece.triggers[settings.triggerName]
    if (isNil(trigger)) {
        return { valid: false }
    }
    const props = { ...trigger.props }

    return validateProps(props, settings.input, piece.auth, trigger.requireAuth)
}

function validateProps(
    props: PiecePropertyMap,
    input: Record<string, unknown> | undefined,
    auth: PieceAuthProperty | PieceAuthProperty[] | undefined,
    //if require auth is not defined, we default to true, because at first all auth was required
    requireAuth: boolean | undefined = true,
): ValidationResult {
    const propsSchema = piecePropertiesUtils.buildSchema(props, auth, requireAuth)
    const schemaKeys = Object.keys((propsSchema as unknown as z.ZodObject<z.ZodRawShape>).shape)
    const cleanInput = !isNil(input) ? piecePropertiesUtils.coerceInput({
        props,
        input: Object.fromEntries(schemaKeys.map(key => [key, input?.[key]])),
    }) : undefined
    const parsed = propsSchema.safeParse(cleanInput)
    return {
        valid: parsed.success,
        cleanInput,
        invalidInputs: parsed.success ? [] : describeInvalidInputs({ issues: parsed.error.issues, input: cleanInput }),
    }
}

function describeInvalidInputs({ issues, input }: { issues: z.ZodError['issues'], input: Record<string, unknown> | undefined }): string[] {
    const keys = unique(issues.flatMap((issue) => typeof issue.path[0] === 'string' ? [issue.path[0]] : []))
    return keys.map((key) => {
        const label = key === 'auth' ? 'connection' : key
        const value = input?.[key]
        const missing = isNil(value) || value === ''
        return missing ? `${label} is missing` : `${label} has an invalid value`
    })
}


type PrepareRequestParams = {
    previous?: Step
    platformId?: PlatformId
    request: FlowOperationRequest
    userId: UserId | null
}

type ValidateActionParams = {
    previous?: Step
    allowEmpty?: boolean
    stepName: string
    settings: PieceActionSettings
    platformId?: PlatformId
    log: FastifyBaseLogger
}

type ValidateTriggerParams = {
    settings: PieceTriggerSettings
    platformId?: PlatformId
    log: FastifyBaseLogger
}
