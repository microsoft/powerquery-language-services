// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as PQP from "@microsoft/powerquery-parser";
import { Assert, ResultUtils } from "@microsoft/powerquery-parser";
import {
    AstXorNode,
    NodeIdMap,
    NodeIdMapUtils,
    TXorNode,
    XorNodeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";
import { Ast } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { TPowerQueryType } from "@microsoft/powerquery-parser/lib/powerquery-parser/language/type/type";

import { assertGetOrCreateNodeScope, NodeScope, ScopeById, ScopeItemKind, ScopeUtils, TScopeItem } from "../scope";
import { DefaultInspectionMaxDepthThreshold, ExternalTypeUtils, InspectionSettings, TraceUtils } from "../..";
import {
    DereferencedIdentifierExternal,
    DereferencedIdentifierKind,
    DereferencedIdentifierUndefined,
    TDereferencedIdentifier,
} from "././dereferencedIdentifier";
import { IdentifierReference, identifierReference, referenceScopeItem } from "../identifierReference";
import { InspectionTraceConstant } from "../../trace";

// Recursively dereference the identifier until it reaches either:
// - A recursive identifier which is not supported
// - A value node
// - An external type
// - Undefined
//
// Below some examples of dereferencing local identifiers with the recursive '@' prefix.
//
// Evaluates to: [key1 = 42, key2 = 42]
// let foo = 42 in [key1 = foo, key2 = @foo]
//
// Evaluates to: -1
// let
//   SomeFunction = (x as number) => -1,
//   Record = [SomeFunction = (x as number) => if x = 42 then 42 else SomeFunction(x + 1)]
// in
//   Record[SomeFunction](0)
//
// Evaluates to: 42
// let
//   SomeFunction = (x as number) => -1,
//   Record = [SomeFunction = (x as number) => if x = 42 then 42 else @SomeFunction(x + 1)]
// in
//   Record[SomeFunction](0)
export async function tryBuildDereferencedIdentifierPath(
    inspectionSettings: InspectionSettings,
    nodeIdMapCollection: NodeIdMap.Collection,
    xorNode: TXorNode,
    // Reuse caller-owned scope state when provided; otherwise own it for this request.
    scopeById: ScopeById = ScopeUtils.createScopeById(),
): Promise<PQP.Result<ReadonlyArray<TDereferencedIdentifier>, PQP.CommonError.CommonError>> {
    const trace: Trace = inspectionSettings.traceManager.entry(
        InspectionTraceConstant.InspectScope,
        tryBuildDereferencedIdentifierPath.name,
        inspectionSettings.initialCorrelationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    const updatedSettings: InspectionSettings = {
        ...inspectionSettings,
        initialCorrelationId: trace.id,
    };

    try {
        XorNodeUtils.assertIsIdentifier(xorNode);

        if (XorNodeUtils.isContext(xorNode)) {
            trace.exit({ [TraceConstant.IsThrowing]: true });

            throw new PQP.CommonError.InvariantError(`expected xorNode to be an identifier`, { xorNode });
        }

        const dereferenceResult: PQP.Result<
            ReadonlyArray<TDereferencedIdentifier>,
            PQP.CommonError.CommonError
        > = await dereferenceScopeItem(updatedSettings, nodeIdMapCollection, xorNode, scopeById);

        trace.exit();

        return dereferenceResult;
    } catch (caught: unknown) {
        Assert.isInstanceofError(caught);

        trace.exit();

        return ResultUtils.error(PQP.CommonError.ensureCommonError(caught, inspectionSettings.locale));
    }
}

async function dereferenceScopeItem(
    inspectionSettings: InspectionSettings,
    nodeIdMapCollection: NodeIdMap.Collection,
    identifierAstXorNode: AstXorNode<Ast.Identifier | Ast.IdentifierExpression>,
    scopeById: ScopeById,
): Promise<PQP.Result<ReadonlyArray<TDereferencedIdentifier>, PQP.CommonError.CommonError>> {
    const trace: Trace = inspectionSettings.traceManager.entry(
        InspectionTraceConstant.InspectScope,
        dereferenceScopeItem.name,
        inspectionSettings.initialCorrelationId,
        TraceUtils.xorNodeDetails(identifierAstXorNode),
    );

    const updatedSettings: InspectionSettings = {
        ...inspectionSettings,
        initialCorrelationId: trace.id,
    };

    const dereferencedPath: TDereferencedIdentifier[] = [];

    const initialNodeScope: NodeScope = await assertGetOrCreateNodeScope(
        updatedSettings,
        nodeIdMapCollection,
        updatedSettings.eachScopeById,
        identifierAstXorNode.node.id,
        scopeById,
    );

    let reference: IdentifierReference = identifierReference(identifierAstXorNode.node);
    let currentScopeItem: TScopeItem | undefined = referenceScopeItem(initialNodeScope, reference);

    if (currentScopeItem === undefined) {
        return onIdentifierNotInScope(dereferencedPath, identifierAstXorNode, trace, updatedSettings, reference);
    }

    const threshold: number =
        updatedSettings.maxDepthThreshold?.dereferencing ?? DefaultInspectionMaxDepthThreshold.dereferencing;

    const visitedNodeIds: Set<number> = new Set<number>();

    while (currentScopeItem.kind) {
        const currentXorNode: TXorNode = NodeIdMapUtils.assertXor(nodeIdMapCollection, currentScopeItem.nodeId);

        // Detect mutual recursion cycles (e.g. `let a = @b, b = @a`).
        // If we've already visited this scope item, treat it as a recursive reference.
        if (visitedNodeIds.has(currentScopeItem.nodeId)) {
            return onRecursiveIdentifierLiteral(dereferencedPath, currentXorNode, trace, reference.sourceSpelling);
        }

        if (visitedNodeIds.size >= threshold) {
            trace.exit({ [TraceConstant.IsThrowing]: true });
            throw new PQP.CommonError.MaxDepthReachedError(threshold, updatedSettings.locale);
        }

        visitedNodeIds.add(currentScopeItem.nodeId);

        switch (currentScopeItem.kind) {
            case ScopeItemKind.LetVariable:
            case ScopeItemKind.RecordField:
            case ScopeItemKind.SectionMember:
                {
                    const potentialDereference: TXorNode | undefined = currentScopeItem.value;

                    // Most commonly happens when a variable has yet to be defined,
                    // for example, a context node for a RecordExpression `[let foo = 1, bar = |`
                    if (potentialDereference === undefined) {
                        return onIdentifierNotInScope(
                            dereferencedPath,
                            currentXorNode,
                            trace,
                            updatedSettings,
                            reference,
                        );
                    }

                    // It's referencing another identifier
                    if (
                        XorNodeUtils.isAstChecked<Ast.Identifier | Ast.IdentifierExpression>(potentialDereference, [
                            Ast.NodeKind.Identifier,
                            Ast.NodeKind.IdentifierExpression,
                        ])
                    ) {
                        reference = identifierReference(potentialDereference.node);

                        // If it's a non-recursive dereference
                        if (!currentScopeItem.isRecursive) {
                            // Generate the scope for the next dereference (if needed)
                            // eslint-disable-next-line no-await-in-loop
                            const nodeScope: NodeScope = await assertGetOrCreateNodeScope(
                                updatedSettings,
                                nodeIdMapCollection,
                                updatedSettings.eachScopeById,
                                potentialDereference.node.id,
                                scopeById,
                            );

                            const nextScopeItem: TScopeItem | undefined = referenceScopeItem(nodeScope, reference);

                            if (nextScopeItem === undefined) {
                                return onIdentifierNotInScope(
                                    dereferencedPath,
                                    currentXorNode,
                                    trace,
                                    updatedSettings,
                                    reference,
                                );
                            }

                            dereferencedPath.push({
                                kind: DereferencedIdentifierKind.InScopeDereference,
                                xorNode: currentXorNode,
                                identifierLiteral: reference.sourceSpelling,
                                nextScopeItem,
                            });

                            currentScopeItem = nextScopeItem;
                        }
                        // Else if it's a recursive scopeItem and we ARE looking for a recursive scopeItem,
                        // then we're done.
                        else if (reference.isInclusive) {
                            return onRecursiveIdentifierLiteral(
                                dereferencedPath,
                                currentXorNode,
                                trace,
                                reference.sourceSpelling,
                            );
                        }
                        // Else it's a recursive scopeItem and we ARE NOT looking for a recursive scopeItem,
                        // then look up the ancestry chain for a non-recursive scopeItem of the same name.
                        else {
                            const ancestoryScopeItem: TScopeItem | undefined = findNonRecursiveScopeItemInAncestors(
                                nodeIdMapCollection,
                                scopeById,
                                reference,
                                currentXorNode.node.id,
                            );

                            if (ancestoryScopeItem === undefined) {
                                return onIdentifierNotInScope(
                                    dereferencedPath,
                                    currentXorNode,
                                    trace,
                                    updatedSettings,
                                    reference,
                                );
                            }

                            currentScopeItem = ancestoryScopeItem;
                        }
                    } else {
                        return onInScopeValue(dereferencedPath, currentXorNode, trace, currentScopeItem);
                    }
                }

                break;

            case ScopeItemKind.Each:
                return onInScopeValue(dereferencedPath, currentXorNode, trace, currentScopeItem);

            case ScopeItemKind.Parameter:
                return onInScopeValue(dereferencedPath, currentXorNode, trace, currentScopeItem);

            case ScopeItemKind.Undefined:
                dereferencedPath.push({
                    kind: DereferencedIdentifierKind.Undefined,
                    identifierLiteral: reference.sourceSpelling,
                    xorNode: currentXorNode,
                });

                trace.exit();

                return ResultUtils.ok(dereferencedPath);

            default:
                throw Assert.isNever(currentScopeItem);
        }
    }

    trace.exit();

    return ResultUtils.ok(dereferencedPath);
}

// Sometimes in the scope of a lower node (e.g. a leaf node) there's a scopeItem that matches the
// identifier literal we're looking for, but it's marked as recursive.
// In that case we want to look up the tree to see if there's a non-recursive scopeItem of the same name further up.
function findNonRecursiveScopeItemInAncestors(
    nodeIdMapCollection: NodeIdMap.Collection,
    scopeById: ScopeById,
    reference: IdentifierReference,
    initialNodeId: number,
): TScopeItem | undefined {
    let currentNodeId: number | undefined = nodeIdMapCollection.parentIdById.get(initialNodeId);

    while (currentNodeId) {
        const scopeItem: TScopeItem | undefined = referenceScopeItem(scopeById.scopes.get(currentNodeId), reference);

        if (scopeItem && !scopeItem.isRecursive) {
            return scopeItem;
        }

        currentNodeId = nodeIdMapCollection.parentIdById.get(currentNodeId);
    }

    return undefined;
}

// Validates whether an unknown identifier is an externally defined type (e.g. a built-in function)
function onIdentifierNotInScope(
    dereferencePath: TDereferencedIdentifier[],
    xorNode: TXorNode,
    trace: Trace,
    inspectionSettings: InspectionSettings,
    reference: IdentifierReference,
): PQP.Result<TDereferencedIdentifier[], PQP.CommonError.CommonError> {
    const { sourceSpelling: identifierLiteral, libraryKey: lookupKey }: IdentifierReference = reference;

    const externalType: TPowerQueryType | undefined =
        lookupKey === undefined
            ? undefined
            : inspectionSettings.library.externalTypeResolver(ExternalTypeUtils.valueTypeRequest(lookupKey));

    const finalPath: DereferencedIdentifierExternal | DereferencedIdentifierUndefined =
        externalType && lookupKey !== undefined
            ? {
                  kind: DereferencedIdentifierKind.External,
                  xorNode,
                  identifierLiteral,
                  lookupKey,
                  type: externalType,
              }
            : {
                  kind: DereferencedIdentifierKind.Undefined,
                  xorNode,
                  identifierLiteral,
              };

    dereferencePath.push(finalPath);

    trace.exit({ [TraceConstant.Result]: finalPath });

    return ResultUtils.ok(dereferencePath);
}

function onInScopeValue(
    dereferencePath: TDereferencedIdentifier[],
    xorNode: TXorNode,
    trace: Trace,
    scopeItem: TScopeItem,
): PQP.Result<ReadonlyArray<TDereferencedIdentifier>, PQP.CommonError.CommonError> {
    dereferencePath.push({
        kind: DereferencedIdentifierKind.InScopeValue,
        xorNode,
        scopeItem,
    });

    trace.exit();

    return ResultUtils.ok(dereferencePath);
}

function onRecursiveIdentifierLiteral(
    dereferencePath: TDereferencedIdentifier[],
    xorNode: TXorNode,
    trace: Trace,
    identifierLiteral: string,
): PQP.Result<ReadonlyArray<TDereferencedIdentifier>, PQP.CommonError.CommonError> {
    dereferencePath.push({
        kind: DereferencedIdentifierKind.Recursive,
        xorNode,
        identifierLiteral,
    });

    trace.exit();

    return ResultUtils.ok(dereferencePath);
}
