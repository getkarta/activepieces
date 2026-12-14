import { createAction, Property } from '@activepieces/pieces-framework';
import { kartaVoiceClient, MakePhoneCallRequest } from '../common/client';

export const makePhoneCallAction = createAction({
    name: 'make_phone_call',
    displayName: 'Make Phone Call',
    description: 'Places an outbound phone call using a Karta Voice Agent.',
    audience: 'both',
    classification: 'WRITE',
    aiMetadata: {
        description:
            'Place an outbound phone call using a Karta Voice Agent. Provide the voice agent ID and destination phone number in E.164 format. Retries are deduplicated by the run and step request ID.',
        idempotent: true,
    },
    props: {
        client_id: Property.ShortText({
            displayName: 'Client ID',
            description:
                'Karta client code. Temporary — will be resolved from the workspace later. Falls back to KARTA_CLIENT_ID if empty.',
            required: false,
        }),
        workspace_id: Property.ShortText({
            displayName: 'Workspace ID',
            description:
                'Karta workspace code (6 characters). Temporary — will be resolved from the project later. Falls back to KARTA_WORKSPACE_ID if empty.',
            required: false,
        }),
        agent_id: Property.ShortText({
            displayName: 'Voice Agent ID',
            description: 'The ID of the Karta Voice Agent that will handle the call.',
            required: true,
        }),
        to_number: Property.ShortText({
            displayName: 'To Phone Number',
            description: 'Destination phone number in E.164 format (e.g., +919876543210).',
            required: true,
        }),
        from_number: Property.ShortText({
            displayName: 'From Phone Number',
            description: 'Optional caller ID phone number in E.164 format.',
            required: false,
        }),
        llm_dynamic_variables: Property.Object({
            displayName: 'Dynamic Variables',
            description: 'Key-value variables injected into the voice agent prompt.',
            required: false,
        }),
        custom_tag: Property.ShortText({
            displayName: 'Custom Tag',
            description: 'Optional tag to label or correlate this call.',
            required: false,
        }),
        transit_data: Property.Object({
            displayName: 'Transit Data',
            description: 'Optional metadata passed through to call logs and post-call events.',
            required: false,
        }),
    },
    async run(context) {
        const {
            client_id,
            workspace_id,
            agent_id,
            to_number,
            from_number,
            llm_dynamic_variables,
            custom_tag,
            transit_data,
        } = context.propsValue;

        const payload: MakePhoneCallRequest = {
            agent_id,
            to_number,
            ...(from_number ? { from_number } : {}),
            ...(llm_dynamic_variables ? { llm_dynamic_variables } : {}),
            ...(custom_tag ? { custom_tag } : {}),
            ...(transit_data ? { transit_data } : {}),
        };

        const requestId = `ap-${context.run.id}-${context.step.name}`;

        return kartaVoiceClient.placePhoneCall({
            payload,
            clientId: client_id,
            workspaceId: workspace_id,
            requestId,
        });
    },
});
