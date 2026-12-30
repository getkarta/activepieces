import { formErrors, SAFE_EXTERNAL_ID_PATTERN, STEP_NAME_REGEX } from '@activepieces/core-utils'
import { z } from 'zod'
import { BranchCondition, singleValueConditions } from './branch-condition'

function isComplete(condition: BranchCondition): boolean {
    if (!condition.operator || !condition.firstValue.trim()) {
        return false
    }
    return singleValueConditions.includes(condition.operator)
        || ('secondValue' in condition && condition.secondValue.trim().length > 0)
}

const delayBeforeIteration = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('NONE') }),
    z.strictObject({
        type: z.literal('DURATION'),
        value: z.union([z.number(), z.string()]),
        unit: z.enum(['seconds', 'minutes', 'hours', 'days']),
    }),
    z.strictObject({ type: z.literal('TIMESTAMP'), value: z.string() }),
])

const completeCondition = BranchCondition.refine(isComplete, formErrors.required)

export const RepeatWhileSettings = z.strictObject({
    id: z.string().regex(SAFE_EXTERNAL_ID_PATTERN, formErrors.invalidExternalId),
    targetStepName: z.string().regex(STEP_NAME_REGEX, formErrors.invalidVariableName),
    conditions: z.array(z.array(BranchCondition)).default([]),
    maxIterations: z.number(),
    delayBeforeIteration,
})

export const RepeatWhileSettingsWithValidation = RepeatWhileSettings.extend({
    conditions: z.array(z.array(completeCondition).min(1, formErrors.required)).default([]),
    maxIterations: z.int(formErrors.wholeNumber).min(1, formErrors.atLeastOne),
})

export type RepeatWhileSettings = z.infer<typeof RepeatWhileSettings>
