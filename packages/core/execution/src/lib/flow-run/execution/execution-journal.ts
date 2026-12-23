import { isNil } from '@activepieces/core-utils'
import { FlowActionType } from '../../flows/actions/action'
import { RepeatWhileStepOutput } from './repeat-while-step-output'
import { BaseStepOutput, LoopStepOutput, REPEAT_WHILE_STEP_TYPE, StepOutput, StepOutputStatus } from './step-output'

function isLoopOutput(step: StepOutput): step is LoopOutput {
    return step.type === FlowActionType.LOOP_ON_ITEMS || step.type === REPEAT_WHILE_STEP_TYPE
}

function readIteration({ steps, parentStepName, iteration }: ReadIterationParams): Record<string, StepOutput> {
    const parent = steps[parentStepName]
    if (!parent) {
        throw new Error(`Step ${parentStepName} not found in path`)
    }
    if (!isLoopOutput(parent)) {
        throw new Error(`Step ${parentStepName} is not a loop on items step or a Repeat While edge`)
    }
    const childSteps = parent.output?.iterations[iteration]
    if (!childSteps) {
        throw new Error(`Iteration ${iteration} not found in path ${parentStepName}`)
    }
    return childSteps
}

export const executionJournal = {
    isLoopOutput,
    readIteration,
    upsertStep({ stepName, stepOutput, path, steps, createLoopIterationIfNotExists }: UpsertStepParams): Record<string, StepOutput> {
        if (path.length === 0) {
            return Object.defineProperty({ ...steps }, stepName, { value: stepOutput, enumerable: true, configurable: true, writable: true })
        }
        const [[parentStepName, iteration], ...remainingPath] = path
        const parentStep = steps[parentStepName] ?? (createLoopIterationIfNotExists ? LoopStepOutput.init({ input: null }) : undefined)
        if (isNil(parentStep)) {
            throw new Error(`Step ${parentStepName} not found in path ${path}`)
        }
        if (!isLoopOutput(parentStep)) {
            throw new Error(`Step ${parentStepName} is not a loop on items step in path ${path}`)
        }
        const loop = parentStep.type === REPEAT_WHILE_STEP_TYPE
            ? RepeatWhileStepOutput.restore(parentStep)
            : new LoopStepOutput(parentStep)
        const iterations = [...loop.output?.iterations ?? []]
        const iterationOutput = iterations[iteration]
        if (isNil(iterationOutput) && (!createLoopIterationIfNotExists || parentStep.type === REPEAT_WHILE_STEP_TYPE)) {
            throw new Error(`Iteration ${iteration} not found in path ${path}`)
        }
        if (loop instanceof RepeatWhileStepOutput && !loop.isActivePass(iteration)) {
            throw new Error(`Cannot update settled Repeat While pass ${iteration}`)
        }
        while (iterations.length <= iteration) {
            iterations.push({})
        }
        iterations[iteration] = this.upsertStep({
            stepName,
            stepOutput,
            path: remainingPath,
            steps: iterationOutput ?? {},
            createLoopIterationIfNotExists,
        })
        return { ...steps, [parentStepName]: loop.setIterations(iterations) }
    },

    getStep({ stepName, path, steps }: GetStepParams): StepOutput | undefined {
        const state = this.getStateAtPath({ path, steps })
        return Object.hasOwn(state, stepName) ? state[stepName] : undefined
    },

    getStateAtPath({ path, steps }: GetStateAtPathParams): Record<string, StepOutput> {
        let target = steps

        for (const [parentStepName, iteration] of path) {
            target = readIteration({ steps: target, parentStepName, iteration })
        }
        return target
    },

    findLastStepWithStatus(steps: Record<string, StepOutput>, status: StepOutputStatus | undefined): string | null {
        let lastStepWithStatus: string | null = null
        Object.entries(steps).forEach(([stepName, step]) => {
            if (isLoopOutput(step) && step.output) {
                const iterations = step.output.iterations
                iterations.forEach((iteration) => {
                    const lastOneInIteration = this.findLastStepWithStatus(iteration, status)
                    if (!isNil(lastOneInIteration)) {
                        lastStepWithStatus = lastOneInIteration
                    }
                })
            }
            if (step.type === REPEAT_WHILE_STEP_TYPE) {
                return
            }
            if (isNil(status)) {
                lastStepWithStatus = stepName
                return
            }
            if (step.status === status) {
                lastStepWithStatus = stepName
                return
            }
        })
        return lastStepWithStatus
    },

    getLoopSteps(steps: Record<string, StepOutput>): Record<string, LoopOutput> {
        const loops: Record<string, LoopOutput> = {}
        for (const [stepName, step] of Object.entries(steps)) {
            if (!isLoopOutput(step)) {
                continue
            }
            for (const iteration of step.output?.iterations ?? []) {
                Object.assign(loops, this.getLoopSteps(iteration))
            }
            loops[stepName] = step
        }
        return loops
    },

    isChildOf(parent: StepOutput, child: string): boolean {
        if (!isLoopOutput(parent)) return false
        if (!parent.output?.iterations) return false
        for (const iteration of parent.output.iterations) {
            for (const [name, output] of Object.entries(iteration)) {
                if (name === child) return true
                if (this.isChildOf(output, child)) return true
            }
        }
        return false
    },

    getPathToStep(
        steps: Record<string, StepOutput>,
        stepName: string,
        loopsIndexes: Record<string, number>,
        currentPath: readonly [string, number][] = [],
    ): readonly [string, number][] | undefined {


        for (const [currentStepName, step] of Object.entries(steps)) {
            if (currentStepName === stepName && step.type !== REPEAT_WHILE_STEP_TYPE) {
                return currentPath
            }

            if (!isLoopOutput(step)) continue
            if (!step.output?.iterations) continue

            const iterations = step.output.iterations
            const isRepeatWhile = step.type === REPEAT_WHILE_STEP_TYPE
            const defaultIndex = isRepeatWhile ? iterations.length - 1 : 0
            const iterationIndex = Math.max(Math.min(loopsIndexes[currentStepName] ?? defaultIndex, iterations.length - 1), 0)
            const candidates = isRepeatWhile ? iterations.slice(iterationIndex, iterationIndex + 1) : iterations
            for (const iteration of candidates) {
                const nestedPath = this.getPathToStep(iteration, stepName, loopsIndexes, [...currentPath, [currentStepName, iterationIndex]])
                if (nestedPath) return nestedPath
            }
        }
        return undefined
    },
}

type LoopOutput = Extract<StepOutput, { type: FlowActionType.LOOP_ON_ITEMS | typeof REPEAT_WHILE_STEP_TYPE }>
type ReadIterationParams = { steps: Record<string, StepOutput>, parentStepName: string, iteration: number }

export type UpsertStepParams = {
    stepName: string
    stepOutput: BaseStepOutput
    path: readonly [string, number][]
    steps: Record<string, StepOutput>
    createLoopIterationIfNotExists?: boolean
}

export type GetStepParams = {
    stepName: string
    path: readonly [string, number][]
    steps: Record<string, StepOutput>
}

export type GetStateAtPathParams = {
    path: readonly [string, number][]
    steps: Record<string, StepOutput>
}
