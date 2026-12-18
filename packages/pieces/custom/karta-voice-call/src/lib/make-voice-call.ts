import { httpClient, HttpMethod } from '@activepieces/pieces-common';
import {
  createAction,
  ExecutionType,
  MarkdownVariant,
  PieceAuth,
  Property,
} from '@activepieces/pieces-framework';

function variablesFromSource(selection: Record<string, unknown> | undefined) {
  if (!selection || Object.keys(selection).length === 0) return {};
  const { source, value } = selection;
  if (
    typeof source !== 'string' ||
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    throw new Error(
      `Dynamic Variables must resolve to an object. Check the output selected from ${
        typeof source === 'string' ? source : 'the earlier step'
      }.`
    );
  }
  return value;
}

export const makeVoiceCall = createAction({
  name: 'make_voice_call',
  auth: PieceAuth.None(),
  displayName: 'Make Voice Call',
  description: 'Place one outbound call and wait for its call-ended webhook.',
  audience: 'human',
  classification: 'WRITE',
  aiMetadata: {
    description:
      'Dispatch one outbound voice call and wait for the matching call-ended event in a flow.',
    idempotent: true,
  },
  props: {
    agentId: Property.Dropdown<string, true>({
      displayName: 'Voice Agent',
      auth: undefined,
      required: true,
      refreshers: [],
      async options(_props, { server }) {
        try {
          const { body: options } = await httpClient.sendRequest<
            { value: string; label: string }[]
          >({
            method: HttpMethod.GET,
            url: `${server.apiUrl}v1/karta-voice/agents`,
            headers: { Authorization: `Bearer ${server.token}` },
          });
          return {
            options,
            placeholder: options.length
              ? 'Select a voice agent'
              : 'No live voice agents in this workspace.',
          };
        } catch {
          return {
            options: [],
            placeholder:
              'Could not load voice agents. Use Refresh to try again.',
          };
        }
      },
    }),
    fromNumber: Property.ShortText({
      displayName: 'From Number',
      required: false,
    }),
    toNumber: Property.ShortText({
      displayName: 'To Number',
      required: true,
      description: 'Recipient phone number in E.164 format.',
    }),
    dynamicVariables: Property.Object({
      displayName: 'Dynamic Variables',
      required: false,
      description: 'Select an object from an earlier step.',
    }),
    transitData: Property.Object({
      displayName: 'Transit Data',
      required: false,
      description:
        'Business references carried with the call, such as a CRM record ID.',
    }),
    branchId: Property.ShortText({
      displayName: 'Branch ID',
      required: false,
      defaultValue: 'main',
    }),
    testWarning: Property.MarkDown({
      variant: MarkdownVariant.WARNING,
      value: 'Test Step places a real phone call to the selected number.',
    }),
  },
  errorHandlingOptions: {
    continueOnFailure: { hide: true },
    retryOnFailure: { hide: true },
  },
  outputSchema: {
    fields: [
      { key: 'status', label: 'Webhook status' },
      { key: 'call_id', label: 'Call ID' },
      { key: 'dispatch_status', label: 'Dispatch status' },
      {
        key: 'body',
        label: 'Webhook body',
        children: [
          { key: 'id', label: 'Delivery ID' },
          { key: 'event', label: 'Event' },
          {
            key: 'call',
            label: 'Call',
            children: [
              { key: 'call_id', label: 'Call ID' },
              { key: 'call_status', label: 'Call status' },
              { key: 'end_reason', label: 'End reason' },
              { key: 'session_duration', label: 'Session duration' },
              {
                key: 'post_call_analysis',
                label: 'Post-call analysis',
                children: [
                  {
                    key: 'callback_requested',
                    label: 'Callback requested',
                    format: 'boolean',
                  },
                  {
                    key: 'is_customer_happy',
                    label: 'Customer happy',
                    format: 'boolean',
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  async run(ctx) {
    if (!ctx.run.canPause)
      throw new Error(
        'Make Voice Call requires a flow run that can wait for a webhook.'
      );
    const base = `${ctx.server.apiUrl}v1/karta-voice`;
    const headers = { Authorization: `Bearer ${ctx.server.token}` };
    if (ctx.executionType === ExecutionType.RESUME) {
      const id = ctx.resumePayload.body;
      if (typeof id !== 'string')
        throw new Error('Missing voice call reference.');
      const response = await httpClient.sendRequest({
        method: HttpMethod.GET,
        url: `${base}/runs/${ctx.run.id}/calls/${encodeURIComponent(id)}`,
        headers,
      });
      return response.body;
    }
    const {
      agentId,
      branchId,
      fromNumber,
      toNumber,
      dynamicVariables,
      transitData,
    } = ctx.propsValue;
    const variables = variablesFromSource(dynamicVariables);
    const waitpoint = await ctx.run.createWaitpoint({ type: 'WEBHOOK' });
    await httpClient.sendRequest({
      method: HttpMethod.POST,
      redactBodyInErrors: true,
      url: `${base}/dispatches`,
      headers,
      body: {
        runId: ctx.run.id,
        waitpointId: waitpoint.id,
        agentId,
        branchId: branchId || 'main',
        toNumber,
        fromNumber: fromNumber || undefined,
        dynamicVariables: variables,
        transitData: transitData ?? {},
      },
    });
    ctx.run.waitForWaitpoint(waitpoint.id);
  },
});
