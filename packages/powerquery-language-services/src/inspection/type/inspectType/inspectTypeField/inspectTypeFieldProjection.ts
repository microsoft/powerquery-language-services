// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as PQP from "@microsoft/powerquery-parser";
import {
    Ast,
    IdentifierUtils,
    ParsedIdentifier,
    Type,
    TypeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import {
    NodeIdMapIterator,
    NodeIdMapUtils,
    TXorNode,
    XorNodeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import { InspectionTraceConstant, TraceUtils } from "../../../..";
import { inspectFieldType } from "./common";
import { InspectTypeState } from "../inspectTypeState";

export async function inspectTypeFieldProjection(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<Type.TPowerQueryType> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        inspectTypeFieldProjection.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    state.cancellationToken?.throwIfCancelled();
    XorNodeUtils.assertIsNodeKind<Ast.FieldProjection>(xorNode, Ast.NodeKind.FieldProjection);

    const fieldType: Type.TPowerQueryType = await inspectFieldType(state, xorNode, trace.id);
    const projectedFields: Type.UnorderedFields = new Map();

    for (const spelling of NodeIdMapIterator.iterFieldProjectionFieldLiterals(state.nodeIdMapCollection, xorNode)) {
        const identifier: ParsedIdentifier.TParsedIdentifier = IdentifierUtils.parseIdentifier(spelling, {
            context: ParsedIdentifier.IdentifierContext.FieldName,
        });

        const key: string | undefined = IdentifierUtils.getNormalizedIdentifier(identifier);

        if (key === undefined) {
            trace.exit();

            return Type.UnknownInstance;
        }

        projectedFields.set(key, { type: Type.AnyInstance, sourceSpelling: spelling });
    }

    const isOptional: boolean =
        NodeIdMapUtils.nthChildAstChecked<Ast.TConstant>(
            state.nodeIdMapCollection,
            xorNode.node.id,
            3,
            Ast.NodeKind.Constant,
        ) !== undefined;

    let result: Type.TPowerQueryType;

    switch (fieldType.kind) {
        case Type.TypeKind.Any: {
            result = {
                kind: Type.TypeKind.Any,
                extendedKind: Type.ExtendedTypeKind.AnyUnion,
                isNullable: fieldType.isNullable,
                unionedTypePairs: [
                    {
                        kind: Type.TypeKind.Record,
                        extendedKind: Type.ExtendedTypeKind.DefinedRecord,
                        isNullable: fieldType.isNullable,
                        fields: projectedFields,
                        isOpen: false,
                    },
                    {
                        kind: Type.TypeKind.Table,
                        extendedKind: Type.ExtendedTypeKind.DefinedTable,
                        isNullable: fieldType.isNullable,
                        fields: new PQP.OrderedMap([...projectedFields]),
                        isOpen: false,
                    },
                ],
            };

            break;
        }

        case Type.TypeKind.Record:
        case Type.TypeKind.Table:
            result = inspectRecordOrTableProjection(fieldType, projectedFields, isOptional);
            break;

        case Type.TypeKind.Unknown:
            result = Type.UnknownInstance;
            break;

        default:
            result = Type.NoneInstance;
            break;
    }

    trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(result) });

    return result;
}

function inspectRecordOrTableProjection(
    fieldType: Type.TRecord | Type.TTable,
    projectedFields: Type.UnorderedFields,
    isOptional: boolean,
): Type.TPowerQueryType {
    const fields: Type.UnorderedFields = new Map();
    let hasUndeclaredField: boolean = false;

    for (const [key, projectedField] of projectedFields) {
        const existingField: Type.Field | undefined =
            fieldType.extendedKind === undefined ? undefined : fieldType.fields.get(key);

        if (existingField === undefined) {
            if (fieldType.extendedKind !== undefined && !fieldType.isOpen) {
                return isOptional ? Type.NullInstance : Type.NoneInstance;
            }

            hasUndeclaredField = true;
            fields.set(key, projectedField);
        } else {
            fields.set(
                key,
                existingField.sourceSpelling === undefined
                    ? { ...existingField, sourceSpelling: projectedField.sourceSpelling }
                    : existingField,
            );
        }
    }

    if (fieldType.kind === Type.TypeKind.Record) {
        return TypeUtils.definedRecord(fieldType.extendedKind !== undefined && fieldType.isNullable, fields, false);
    }

    const rows: ReadonlyArray<Type.UnorderedFields> | undefined =
        hasUndeclaredField || fieldType.extendedKind === undefined
            ? undefined
            : fieldType.rows?.map((row: Type.UnorderedFields) => PQP.MapUtils.pick(row, [...fields.keys()]));

    return TypeUtils.definedTable(fieldType.isNullable, new PQP.OrderedMap(fields), rows);
}
