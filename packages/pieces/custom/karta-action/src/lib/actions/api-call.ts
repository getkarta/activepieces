import { httpSendRequestAction } from '@activepieces/piece-http/dist/src/lib/actions/send-http-request-action';
import { Action, createAction } from '@activepieces/pieces-framework';

export const apiCall: Action = createAction({
  ...httpSendRequestAction,
  name: 'api_call',
  displayName: 'API Call',
});
