// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Assert, CommonSettings, ICancellationToken } from "@microsoft/powerquery-parser";
import { Ast, AstUtils, IdentifierUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import {
    NodeIdMap,
    NodeIdMapUtils,
    TXorNode,
    XorNode,
    XorNodeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Position, SemanticTokenModifiers, SemanticTokenTypes } from "vscode-languageserver-types";
import { Trace, TraceManager } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import { Inspection, InspectionSettings, Library, PositionUtils } from "../..";
import { PartialSemanticToken } from "../commonTypes";
import { ProviderTraceConstant } from "../../trace";

export async function createPartialSemanticTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    libraryDefinitions: Library.LibraryDefinitions,
    settings: CommonSettings & Pick<InspectionSettings, "maxDepthThreshold">,
): Promise<PartialSemanticToken[]> {
    const { traceManager, initialCorrelationId, cancellationToken }: CommonSettings = settings;

    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        createPartialSemanticTokens.name,
        initialCorrelationId,
    );

    const tokens: PartialSemanticToken[] = [];
    const invocationTokenIndexByIdentifier: Map<number, number> = new Map();

    // Producer order defines semantic precedence. More specific classifications are emitted before generic
    // identifiers, with invocation functions taking precedence over variable uses. Overlaps are resolved
    // first-wins below, while distinct tokens retain their original order.
    getAsNullablePrimitiveTypeTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getEachExpressionTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getFieldSelectorTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getFieldProjectionTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getFieldSpecificationTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);

    getGeneralizedIdentifierPairedAnyLiteralTokens(
        nodeIdMapCollection,
        tokens,
        traceManager,
        trace.id,
        cancellationToken,
    );

    getGeneralizedIdentifierPairedExpressionTokens(
        nodeIdMapCollection,
        tokens,
        traceManager,
        trace.id,
        cancellationToken,
    );

    getIdentifierPairedExpressionTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getIfExpressionTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);

    getInvokeExpressionTokens(
        nodeIdMapCollection,
        invocationTokenIndexByIdentifier,
        tokens,
        traceManager,
        trace.id,
        cancellationToken,
    );

    getLetExpressionTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getLiteralTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getNullablePrimitiveTypeTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getNullableTypeTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getParameterTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getPrimitiveTypeTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getTBinOpExpressionTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getTableTypeTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);
    getTypePrimaryTypeTokens(nodeIdMapCollection, tokens, traceManager, trace.id, cancellationToken);

    // Should be the lowest priority
    await getIdentifierExpressionTokens(
        nodeIdMapCollection,
        libraryDefinitions,
        invocationTokenIndexByIdentifier,
        tokens,
        { ...settings, initialCorrelationId: trace.id },
    );

    const nonOverlappingTokens: PartialSemanticToken[] = removeOverlappingTokens(tokens, cancellationToken);

    trace.exit();

    return nonOverlappingTokens;
}

export function removeOverlappingTokens(
    tokens: ReadonlyArray<PartialSemanticToken>,
    cancellationToken: ICancellationToken | undefined = undefined,
): PartialSemanticToken[] {
    const positions: Position[] = [];

    for (const token of tokens) {
        cancellationToken?.throwIfCancelled();
        positions.push(token.range.start, token.range.end);
    }

    positions.sort(comparePositions);

    const positionIndexes: Map<string, number> = new Map();

    for (const position of positions) {
        cancellationToken?.throwIfCancelled();

        const key: string = positionKey(position);

        if (!positionIndexes.has(key)) {
            positionIndexes.set(key, positionIndexes.size);
        }
    }

    // Compressed boundaries allow indexed overlap queries without changing the producer-order precedence.
    const rangeIndex: FenwickRangeIndex = new FenwickRangeIndex(positionIndexes.size);
    const nonOverlappingTokens: PartialSemanticToken[] = [];

    for (const token of tokens) {
        cancellationToken?.throwIfCancelled();

        const startIndex: number | undefined = positionIndexes.get(positionKey(token.range.start));
        const endIndex: number | undefined = positionIndexes.get(positionKey(token.range.end));
        Assert.isDefined(startIndex);
        Assert.isDefined(endIndex);

        if (!rangeIndex.overlaps(startIndex, endIndex)) {
            rangeIndex.add(startIndex, endIndex);
            nonOverlappingTokens.push(token);
        }
    }

    return nonOverlappingTokens;
}

