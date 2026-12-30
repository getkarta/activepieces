import { tryCatchSync } from '@activepieces/core-utils'
import { AnyNode, parse, Pattern, Program } from 'acorn'
import { ancestor, fullAncestor } from 'acorn-walk'

function parseExpression(expression: string): ParsedExpression | undefined {
    const { data: program, error } = tryCatchSync(() => parse(`(${expression})`, { ecmaVersion: 2024 }))
    if (error) {
        return undefined
    }
    const bindings = collectLocalBindings(program)
    const references: ExpressionReference[] = []
    ancestor(program, {
        Identifier(node, _state, ancestors) {
            if (ancestors.some(scope => bindings.get(scope)?.has(node.name))) {
                return
            }
            const parent = ancestors.at(-2)
            references.push({
                name: node.name,
                ...describeAccess({ node, ancestors }),
                start: node.start - 1,
                end: node.end - 1,
                shorthand: parent?.type === 'Property' && parent.shorthand,
            })
        },
    })
    return { expression, references, localNames: Array.from(bindings.values()).flatMap(names => [...names]) }
}

function describeAccess({ node, ancestors }: { node: AnyNode, ancestors: AnyNode[] }) {
    let current = node
    const path: (string | undefined)[] = []
    for (let index = ancestors.length - 2; index >= 0; index--) {
        const parent = ancestors[index]
        if (parent.type === 'ChainExpression' && parent.expression === current) {
            current = parent
            continue
        }
        if (parent.type === 'CallExpression' && parent.callee === current && current.type === 'MemberExpression') {
            return { path, direct: false, methodCall: true }
        }
        if (parent.type !== 'MemberExpression' || parent.object !== current) {
            return { path, direct: parent.type === 'ExpressionStatement' }
        }
        const key = parent.property
        if (!parent.computed && key.type === 'Identifier') {
            path.push(key.name)
        }
        else if (key.type === 'Literal' && (typeof key.value === 'string' || typeof key.value === 'number')) {
            path.push(String(key.value))
        }
        else if (key.type === 'TemplateLiteral' && key.expressions.length === 0) {
            path.push(key.quasis[0].value.cooked ?? undefined)
        }
        else {
            path.push(undefined)
        }
        current = parent
    }
    return { path, direct: false }
}

function remapReferences({ parsed, stepNameMap }: RemapParams): string {
    let result = parsed.expression
    for (const { name, start, end, shorthand } of [...parsed.references].reverse()) {
        const newStepName = stepNameMap.get(name)
        if (newStepName && newStepName !== name) {
            const replacement = shorthand ? `${name}: ${newStepName}` : newStepName
            result = result.slice(0, start) + replacement + result.slice(end)
        }
    }
    return result
}

function collectLocalBindings(program: Program): Map<AnyNode, Set<string>> {
    const bindings = new Map<AnyNode, Set<string>>()
    fullAncestor(program, (node, _state, ancestors) => {
        for (const { scope, names } of localDeclarations({ node, ancestors })) {
            const boundNames = bindings.get(scope) ?? new Set<string>()
            names.forEach(name => boundNames.add(name))
            bindings.set(scope, boundNames)
        }
    })
    return bindings
}

function localDeclarations({ node, ancestors }: DeclarationParams): LocalDeclaration[] {
    switch (node.type) {
        case 'ArrowFunctionExpression':
            return [{ scope: node, names: node.params.flatMap(bindingNames) }]
        case 'FunctionExpression':
        case 'FunctionDeclaration': {
            const parameters = { scope: node, names: ['arguments', ...node.params.flatMap(bindingNames)] }
            const nameScope = node.type === 'FunctionExpression' ? node : enclosingBlock(ancestors)
            return node.id && nameScope ? [parameters, { scope: nameScope, names: [node.id.name] }] : [parameters]
        }
        case 'ClassDeclaration':
        case 'ClassExpression': {
            const scope = node.type === 'ClassExpression' ? node : enclosingBlock(ancestors)
            return scope && node.id ? [{ scope, names: [node.id.name] }] : []
        }
        case 'CatchClause':
            return node.param ? [{ scope: node, names: bindingNames(node.param) }] : []
        case 'VariableDeclaration': {
            const scope = node.kind === 'var' ? enclosingFunctionBody(ancestors) : enclosingBlock(ancestors)
            return scope ? [{ scope, names: node.declarations.flatMap(declaration => bindingNames(declaration.id)) }] : []
        }
        default:
            return []
    }
}

function enclosingBlock(ancestors: AnyNode[]): AnyNode | undefined {
    return [...ancestors].reverse().find(node =>
        node.type === 'BlockStatement' || node.type === 'StaticBlock' || node.type === 'SwitchStatement'
        || node.type === 'ForStatement' || node.type === 'ForOfStatement' || node.type === 'ForInStatement',
    )
}

function enclosingFunctionBody(ancestors: AnyNode[]): AnyNode | undefined {
    for (const node of [...ancestors].reverse()) {
        if (node.type === 'StaticBlock') {
            return node
        }
        if (node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression' || node.type === 'FunctionDeclaration') {
            return node.body
        }
    }
    return undefined
}

function bindingNames(pattern: Pattern): string[] {
    switch (pattern.type) {
        case 'Identifier':
            return [pattern.name]
        case 'AssignmentPattern':
            return bindingNames(pattern.left)
        case 'RestElement':
            return bindingNames(pattern.argument)
        case 'ArrayPattern':
            return pattern.elements.flatMap(element => element ? bindingNames(element) : [])
        case 'ObjectPattern':
            return pattern.properties.flatMap(property => bindingNames(property.type === 'Property' ? property.value : property.argument))
        case 'MemberExpression':
            return []
    }
}

export const flowExpressionUtil = { parse: parseExpression, remapReferences }

type ExpressionReference = { path: (string | undefined)[], direct: boolean, methodCall?: boolean, name: string, start: number, end: number, shorthand: boolean }
type ParsedExpression = { expression: string, references: ExpressionReference[], localNames: string[] }
type RemapParams = { parsed: ParsedExpression, stepNameMap: ReadonlyMap<string, string> }
type DeclarationParams = { node: AnyNode, ancestors: AnyNode[] }
type LocalDeclaration = { scope: AnyNode, names: string[] }
