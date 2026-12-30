import { Permission } from '@activepieces/core-utils';
import { ApFlagId } from '@activepieces/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';

import {
  BuilderInitialState,
  BuilderStateContext,
  BuilderStore,
  createBuilderStore,
} from '@/app/builder/builder-hooks';
import { useSocket } from '@/components/providers/socket-provider';
import { projectHooks } from '@/features/projects';
import { useAuthorization } from '@/hooks/authorization-hooks';
import { flagsHooks } from '@/hooks/flags-hooks';

type BuilderStateProviderProps = Omit<
  React.PropsWithChildren<BuilderInitialState>,
  'socket' | 'queryClient'
>;

export function BuilderStateProvider({
  children,
  outputSampleData: sampleData,
  inputSampleData: sampleDataInput,
  ...props
}: BuilderStateProviderProps) {
  const storeRef = useRef<BuilderStore>(undefined);
  const { checkAccess } = useAuthorization();
  const { data: repeatWhileEnabled } = flagsHooks.useFlag<boolean>(
    ApFlagId.REPEAT_WHILE_ENABLED,
  );
  const readonly = !checkAccess(Permission.WRITE_FLOW) || props.readonly;
  projectHooks.useReloadPageIfProjectIdChanged(props.flow.projectId);
  const socket = useSocket();
  const queryClient = useQueryClient();
  if (!storeRef.current) {
    storeRef.current = createBuilderStore({
      ...props,
      readonly,
      repeatWhileEnabled: repeatWhileEnabled === true,
      outputSampleData: sampleData,
      inputSampleData: sampleDataInput,
      socket,
      queryClient,
    });
  }

  return (
    <BuilderStateContext.Provider value={storeRef.current}>
      {children}
    </BuilderStateContext.Provider>
  );
}
