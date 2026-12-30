import { OutputMappingIssue, outputReferenceValidator } from './output-reference-validator'

export const llmOutputMappings = {
    inspect: outputReferenceValidator.inspectLlm,
    invalidConsumers: outputReferenceValidator.invalidConsumers,
    hasInvalidDeclaration: outputReferenceValidator.hasInvalidDeclaration,
    assertPublishable: outputReferenceValidator.assertPublishable,
}

export type LlmMappingIssue = OutputMappingIssue
