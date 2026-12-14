import { httpClient, HttpMethod } from '@activepieces/pieces-common';

function getVoiceServiceBaseUrl(): string {
    const baseUrl = process.env['KARTA_VOICE_SERVICE_URL']?.trim();
    if (!baseUrl) {
        throw new Error('KARTA_VOICE_SERVICE_URL environment variable is not configured');
    }
    return baseUrl.replace(/\/+$/, '');
}

function getTenantHeaders({
    clientId,
    workspaceId,
    requestId,
}: {
    clientId?: string;
    workspaceId?: string;
    requestId: string;
}): Record<string, string> {
    // TODO: resolve client/workspace from Activepieces projectId once Karta tenancy is wired.
    const resolvedClientId = clientId?.trim() || process.env['KARTA_CLIENT_ID']?.trim();
    const resolvedWorkspaceId = workspaceId?.trim() || process.env['KARTA_WORKSPACE_ID']?.trim();
    if (!resolvedClientId || !resolvedWorkspaceId) {
        throw new Error(
            'client_id and workspace_id are required (set on the step, or via KARTA_CLIENT_ID / KARTA_WORKSPACE_ID)',
        );
    }
    return {
        'X-Client-ID': resolvedClientId,
        'X-Workspace-ID': resolvedWorkspaceId,
        'X-Workspace-Permissions': 'editor',
        'X-Request-ID': requestId,
    };
}

async function placePhoneCall({
    payload,
    clientId,
    workspaceId,
    requestId,
}: {
    payload: MakePhoneCallRequest;
    clientId?: string;
    workspaceId?: string;
    requestId: string;
}): Promise<Record<string, unknown>> {
    const baseUrl = getVoiceServiceBaseUrl();
    const headers = getTenantHeaders({ clientId, workspaceId, requestId });
    // TODO: switch to /voice/private/v1/calls/phone once that trusted-service route exists.
    const response = await httpClient.sendRequest<Record<string, unknown>>({
        method: HttpMethod.POST,
        url: `${baseUrl}/voice/public/v1/calls/phone`,
        headers,
        body: payload,
    });
    return response.body;
}

export const kartaVoiceClient = {
    placePhoneCall,
};

export type MakePhoneCallRequest = {
    agent_id: string;
    to_number: string;
    from_number?: string;
    llm_dynamic_variables?: Record<string, unknown>;
    transit_data?: Record<string, unknown>;
    custom_tag?: string;
};