class FenwickRangeIndex {
    private readonly maximumEnds: number[];

    constructor(positionCount: number) {
        this.maximumEnds = Array(positionCount + 1).fill(0);
    }

    public overlaps(startIndex: number, endIndex: number): boolean {
        if (startIndex >= endIndex) {
            return false;
        }

        let maximumEnd: number = 0;
        let index: number = endIndex;

        while (index > 0) {
            maximumEnd = Math.max(maximumEnd, this.maximumEnds[index]);
            index -= index & -index;
        }

        return maximumEnd > startIndex;
    }

    public add(startIndex: number, endIndex: number): void {
        if (startIndex >= endIndex) {
            return;
        }

        let index: number = startIndex + 1;

        while (index < this.maximumEnds.length) {
            this.maximumEnds[index] = Math.max(this.maximumEnds[index], endIndex);
            index += index & -index;
        }
    }
}

function comparePositions(left: Position, right: Position): number {
    return left.line === right.line ? left.character - right.character : left.line - right.line;
}

function positionKey(position: Position): string {
    return `${position.line}:${position.character}`;
}

function getAsNullablePrimitiveTypeTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getAsNullablePrimitiveTypeTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.AsNullablePrimitiveType) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 0 = asConstant
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 0, tokens, SemanticTokenTypes.keyword);
    }

    trace.exit();
}

function getEachExpressionTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getEachExpressionTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.EachExpression) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 0 = eachConstant
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 0, tokens, SemanticTokenTypes.keyword);
    }

    trace.exit();
}

function getFieldSelectorTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getFieldSelectorTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.FieldSelector) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 1 = fieldName (GeneralizedIdentifier)
        pushNthChild(
            nodeIdMapCollection,
            nodeId,
            Ast.NodeKind.GeneralizedIdentifier,
            1,
            tokens,
            SemanticTokenTypes.variable,
        );

        // 3 = optionalOperator
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 3, tokens, SemanticTokenTypes.operator);
    }

    trace.exit();
}

function getFieldProjectionTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getFieldProjectionTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.FieldProjection) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 3 = optionalOperator
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 3, tokens, SemanticTokenTypes.operator);
    }

    trace.exit();
}

function getFieldSpecificationTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getFieldSpecificationTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.FieldSpecification) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 0 = optionalConstant
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 0, tokens, SemanticTokenTypes.keyword);
    }

    trace.exit();
}

function getGeneralizedIdentifierPairedExpressionTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    getPairedExpressionTokens<Ast.GeneralizedIdentifierPairedExpression>(
        nodeIdMapCollection,
        Ast.NodeKind.GeneralizedIdentifierPairedExpression,
        Ast.NodeKind.GeneralizedIdentifier,
        tokens,
        traceManager,
        correlationId,
        cancellationToken,
    );
}

function getGeneralizedIdentifierPairedAnyLiteralTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    getPairedExpressionTokens<Ast.GeneralizedIdentifierPairedAnyLiteral>(
        nodeIdMapCollection,
        Ast.NodeKind.GeneralizedIdentifierPairedAnyLiteral,
        Ast.NodeKind.GeneralizedIdentifier,
        tokens,
        traceManager,
        correlationId,
        cancellationToken,
    );
}

