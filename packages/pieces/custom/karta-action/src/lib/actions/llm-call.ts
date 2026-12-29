import { runOnWorker } from '@activepieces/piece-ai/dist/src/lib/common/ai-step';
import { aiModel } from '@activepieces/piece-ai/dist/src/lib/common/props';
import { AgentPieceProps, AiStepAction, createAction, kartaLlm, projectOutput, Property, validateOutput } from '@activepieces/pieces-framework';

export const llmCall = createAction({
  name: kartaLlm.actionName,
  displayName: 'LLM Call',
  description: 'Extract structured data from text using a model available to this project.',
  classification: 'READ',
  audience: 'human',
  aiMetadata: {
    description: 'Extracts named, typed fields from the supplied text.',
    idempotent: true,
  },
  props: {
    [AgentPieceProps.AI_PROVIDER_MODEL]: aiModel.prop(),
    text: Property.LongText({
      displayName: 'Text to extract from',
      description: 'Select text from an earlier step, such as a call transcript, or type your own.',
      required: true,
    }),
    fields: Property.Array({
      displayName: 'Fields to extract',
      required: true,
      properties: {
        name: Property.ShortText({
          displayName: 'Name',
          placeholder: 'e.g. callback_requested',
          required: true,
        }),
        type: Property.StaticDropdown({
          displayName: 'Data type',
          required: true,
          defaultValue: 'string',
          options: {
            disabled: false,
            options: [
              { label: 'Text', value: 'string' },
              { label: 'Boolean', value: 'boolean' },
              { label: 'Number', value: 'number' },
            ],
          },
        }),
        description: Property.LongText({
          displayName: 'Description',
          placeholder: 'What should the model look for?',
          required: false,
        }),
        isRequired: Property.Checkbox({
          displayName: 'Required',
          defaultValue: false,
          required: false,
        }),
        includeInOutput: Property.Checkbox({
          displayName: 'Available to downstream steps',
          description: 'Allow subsequent steps to use this value.',
          required: false,
          defaultValue: false,
        }),
      },
    }),
    instructions: Property.LongText({
      displayName: 'Extraction instructions',
      placeholder: "For example, use the customer's own words for the topic.",
      required: false,
      advanced: true,
    }),
  },
  async run(context) {
    const { aiProviderModel, text, fields, instructions } = context.propsValue;
    const definitions = kartaLlm.resolveLlmOutputFields(fields);
    if (!definitions.success) {
      const [row, property] = definitions.issues[0].path;
      if (typeof row === 'number' && property === 'name') {
        throw new Error(`Choose a valid, unique name for output field ${row + 1}.`);
      }
      throw new Error('Add at least one field to extract. Give each field a name and a data type.');
    }
    const result = await runOnWorker({
      context,
      buildRequest: async () => {
        if (typeof text !== 'string' || !text.trim()) {
          throw new Error('Enter text or select a text output from an earlier step.');
        }
        return {
          action: AiStepAction.EXTRACT_STRUCTURED_DATA,
          ...aiModel.resolveOrThrow(aiProviderModel),
          text,
          schema: { mode: 'simple', fields: kartaLlm.toExtractionFields(definitions.fields) },
          prompt: instructions,
          maxOutputTokens: 2000,
        };
      },
    });
    if (result.status === 'paused') {
      return {};
    }
    const validated = validateOutput({ fields: definitions.resolvedFields, output: result.output.answer });
    return projectOutput(validated);
  },
});
