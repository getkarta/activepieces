import { httpSendRequestAction } from '@activepieces/piece-http/dist/src/lib/actions/send-http-request-action';
import {
  Action,
  ActionContext,
  apiOutputPaths,
  createAction,
  isObject,
  outputFieldProjector,
  outputFieldValidator,
  PieceAuthProperty,
  Property,
} from '@activepieces/pieces-framework';

const props = {
  ...httpSendRequestAction.props,
  outputFields: Property.Array({
    displayName: 'Output fields',
    required: false,
    defaultValue: [],
    properties: {
      path: Property.ShortText({
        displayName: 'Response path',
        placeholder: 'call.call_id',
        required: true,
      }),
      includeInOutput: Property.Checkbox({
        displayName: 'Available to downstream steps',
        required: false,
        defaultValue: false,
      }),
    },
  }),
};

async function execute(context: ActionContext<PieceAuthProperty, typeof props>) {
  const { outputFields, ...request } = context.propsValue;
  const result = apiOutputPaths.resolveApiOutputTree(outputFields);
  if (!result.success) {
    throw new Error(result.issues[0].message);
  }
  const response = await httpSendRequestAction.run({ ...context, propsValue: request });
  const validated = outputFieldValidator.validateApiOutputStructure({
    tree: result.tree,
    output: normalizeResponse(response),
    collectMissing: context.output.reportMissingPaths !== undefined,
  });
  context.output.reportMissingPaths?.(validated.missingPaths);
  return outputFieldProjector.projectApiOutput(validated);
}

function normalizeResponse(result: unknown): Record<string, unknown> {
  const response = isObject(result) && Object.hasOwn(result, 'response') ? result['response'] : result;
  if (!isObject(response)) {
    throw new Error('Invalid HTTP response.');
  }
  const headers = Object.hasOwn(response, 'headers') ? response['headers'] : undefined;
  return {
    status: Object.hasOwn(response, 'status') ? response['status'] : undefined,
    headers: isObject(headers)
      ? Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]))
      : headers,
    body: Object.hasOwn(response, 'body') ? response['body'] : undefined,
  };
}

export const apiCall: Action = createAction({
  ...httpSendRequestAction,
  name: apiOutputPaths.actionName,
  displayName: 'API Call',
  props,
  run: execute,
  test: execute,
});