async function getIdentifierExpressionTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    libraryDefinitions: Library.LibraryDefinitions,
    invocationTokenIndexByIdentifier: ReadonlyMap<number, number>,
    tokens: PartialSemanticToken[],
    settings: CommonSettings & Pick<InspectionSettings, "maxDepthThreshold">,
): Promise<void> {
    const { traceManager, initialCorrelationId, cancellationToken }: CommonSettings = settings;

    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getIdentifierExpressionTokens.name,
        initialCorrelationId,
    );

    // Classification needs bindings only, not the analysis cache's host-supplied each types.
    const scopeById: Inspection.ScopeById = Inspection.ScopeUtils.createScopeById();
    let normalizedStaticLibraryIdentifiers: Set<string> | undefined;

    for (const identifierId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.IdentifierExpression) ?? []) {
        cancellationToken?.throwIfCancelled();

        const identifierExpr: Ast.IdentifierExpression | undefined = nodeIdMapCollection.astNodeById.get(
            identifierId,
        ) as Ast.IdentifierExpression | undefined;

        let tokenType: SemanticTokenTypes | undefined;
        let tokenModifiers: SemanticTokenModifiers[] = [];

        if (identifierExpr === undefined) {
            continue;
        }

        const identifier: Ast.Identifier = identifierExpr.identifier;

        switch (identifier.identifierContextKind) {
            case Ast.IdentifierContextKind.Key:
                tokenType = SemanticTokenTypes.property;
                tokenModifiers = [SemanticTokenModifiers.declaration];
                break;

            case Ast.IdentifierContextKind.Parameter:
                tokenType = SemanticTokenTypes.parameter;
                break;

            case Ast.IdentifierContextKind.Value: {
                tokenType = SemanticTokenTypes.variable;

                const literal: string = AstUtils.getIdentifierLiteral(identifierExpr);

                // Build the canonical index only if a direct lookup misses, at most once per request.
                if (
                    !libraryDefinitions.staticLibraryDefinitions.has(identifier.literal) &&
                    normalizedStaticLibraryIdentifiers === undefined
                ) {
                    normalizedStaticLibraryIdentifiers = new Set();

                    for (const key of libraryDefinitions.staticLibraryDefinitions.keys()) {
                        cancellationToken?.throwIfCancelled();
                        normalizedStaticLibraryIdentifiers.add(IdentifierUtils.getNormalizedIdentifier(key) ?? key);
                    }
                }

                if (
                    libraryDefinitions.staticLibraryDefinitions.has(identifier.literal) ||
                    normalizedStaticLibraryIdentifiers?.has(
                        IdentifierUtils.getNormalizedIdentifier(identifier.literal) ?? identifier.literal,
                    )
                ) {
                    const scope: Inspection.NodeScope =
                        // Scope inspection mutates this request's cache; resolve candidates serially.
                        // eslint-disable-next-line no-await-in-loop
                        await Inspection.assertGetOrCreateNodeScope(
                            settings,
                            nodeIdMapCollection,
                            undefined,
                            identifierId,
                            scopeById,
                        );

                    if (Inspection.ScopeUtils.findScopeItemByLiteral(scope, literal) === undefined) {
                        tokenModifiers = [SemanticTokenModifiers.defaultLibrary];
                    }
                }

                break;
            }

            case Ast.IdentifierContextKind.Keyword:
                continue;

            default:
                throw Assert.isNever(identifier.identifierContextKind);
        }

        const invocationIndex: number | undefined = invocationTokenIndexByIdentifier.get(identifierId);

        if (invocationIndex !== undefined) {
            tokens[invocationIndex] = { ...tokens[invocationIndex], tokenModifiers };

            continue;
        }

        tokens.push({
            range: PositionUtils.rangeFromTokenRange(identifierExpr.tokenRange),
            tokenModifiers,
            tokenType,
        });
    }

    trace.exit();
}

function getIdentifierPairedExpressionTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    getPairedExpressionTokens<Ast.IdentifierPairedExpression>(
        nodeIdMapCollection,
        Ast.NodeKind.IdentifierPairedExpression,
        Ast.NodeKind.Identifier,
        tokens,
        traceManager,
        correlationId,
        cancellationToken,
    );
}

function getIfExpressionTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getIfExpressionTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.IfExpression) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 0 = ifConstant, 2 = thenConstant, 4 = elseConstant
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 0, tokens, SemanticTokenTypes.keyword);
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 2, tokens, SemanticTokenTypes.keyword);
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 4, tokens, SemanticTokenTypes.keyword);
    }

    trace.exit();
}

function getInvokeExpressionTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    invocationTokenIndexByIdentifier: Map<number, number>,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getInvokeExpressionTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.InvokeExpression) ?? []) {
        cancellationToken?.throwIfCancelled();

        const identifierXor: XorNode<Ast.IdentifierExpression> | undefined = NodeIdMapUtils.invokeExpressionIdentifier(
            nodeIdMapCollection,
            nodeId,
        );

        if (
            identifierXor === undefined ||
            !XorNodeUtils.isAst(identifierXor) ||
            invocationTokenIndexByIdentifier.has(identifierXor.node.id)
        ) {
            continue;
        }

        invocationTokenIndexByIdentifier.set(identifierXor.node.id, tokens.length);

        tokens.push({
            range: PositionUtils.rangeFromTokenRange(identifierXor.node.tokenRange),
            tokenModifiers: [],
            tokenType: SemanticTokenTypes.function,
        });
    }

    trace.exit();
}

function getLetExpressionTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getLetExpressionTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.LetExpression) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 0 = letConstant, 2 = inConstant
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 0, tokens, SemanticTokenTypes.keyword);
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 2, tokens, SemanticTokenTypes.keyword);
    }

    trace.exit();
}

function getLiteralTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getLiteralTokens.name,
        correlationId,
    );

    for (const literalId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.LiteralExpression) ?? []) {
        cancellationToken?.throwIfCancelled();

        const literal: Ast.LiteralExpression | undefined = nodeIdMapCollection.astNodeById.get(literalId) as
            Ast.LiteralExpression | undefined;

        let tokenType: SemanticTokenTypes | undefined;

        switch (literal?.literalKind) {
            case Ast.LiteralKind.Numeric:
                tokenType = SemanticTokenTypes.number;
                break;

            case Ast.LiteralKind.Text:
                tokenType = SemanticTokenTypes.string;
                break;

            case Ast.LiteralKind.Logical:
            case Ast.LiteralKind.Null:
                tokenType = SemanticTokenTypes.keyword;
                break;

            default:
                continue;
        }

        tokens.push({
            range: PositionUtils.rangeFromTokenRange(literal.tokenRange),
            tokenModifiers: [],
            tokenType,
        });
    }

    trace.exit();
}

function getNullablePrimitiveTypeTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getNullablePrimitiveTypeTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.NullablePrimitiveType) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 0 = nullableConstant
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 0, tokens, SemanticTokenTypes.keyword);
    }

    trace.exit();
}

function getNullableTypeTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getNullableTypeTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.NullableType) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 0 = nullableConstant
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 0, tokens, SemanticTokenTypes.keyword);
    }

    trace.exit();
}

function getParameterTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getParameterTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.Parameter) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 0 = optionalConstant, 1 = name (Identifier)
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 0, tokens, SemanticTokenTypes.keyword);

        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Identifier, 1, tokens, SemanticTokenTypes.parameter, [
            SemanticTokenModifiers.declaration,
        ]);
    }

    trace.exit();
}

function getPrimitiveTypeTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getPrimitiveTypeTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.PrimitiveType) ?? []) {
        cancellationToken?.throwIfCancelled();

        const node: Ast.PrimitiveType | undefined = NodeIdMapUtils.astChecked<Ast.PrimitiveType>(
            nodeIdMapCollection,
            nodeId,
            Ast.NodeKind.PrimitiveType,
        );

        if (node === undefined) {
            continue;
        }

        tokens.push({
            range: PositionUtils.rangeFromTokenRange(node.tokenRange),
            tokenModifiers: [],
            tokenType: SemanticTokenTypes.type,
        });
    }

    trace.exit();
}

function getTBinOpExpressionTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getTBinOpExpressionTokens.name,
        correlationId,
    );

    const binOpExprNodeKinds: ReadonlyArray<Ast.NodeKind> = [
        Ast.NodeKind.ArithmeticExpression,
        Ast.NodeKind.AsExpression,
        Ast.NodeKind.EqualityExpression,
        Ast.NodeKind.IsExpression,
        Ast.NodeKind.LogicalExpression,
        Ast.NodeKind.MetadataExpression,
        Ast.NodeKind.NullCoalescingExpression,
        Ast.NodeKind.RelationalExpression,
    ];

    for (const nodeKind of binOpExprNodeKinds) {
        for (const binOpExprId of nodeIdMapCollection.idsByNodeKind.get(nodeKind) ?? []) {
            cancellationToken?.throwIfCancelled();

            const exprXorNode: TXorNode | undefined = NodeIdMapUtils.xor(nodeIdMapCollection, binOpExprId);

            if (exprXorNode === undefined) {
                continue;
            }

            // 1 = operator constant (TBinOpExpression: 0 = left, 1 = operator, 2 = right)
            const operatorNode: Ast.TConstant | undefined = NodeIdMapUtils.nthChildAstChecked<Ast.TConstant>(
                nodeIdMapCollection,
                exprXorNode.node.id,
                1,
                Ast.NodeKind.Constant,
            );

            if (operatorNode === undefined) {
                continue;
            }

            const tokenType: SemanticTokenTypes = [
                Ast.NodeKind.AsExpression,
                Ast.NodeKind.IsExpression,
                Ast.NodeKind.MetadataExpression,
            ].includes(exprXorNode.node.kind)
                ? SemanticTokenTypes.keyword
                : SemanticTokenTypes.operator;

            tokens.push({
                range: PositionUtils.rangeFromTokenRange(operatorNode.tokenRange),
                tokenModifiers: [],
                tokenType,
            });
        }
    }

    trace.exit();
}

function getTableTypeTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getTableTypeTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.TableType) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 0 = tableConstant
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 0, tokens, SemanticTokenTypes.type);
    }

    trace.exit();
}

function getTypePrimaryTypeTokens(
    nodeIdMapCollection: NodeIdMap.Collection,
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getTypePrimaryTypeTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.TypePrimaryType) ?? []) {
        cancellationToken?.throwIfCancelled();

        // 0 = typeConstant
        pushNthChild(nodeIdMapCollection, nodeId, Ast.NodeKind.Constant, 0, tokens, SemanticTokenTypes.type);
    }

    trace.exit();
}

function getPairedExpressionTokens<
    T extends
        | Ast.GeneralizedIdentifierPairedAnyLiteral
        | Ast.GeneralizedIdentifierPairedExpression
        | Ast.IdentifierPairedExpression,
>(
    nodeIdMapCollection: NodeIdMap.Collection,
    pairedKind: T["kind"],
    keyKind: T["key"]["kind"],
    tokens: PartialSemanticToken[],
    traceManager: TraceManager,
    correlationId: number,
    cancellationToken: ICancellationToken | undefined,
): void {
    const trace: Trace = traceManager.entry(
        ProviderTraceConstant.LocalDocumentSymbolProvider,
        getPairedExpressionTokens.name,
        correlationId,
    );

    for (const nodeId of nodeIdMapCollection.idsByNodeKind.get(pairedKind) ?? []) {
        cancellationToken?.throwIfCancelled();

        // IKeyValuePair: 0 = key, 1 = equalConstant, 2 = value
        const keyNode: T["key"] | undefined = NodeIdMapUtils.nthChildAstChecked(
            nodeIdMapCollection,
            nodeId,
            0,
            keyKind,
        );

        if (keyNode === undefined) {
            continue;
        }

        // Distinguish function definitions from variable definitions
        const valueNode: Ast.FunctionExpression | undefined = NodeIdMapUtils.nthChildAstChecked<Ast.FunctionExpression>(
            nodeIdMapCollection,
            nodeId,
            2,
            Ast.NodeKind.FunctionExpression,
        );

        tokens.push({
            range: PositionUtils.rangeFromTokenRange(keyNode.tokenRange),
            tokenModifiers: [SemanticTokenModifiers.declaration, SemanticTokenModifiers.readonly],
            tokenType: valueNode !== undefined ? SemanticTokenTypes.function : SemanticTokenTypes.variable,
        });
    }

    trace.exit();
}

function pushNthChild<T extends Ast.TNode>(
    nodeIdMapCollection: NodeIdMap.Collection,
    parentId: number,
    childNodeKind: T["kind"],
    attributeIndex: number,
    tokens: PartialSemanticToken[],
    tokenType: SemanticTokenTypes,
    tokenModifiers: SemanticTokenModifiers[] = [],
): void {
    const typeConstant: T | undefined = NodeIdMapUtils.nthChildAstChecked<T>(
        nodeIdMapCollection,
        parentId,
        attributeIndex,
        childNodeKind,
    );

    if (typeConstant === undefined) {
        return;
    }

    tokens.push({
        range: PositionUtils.rangeFromTokenRange(typeConstant.tokenRange),
        tokenModifiers,
        tokenType,
    });
}
