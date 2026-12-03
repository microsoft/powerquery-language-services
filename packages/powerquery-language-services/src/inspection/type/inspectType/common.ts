// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as PQP from "@microsoft/powerquery-parser";
import { Assert, ResultUtils } from "@microsoft/powerquery-parser";
import { Ast, Type, TypeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";
import { TXorNode } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";

import { DefaultInspectionMaxDepthThreshold, Inspection, InspectionTraceConstant, TraceUtils } from "../../..";
import { InspectTypeState, InspectTypeStateUtils } from "./inspectTypeState";
import { NodeScope, ParameterScopeItem, ScopeItemKind, tryNodeScope, TScopeItem } from "../../scope";
import { inspectTypeAsExpression } from "./inspectTypeAsExpression";
import { inspectTypeConstant } from "./inspectTypeConstant";
import { inspectTypeEachExpression } from "./inspectTypeEachExpression";
import { inspectTypeErrorHandlingExpression } from "./inspectTypeErrorHandlingExpression";
import { inspectTypeFieldProjection } from "./inspectTypeField/inspectTypeFieldProjection";
import { inspectTypeFieldSelector } from "./inspectTypeField/inspectTypeFieldSelector";
import { inspectTypeFieldSpecification } from "./inspectTypeFieldSpecification";
import { inspectTypeFunctionExpression } from "./inspectTypeFunctionExpression";
import { inspectTypeFunctionType } from "./inspectTypeFunctionType";
import { inspectTypeIdentifier } from "./inspectTypeIdentifier";
import { inspectTypeIdentifierExpression } from "./inspectTypeIdentifierExpression";
import { inspectTypeIfExpression } from "./inspectTypeIfExpression";
import { inspectTypeInvokeExpression } from "./inspectTypeInvokeExpression";
import { inspectTypeIsExpression } from "./inspectTypeIsExpression";
import { inspectTypeItemAccessExpression } from "./inspectTypeItemAccessExpression";
import { inspectTypeList } from "./inspectTypeList";
import { inspectTypeListType } from "./inspectTypeListType";
import { inspectTypeLiteralExpression } from "./inspectTypeLiteralExpression";
import { inspectTypeNullCoalescingExpression } from "./inspectTypeNullCoalescingExpression";
import { inspectTypeParameter } from "./inspectTypeParameter";
import { inspectTypePrimitiveType } from "./inspectTypePrimitiveType";
import { inspectTypeRangeExpression } from "./inspectTypeRangeExpression";
import { inspectTypeRecord } from "./inspectTypeRecord";
import { inspectTypeRecordType } from "./inspectTypeRecordType";
import { inspectTypeRecursivePrimaryExpression } from "./inspectTypeRecursivePrimaryExpression";
import { inspectTypeTableType } from "./inspectTypeTableType";
import { inspectTypeTBinOpExpression } from "./inspectTypeTBinOpExpression";
import { inspectTypeUnaryExpression } from "./inspectTypeUnaryExpression";
import { TDereferencedIdentifier } from "../../dereferencedIdentifier";
import { tryBuildDereferencedIdentifierPath } from "../../dereferencedIdentifier/dereferencedIdentifierUtils";
import { TypeStrategy } from "../../../inspectionSettings";

// Recursively flattens all AnyUnion.unionedTypePairs into a single array,
// maps each entry into a boolean,
// then calls all(...) on the mapped values.
export function allForAnyUnion(anyUnion: Type.AnyUnion, predicate: (type: Type.TPowerQueryType) => boolean): boolean {
    return (
        anyUnion.unionedTypePairs
            .map((type: Type.TPowerQueryType) =>
                type.extendedKind === Type.ExtendedTypeKind.AnyUnion
                    ? allForAnyUnion(type, predicate)
                    : predicate(type),
            )
            .indexOf(false) === -1
    );
}

export async function assertGetOrCreateNodeScope(
    state: InspectTypeState,
    nodeId: number,
    correlationId: number | undefined,
): Promise<NodeScope> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectScope,
        assertGetOrCreateNodeScope.name,
        correlationId,
    );

    state.cancellationToken?.throwIfCancelled();

    const triedGetOrCreateScope: Inspection.TriedNodeScope = await getOrCreateScope(state, nodeId, trace.id);

    if (ResultUtils.isError(triedGetOrCreateScope)) {
        trace.exit({ [TraceConstant.IsThrowing]: true });

        throw triedGetOrCreateScope.error;
    }

    trace.exit();

    return Assert.asDefined(triedGetOrCreateScope.value);
}

