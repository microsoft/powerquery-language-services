// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import {
    Ast,
    IdentifierUtils,
    ParsedIdentifier,
    Type,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import {
    NodeIdMap,
    NodeIdMapUtils,
    TXorNode,
    XorNodeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import { assertGetOrCreateNodeScope, inspectXor } from "../common";
import { EachScopeItem, ScopeItemKind, ScopeUtils } from "../../../scope";
import { InspectionTraceConstant, TraceUtils } from "../../../..";
import { InspectTypeState } from "../inspectTypeState";

// Field maps expose printable M spellings. Decode for equality before selecting the map spelling.
export function fieldMapSpelling(identifier: ParsedIdentifier.TParsedIdentifier): string | undefined {
    const key: string | undefined = IdentifierUtils.getIdentifierLookupKey(identifier);

    return key === undefined ? undefined : IdentifierUtils.formatFieldName(key);
}

// Undefined means missing; null means no unique decoded match.
export function resolveFieldKey(
    fields: Type.OrderedFields | Type.UnorderedFields,
    identifier: ParsedIdentifier.TParsedIdentifier,
): string | null | undefined {
    if (fields.has(identifier.sourceSpelling)) {
        return identifier.sourceSpelling;
    }

    const lookupKey: string | undefined = IdentifierUtils.getIdentifierLookupKey(identifier);

    if (lookupKey === undefined) {
        return undefined;
    }

    let match: string | undefined;

    for (const spelling of fields.keys()) {
        const parsed: ParsedIdentifier.TParsedIdentifier = IdentifierUtils.parseIdentifier(spelling, {
            context: ParsedIdentifier.IdentifierContext.FieldName,
        });

        // Text-list #table columns are stored as decoded names, including names that require quotes.
        const key: string | undefined =
            parsed.kind === ParsedIdentifier.ParsedIdentifierKind.Invalid && !parsed.isQuoted
                ? spelling
                : IdentifierUtils.getIdentifierLookupKey(parsed);

        if (key === lookupKey) {
            if (match !== undefined) {
                return null;
            }

            match = spelling;
        }
    }

    return match;
}

// A field selection/projection is an operation a target value,
// where the target is either an EachExpression or a RecursivePrimaryExpression.
// In the code below that target for the FieldSelector/FieldProjection is called the scope.
//
// In the case of EachExpression:
//  use whatever scope was provided in InspectionTypeState.eachScopeById, else Unknown
//
// In the case of RecursivePrimaryExpression:
//  the scope is the previous sibling's type, so use NodeUtils.assertRecursiveExpressionPreviousSibling

export async function inspectFieldType(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<Type.TPowerQueryType> {
    const trace: Trace = state.traceManager.entry(
        InspectionTraceConstant.InspectType,
        inspectFieldType.name,
        correlationId,
        TraceUtils.xorNodeDetails(xorNode),
    );

    XorNodeUtils.assertIsNodeKind<Ast.FieldProjection | Ast.FieldSelector>(xorNode, [
        Ast.NodeKind.FieldProjection,
        Ast.NodeKind.FieldSelector,
    ]);

    // travels up the AST to see if we're in an EachExpression or RecursivePrimaryExpression.
    const eachScopeItem: EachScopeItem | undefined = await findEachScopeItem(state, xorNode, trace.correlationId);

    let fieldType: Type.TPowerQueryType;

    // if the scope is an EachExpression
    if (eachScopeItem) {
        fieldType = eachScopeItem.implicitParameterType;
    }
    // Check if we're inside a RecursivePrimaryExpression (e.g. record[Column1])
    // before trying to grab the previous sibling.
    // This should be the only expected scenario, but we add this check to prevent an exception from being thrown.
    else if (isInRecursivePrimaryExpression(state.nodeIdMapCollection, xorNode)) {
        const previousSibling: TXorNode = NodeIdMapUtils.assertRecursiveExpressionPreviousSibling(
            state.nodeIdMapCollection,
            xorNode.node.id,
        );

        fieldType = await inspectXor(state, previousSibling, trace.id);
    }
    // The FieldSelector/FieldProjection is a standalone implicit target field access
    // (e.g. [Column1] used as a function argument) without an explicit target scope.
    else {
        fieldType = Type.UnknownInstance;
    }

    trace.exit({ [TraceConstant.Result]: TraceUtils.typeDetails(fieldType) });

    return fieldType;
}

async function findEachScopeItem(
    state: InspectTypeState,
    xorNode: TXorNode,
    correlationId: number | undefined,
): Promise<EachScopeItem | undefined> {
    const nodeIdMapCollection: NodeIdMap.Collection = state.nodeIdMapCollection;
    let parent: TXorNode | undefined = NodeIdMapUtils.parentXor(nodeIdMapCollection, xorNode.node.id);

    while (parent) {
        if (parent.node.kind === Ast.NodeKind.EachExpression) {
            return ScopeUtils.assertGetScopeItemChecked<EachScopeItem>(
                // eslint-disable-next-line no-await-in-loop
                await assertGetOrCreateNodeScope(state, xorNode.node.id, correlationId),
                "_",
                ScopeItemKind.Each,
            );
        }

        parent = NodeIdMapUtils.parentXor(nodeIdMapCollection, parent.node.id);
    }

    return undefined;
}

// Checks whether a FieldSelector/FieldProjection is a direct child of a
// RecursivePrimaryExpression's ArrayWrapper (e.g. `record[Column1]`).
// Returns false when the FieldSelector is a standalone implicit target field access
// (e.g. `[Column1]` used as a function argument).
function isInRecursivePrimaryExpression(nodeIdMapCollection: NodeIdMap.Collection, xorNode: TXorNode): boolean {
    const parent: TXorNode | undefined = NodeIdMapUtils.parentXor(nodeIdMapCollection, xorNode.node.id);

    if (parent === undefined || parent.node.kind !== Ast.NodeKind.ArrayWrapper) {
        return false;
    }

    const grandparent: TXorNode | undefined = NodeIdMapUtils.parentXor(nodeIdMapCollection, parent.node.id);

    return grandparent?.node.kind === Ast.NodeKind.RecursivePrimaryExpression;
}
