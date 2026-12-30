import { BaseStepOutput, EngineGenericError, executionJournal, FailedStep, FlowActionType, FlowRunStatus, GenericStepOutput, LogSliceRef, LoopStepOutput, REPEAT_WHILE_STEP_TYPE, RepeatWhileStepOutput, RespondResponse, StepOutput, StepOutputStatus, StepOutputType, StepRunResponse } from '@activepieces/core-execution'
import { apId, createByteLruCache, isNil } from '@activepieces/core-utils'
import { engineFileApi } from '../../api/engine-file-api'
import { loggingUtils } from '../../helper/logging-utils'
import { sizeofUtils } from '../../helper/sizeof'
import type { RepeatWhileControl } from '../repeat-while-control'
import { StepExecutionPath } from './step-execution-path'

const DEFAULT_THRESHOLD_KB = 32
const SLICE_THRESHOLD_BYTES = Number(
    process.env.AP_FLOW_RUN_LOG_SLICE_THRESHOLD_KB ?? DEFAULT_THRESHOLD_KB,
) * 1024
const SLICE_CACHE_BUDGET_BYTES = 64 * 1024 * 1024

const EMPTY_STEPS_SIZE_BYTES = sizeofUtils.recursiveSizeof({})

export class FlowExecutorContext {
    tags: readonly string[]
    steps: Readonly<Record<string, StepOutput>>
    verdict: FlowVerdict
    currentPath: StepExecutionPath
    readonly repeatWhile?: RepeatWhileControl
    readonly testMetadata?: StepRunResponse['testMetadata']
    stepNameToTest?: boolean
    stepsCount: number
    engineApi?: EngineApiConfig
    resolvedStepOutputCache: SliceCache
    slicingEnabled: boolean
    logSizeBytes: number

    /**
     * Execution time in milliseconds
     */
    duration: number

    constructor(copyFrom?: Partial<FlowExecutorContext>) {
        this.tags = copyFrom?.tags ?? []
        this.steps = copyFrom?.steps ?? {}
        this.duration = copyFrom?.duration ?? -1
        this.verdict = copyFrom?.verdict ?? { status: FlowRunStatus.RUNNING }
        this.currentPath = copyFrom?.currentPath ?? StepExecutionPath.empty()
        this.repeatWhile = copyFrom?.repeatWhile
        this.testMetadata = copyFrom?.testMetadata
        this.stepNameToTest = copyFrom?.stepNameToTest ?? false
        this.stepsCount = copyFrom?.stepsCount ?? 0
        this.engineApi = copyFrom?.engineApi
        this.resolvedStepOutputCache = copyFrom?.resolvedStepOutputCache ?? createByteLruCache({ budgetBytes: SLICE_CACHE_BUDGET_BYTES })
        this.slicingEnabled = copyFrom?.slicingEnabled ?? true
        this.logSizeBytes = copyFrom?.logSizeBytes ?? EMPTY_STEPS_SIZE_BYTES
    }

    static empty(params?: FlowExecutorContextInit): FlowExecutorContext {
        return new FlowExecutorContext({ engineApi: params?.engineApi, slicingEnabled: params?.slicingEnabled })
    }

    public finishExecution(): FlowExecutorContext {
        if (this.verdict.status === FlowRunStatus.RUNNING) {
            return new FlowExecutorContext({
                ...this,
                verdict: { status: FlowRunStatus.SUCCEEDED },
            })
        }
        return this
    }

    public getLoopStepOutput({ stepName }: { stepName: string }): LoopStepOutput | undefined {
        const stepOutput = this.getStepOutput(stepName)
        if (isNil(stepOutput)) {
            return undefined
        }
        if (stepOutput.type !== FlowActionType.LOOP_ON_ITEMS) {
            throw new EngineGenericError('InvalidLoopOutput', `Expected Loop on Items output for ${stepName}`)
        }
        return new LoopStepOutput(stepOutput)
    }

    public getRepeatWhileStepOutput({ edgeId }: { edgeId: string }): RepeatWhileStepOutput | undefined {
        const step = this.getStepOutput(edgeId, [])
        if (!step) {
            return undefined
        }
        if (step.type !== REPEAT_WHILE_STEP_TYPE) {
            throw new EngineGenericError('InvalidRepeatWhileOutput', `Expected Repeat While output for ${edgeId}`)
        }
        return RepeatWhileStepOutput.restore(step)
    }

