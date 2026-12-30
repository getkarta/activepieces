import { GenericStepOutput, REPEAT_WHILE_STEP_TYPE, StepOutput, StepOutputStatus } from './step-output'

export class RepeatWhileStepOutput extends GenericStepOutput<typeof REPEAT_WHILE_STEP_TYPE, RepeatWhileStepResult> {
    declare output: RepeatWhileStepResult

    private constructor({ output, status }: RepeatWhileRecord) {
        super({ type: REPEAT_WHILE_STEP_TYPE, input: null, status, output })
        this.output = output
    }

    static init(): RepeatWhileStepOutput {
        return new RepeatWhileStepOutput({
            status: StepOutputStatus.RUNNING,
            output: { iterationsUsed: 0, iterations: [{}], returns: [] },
        })
    }

    static restore(step: GenericStepOutput<typeof REPEAT_WHILE_STEP_TYPE, RepeatWhileStepResult>): RepeatWhileStepOutput {
        const { output, status } = step
        if (!output || step.outputType || !isConsistent({ output, status })) {
            throw new Error('Invalid Repeat While journal')
        }
        return new RepeatWhileStepOutput({ output, status })
    }

    get currentPass(): number {
        return this.output.iterations.length - 1
    }

    get pendingReturn(): RepeatWhileReturn | undefined {
        const decision = this.output.returns.at(-1)
        return decision && decision.destinationPass > this.currentPass ? decision : undefined
    }

    isActivePass(pass: number): boolean {
        return pass === this.currentPass && this.status === StepOutputStatus.RUNNING && !this.pendingReturn
    }

    acceptReturn({ sourcePass, wait }: AcceptReturnParams): RepeatWhileStepOutput {
        if (sourcePass !== this.currentPass || this.status === StepOutputStatus.SUCCEEDED) {
            throw new Error('Cannot accept a return from an inactive Repeat While pass')
        }
        if (this.pendingReturn) {
            return this
        }
        const iteration = this.output.iterationsUsed + 1
        const decision: RepeatWhileReturn = {
            decision: 'REPEAT',
            iteration,
            destinationPass: sourcePass + 1,
            ...wait,
        }
        return new RepeatWhileStepOutput({
            status: wait ? StepOutputStatus.PAUSED : StepOutputStatus.RUNNING,
            output: { ...this.output, iterationsUsed: iteration, returns: [...this.output.returns, decision] },
        })
    }

    startPass({ destinationPass }: { destinationPass: number }): RepeatWhileStepOutput {
        if (destinationPass === this.currentPass) {
            return this
        }
        if (this.pendingReturn?.destinationPass !== destinationPass) {
            throw new Error('No accepted Repeat While return for this pass')
        }
        return new RepeatWhileStepOutput({
            status: StepOutputStatus.RUNNING,
            output: { ...this.output, iterations: [...this.output.iterations, {}] },
        })
    }

    complete(exitReason?: RepeatWhileExitReason): RepeatWhileStepOutput {
        if (this.pendingReturn) {
            throw new Error('Cannot complete Repeat While with a pending return')
        }
        return new RepeatWhileStepOutput({
            status: StepOutputStatus.SUCCEEDED,
            output: exitReason ? { ...this.output, exitReason } : this.output,
        })
    }

    setIterations(iterations: Record<string, StepOutput>[]): RepeatWhileStepOutput {
        if (iterations.length !== this.output.iterations.length) {
            throw new Error('Cannot change the number of Repeat While passes when restoring step outputs')
        }
        return new RepeatWhileStepOutput({ status: this.status, output: { ...this.output, iterations } })
    }
}

function isConsistent({ output, status }: RepeatWhileRecord): boolean {
    const { iterations, iterationsUsed, returns, exitReason } = output
    if (exitReason !== undefined && (status !== StepOutputStatus.SUCCEEDED || !exitReasons.includes(exitReason))) {
        return false
    }
    if (!Array.isArray(iterations) || !iterations.length || !Array.isArray(returns) || iterationsUsed !== returns.length) {
        return false
    }
    if (!iterations.every(pass => pass && typeof pass === 'object' && !Array.isArray(pass))) {
        return false
    }
    if (!returns.every((decision, index) => decision?.decision === 'REPEAT'
        && decision.iteration === index + 1 && decision.destinationPass === index + 1 && hasValidWait(decision))) {
        return false
    }
    if (iterations.length === iterationsUsed) {
        const hasTimer = returns.at(-1)?.waitpointId !== undefined
        return status === (hasTimer ? StepOutputStatus.PAUSED : StepOutputStatus.RUNNING)
    }
    return iterations.length === iterationsUsed + 1 && (status === StepOutputStatus.RUNNING || status === StepOutputStatus.SUCCEEDED)
}

function hasValidWait({ deadline, waitpointId }: RepeatWhileReturn): boolean {
    if (deadline === undefined && waitpointId === undefined) {
        return true
    }
    return typeof deadline === 'string' && Number.isFinite(Date.parse(deadline))
        && typeof waitpointId === 'string' && waitpointId.length > 0
}

type RepeatWhileRecord = { output: RepeatWhileStepResult, status: StepOutputStatus }
type AcceptReturnParams = { sourcePass: number, wait?: { deadline: string, waitpointId: string } }

export type RepeatWhileReturn = {
    decision: 'REPEAT'
    iteration: number
    destinationPass: number
    deadline?: string
    waitpointId?: string
}

const exitReasons = ['CONDITION_FALSE', 'MAX_ITERATIONS', 'SOURCE_NOT_REACHED'] as const

export type RepeatWhileExitReason = typeof exitReasons[number]

export type RepeatWhileStepResult = {
    exitReason?: RepeatWhileExitReason
    iterationsUsed: number
    iterations: Record<string, StepOutput>[]
    returns: RepeatWhileReturn[]
}
