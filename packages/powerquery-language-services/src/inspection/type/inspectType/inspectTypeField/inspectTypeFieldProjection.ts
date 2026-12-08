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

import { fieldMapSpelling, inspectFieldType, resolveFieldKey } from "./common";
import { InspectionTraceConstant, TraceUtils } from "../../../..";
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
    const projectedFieldLiterals: string[] = [];

    for (const spelling of NodeIdMapIterator.iterFieldProjectionFieldLiterals(state.nodeIdMapCollection, xorNode)) {
        const identifier: ParsedIdentifier.TParsedIdentifier = IdentifierUtils.parseIdentifier(spelling, {
            context: ParsedIdentifier.IdentifierContext.FieldName,
        });

        const key: string | undefined = fieldMapSpelling(identifier);

        if (key === undefined) {
            trace.exit();

            return Type.UnknownInstance;
        }

        const storedKey: string | null | undefined =
            TypeUtils.isDefinedRecord(fieldType) || TypeUtils.isDefinedTable(fieldType)
                ? resolveFieldKey(fieldType.fields, identifier)
                : undefined;

        if (storedKey === null) {
            trace.exit();

            return Type.UnknownInstance;
        }

        projectedFieldLiterals.push(storedKey ?? key);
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
            const projectedFields: Type.UnorderedFields = new Map(
                projectedFieldLiterals.map((fieldName: string) => [fieldName, Type.AnyInstance]),
            );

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
            result = inspectRecordOrTableProjection(fieldType, projectedFieldLiterals, isOptional);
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
    projectedFieldLiterals: ReadonlyArray<string>,
    isOptional: boolean,
): Type.TPowerQueryType {
    // All we know is fieldType was a Record/Table.
    // Create a DefinedRecord/DefinedTable with the projected fields.
    if (TypeUtils.isDefinedRecord(fieldType)) {
        return reducedFieldsToKeys(fieldType, projectedFieldLiterals, isOptional, reducedRecordFields);
    } else if (TypeUtils.isDefinedTable(fieldType)) {
        return reducedTableToKeys(fieldType, projectedFieldLiterals, isOptional);
    } else {
        const newFields: Map<string, Type.TPowerQueryType> = new Map(
            projectedFieldLiterals.map((fieldName: string) => [fieldName, Type.AnyInstance]),
        );

        return fieldType.kind === Type.TypeKind.Record
            ? TypeUtils.definedRecord(false, newFields, false)
            : TypeUtils.definedTable(fieldType.isNullable, new PQP.OrderedMap([...newFields]));
    }
}

// Returns a subset of `current` using `keys`.
// If a mismatch is found it either returns Null if isOptional, else None.
function reducedFieldsToKeys<T extends Type.DefinedRecord | Type.DefinedTable>(
    current: T,
    keys: ReadonlyArray<string>,
    isOptional: boolean,
    fieldsFactory: (
        current: T,
        keys: ReadonlyArray<string>,
    ) => T extends Type.DefinedRecord ? Type.UnorderedFields : Type.OrderedFields,
): T | Type.None | Type.Null {
    const currentFieldNames: ReadonlyArray<string> = [...current.fields.keys()];

    if (!current.isOpen && !PQP.ArrayUtils.isSubset(currentFieldNames, keys)) {
        return isOptional ? Type.NullInstance : Type.NoneInstance;
    }

    return {
        ...current,
        fields: fieldsFactory(current, keys),
        isOpen: false,
    };
}

function reducedRecordFields(current: Type.DefinedRecord, keys: ReadonlyArray<string>): Type.UnorderedFields {
    return new Map(keys.map((key: string) => [key, current.fields.get(key) ?? Type.AnyInstance]));
}

function reducedTableToKeys(
    current: Type.DefinedTable,
    keys: ReadonlyArray<string>,
    isOptional: boolean,
): Type.DefinedTable | Type.None | Type.Null {
    const hasUndeclaredField: boolean = keys.some((key: string) => !current.fields.has(key));

    if (!current.isOpen && hasUndeclaredField) {
        return isOptional ? Type.NullInstance : Type.NoneInstance;
    }

    const fields: Type.OrderedFields = new PQP.OrderedMap(
        keys.map((key: string) => [key, current.fields.get(key) ?? Type.AnyInstance]),
    );

    const rows: ReadonlyArray<Type.UnorderedFields> | undefined = hasUndeclaredField
        ? undefined
        : current.rows?.map((row: Type.UnorderedFields) => PQP.MapUtils.pick(row, keys));

    return TypeUtils.definedTable(current.isNullable, fields, rows);
}