    public isCompleted({ stepName }: { stepName: string }): boolean {
        const step = this.getStepOutput(stepName)
        if (!step) {
            return false
        }
        return step.type === REPEAT_WHILE_STEP_TYPE
            ? step.status === StepOutputStatus.SUCCEEDED
            : step.status !== StepOutputStatus.PAUSED
    }

    public isPaused({ stepName }: { stepName: string }): boolean {
        return this.getStepOutput(stepName)?.status === StepOutputStatus.PAUSED
    }

    public setDuration(duration: number): FlowExecutorContext {
        return new FlowExecutorContext({
            ...this,
            duration,
        })
    }


    public addTags(tags: string[]): FlowExecutorContext {
        return new FlowExecutorContext({
            ...this,
            tags: [...this.tags, ...tags].filter((value, index, self) => {
                return self.indexOf(value) === index
            }),
        })
    }

    public async upsertStep(stepName: string, stepOutput: BaseStepOutput): Promise<FlowExecutorContext> {
        const truncated = withTruncatedInput(stepOutput)
        let finalized: BaseStepOutput
        if (truncated.type === FlowActionType.LOOP_ON_ITEMS || truncated.type === REPEAT_WHILE_STEP_TYPE) {
            finalized = truncated
        }
        else if (truncated.outputType === StepOutputType.SLICE) {
            // Already a slice ref — happens on RESUME when steps are restored from a log file.
            // The ref payload is tiny (sub-threshold) so re-slicing would no-op and silently
            // drop the discriminant, leaving downstream variable resolution with a raw
            // LogSliceRef instead of the materialized output.
            finalized = truncated
        }
        else {
            const sliced = this.slicingEnabled
                ? await maybeSliceOutput({ value: truncated.output, engineApi: this.engineApi })
                : undefined
            finalized = new GenericStepOutput({
                type: truncated.type,
                status: truncated.status,
                input: truncated.input,
                output: sliced?.ref ?? truncated.output,
                outputType: sliced ? StepOutputType.SLICE : undefined,
                duration: truncated.duration,
                errorMessage: truncated.errorMessage,
            })
        }
        const previousStep = executionJournal.getStep({ stepName, path: this.currentPath.path, steps: this.steps })
        const steps = executionJournal.upsertStep({ stepName, stepOutput: finalized, path: this.currentPath.path, steps: this.steps })
        return new FlowExecutorContext({
            ...this,
            steps,
            logSizeBytes: this.logSizeBytes + sizeofUtils.upsertStepDelta({ stepName, previousStep, nextStep: finalized }),
        })
    }

    public getStepOutput(stepName: string, path?: StepExecutionPath['path']): StepOutput | undefined {
        return executionJournal.getStep({ stepName, path: path ?? this.currentPath.path, steps: this.steps })
    }

    public setCurrentPath(currentStatePath: StepExecutionPath): FlowExecutorContext {
        return new FlowExecutorContext({
            ...this,
            currentPath: currentStatePath,
        })
    }

    public setVerdict(verdict: FlowVerdict): FlowExecutorContext {
        return new FlowExecutorContext({
            ...this,
            verdict,
        })
    }

    public setRetryable(retryable: boolean): FlowExecutorContext {
        return new FlowExecutorContext({
            ...this,
            retryable,
        })
    }

    public withTestMetadata(testMetadata: StepRunResponse['testMetadata']): FlowExecutorContext {
        return new FlowExecutorContext({ ...this, testMetadata })
    }

    public incrementStepsExecuted(): FlowExecutorContext {
        return new FlowExecutorContext({
            ...this,
            stepsCount: this.stepsCount + 1,
        })
    }
    public async getStepView(stepName: string): Promise<StepView | undefined> {
        const stepMaps = this.stepMapsAlongPath()
        for (let level = stepMaps.length - 1; level >= 0; level--) {
            const step = stepMaps[level][stepName]
            if (!isNil(step)) {
                const output = await resolveStepOutput(step, this.engineApi, this.resolvedStepOutputCache)
                const error = step.status === StepOutputStatus.FAILED && step.errorMessage !== undefined
                    ? { message: step.errorMessage }
                    : undefined
                return { output, error }
            }
        }
        return undefined
    }

