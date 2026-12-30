import dayjs from 'dayjs'
import { FlowVersion } from '../flow-version'
import { selectedOutputSchema } from '../sample-data/selected-output-schema'
import { flowStructureUtil } from '../util/flow-structure-util'
import { UpdateSampleDataInfoRequest } from '.'


const _updateSampleDataInfo = (flowVersion: FlowVersion, request: UpdateSampleDataInfoRequest) => {
    return flowStructureUtil.transferFlow(flowVersion, (step) => {
        if (step.name !== request.stepName) {
            return step
        }

        const sample = request.sampleDataSettings
        const sampleData = sample && !selectedOutputSchema.isManagedStep(step) ? { ...sample, lastTestDate: dayjs().toISOString() } : sample
        return { ...step, settings: { ...step.settings, sampleData } }
    })
}

export { _updateSampleDataInfo }