export async function getOrCreateScope(
    state: InspectTypeState,
    nodeId: number,
    correlationId: number | undefined,
): Promise<Inspection.TriedNodeScope> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectScope,
        getOrCreateScope.name,
        correlationId,
    );

    const updatedState: InspectTypeState = {
        ...state,
        initialCorrelationId: trace.id,
    };

    state.cancellationToken?.throwIfCancelled();

    const result: Inspection.TriedNodeScope = await tryNodeScope(
        updatedState,
        state.nodeIdMapCollection,
        state.eachScopeById,
        nodeId,
        state.scopeById,
    );

    trace.exit();

    return result;
}

export async function getOrCreateScopeItemType(
    state: InspectTypeState,
    scopeItem: TScopeItem,
): Promise<Type.TPowerQueryType> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectScopeItem,
        getOrCreateScopeItemType.name,
        state.initialCorrelationId,
    );

    const nodeId: number = scopeItem.nodeId;
    const type: Type.TPowerQueryType | undefined = cachedType(state, nodeId);

    if (type !== undefined) {
        trace.exit({ cacheHit: true });

        return type;
    }

    // Re-entering a binding before its value is available is an evaluation error.
    if (state.computingNodeIds.has(nodeId)) {
        state.cycleDependencies?.add(nodeId);
        trace.exit({ cycleBroken: true });

        return state.typeStrategy === TypeStrategy.Extended && !isDeferredBinding(state, nodeId)
            ? Type.NoneInstance
            : Type.AnyInstance;
    }

    state.computingNodeIds.add(nodeId);

    try {
        return await inspectScopeItem(state, scopeItem, trace.id);
    } finally {
        finishComputingType(state, nodeId);
        trace.exit();
    }
}

// Reuse a cycle-dependent type only in the same forcing context: a provisional reference to `a` in `[next = a]`
// cannot be reused as though `a` were forced directly.
function cachedType(state: InspectTypeState, nodeId: number): Type.TPowerQueryType | undefined {
    const type: Type.TPowerQueryType | undefined = state.typeById.get(nodeId);
    const dependencies: ReadonlyMap<number, boolean> | undefined = state.cachedCycleDependencies.get(nodeId);

    if (type !== undefined && dependencies !== undefined) {
        for (const [binding, deferred] of dependencies) {
            if (deferred !== isDeferredBinding(state, binding)) {
                return undefined;
            }
        }

        for (const binding of dependencies.keys()) {
            state.cycleDependencies?.add(binding);
        }
    }

    return type;
}

// Tell a delayed reference (`next = a` in `let a = [next = a] in a`) from forcing an active binding directly.
function isDeferredBinding(state: InspectTypeState, binding: number): boolean {
    return state.deferredBindings?.has(binding) ?? false;
}

// Inspect lazy contents without forcing their active outer bindings: `let a = [next = a] in a` constructs a record.
function inspectDeferredValues(state: InspectTypeState): InspectTypeState {
    return state.computingNodeIds.size === 0 ? state : { ...state, deferredBindings: new Set(state.computingNodeIds) };
}

// Expire assumptions made while a binding was active: after constructing `a = [next = a]`, later access to
// `a[next]` must not reuse a provisional type obtained while `a` was still being constructed.
export function finishComputingType(state: InspectTypeState, binding: number): void {
    state.computingNodeIds.delete(binding);

    // Provisional types must not outlive the cycle guard that supplied their approximation.
    for (const [nodeId, dependencies] of state.cachedCycleDependencies) {
        if (dependencies.has(binding)) {
            state.cachedCycleDependencies.delete(nodeId);
            state.typeById.delete(nodeId);
        }
    }
}

export async function inspectScopeItem(
    state: InspectTypeState,
    scopeItem: TScopeItem,
    correlationId: number | undefined,
): Promise<Type.TPowerQueryType> {
    state.cancellationToken?.throwIfCancelled();

    switch (scopeItem.kind) {
        case ScopeItemKind.LetVariable:
        case ScopeItemKind.RecordField:
        case ScopeItemKind.SectionMember:
            return scopeItem.value === undefined
                ? Type.AnyInstance
                : await inspectXor(state, scopeItem.value, correlationId);

        case ScopeItemKind.Each:
            return await inspectXor(state, scopeItem.eachExpression, correlationId);

        case ScopeItemKind.Parameter: {
            if (scopeItem.annotation === undefined) {
                return createParameterType(scopeItem);
            }

            const parameterType: Type.TPrimitiveType = await inspectParameterAnnotation(
                state,
                scopeItem.annotation,
                correlationId,
            );

            return {
                ...parameterType,
                isNullable: parameterType.isNullable || scopeItem.isOptional,
            };
        }

        case ScopeItemKind.Undefined:
            return Type.AnyInstance;

        default:
            throw Assert.isNever(scopeItem);
    }
}