    public stepMapsAlongPath(): Array<Readonly<Record<string, StepOutput>>> {
        const stepMaps = [visibleStepOutputs({ steps: this.steps, activeEdgeId: this.currentPath.path[0]?.[0] })]
        let targetMap: Readonly<Record<string, StepOutput>> = this.steps
        for (const [parentStepName, iteration] of this.currentPath.path) {
            targetMap = executionJournal.readIteration({ steps: targetMap, parentStepName, iteration })
            stepMaps.push(targetMap)
        }
        return stepMaps
    }
}

function visibleStepOutputs({ steps, activeEdgeId }: VisibleStepsParams): Readonly<Record<string, StepOutput>> {
    const entries = Object.entries(steps)
    if (!entries.some(([, step]) => step.type === REPEAT_WHILE_STEP_TYPE)) {
        return steps
    }
    return Object.fromEntries(entries.flatMap(([name, step]): [string, StepOutput][] => {
        if (step.type !== REPEAT_WHILE_STEP_TYPE) {
            return [[name, step]]
        }
        if (name === activeEdgeId || step.status !== StepOutputStatus.SUCCEEDED) {
            return []
        }
        return Object.entries(step.output?.iterations.at(-1) ?? {})
    }))
}

async function maybeSliceOutput({ value, engineApi }: MaybeSliceOutputParams): Promise<{ ref: LogSliceRef } | undefined> {
    if (isNil(value) || isNil(engineApi)) {
        return undefined
    }
    const serialized = JSON.stringify(value)
    if (isNil(serialized)) {
        return undefined
    }
    const size = Buffer.byteLength(serialized)
    if (size <= SLICE_THRESHOLD_BYTES) {
        return undefined
    }
    const data = new TextEncoder().encode(serialized)
    const { fileId, readUrl } = await engineFileApi.uploadLogSlice({
        apiUrl: engineApi.internalApiUrl,
        engineToken: engineApi.engineToken,
        fileId: apId(),
        data,
    })
    return { ref: { fileId, size, url: readUrl } }
}

async function resolveStepOutput(step: StepOutput, engineApi: EngineApiConfig | undefined, cache: SliceCache): Promise<unknown> {
    if (step.outputType !== StepOutputType.SLICE) {
        return step.output
    }
    if (isNil(engineApi)) {
        throw new EngineGenericError('MissingEngineApiConfigError', 'Cannot materialize log slice ref without engine api config')
    }
    const ref = step.output as LogSliceRef
    const existing = cache.get(ref.fileId)
    if (!isNil(existing)) {
        return existing
    }
    const promise = engineFileApi.download({ apiUrl: engineApi.internalApiUrl, engineToken: engineApi.engineToken, fileId: ref.fileId })
        .then((bytes) => JSON.parse(new TextDecoder('utf-8').decode(bytes)))
    cache.set({ key: ref.fileId, value: promise, sizeBytes: ref.size })
    return promise
}

function withTruncatedInput<T extends BaseStepOutput>(stepOutput: T): T {
    const truncated = loggingUtils.maybeTruncateInput(stepOutput.input)
    if (truncated === stepOutput.input) {
        return stepOutput
    }
    return Object.assign(
        Object.create(Object.getPrototypeOf(stepOutput)),
        stepOutput,
        { input: truncated },
    )
}

export type StepFailureType = 'OUTPUT_VALIDATION'

export type FlowVerdict = {
    status: FlowRunStatus.PAUSED
} | {
    status: FlowRunStatus.SUCCEEDED
    stopResponse: RespondResponse | undefined
} | {
    status: FlowRunStatus.FAILED | FlowRunStatus.LOG_SIZE_EXCEEDED
    failedStep: FailedStep
    failureType?: StepFailureType
} | {
    status: FlowRunStatus.RUNNING
}

export type EngineApiConfig = {
    engineToken: string
    internalApiUrl: string
}

export type FlowExecutorContextInit = {
    engineApi?: EngineApiConfig
    slicingEnabled?: boolean
}

export type StepView = {
    output: unknown
    error: { message: string } | undefined
}

type VisibleStepsParams = { steps: Readonly<Record<string, StepOutput>>, activeEdgeId?: string }

type MaybeSliceOutputParams = {
    value: unknown
    engineApi?: EngineApiConfig
}

type SliceCache = {
    get(key: string): Promise<unknown> | undefined
    set(params: { key: string, value: Promise<unknown>, sizeBytes: number }): void
}
