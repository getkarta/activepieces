import { z } from 'zod'
import { formErrors, STEP_NAME_REGEX } from '@activepieces/core-utils'
import { VersionType } from '@activepieces/core-piece-types'
import { PropertySettings } from '../properties'
import { SampleDataSetting } from '../sample-data'
import { BranchCondition, BranchOperator, ValidBranchCondition } from './branch-condition'
import { RepeatWhileSettings } from './repeat-while-settings'

export * from './branch-condition'

export enum FlowActionType {
    CODE = 'CODE',
    PIECE = 'PIECE',
    LOOP_ON_ITEMS = 'LOOP_ON_ITEMS',
    PROCESS_IN_BATCHES = 'PROCESS_IN_BATCHES',
    ROUTER = 'ROUTER',
    AI_ROUTER = 'AI_ROUTER',
}

export enum RouterExecutionType {
    EXECUTE_ALL_MATCH = 'EXECUTE_ALL_MATCH',
    EXECUTE_FIRST_MATCH = 'EXECUTE_FIRST_MATCH',
}

export enum BranchExecutionType {
    FALLBACK = 'FALLBACK',
    CONDITION = 'CONDITION',
}

const commonActionProps = {
    name: z.string().regex(STEP_NAME_REGEX),
    valid: z.boolean(),
    displayName: z.string(),
    skip: z.boolean().optional(),
    repeatWhile: RepeatWhileSettings.optional(),
    lastUpdatedDate: z.string(),
}
const commonActionSettings = {
    sampleData: SampleDataSetting.optional(),
    customLogoUrl: z.string().optional(),
}

export const ActionErrorHandlingOptions = z.object({
    continueOnFailure: z.object({
        value: z.boolean().optional(),
    }).optional(),
    retryOnFailure: z.object({
        value: z.boolean().optional(),
    }).optional(),
}).optional()

export type ActionErrorHandlingOptions = {
    continueOnFailure?: { value?: boolean }
    retryOnFailure?: { value?: boolean }
} | undefined

export type ContinueOnFailureBranches = {
    onSuccess?: FlowAction
    onFailure?: FlowAction
}

export const SourceCode = z.object({
    packageJson: z.string(),
    code: z.string(),
})

export type SourceCode = z.infer<typeof SourceCode>

export const CodeActionSettings = z.object({
    ...commonActionSettings,
    sourceCode: SourceCode,
    input: z.record(z.string(), z.any()),
    errorHandlingOptions: ActionErrorHandlingOptions,
    useDeno: z.boolean().optional(),
})

export type CodeActionSettings = z.infer<typeof CodeActionSettings>

export const CodeActionSchema = z.object({
    ...commonActionProps,
    type: z.literal(FlowActionType.CODE),
    settings: CodeActionSettings,
})
const pieceActionSettingsFields = {
    ...commonActionSettings,
    propertySettings: z.record(z.string(), PropertySettings),
    pieceName: z.string(),
    pieceVersion: VersionType,
    actionName: z.string().optional(),
    input: z.record(z.string(), z.unknown()),
    errorHandlingOptions: ActionErrorHandlingOptions,
}

export const PieceActionSettings = z.object({
    ...pieceActionSettingsFields,
})

export type PieceActionSettings = z.infer<typeof PieceActionSettings>

export const PieceActionSchema = z.object({
    ...commonActionProps,
    type: z.literal(FlowActionType.PIECE),
    settings: PieceActionSettings,
})

// Loop Items
export const LoopOnItemsActionSettings = z.object({
    ...commonActionSettings,
    items: z.string(),
})
export type LoopOnItemsActionSettings = z.infer<
  typeof LoopOnItemsActionSettings
>

export const LoopOnItemsActionSchema = z.object({
    ...commonActionProps,
    type: z.literal(FlowActionType.LOOP_ON_ITEMS),
    settings: LoopOnItemsActionSettings,
})

export const DEFAULT_BATCH_SIZE = 10

export const MIN_BATCH_TIMEOUT_SECONDS = 3600

export const ProcessInBatchesActionSettings = z.object({
    ...commonActionSettings,
    items: z.string(),
    batchSize: z.number().default(DEFAULT_BATCH_SIZE),
    timeoutSeconds: z.number().optional(),
    errorHandlingOptions: ActionErrorHandlingOptions,
})
export type ProcessInBatchesActionSettings = z.infer<
  typeof ProcessInBatchesActionSettings
