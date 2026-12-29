import type { ValidatedOutputField } from './output-field-validator'

export function projectOutput(fields: readonly ValidatedOutputField[]): Record<string, string | number | boolean> {
    return Object.fromEntries(fields
        .filter(field => field.includeInOutput)
        .map(({ key, value }) => [key, value]))
}
