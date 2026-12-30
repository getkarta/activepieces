import { ActivepiecesError, ErrorCode } from '@activepieces/core-utils'
import { FlowTrigger, repeatWhileValidator } from '@activepieces/shared'
import { system } from '../../helper/system/system'
import { AppSystemProp } from '../../helper/system/system-props'

function isAuthoringEnabled(): boolean {
    return system.getBooleanOrThrow(AppSystemProp.REPEAT_WHILE_ENABLED)
}

function assertSupported({ trigger, mode }: { trigger: FlowTrigger, mode: 'draft' | 'publish' }): void {
    const { regions } = repeatWhileValidator.assertValid({ trigger, mode })
    if (regions.length > 0 && !isAuthoringEnabled()) {
        throw new ActivepiecesError({
            code: ErrorCode.FLOW_OPERATION_INVALID,
            params: { message: 'Repeat While is disabled on this instance.' },
        })
    }
}

export const repeatWhilePolicy = {
    isAuthoringEnabled,
    assertSupported,
}