>

export const ProcessInBatchesActionSettingsWithValidation = z.object({
    items: z.string().min(1, formErrors.required),
    batchSize: z.number().int(formErrors.batchSizeMustBeAWholeNumber).min(1, formErrors.batchSizeMustBeAtLeastOne).default(DEFAULT_BATCH_SIZE),
    timeoutSeconds: z.number().int(formErrors.batchTimeoutMustBeAWholeNumber).min(MIN_BATCH_TIMEOUT_SECONDS, formErrors.batchTimeoutMustBeAtLeastOneHour).optional(),
})

export const ProcessInBatchesActionSchema = z.object({
    ...commonActionProps,
    type: z.literal(FlowActionType.PROCESS_IN_BATCHES),
    settings: ProcessInBatchesActionSettings,
})

export const RouterBranchesSchema = (addMinLength: boolean) =>
    z.array(
        z.union([
            z.object({
                conditions: z.array(z.array(addMinLength ? ValidBranchCondition : BranchCondition)),
                branchType: z.literal(BranchExecutionType.CONDITION),
                branchName: z.string(),
            }),
            z.object({
                branchType: z.literal(BranchExecutionType.FALLBACK),
                branchName: z.string(),
            }),
        ]),
    )

export const RouterActionSettings = z.object({
    ...commonActionSettings,
    branches: RouterBranchesSchema(false),
    executionType: z.nativeEnum(RouterExecutionType),
})

export const RouterActionSettingsWithValidation = z.object({
    branches: RouterBranchesSchema(true),
    executionType: z.nativeEnum(RouterExecutionType),
})

export type RouterActionSettings = z.infer<typeof RouterActionSettings>

export enum AiRouterMatchMode {
    BEST_MATCH = 'BEST_MATCH',
    ALL_MATCHES = 'ALL_MATCHES',
}

export const AiRouterBranchesSchema = (addMinLength: boolean) =>
    z.array(
        z.union([
            z.object({
                branchType: z.literal(BranchExecutionType.CONDITION),
                branchName: z.string(),
                description: addMinLength ? z.string().min(1, formErrors.required) : z.string().optional(),
            }),
            z.object({
                branchType: z.literal(BranchExecutionType.FALLBACK),
                branchName: z.string(),
                description: z.string().optional(),
            }),
        ]),
    )

export const AiRouterActionSettings = z.object({
    ...commonActionSettings,
    text: z.string(),
    question: z.string(),
    branches: AiRouterBranchesSchema(false),
    matchMode: z.enum(AiRouterMatchMode).optional(),
    minConfidence: z.number().min(0).max(1).optional(),
    model: z.string().optional(),
})

export const AiRouterActionSettingsWithValidation = z.object({
    text: z.string().min(1, formErrors.required),
    question: z.string().min(1, formErrors.required),
    branches: AiRouterBranchesSchema(true),
    matchMode: z.enum(AiRouterMatchMode).optional(),
    minConfidence: z.number().min(0).max(1).optional(),
    model: z.string().optional(),
}).superRefine((settings, ctx) => {
    const seen = new Set<string>()
    settings.branches.forEach((branch, index) => {
        const name = branch.branchName.trim().toLowerCase()
        if (seen.has(name)) {
            ctx.addIssue({
                code: 'custom',
                message: formErrors.duplicateRouteName,
                path: ['branches', index, 'branchName'],
            })
        }
        seen.add(name)
    })
})

export type AiRouterActionSettings = z.infer<typeof AiRouterActionSettings>



// Union of all actions

export const FlowAction: z.ZodType<FlowAction> = z.lazy(() =>
    z.discriminatedUnion('type', [
        CodeActionSchema.extend({
            nextAction: FlowAction.optional(),
            continueOnFailureBranches: ContinueOnFailureBranches.optional(),
        }),
        PieceActionSchema.extend({
            nextAction: FlowAction.optional(),
            continueOnFailureBranches: ContinueOnFailureBranches.optional(),
        }),
        LoopOnItemsActionSchema.extend({
            nextAction: FlowAction.optional(),
            firstLoopAction: FlowAction.optional(),
        }),
        ProcessInBatchesActionSchema.extend({
            nextAction: FlowAction.optional(),
            firstLoopAction: FlowAction.optional(),
        }),
        z.object({
            ...commonActionProps,
            type: z.literal(FlowActionType.ROUTER),
            settings: RouterActionSettings,
            nextAction: FlowAction.optional(),
            children: z.array(z.union([FlowAction, z.null()])),
        }),
        z.object({
            ...commonActionProps,
            type: z.literal(FlowActionType.AI_ROUTER),
            settings: AiRouterActionSettings,
            nextAction: FlowAction.optional(),
            children: z.array(z.union([FlowAction, z.null()])),
        }),
    ]),
)