export async function inspectTypeFromChildAttributeIndex(
    state: InspectTypeState,
    parentXorNode: TXorNode,
    attributeIndex: number,
    correlationId: number | undefined,
): Promise<Type.TPowerQueryType> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        inspectTypeFromChildAttributeIndex.name,
        correlationId,
        TraceUtils.xorNodeDetails(parentXorNode),
    );

    state.cancellationToken?.throwIfCancelled();

    const xorNode: TXorNode | undefined = PQP.Parser.NodeIdMapUtils.nthChildXor(
        state.nodeIdMapCollection,
        parentXorNode.node.id,
        attributeIndex,
    );

    const result: Type.TPowerQueryType =
        xorNode !== undefined ? await inspectXor(state, xorNode, trace.id) : Type.UnknownInstance;

    trace.exit();

    return result;
}

export async function inspectXor(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<Type.TPowerQueryType> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        inspectXor.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    state.cancellationToken?.throwIfCancelled();

    const xorNodeId: number = xorNode.node.id;
    const cached: Type.TPowerQueryType | undefined = cachedType(state, xorNodeId);

    if (cached !== undefined) {
        trace.exit();

        return Promise.resolve(cached);
    }

    const depth: number = state.typeResolutionDepth + 1;

    const threshold: number =
        state.maxDepthThreshold?.typeResolution ?? DefaultInspectionMaxDepthThreshold.typeResolution;

    if (depth > threshold) {
        trace.exit({ [TraceConstant.IsThrowing]: true });
        throw new PQP.CommonError.MaxDepthReachedError(threshold, state.locale);
    }

    const cycleDependencies: Set<number> = new Set();
    const nestedState: InspectTypeState = { ...state, typeResolutionDepth: depth, cycleDependencies };
    let result: Type.TPowerQueryType;

    switch (xorNode.node.kind) {
        case Ast.NodeKind.ArrayWrapper:
        case Ast.NodeKind.FieldSpecificationList:
        case Ast.NodeKind.GeneralizedIdentifier:
        case Ast.NodeKind.GeneralizedIdentifierPairedAnyLiteral:
        case Ast.NodeKind.GeneralizedIdentifierPairedExpression:
        case Ast.NodeKind.IdentifierPairedExpression:
        case Ast.NodeKind.ParameterList:
        case Ast.NodeKind.Section:
            trace.exit();

            return Promise.resolve(Type.NotApplicableInstance);

        case Ast.NodeKind.AsType:
        case Ast.NodeKind.AsNullablePrimitiveType:
        case Ast.NodeKind.CatchExpression:
        case Ast.NodeKind.FieldTypeSpecification:
        case Ast.NodeKind.OtherwiseExpression:
        case Ast.NodeKind.ParenthesizedExpression:
        case Ast.NodeKind.TypePrimaryType:
            result = await inspectTypeFromChildAttributeIndex(nestedState, xorNode, 1, trace.id);
            break;

        case Ast.NodeKind.ArithmeticExpression:
        case Ast.NodeKind.EqualityExpression:
        case Ast.NodeKind.LogicalExpression:
        case Ast.NodeKind.RelationalExpression:
            result = await inspectTypeTBinOpExpression(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.AsExpression:
            result = await inspectTypeAsExpression(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.SectionMember:
            result = await inspectTypeFromChildAttributeIndex(nestedState, xorNode, 2, trace.id);
            break;

        case Ast.NodeKind.Csv:
        case Ast.NodeKind.MetadataExpression:
            result = await inspectTypeFromChildAttributeIndex(nestedState, xorNode, 0, trace.id);
            break;

        case Ast.NodeKind.ListExpression:
        case Ast.NodeKind.ListLiteral:
            result = await inspectTypeList(inspectDeferredValues(nestedState), xorNode, trace.id);
            break;

        case Ast.NodeKind.NullableType:
        case Ast.NodeKind.NullablePrimitiveType:
            result = {
                ...(await inspectTypeFromChildAttributeIndex(nestedState, xorNode, 1, trace.id)),
                isNullable: true,
            };

            break;

        case Ast.NodeKind.RecordLiteral:
        case Ast.NodeKind.RecordExpression:
            result = await inspectTypeRecord(inspectDeferredValues(nestedState), xorNode, trace.id);
            break;

        // Error expressions never return a value — they always throw.
        case Ast.NodeKind.ErrorRaisingExpression:
            result = Type.NoneInstance;
            break;

        case Ast.NodeKind.Constant:
            result = inspectTypeConstant(xorNode);
            break;

        case Ast.NodeKind.EachExpression:
            result = await inspectTypeEachExpression(inspectDeferredValues(nestedState), xorNode, trace.id);
            break;

        case Ast.NodeKind.ErrorHandlingExpression:
            result = await inspectTypeErrorHandlingExpression(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.FieldProjection:
            result = await inspectTypeFieldProjection(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.FieldSelector:
            result = await inspectTypeFieldSelector(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.FieldSpecification:
            result = await inspectTypeFieldSpecification(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.FunctionExpression:
            result = await inspectTypeFunctionExpression(inspectDeferredValues(nestedState), xorNode, trace.id);
            break;

        case Ast.NodeKind.FunctionType:
            result = await inspectTypeFunctionType(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.Identifier:
            result = await inspectTypeIdentifier(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.IdentifierExpression:
            result = await inspectTypeIdentifierExpression(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.IfExpression:
            result = await inspectTypeIfExpression(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.IsExpression:
            result = await inspectTypeIsExpression(state, xorNode, trace.id);
            break;

        case Ast.NodeKind.InvokeExpression:
            result = await inspectTypeInvokeExpression(nestedState, xorNode, trace.id);

            // Widening a logical literal alone would let `call() or true` erase a possible call error.
            if (state.typeStrategy === TypeStrategy.Extended && result.kind === Type.TypeKind.Logical) {
                result = TypeUtils.anyUnion(
                    [TypeUtils.primitiveType(result.isNullable, Type.TypeKind.Logical), Type.NoneInstance],
                    state.traceManager,
                    trace.id,
                );
            }

            break;

        case Ast.NodeKind.IsNullablePrimitiveType:
            result = Type.LogicalInstance;
            break;

        case Ast.NodeKind.ItemAccessExpression:
            result = await inspectTypeItemAccessExpression(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.LetExpression:
            result = await inspectTypeFromChildAttributeIndex(nestedState, xorNode, 3, trace.id);
            break;

        case Ast.NodeKind.ListType:
            result = await inspectTypeListType(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.LiteralExpression:
            result = inspectTypeLiteralExpression(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.NotImplementedExpression:
            result = Type.NoneInstance;
            break;

        case Ast.NodeKind.NullCoalescingExpression:
            result = await inspectTypeNullCoalescingExpression(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.Parameter:
            result = await inspectTypeParameter(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.PrimitiveType:
            result = inspectTypePrimitiveType(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.RangeExpression:
            result = await inspectTypeRangeExpression(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.RecordType:
            result = await inspectTypeRecordType(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.RecursivePrimaryExpression:
            result = await inspectTypeRecursivePrimaryExpression(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.TableType:
            result = await inspectTypeTableType(nestedState, xorNode, trace.id);
            break;

        case Ast.NodeKind.UnaryExpression:
            result = await inspectTypeUnaryExpression(nestedState, xorNode, trace.id);
            break;

        default:
            throw Assert.isNever(xorNode.node);
    }

    for (const binding of cycleDependencies) {
        state.cycleDependencies?.add(binding);
    }

    if ([...cycleDependencies].every((binding: number) => state.computingNodeIds.has(binding))) {
        state.typeById.set(xorNodeId, result);

        if (cycleDependencies.size !== 0) {
            state.cachedCycleDependencies.set(
                xorNodeId,
                new Map([...cycleDependencies].map((binding: number) => [binding, isDeferredBinding(state, binding)])),
            );
        } else {
            state.cachedCycleDependencies.delete(xorNodeId);
        }
    }

    trace.exit({ resultKind: result.kind, extendedKind: result.extendedKind });

    return result;
}

export async function dereferencedIdentifierType(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<Type.TPowerQueryType | undefined> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        dereferencedIdentifierType.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    state.cancellationToken?.throwIfCancelled();

    const triedDereferenceIdentifierPath: PQP.Result<
        ReadonlyArray<TDereferencedIdentifier>,
        PQP.CommonError.CommonError
    > = await tryBuildDereferencedIdentifierPath(
        InspectTypeStateUtils.toInspectionSettings(state, trace),
        state.nodeIdMapCollection,
        xorNode,
        state.scopeById,
    );

    if (ResultUtils.isError(triedDereferenceIdentifierPath)) {
        trace.exit({ [TraceConstant.IsThrowing]: true });

        throw triedDereferenceIdentifierPath.error;
    }

    const path: ReadonlyArray<TDereferencedIdentifier> = triedDereferenceIdentifierPath.value;

    const lastDereferencedIdentifier: Inspection.TDereferencedIdentifier = Assert.asDefined(path[path.length - 1]);

    let result: Type.TPowerQueryType | undefined;

    switch (lastDereferencedIdentifier.kind) {
        case Inspection.DereferencedIdentifierKind.External:
            result = lastDereferencedIdentifier.type;
            break;

        case Inspection.DereferencedIdentifierKind.InScopeDereference:
            trace.exit({ [TraceConstant.IsThrowing]: true });

            throw new PQP.CommonError.InvariantError(
                `expected last dereferenced identifier to be anything other than InScopeDereference`,
            );

        case Inspection.DereferencedIdentifierKind.InScopeValue: {
            switch (lastDereferencedIdentifier.scopeItem.kind) {
                case ScopeItemKind.LetVariable:
                case ScopeItemKind.Parameter:
                case ScopeItemKind.RecordField:
                case ScopeItemKind.SectionMember:
                    result = await getOrCreateScopeItemType(state, lastDereferencedIdentifier.scopeItem);
                    break;

                case ScopeItemKind.Each:
                    result = state.eachScopeById?.get(lastDereferencedIdentifier.scopeItem.nodeId) ?? Type.AnyInstance;
                    break;

                case ScopeItemKind.Undefined:
                    result = Type.AnyInstance;
                    break;

                default:
                    throw Assert.isNever(lastDereferencedIdentifier.scopeItem);
            }

            break;
        }

        case Inspection.DereferencedIdentifierKind.Recursive:
            result = Type.AnyInstance;
            break;

        case Inspection.DereferencedIdentifierKind.Undefined:
            result = Type.UnknownInstance;
            break;

        default:
            throw Assert.isNever(lastDereferencedIdentifier);
    }

    trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(result) });

    return result;
}

export function createParameterType(parameter: ParameterScopeItem): Type.TPrimitiveType {
    return {
        kind: parameter.type ? TypeUtils.typeKindFromPrimitiveTypeConstantKind(parameter.type) : Type.TypeKind.Any,
        extendedKind: undefined,
        isNullable: parameter.isNullable || parameter.isOptional,
    };
}

export async function inspectParameterAnnotation(
    state: InspectTypeState,
    annotation: TXorNode,
    correlationId: number | undefined,
): Promise<Type.TPrimitiveType> {
    const annotationType: Type.TPowerQueryType = await inspectXor(state, annotation, correlationId);
    let kind: Type.TypeKind;

    switch (annotationType.extendedKind) {
        case Type.ExtendedTypeKind.FunctionType:
            kind = Type.TypeKind.Function;
            break;

        case Type.ExtendedTypeKind.DefinedListType:
        case Type.ExtendedTypeKind.ListType:
            kind = Type.TypeKind.List;
            break;

        case Type.ExtendedTypeKind.RecordType:
            kind = Type.TypeKind.Record;
            break;

        case Type.ExtendedTypeKind.TableType:
        case Type.ExtendedTypeKind.TableTypePrimaryExpression:
            kind = Type.TypeKind.Table;
            break;

        case Type.ExtendedTypeKind.PrimaryPrimitiveType:
            return TypeUtils.primitiveType(
                annotationType.isNullable || annotationType.primitiveType.isNullable,
                annotationType.primitiveType.kind,
            );

        case undefined:
        case Type.ExtendedTypeKind.AnyUnion:
        case Type.ExtendedTypeKind.DefinedFunction:
        case Type.ExtendedTypeKind.DefinedList:
        case Type.ExtendedTypeKind.DefinedRecord:
        case Type.ExtendedTypeKind.DefinedTable:
        case Type.ExtendedTypeKind.LogicalLiteral:
        case Type.ExtendedTypeKind.NumberLiteral:
        case Type.ExtendedTypeKind.TextLiteral:
            kind = annotationType.kind;
            break;

        default:
            throw Assert.isNever(annotationType);
    }

    return TypeUtils.primitiveType(annotationType.isNullable, kind);
}
