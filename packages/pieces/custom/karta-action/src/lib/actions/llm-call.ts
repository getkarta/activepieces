import { runOnWorker } from '@activepieces/piece-ai/dist/src/lib/common/ai-step';
import { aiModel } from '@activepieces/piece-ai/dist/src/lib/common/props';
import { AgentPieceProps, AiStepAction, createAction, Property } from '@activepieces/pieces-framework';
import { z } from 'zod';

const fieldSchema = z.array(z.object({
  name: z.string().trim().min(1),
  type: z.enum(['string', 'number', 'boolean']),
  description: z.string().optional(),
  isRequired: z.boolean().optional(),
})).min(1);

function extractionFields(value: unknown) {
  const fields = fieldSchema.safeParse(value);
  if (!fields.success) {
    throw new Error('Add at least one field to extract. Give each field a name and a data type.');
  }
  const names = new Set<string>();
  for (const field of fields.data) {
    const key = field.name.replace(/[^a-zA-Z0-9_.-]/g, '_');
    if (key === '__proto__' || names.has(key)) {
      throw new Error(`Choose a different output field name for "${field.name}".`);
    }
    names.add(key);
  }
  return fields.data;
}

export const llmCall = createAction({
  name: 'llm_call',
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
    const result = await runOnWorker({
      context,
      buildRequest: async () => {
        const { aiProviderModel, text, fields, instructions } = context.propsValue;
        if (typeof text !== 'string' || !text.trim()) {
          throw new Error('Enter text or select a text output from an earlier step.');
        }
        return {
          action: AiStepAction.EXTRACT_STRUCTURED_DATA,
          ...aiModel.resolveOrThrow(aiProviderModel),
          text,
          schema: { mode: 'simple', fields: extractionFields(fields) },
          prompt: instructions,
          maxOutputTokens: 2000,
        };
      },
    });
    return result.status === 'paused' ? {} : result.output.answer;
  },
});