export const ContinueOnFailureBranches: z.ZodType<ContinueOnFailureBranches> = z.object({
    onSuccess: FlowAction.optional(),
    onFailure: FlowAction.optional(),
})

export const RouterActionSchema = z.object({
    ...commonActionProps,
    type: z.literal(FlowActionType.ROUTER),
    settings: RouterActionSettings,
})

export const AiRouterActionSchema = z.object({
    ...commonActionProps,
    type: z.literal(FlowActionType.AI_ROUTER),
    settings: AiRouterActionSettings,
})

export const SingleActionSchema = z.discriminatedUnion('type', [
    CodeActionSchema,
    PieceActionSchema,
    LoopOnItemsActionSchema,
    ProcessInBatchesActionSchema,
    RouterActionSchema,
    AiRouterActionSchema,
])

// Manually defined to avoid z.infer in recursive types (causes TypeScript OOM)
type BaseActionProps = {
    name: string
    valid: boolean
    displayName: string
    skip?: boolean
    repeatWhile?: RepeatWhileSettings
    lastUpdatedDate: string
}

export type FlowAction =
    | (BaseActionProps & { type: FlowActionType.CODE, settings: CodeActionSettings, nextAction?: FlowAction, continueOnFailureBranches?: ContinueOnFailureBranches })
    | (BaseActionProps & { type: FlowActionType.PIECE, settings: PieceActionSettings, nextAction?: FlowAction, continueOnFailureBranches?: ContinueOnFailureBranches })
    | (BaseActionProps & { type: FlowActionType.LOOP_ON_ITEMS, settings: LoopOnItemsActionSettings, nextAction?: FlowAction, firstLoopAction?: FlowAction })
    | (BaseActionProps & { type: FlowActionType.PROCESS_IN_BATCHES, settings: ProcessInBatchesActionSettings, nextAction?: FlowAction, firstLoopAction?: FlowAction })
    | (BaseActionProps & { type: FlowActionType.ROUTER, settings: RouterActionSettings, nextAction?: FlowAction, children: (FlowAction | null)[] })
    | (BaseActionProps & { type: FlowActionType.AI_ROUTER, settings: AiRouterActionSettings, nextAction?: FlowAction, children: (FlowAction | null)[] })

export type RouterAction = BaseActionProps & {
    type: FlowActionType.ROUTER
    settings: RouterActionSettings
    nextAction?: FlowAction
    children: (FlowAction | null)[]
}

export type AiRouterAction = BaseActionProps & {
    type: FlowActionType.AI_ROUTER
    settings: AiRouterActionSettings
    nextAction?: FlowAction
    children: (FlowAction | null)[]
}

export type BranchedAction = RouterAction | AiRouterAction

export type LoopOnItemsAction = BaseActionProps & {
    type: FlowActionType.LOOP_ON_ITEMS
    settings: LoopOnItemsActionSettings
    nextAction?: FlowAction
    firstLoopAction?: FlowAction
}

export type ProcessInBatchesAction = BaseActionProps & {
    type: FlowActionType.PROCESS_IN_BATCHES
    settings: ProcessInBatchesActionSettings
    nextAction?: FlowAction
    firstLoopAction?: FlowAction
}

export type PieceAction = BaseActionProps & {
    type: FlowActionType.PIECE
    settings: PieceActionSettings
    nextAction?: FlowAction
    continueOnFailureBranches?: ContinueOnFailureBranches
}

export type CodeAction = BaseActionProps & {
    type: FlowActionType.CODE
    settings: CodeActionSettings
    nextAction?: FlowAction
    continueOnFailureBranches?: ContinueOnFailureBranches
}


export const emptyCondition: ValidBranchCondition = {
    firstValue: '',
    secondValue: '',
    operator: BranchOperator.TEXT_CONTAINS,
    caseSensitive: false,
}
