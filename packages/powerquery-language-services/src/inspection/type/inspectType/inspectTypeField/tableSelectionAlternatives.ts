// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Type, TypeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";

// Keep schemas absorbed by an abstract table for selection without exposing them as a different type to other consumers.
const tableSelectionAlternatives: WeakMap<Type.TPowerQueryType, ReadonlyArray<Type.DefinedTable>> = new WeakMap();

export function tableSchemasForSelection(type: Type.TPowerQueryType): ReadonlyArray<Type.DefinedTable> {
    return tableSelectionAlternatives.get(type) ?? [];
}

export function retainTableSchemasForSelection(
    result: Type.TPowerQueryType,
    branches: ReadonlyArray<Type.TPowerQueryType>,
): Type.TPowerQueryType {
    const resultMembers: ReadonlyArray<Type.TPowerQueryType> = unionMembers(result);

    if (
        !resultMembers.some(
            (member: Type.TPowerQueryType) => TypeUtils.isTable(member) && member.extendedKind === undefined,
        )
    ) {
        return result;
    }

    const visibleMembers: Set<Type.TPowerQueryType> = new Set(resultMembers);
    const hiddenSchemas: Set<Type.DefinedTable> = new Set(branches.flatMap(tableSchemas));

    const absorbed: ReadonlyArray<Type.DefinedTable> = [...hiddenSchemas].filter(
        (table: Type.DefinedTable) => !visibleMembers.has(table),
    );

    if (absorbed.length === 0) {
        return result;
    }

    // Do not attach branch evidence to a shared primitive instance.
    const inferred: Type.TPowerQueryType = { ...result };
    tableSelectionAlternatives.set(inferred, absorbed);

    return inferred;
}

function tableSchemas(type: Type.TPowerQueryType): ReadonlyArray<Type.DefinedTable> {
    if (TypeUtils.isDefinedTable(type)) {
        return [type];
    }

    const visible: ReadonlyArray<Type.DefinedTable> = TypeUtils.isAnyUnion(type)
        ? type.unionedTypePairs.flatMap(tableSchemas)
        : [];

    return [...visible, ...tableSchemasForSelection(type)];
}

function unionMembers(type: Type.TPowerQueryType): ReadonlyArray<Type.TPowerQueryType> {
    return TypeUtils.isAnyUnion(type) ? type.unionedTypePairs.flatMap(unionMembers) : [type];
}
