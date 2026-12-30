import {
  ApEdition,
  ApFlagId,
  communityFlowActions,
  Step,
} from '@activepieces/shared';

import { flagsApi } from '@/api/flags-api';
import { queryClient } from '@/app/query-client';

export async function getNewActionError(roots: Step[]) {
  const flags = await queryClient.ensureQueryData({
    queryKey: ['flags'],
    queryFn: flagsApi.getAll,
    staleTime: Infinity,
  });
  if (flags[ApFlagId.EDITION] === ApEdition.COMMUNITY) {
    for (const root of roots) {
      const message = communityFlowActions.getViolation({ root });
      if (message) return message;
    }
  }
  return undefined;
}
