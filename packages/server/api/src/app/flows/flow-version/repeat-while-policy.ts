import { ActivepiecesError, ErrorCode } from '@activepieces/core-utils'
import { FlowTrigger, repeatWhileValidator } from '@activepieces/shared'

function assertSupported({ trigger, mode }: { trigger: FlowTrigger, mode: 'draft' | 'publish' }): void {
    const { regions } = repeatWhileValidator.assertValid({ trigger, mode })
    if (regions.length > 0 && !repeatWhilePolicy.isEngineReady()) {
        throw new ActivepiecesError({
            code: ErrorCode.FLOW_OPERATION_INVALID,
            params: { message: 'Repeat While is disabled until all workers support it.' },
        })
    }
}

export const repeatWhilePolicy = {
    isEngineReady: (): boolean => false,
    assertSupported,
}
