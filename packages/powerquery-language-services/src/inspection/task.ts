// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as PQP from "@microsoft/powerquery-parser";
import { NodeIdMap, TXorNode } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace, TraceConstant } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";
import { Ast } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import type { Position } from "vscode-languageserver-types";

import { ActiveNodeUtils, TActiveNode } from "./activeNode";
import { Inspection, InspectionTraceConstant } from "..";
import { ScopeUtils, TriedNodeScope, tryNodeScope } from "./scope";
import { TriedExpectedType, tryExpectedType } from "./expectedType";
import { TriedScopeType, tryScopeType } from "./type";
import { TypeCache, TypeCacheUtils } from "./typeCache";
import { autocomplete } from "./autocomplete";
import { Inspected } from "./commonTypes";
import { InspectionSettings } from "../inspectionSettings";
import { TriedCurrentInvokeExpression } from "./invokeExpression";
import { tryCurrentInvokeExpression } from "./invokeExpression/currentInvokeExpression";

export class InspectionInstance implements Inspected {
    constructor(
        public readonly settings: InspectionSettings,
        public readonly nodeIdMapCollection: NodeIdMap.Collection,
        public readonly activeNode: TActiveNode,
        public readonly autocomplete: Inspection.Autocomplete,
        public readonly triedCurrentInvokeExpression: Promise<Inspection.TriedCurrentInvokeExpression>,
        public readonly triedNodeScope: Promise<Inspection.TriedNodeScope>,
        public readonly triedScopeType: Promise<Inspection.TriedScopeType>,
        public readonly triedExpectedType: TriedExpectedType,
        public readonly typeCache: TypeCache,
        public readonly parseState: PQP.Parser.ParseState,
    ) {}

    public tryNodeScope(id: number): Promise<TriedNodeScope> {
        const trace: Trace = this.settings.traceManager.entry(
            InspectionTraceConstant.Inspect,
            tryNodeScope.name,
            this.settings.initialCorrelationId,
        );

        const updatedSettings: InspectionSettings = {
            ...this.settings,
            initialCorrelationId: trace.id,
        };

        const result: Promise<Inspection.TriedNodeScope> = tryNodeScope(
            updatedSettings,
            this.nodeIdMapCollection,
            this.settings.eachScopeById,
            id,
            this.typeCache.scopeById,
        );

        trace.exit();

        return result;
    }

    public collectAllIdentifiersBeneath(
        valueCreator: Ast.Identifier | Ast.GeneralizedIdentifier,
    ): Promise<Array<Ast.Identifier | Ast.GeneralizedIdentifier>> {
        return ScopeUtils.collectAllIdentifiersBeneath(this.nodeIdMapCollection, valueCreator, async (id: number) => {
            await this.tryNodeScope(id);

            return this.typeCache.scopeById.scopes.get(id);
        });
    }
}

export async function inspect(
    settings: InspectionSettings,
    parseState: PQP.Parser.ParseState,
    parseError: PQP.Parser.ParseError.ParseError | undefined,
    position: Position,
    // If a TypeCache is given, then potentially add to its values and include it as part of the return,
    // Else create a new TypeCache and include it in the return.
    typeCache: TypeCache = TypeCacheUtils.emptyCache(),
): Promise<Inspected> {
    const trace: Trace = settings.traceManager.entry(
        InspectionTraceConstant.Inspect,
        inspect.name,
        settings.initialCorrelationId,
    );

    const updatedSettings: InspectionSettings = {
        ...settings,
        initialCorrelationId: trace.id,
    };

    const nodeIdMapCollection: NodeIdMap.Collection = parseState.contextState.nodeIdMapCollection;

    // We should only get an undefined for activeNode iff the document is empty
    const activeNode: TActiveNode = ActiveNodeUtils.activeNode(nodeIdMapCollection, position);

    const triedCurrentInvokeExpression: Promise<TriedCurrentInvokeExpression> = tryCurrentInvokeExpression(
        updatedSettings,
        nodeIdMapCollection,
        activeNode,
        typeCache,
    );

    let triedNodeScope: Promise<TriedNodeScope>;
    let triedScopeType: Promise<TriedScopeType>;
    let triedExpectedType: TriedExpectedType;

    if (ActiveNodeUtils.isPositionInBounds(activeNode)) {
        triedNodeScope = tryNodeScope(
            updatedSettings,
            nodeIdMapCollection,
            updatedSettings.eachScopeById,
            ActiveNodeUtils.assertGetLeaf(activeNode).node.id,
            typeCache.scopeById,
        );

        const ancestryLeaf: TXorNode = PQP.Parser.AncestryUtils.assertNth(activeNode.ancestry, 0);
        triedScopeType = tryScopeType(updatedSettings, nodeIdMapCollection, ancestryLeaf.node.id, typeCache);

        triedExpectedType = tryExpectedType(updatedSettings, activeNode);
    } else {
        triedNodeScope = Promise.resolve(
            PQP.ResultUtils.error(
                new PQP.CommonError.CommonError(new PQP.CommonError.InvariantError("ActiveNode is out of bounds")),
            ),
        );

        triedScopeType = Promise.resolve(PQP.ResultUtils.ok(ScopeUtils.emptyScopeTypeByKey()));

        triedExpectedType = PQP.ResultUtils.ok(undefined);
    }

    const result: InspectionInstance = new InspectionInstance(
        updatedSettings,
        nodeIdMapCollection,
        activeNode,
        await autocomplete(updatedSettings, parseState, typeCache, activeNode, parseError),
        triedCurrentInvokeExpression,
        triedNodeScope,
        triedScopeType,
        triedExpectedType,
        typeCache,
        parseState,
    );

    trace.exit();

    return result;
}

export async function tryInspect(
    settings: InspectionSettings,
    text: string,
    position: Position,
    typeCache: TypeCache = TypeCacheUtils.emptyCache(),
): Promise<PQP.Result<Promise<Inspected>, PQP.Lexer.LexError.TLexError | PQP.Parser.ParseError.TParseError>> {
    const trace: Trace = settings.traceManager.entry(
        InspectionTraceConstant.Inspect,
        tryInspect.name,
        settings.initialCorrelationId,
    );

    const updatedSettings: InspectionSettings = {
        ...settings,
        initialCorrelationId: trace.id,
    };

    const triedLexParse: PQP.Task.TriedLexParseTask = await PQP.TaskUtils.tryLexParse(updatedSettings, text);

    let parseState: PQP.Parser.ParseState;
    let parseError: PQP.Parser.ParseError.ParseError | undefined;

    if (PQP.TaskUtils.isLexStageError(triedLexParse) || PQP.TaskUtils.isParseStageCommonError(triedLexParse)) {
        trace.exit({ [TraceConstant.IsError]: true });

        return PQP.ResultUtils.error(triedLexParse.error);
    } else if (PQP.TaskUtils.isParseStageError(triedLexParse)) {
        parseState = triedLexParse.parseState;
        parseError = triedLexParse.error;
    } else {
        parseState = triedLexParse.parseState;
    }

    const result: PQP.OkResult<Promise<Inspection.Inspected>> = PQP.ResultUtils.ok(
        inspect(updatedSettings, parseState, parseError, position, typeCache),
    );

    trace.exit({ [TraceConstant.IsError]: false });

    return result;
}
