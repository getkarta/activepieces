import { formErrors } from '@activepieces/core-utils'
import { z } from 'zod'

function buildBranchTextConditionValid(addMinLength: boolean) {
    return z.object({
        firstValue: addMinLength ? z.string().min(1, formErrors.required) : z.string(),
        secondValue: addMinLength ? z.string().min(1, formErrors.required) : z.string(),
        caseSensitive: z.boolean().optional(),
        operator: z.union(BranchOperatorTextLiterals).optional(),
    })
}

function buildBranchNumberConditionValid(addMinLength: boolean) {
    return z.object({
        firstValue: addMinLength ? z.string().min(1, formErrors.required) : z.string(),
        secondValue: addMinLength ? z.string().min(1, formErrors.required) : z.string(),
        operator: z.union(BranchOperatorNumberLiterals).optional(),
    })
}

function buildBranchDateConditionValid(addMinLength: boolean) {
    return z.object({
        firstValue: addMinLength ? z.string().min(1, formErrors.required) : z.string(),
        secondValue: addMinLength ? z.string().min(1, formErrors.required) : z.string(),
        operator: z.union(BranchOperatorDateLiterals).optional(),
    })
}

function buildBranchSingleValueConditionValid(addMinLength: boolean) {
    return z.object({
        firstValue: addMinLength ? z.string().min(1, formErrors.required) : z.string(),
        operator: z.union(BranchOperatorSingleValueLiterals).optional(),
    })
}

function buildBranchConditionValid(addMinLength: boolean) {
    return z.union([
        buildBranchTextConditionValid(addMinLength),
        buildBranchNumberConditionValid(addMinLength),
        buildBranchDateConditionValid(addMinLength),
        buildBranchSingleValueConditionValid(addMinLength),
    ])
}

export enum BranchOperator {
    TEXT_CONTAINS = 'TEXT_CONTAINS',
    TEXT_DOES_NOT_CONTAIN = 'TEXT_DOES_NOT_CONTAIN',
    TEXT_EXACTLY_MATCHES = 'TEXT_EXACTLY_MATCHES',
    TEXT_DOES_NOT_EXACTLY_MATCH = 'TEXT_DOES_NOT_EXACTLY_MATCH',
    TEXT_STARTS_WITH = 'TEXT_START_WITH',
    TEXT_DOES_NOT_START_WITH = 'TEXT_DOES_NOT_START_WITH',
    TEXT_ENDS_WITH = 'TEXT_ENDS_WITH',
    TEXT_DOES_NOT_END_WITH = 'TEXT_DOES_NOT_END_WITH',
    NUMBER_IS_GREATER_THAN = 'NUMBER_IS_GREATER_THAN',
    NUMBER_IS_LESS_THAN = 'NUMBER_IS_LESS_THAN',
    NUMBER_IS_EQUAL_TO = 'NUMBER_IS_EQUAL_TO',
    BOOLEAN_IS_TRUE = 'BOOLEAN_IS_TRUE',
    BOOLEAN_IS_FALSE = 'BOOLEAN_IS_FALSE',
    DATE_IS_BEFORE = 'DATE_IS_BEFORE',
    DATE_IS_EQUAL = 'DATE_IS_EQUAL',
    DATE_IS_AFTER = 'DATE_IS_AFTER',
    LIST_CONTAINS = 'LIST_CONTAINS',
    LIST_DOES_NOT_CONTAIN = 'LIST_DOES_NOT_CONTAIN',
    LIST_IS_EMPTY = 'LIST_IS_EMPTY',
    LIST_IS_NOT_EMPTY = 'LIST_IS_NOT_EMPTY',
    EXISTS = 'EXISTS',
    DOES_NOT_EXIST = 'DOES_NOT_EXIST',
}

export const singleValueConditions = [
    BranchOperator.EXISTS,
    BranchOperator.DOES_NOT_EXIST,
    BranchOperator.BOOLEAN_IS_TRUE,
    BranchOperator.BOOLEAN_IS_FALSE,
    BranchOperator.LIST_IS_EMPTY,
    BranchOperator.LIST_IS_NOT_EMPTY,
]

export const textConditions = [
    BranchOperator.TEXT_CONTAINS,
    BranchOperator.TEXT_DOES_NOT_CONTAIN,
    BranchOperator.TEXT_EXACTLY_MATCHES,
    BranchOperator.TEXT_DOES_NOT_EXACTLY_MATCH,
    BranchOperator.TEXT_STARTS_WITH,
    BranchOperator.TEXT_DOES_NOT_START_WITH,
    BranchOperator.TEXT_ENDS_WITH,
    BranchOperator.TEXT_DOES_NOT_END_WITH,
    BranchOperator.LIST_CONTAINS,
    BranchOperator.LIST_DOES_NOT_CONTAIN,
]

const BranchOperatorTextLiterals = [
    z.literal(BranchOperator.TEXT_CONTAINS),
    z.literal(BranchOperator.TEXT_DOES_NOT_CONTAIN),
    z.literal(BranchOperator.TEXT_EXACTLY_MATCHES),
    z.literal(BranchOperator.TEXT_DOES_NOT_EXACTLY_MATCH),
    z.literal(BranchOperator.TEXT_STARTS_WITH),
    z.literal(BranchOperator.TEXT_DOES_NOT_START_WITH),
    z.literal(BranchOperator.TEXT_ENDS_WITH),
    z.literal(BranchOperator.TEXT_DOES_NOT_END_WITH),
    z.literal(BranchOperator.LIST_CONTAINS),
    z.literal(BranchOperator.LIST_DOES_NOT_CONTAIN),
] as const

const BranchOperatorNumberLiterals = [
    z.literal(BranchOperator.NUMBER_IS_GREATER_THAN),
    z.literal(BranchOperator.NUMBER_IS_LESS_THAN),
    z.literal(BranchOperator.NUMBER_IS_EQUAL_TO),
] as const

const BranchOperatorDateLiterals = [
    z.literal(BranchOperator.DATE_IS_BEFORE),
    z.literal(BranchOperator.DATE_IS_EQUAL),
    z.literal(BranchOperator.DATE_IS_AFTER),
] as const

const BranchOperatorSingleValueLiterals = [
    z.literal(BranchOperator.EXISTS),
    z.literal(BranchOperator.DOES_NOT_EXIST),
    z.literal(BranchOperator.BOOLEAN_IS_TRUE),
    z.literal(BranchOperator.BOOLEAN_IS_FALSE),
    z.literal(BranchOperator.LIST_IS_EMPTY),
    z.literal(BranchOperator.LIST_IS_NOT_EMPTY),
] as const

export const ValidBranchCondition = buildBranchConditionValid(true)
export type ValidBranchCondition = z.infer<typeof ValidBranchCondition>

export const BranchCondition = buildBranchConditionValid(false)
export type BranchCondition = z.infer<typeof BranchCondition>

export const BranchTextCondition = buildBranchTextConditionValid(false)
export type BranchTextCondition = z.infer<typeof BranchTextCondition>

export const BranchNumberCondition = buildBranchNumberConditionValid(false)
export type BranchNumberCondition = z.infer<typeof BranchNumberCondition>

export const BranchDateCondition = buildBranchDateConditionValid(false)
export type BranchDateCondition = z.infer<typeof BranchDateCondition>

export const BranchSingleValueCondition =
  buildBranchSingleValueConditionValid(false)
export type BranchSingleValueCondition = z.infer<
  typeof BranchSingleValueCondition
>
