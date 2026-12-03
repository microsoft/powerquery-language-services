// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Ast, IdentifierUtils, Type, TypeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { NodeIdMapUtils, TXorNode, XorNodeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";
import { MapUtils } from "@microsoft/powerquery-parser";

import { InspectionTraceConstant, TraceUtils } from "../../../..";
import { inspectFieldType } from "./common";
import { InspectTypeState } from "../inspectTypeState";
import { tableSchemasForSelection } from "./tableSelectionAlternatives";
import { unionExpressionOutcomes } from "../expressionTypeOutcomes";

// A field selection/projection is an operation done on some value.
// The target can be either an EachExpression or a RecursivePrimaryExpression.
// In the code below that target for the FieldSelector/FieldProjection is called the scope.
//
// In the case of EachExpression:
//  use whatever scope was provided in InspectionTypeState.eachScopeById, else Unknown
//
// In the case of RecursivePrimaryExpression:
//  the scope is the previous sibling's type, so use NodeUtils.assertRecursiveExpressionPreviousSibling

export async function inspectTypeFieldSelector(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<Type.TPowerQueryType> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        inspectTypeFieldSelector.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    state.cancellationToken?.throwIfCancelled();
    XorNodeUtils.assertIsNodeKind<Ast.FieldSelector>(xorNode, Ast.NodeKind.FieldSelector);

    const fieldName: Ast.GeneralizedIdentifier | undefined =
        NodeIdMapUtils.wrappedContentAstChecked<Ast.GeneralizedIdentifier>(
            state.nodeIdMapCollection,
            xorNode.node.id,
            Ast.NodeKind.GeneralizedIdentifier,
        );

    if (fieldName === undefined) {
        trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(Type.UnknownInstance) });

        return Type.UnknownInstance;
    }

    const fieldType: Type.TPowerQueryType = await inspectFieldType(state, xorNode, trace.id);

    const isOptional: boolean =
        NodeIdMapUtils.nthChildAstChecked<Ast.TConstant>(
            state.nodeIdMapCollection,
            xorNode.node.id,
            3,
            Ast.NodeKind.Constant,
        ) !== undefined;

    const result: Type.TPowerQueryType = getFieldSelectorType(
        state,
        fieldType,
        IdentifierUtils.assertNormalizedIdentifier(fieldName.literal, { allowGeneralizedIdentifier: true }),
        isOptional,
        trace.id,
    );

    trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(result) });

    return result;
}

function getFieldSelectorType(
    state: InspectTypeState,
    receiverType: Type.TPowerQueryType,
    fieldName: string,
    isOptional: boolean,
    correlationId: number,
): Type.TPowerQueryType {
    // Each possible receiver can select a different value or fail independently.
    const visibleOutcome: Type.TPowerQueryType = getVisibleFieldSelectorType(
        state,
        receiverType,
        fieldName,
        isOptional,
        correlationId,
    );

    const tableSchemas: ReadonlyArray<Type.DefinedTable> = tableSchemasForSelection(receiverType);

    return tableSchemas.length === 0
        ? visibleOutcome
        : unionExpressionOutcomes(
              [
                  visibleOutcome,
                  ...tableSchemas.map((table: Type.DefinedTable) =>
                      getVisibleFieldSelectorType(state, table, fieldName, isOptional, correlationId),
                  ),
              ],
              state.traceManager,
              correlationId,
          );
}

// Select against the public receiver type before adding hidden schemas. For `(if b then [X=1] else [Y=2])[X]?`,
// the record alternatives contribute `1` and `null` separately.
function getVisibleFieldSelectorType(
    state: InspectTypeState,
    receiverType: Type.TPowerQueryType,
    fieldName: string,
    isOptional: boolean,
    correlationId: number,
): Type.TPowerQueryType {
    if (TypeUtils.isAnyUnion(receiverType)) {
        const outcomes: Type.TPowerQueryType[] = receiverType.unionedTypePairs.map((member: Type.TPowerQueryType) =>
            getFieldSelectorType(state, member, fieldName, isOptional, correlationId),
        );

        // A union-level null path may not be represented by any member. Selecting from null fails.
        if (
            receiverType.isNullable &&
            !receiverType.unionedTypePairs.some((member: Type.TPowerQueryType) => member.isNullable)
        ) {
            outcomes.push(Type.NoneInstance);
        }

        return unionExpressionOutcomes(outcomes, state.traceManager, correlationId);
    }

    if (receiverType.kind === Type.TypeKind.Record || receiverType.kind === Type.TypeKind.Table) {
        const selectedType: Type.TPowerQueryType = inspectRecordOrTable(receiverType, fieldName, isOptional);

        // Optional selection tolerates a missing field, not a null receiver.
        return receiverType.isNullable
            ? unionExpressionOutcomes([selectedType, Type.NoneInstance], state.traceManager, correlationId)
            : selectedType;
    } else if (receiverType.kind === Type.TypeKind.Any || receiverType.kind === Type.TypeKind.AnyNonNull) {
        // Without a known receiver shape, we can't rule out a successful selection.
        return receiverType.isNullable
            ? unionExpressionOutcomes([Type.AnyInstance, Type.NoneInstance], state.traceManager, correlationId)
            : Type.AnyInstance;
    } else if (receiverType.kind === Type.TypeKind.Unknown) {
        return Type.UnknownInstance;
    }

    return Type.NoneInstance;
}

function inspectRecordOrTable(
    fieldType: Type.TRecord | Type.TTable,
    fieldName: string,
    isOptional: boolean,
): Type.TPowerQueryType {
    if (fieldType.extendedKind === undefined) {
        return unknownFieldType(fieldType, isOptional);
    }

    const namedField: Type.TPowerQueryType | undefined = fieldType.fields.get(fieldName);

    if (namedField === undefined) {
        if (fieldType.isOpen) {
            return unknownFieldType(fieldType, isOptional);
        }

        if (isOptional) {
            return Type.NullInstance;
        }

        return Type.NoneInstance;
    }

    if (fieldType.kind === Type.TypeKind.Record) {
        return namedField;
    }

    if (fieldType.rows === undefined) {
        return Type.ListInstance;
    }

    return TypeUtils.definedList(
        false,
        fieldType.rows.map((row: Type.UnorderedFields) => MapUtils.assertGet(row, fieldName)),
    );
}

// A schema-less column still has list shape: `t[X]` for an abstract table is List, unlike `r[X]` for a record.
function unknownFieldType(fieldType: Type.TRecord | Type.TTable, isOptional: boolean): Type.TPowerQueryType {
    return fieldType.kind === Type.TypeKind.Table
        ? TypeUtils.primitiveType(isOptional, Type.TypeKind.List)
        : Type.AnyInstance;
}
