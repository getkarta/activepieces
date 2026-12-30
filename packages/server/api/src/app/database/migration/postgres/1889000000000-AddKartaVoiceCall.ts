import { QueryRunner } from 'typeorm'
import { Migration } from '../../migration'

export class AddKartaVoiceCall1889000000000 implements Migration {
    name = 'AddKartaVoiceCall1889000000000'
    breaking = false
    release = '0.96.0'

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE "waitpoint" ADD COLUMN "kartaVoice" boolean NOT NULL DEFAULT false')
        await queryRunner.query(`CREATE TABLE "karta_voice_call" (
            "id" uuid PRIMARY KEY,
            "projectId" varchar(21) NOT NULL,
            "flowRunId" varchar(21) NOT NULL CONSTRAINT "fk_karta_call_run" REFERENCES "flow_run"("id") ON DELETE CASCADE,
            "waitpointId" varchar(21) NOT NULL,
            "stepName" varchar NOT NULL,
            "clientId" varchar NOT NULL,
            "workspaceId" varchar NOT NULL,
            "dispatchStatus" varchar NOT NULL,
            "body" bytea,
            "pinnedFiles" varchar[] NOT NULL DEFAULT '{}'
        )`)
        await queryRunner.query('CREATE UNIQUE INDEX "idx_karta_call_invocation" ON "karta_voice_call" ("projectId", "flowRunId", "stepName")')
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DROP TABLE "karta_voice_call"')
        await queryRunner.query('ALTER TABLE "waitpoint" DROP COLUMN "kartaVoice"')
    }
}
