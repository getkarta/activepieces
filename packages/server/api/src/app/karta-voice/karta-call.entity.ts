import { FlowRun } from '@activepieces/shared'
import { EntitySchema, Repository } from 'typeorm'
import { repoFactory } from '../core/db/repo-factory'
import { ApIdSchema } from '../database/database-common'

export const KartaCallEntity = new EntitySchema<KartaCall>({
    name: 'karta_voice_call',
    columns: {
        id: { type: 'uuid', primary: true },
        projectId: ApIdSchema,
        flowRunId: ApIdSchema,
        waitpointId: ApIdSchema,
        stepName: { type: String },
        clientId: { type: String },
        workspaceId: { type: String },
        dispatchStatus: { type: String },
        body: { type: 'bytea', nullable: true },
        pinnedFiles: { type: 'varchar', array: true, default: '{}' },
    },
    indices: [{ name: 'idx_karta_call_invocation', columns: ['projectId', 'flowRunId', 'stepName'], unique: true }],
    relations: {
        run: {
            type: 'many-to-one',
            target: 'flow_run',
            onDelete: 'CASCADE',
            joinColumn: { name: 'flowRunId', foreignKeyConstraintName: 'fk_karta_call_run' },
        },
    },
})

export const kartaCalls = (): Repository<KartaCall> => repoFactory(KartaCallEntity)()

type KartaCall = {
    id: string
    projectId: string
    flowRunId: string
    run: FlowRun
    waitpointId: string
    stepName: string
    clientId: string
    workspaceId: string
    dispatchStatus: 'accepted' | 'deferred' | 'unknown' | 'rejected'
    body: Buffer | null
    pinnedFiles: string[]
}
