// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.
import * as PQP from "@microsoft/powerquery-parser";
import {
    Ast,
    AstUtils,
    IdentifierUtils,
    NormalizedIdentifier,
    ParsedIdentifier,
    Type,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import {
    AstNodeById,
    ParentIdById,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/parser/nodeIdMap/nodeIdMap";
import {
    EachExpression,
    FunctionExpression,
    LetExpression,
    RecordExpression,
    RecordLiteral,
    SectionMember,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language/ast/ast";
import { NodeIdMap, NodeIdMapUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";

import {
    EachScopeItem,
    LetVariableScopeItem,
    NodeScope,
    ParameterScopeItem,
    RecordFieldScopeItem,
    ScopeById,
    ScopeItemKind,
    ScopeItemTypeGroup,
    ScopeItemTypeResolver,
    ScopeMap,
    ScopeTypeByKey,
    SectionMemberScopeItem,
    TScopeItem,
    UndefinedScopeItem,
} from "./scope";
import { scopeMapEntries, scopeMapGet, scopeMapGetIdentifier, scopeMapGetKey } from "./scopeBindingsUtils";

export * from "./scope";
export * from "./scopeInspection";

export interface ScopeBinding {
    readonly normalizedKey: NormalizedIdentifier;
    readonly item: TScopeItem;
}

export function createScopeById(): ScopeById {
    return { scopes: new Map(), inspectedNodes: new WeakSet() };
}

export function setScopeById(state: ScopeById, nodeId: number, scope: NodeScope): void {
    const previous: NodeScope | undefined = state.scopes.get(nodeId);

    // Adding new scopes is normal inspection work; replacing one invalidates completion.
    if (previous !== undefined && previous !== scope) {
        state.inspectedNodes = new WeakSet();
    }

    state.scopes.set(nodeId, scope);
}

export function deleteScopeById(state: ScopeById, nodeId: number): boolean {
    const deleted: boolean = state.scopes.delete(nodeId);

    if (deleted) {
        state.inspectedNodes = new WeakSet();
    }

    return deleted;
}

export function clearScopeById(state: ScopeById): void {
    state.scopes.clear();
    state.inspectedNodes = new WeakSet();
}

export function emptyScopeTypeByKey(): ScopeTypeByKey {
    return createScopeTypeByKey(
        {
            createdForNodeId: undefined,
            scopeItemByKey: new Map(),
        },
        (_scopeItem: TScopeItem) => Promise.resolve(Type.AnyInstance),
    );
}

// Keep the full scope available while resolving and retaining only the types callers request.
export function createScopeTypeByKey(nodeScope: NodeScope, resolver: ScopeItemTypeResolver): ScopeTypeByKey {
    return { nodeScope, resolver, resolved: new Map() };
}

const resolvedTypesByScope: WeakMap<ScopeTypeByKey, Map<number, Type.TPowerQueryType>> = new WeakMap();

function resolvedTypesByNodeId(state: ScopeTypeByKey): Map<number, Type.TPowerQueryType> {
    let resolved: Map<number, Type.TPowerQueryType> | undefined = resolvedTypesByScope.get(state);

    if (resolved === undefined) {
        resolved = new Map();
        resolvedTypesByScope.set(state, resolved);
    }

    return resolved;
}

export async function resolveType(state: ScopeTypeByKey, spelling: string): Promise<Type.TPowerQueryType | undefined> {
    const parsed: ParsedIdentifier.TParsedIdentifier = IdentifierUtils.parseIdentifier(spelling, {
        context: ParsedIdentifier.IdentifierContext.Reference,
    });

    const key: NormalizedIdentifier | undefined = IdentifierUtils.getNormalizedIdentifier(parsed);

    return key === undefined ? undefined : await resolveTypeByKey(state, key, parsed.isInclusive);
}

export async function resolveTypeByKey(
    state: ScopeTypeByKey,
    normalizedKey: NormalizedIdentifier,
    inclusive: boolean,
): Promise<Type.TPowerQueryType | undefined> {
    const scope: ScopeMap<TScopeItem> = state.nodeScope.scopeItemByKey;
    const scopeItem: TScopeItem | undefined = scopeMapGetKey(scope, normalizedKey, inclusive);

    if (scopeItem === undefined) {
        return undefined;
    }

    const resolved: Map<number, Type.TPowerQueryType> = resolvedTypesByNodeId(state);
    const type: Type.TPowerQueryType = resolved.get(scopeItem.nodeId) ?? (await state.resolver(scopeItem));
    resolved.set(scopeItem.nodeId, type);

    // The bulk map represents ordinary lookup; an inclusive lookup may select a different binding.
    if (!inclusive || scopeMapGetKey(scope, normalizedKey) === scopeItem) {
        state.resolved.set(normalizedKey, type);
    }

    return type;
}

export async function resolveAll(
    state: ScopeTypeByKey,
): Promise<ReadonlyMap<NormalizedIdentifier, Type.TPowerQueryType>> {
    // Inspect each unresolved syntax node once: concurrent alias resolution can appear
    // recursive to the type inspector's cycle detector.
    const groupsByNodeId: Map<number, ScopeItemTypeGroup> = new Map();
    const resolved: Map<number, Type.TPowerQueryType> = resolvedTypesByNodeId(state);

    for (const [key, scopeItem] of scopeMapEntries(state.nodeScope.scopeItemByKey)) {
        const cached: Type.TPowerQueryType | undefined = resolved.get(scopeItem.nodeId);

        if (cached !== undefined) {
            state.resolved.set(key, cached);
        } else {
            const existing: ScopeItemTypeGroup | undefined = groupsByNodeId.get(scopeItem.nodeId);

            if (existing) {
                existing.keys.push(key);
            } else {
                groupsByNodeId.set(scopeItem.nodeId, { scopeItem, keys: [key] });
            }
        }
    }

    const resolvedGroups: [ScopeItemTypeGroup, Type.TPowerQueryType][] = await Promise.all(
        Array.from(
            groupsByNodeId.values(),
            async (group: ScopeItemTypeGroup): Promise<[ScopeItemTypeGroup, Type.TPowerQueryType]> => [
                group,
                await state.resolver(group.scopeItem),
            ],
        ),
    );

    for (const [group, type] of resolvedGroups) {
        resolved.set(group.scopeItem.nodeId, type);

        for (const key of group.keys) {
            state.resolved.set(key, type);
        }
    }

    return state.resolved;
}

export function assertGetScopeItemChecked<T extends TScopeItem>(nodeScope: NodeScope, key: string, kind: T["kind"]): T {
    const scopeItem: T | undefined = getScopeItemChecked(nodeScope, key, kind);

    if (scopeItem === undefined) {
        throw new PQP.CommonError.InvariantError(`expected a '${kind}' scope item with key '${key}'`);
    }

    return scopeItem;
}

export function isEach(value: TScopeItem | undefined): value is EachScopeItem {
    return value?.kind === ScopeItemKind.Each;
}

export function isLetVariable(value: TScopeItem | undefined): value is LetVariableScopeItem {
    return value?.kind === ScopeItemKind.LetVariable;
}

export function isParameter(value: TScopeItem | undefined): value is ParameterScopeItem {
    return value?.kind === ScopeItemKind.Parameter;
}

export function isRecordField(value: TScopeItem | undefined): value is RecordFieldScopeItem {
    return value?.kind === ScopeItemKind.RecordField;
}

export function isSectionMember(value: TScopeItem | undefined): value is SectionMemberScopeItem {
    return value?.kind === ScopeItemKind.SectionMember;
}

export function isUndefined(value: TScopeItem | undefined): value is UndefinedScopeItem {
    return value?.kind === ScopeItemKind.Undefined;
}

export function getScopeItemChecked<T extends TScopeItem>(
    nodeScope: NodeScope,
    key: string,
    kind: T["kind"],
): T | undefined {
    const scopeItem: TScopeItem | undefined = scopeMapGet(nodeScope.scopeItemByKey, key);

    if (scopeItem?.kind !== kind) {
        return undefined;
    }

    return scopeItem as T;
}

export function findScopeItemByLiteral(
    nodeScope: NodeScope | undefined,
    literalString: string,
): TScopeItem | undefined {
    return nodeScope === undefined ? undefined : scopeMapGet(nodeScope.scopeItemByKey, literalString);
}

export function findScopeItemByIdentifier(
    nodeScope: NodeScope | undefined,
    identifier: ParsedIdentifier.TParsedIdentifier,
): TScopeItem | undefined {
    return nodeScope === undefined ? undefined : scopeMapGetIdentifier(nodeScope.scopeItemByKey, identifier);
}

// Ordinary references can also be corrected to an explicitly recursive reference.
export function* scopeSuggestionEntries(
    scope: ScopeMap<TScopeItem>,
    inclusive: boolean,
): IterableIterator<[NormalizedIdentifier, TScopeItem]> {
    yield* scopeMapEntries(scope, inclusive);

    if (!inclusive) {
        for (const entry of scopeMapEntries(scope, true)) {
            if (entry[1].isRecursive) {
                yield entry;
            }
        }
    }
}

export function scopeItemReferenceSpelling({ normalizedKey, item }: ScopeBinding, inclusive: boolean): string {
    const spelling: string = IdentifierUtils.formatReference(normalizedKey, scopeCreatorIdentifier(item)?.literal);

    return inclusive ? `@${spelling}` : spelling;
}

export function parseScopeReference(
    collection: NodeIdMap.Collection,
    node: Ast.Identifier,
): ParsedIdentifier.TParsedIdentifier {
    const expression: Ast.IdentifierExpression | undefined = NodeIdMapUtils.parentAstChecked<Ast.IdentifierExpression>(
        collection,
        node.id,
        Ast.NodeKind.IdentifierExpression,
    );

    return IdentifierUtils.parseIdentifier(AstUtils.getIdentifierLiteral(expression ?? node), {
        context: ParsedIdentifier.IdentifierContext.Reference,
    });
}

export function identifierReferencesById(
    collection: NodeIdMap.Collection,
    declaration: Ast.Identifier | Ast.GeneralizedIdentifier,
    candidates: ReadonlyArray<Ast.Identifier | Ast.GeneralizedIdentifier>,
): ReadonlyMap<number, ParsedIdentifier.TParsedIdentifier> {
    const key: NormalizedIdentifier | undefined = declarationKey(declaration);
    const references: Map<number, ParsedIdentifier.TParsedIdentifier> = new Map();

    for (const candidate of candidates) {
        const parsed: ParsedIdentifier.TParsedIdentifier | undefined = matchingReference(collection, candidate, key);

        if (parsed !== undefined) {
            references.set(candidate.id, parsed);
        }
    }

    return references;
}

function declarationKey(declaration: Ast.Identifier | Ast.GeneralizedIdentifier): NormalizedIdentifier | undefined {
    return IdentifierUtils.getNormalizedIdentifier(
        IdentifierUtils.parseIdentifier(declaration.literal, {
            context:
                declaration.kind === Ast.NodeKind.GeneralizedIdentifier
                    ? ParsedIdentifier.IdentifierContext.FieldName
                    : ParsedIdentifier.IdentifierContext.LetBinding,
        }),
    );
}

function matchingReference(
    collection: NodeIdMap.Collection,
    candidate: Ast.TNode | undefined,
    key: NormalizedIdentifier | undefined,
): ParsedIdentifier.TParsedIdentifier | undefined {
    if (
        key === undefined ||
        candidate?.kind !== Ast.NodeKind.Identifier ||
        candidate.identifierContextKind !== Ast.IdentifierContextKind.Value
    ) {
        return undefined;
    }

    const parsed: ParsedIdentifier.TParsedIdentifier = parseScopeReference(collection, candidate);

    return IdentifierUtils.getNormalizedIdentifier(parsed) === key ? parsed : undefined;
}

export async function collectAllIdentifiersBeneath(
    collection: NodeIdMap.Collection,
    declaration: Ast.Identifier | Ast.GeneralizedIdentifier,
    resolveScope: (id: number) => Promise<NodeScope | undefined>,
): Promise<Array<Ast.Identifier | Ast.GeneralizedIdentifier>> {
    const entry: Ast.TNode | undefined = findDirectUpperScopeExpression(collection, declaration.id);

    if (entry === undefined) {
        return [];
    }

    const key: NormalizedIdentifier | undefined = declarationKey(declaration);
    type Match = [Ast.Identifier | Ast.GeneralizedIdentifier, ParsedIdentifier.TParsedIdentifier | undefined];
    const matches: Match[] = [];

    let tier: ReadonlyArray<number> = collection.childIdsById.get(entry.id) ?? [];

    while (tier.length > 0) {
        const next: number[] = [];

        for (const id of tier) {
            const candidate: Ast.TNode | undefined = collection.astNodeById.get(id);

            if (candidate?.kind === Ast.NodeKind.Identifier || candidate?.kind === Ast.NodeKind.GeneralizedIdentifier) {
                const reference: ParsedIdentifier.TParsedIdentifier | undefined = matchingReference(
                    collection,
                    candidate,
                    key,
                );

                if (reference !== undefined || candidate.id === declaration.id) {
                    matches.push([candidate, reference]);
                }
            }

            for (const child of collection.childIdsById.get(id) ?? []) {
                next.push(child);
            }
        }

        tier = next;
    }

    const resolved: Array<Ast.Identifier | Ast.GeneralizedIdentifier | undefined> = await Promise.all(
        matches.map(async ([candidate, reference]: Match) => {
            if (reference !== undefined) {
                const scope: NodeScope | undefined = await resolveScope(candidate.id);

                return scopeCreatorIdentifier(findScopeItemByIdentifier(scope, reference))?.id === declaration.id
                    ? candidate
                    : undefined;
            }

            if (candidate.kind === Ast.NodeKind.GeneralizedIdentifier) {
                await resolveScope(candidate.id);

                return candidate;
            }

            return candidate.identifierContextKind === Ast.IdentifierContextKind.Key ||
                candidate.identifierContextKind === Ast.IdentifierContextKind.Parameter
                ? candidate
                : undefined;
        }),
    );

    return resolved.filter((match: Ast.Identifier | Ast.GeneralizedIdentifier | undefined) => match !== undefined);
}

export function scopeCreatorIdentifier(
    scopeItem: TScopeItem | undefined,
): Ast.Identifier | Ast.GeneralizedIdentifier | undefined {
    if (!scopeItem) {
        return undefined;
    }

    switch (scopeItem.kind) {
        case ScopeItemKind.Each:
        case ScopeItemKind.Undefined:
            return undefined;

        case ScopeItemKind.LetVariable:
        case ScopeItemKind.RecordField:
        case ScopeItemKind.SectionMember:
            return scopeItem.key;

        case ScopeItemKind.Parameter:
            return scopeItem.name;

        default:
            throw PQP.Assert.isNever(scopeItem);
    }
}

export function findDirectUpperScopeExpression(
    nodeIdMapCollection: NodeIdMap.Collection,
    nodeId: number,
): EachExpression | FunctionExpression | LetExpression | RecordExpression | RecordLiteral | SectionMember | undefined {
    const astNodeById: AstNodeById = nodeIdMapCollection.astNodeById;
    const parentIdById: ParentIdById = nodeIdMapCollection.parentIdById;

    let currentNode: Ast.TNode | undefined = astNodeById.get(nodeId);

    while (
        currentNode &&
        currentNode.kind !== Ast.NodeKind.EachExpression &&
        currentNode.kind !== Ast.NodeKind.FunctionExpression &&
        currentNode.kind !== Ast.NodeKind.LetExpression &&
        currentNode.kind !== Ast.NodeKind.RecordExpression &&
        currentNode.kind !== Ast.NodeKind.RecordLiteral &&
        currentNode.kind !== Ast.NodeKind.SectionMember
    ) {
        const currentParentId: number = parentIdById.get(currentNode.id) || -1;
        currentNode = astNodeById.get(currentParentId);
    }

    return currentNode;
}
