import type { ApiOutputField } from './api-output-paths'

function reconcileApiSelection({ previous, candidate }: Comparison): ApiOutputField[] {
    const selected = new Map(previous.map(field => [field.path, field.includeInOutput]))
    return candidate.map(({ path }) => ({ path, includeInOutput: selected.get(path) ?? false }))
}

function compareApiOutputFields({ previous, candidate }: Comparison): ApiOutputChanges {
    const oldPaths = new Map(previous.map(field => [field.path, field.includeInOutput]))
    const newPaths = new Map(candidate.map(field => [field.path, field.includeInOutput]))
    const added = [...newPaths.keys()].filter(path => !oldPaths.has(path))
    const removed = [...oldPaths.keys()].filter(path => !newPaths.has(path))
    const visibility = candidate.filter(field => oldPaths.has(field.path) && oldPaths.get(field.path) !== field.includeInOutput)
    const reordered = !added.length && !removed.length && previous.some(({ path }, index) => path !== candidate[index].path)
    const kind = added.length || removed.length ? 'structure' : visibility.length ? 'visibility' : reordered ? 'order' : 'unchanged'
    return { kind, added, removed, visibility, reordered }
}

type Comparison = { previous: readonly ApiOutputField[], candidate: readonly ApiOutputField[] }

export const apiOutputFieldChanges = { compareApiOutputFields, reconcileApiSelection }

export type ApiOutputChanges = {
    kind: 'structure' | 'visibility' | 'order' | 'unchanged'
    added: string[]
    removed: string[]
    visibility: ApiOutputField[]
    reordered: boolean
}
