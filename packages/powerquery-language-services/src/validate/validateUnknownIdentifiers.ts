// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { ArrayUtils, Assert, CommonError, ResultUtils } from "@microsoft/powerquery-parser";
import {
    Ast,
    AstUtils,
    IdentifierUtils,
    ParsedIdentifier,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { Diagnostic, DiagnosticSeverity } from "vscode-languageserver-types";
import { NodeIdMap, NodeIdMapUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";
import { Trace } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import {
    calculateJaroWinklersWithPreparedOptions,
    findJaroWinklerSuggestionWithBaseline,
    JaroWinklerScoreCache,
    PreparedJaroWinklerOption,
    prepareJaroWinklerOptions,
} from "../jaroWinkler";
import { Inspection, LibraryUtils, PositionUtils } from "..";
import { Localization, LocalizationUtils } from "../localization";
import { DiagnosticErrorCode } from "../diagnosticErrorCode";
import { ExternalTypeRequestKind } from "../externalType/externalType";
import { ILocalizationTemplates } from "../localization/templates";
import { TriedNodeScope } from "../inspection";
import { ValidationSettings } from "./validationSettings";
import { ValidationTraceConstant } from "../trace";

export async function validateUnknownIdentifiers(
    validationSettings: ValidationSettings,
    nodeIdMapCollection: NodeIdMap.Collection,
    typeCache: Inspection.TypeCache,
): Promise<Diagnostic[]> {
    const trace: Trace = validationSettings.traceManager.entry(
        ValidationTraceConstant.Validation,
        validateUnknownIdentifiers.name,
        validationSettings.initialCorrelationId,
    );

    const updatedSettings: ValidationSettings = {
        ...validationSettings,
        initialCorrelationId: trace.id,
    };

    // Grab all identifiers in the given context.
    const identifierValues: ReadonlyArray<Ast.Identifier> = findIdentifierAsts(nodeIdMapCollection);

    // For each identifier create a Promise<TriedScope>, then await on all.
    const identifiersWithNodeScope: ReadonlyArray<IdentifierWithNodeScope> = await ArrayUtils.mapAsync<
        Ast.Identifier,
        IdentifierWithNodeScope
    >(identifierValues, async (identifier: Ast.Identifier) => {
        validationSettings.cancellationToken?.throwIfCancelled();

        const identifierExpression: Ast.IdentifierExpression | undefined =
            NodeIdMapUtils.parentAstChecked<Ast.IdentifierExpression>(
                nodeIdMapCollection,
                identifier.id,
                Ast.NodeKind.IdentifierExpression,
            );

        const parsed: ParsedIdentifier.TParsedIdentifier = IdentifierUtils.parseIdentifier(
            AstUtils.getIdentifierLiteral(identifierExpression ?? identifier),
            { context: ParsedIdentifier.IdentifierContext.Reference },
        );

        const triedNodeScope: TriedNodeScope = await Inspection.tryNodeScope(
            updatedSettings,
            nodeIdMapCollection,
            updatedSettings.eachScopeById,
            identifier.id,
            typeCache.scopeById,
        );

        if (ResultUtils.isError(triedNodeScope) && CommonError.isEarlyExitError(triedNodeScope.error.innerError)) {
            throw triedNodeScope.error;
        }

        return {
            identifier: identifierExpression ?? identifier,
            parsed,
            triedNodeScope,
        };
    });

    const unknownIdentifiers: ReadonlyArray<UnknownIdentifier> = findUnknownIdentifiers(
        validationSettings,
        identifiersWithNodeScope,
        trace.id,
    );

    const result: Diagnostic[] = unknownIdentifiersToDiagnostics(updatedSettings, unknownIdentifiers);
    trace.exit();

    return result;
}

// For context, "Tbl.AsdC" has a score of ~0.59 against "Table.AddColumn"
const JaroWinklerSuggestionThreshold: number = 0.9;

interface IdentifierWithNodeScope {
    readonly identifier: Ast.Identifier | Ast.IdentifierExpression;
    readonly parsed: ParsedIdentifier.TParsedIdentifier;
    readonly triedNodeScope: TriedNodeScope;
}

interface UnknownIdentifier {
    readonly identifier: Ast.Identifier | Ast.IdentifierExpression;
    readonly parsed: ParsedIdentifier.TParsedIdentifier;
    readonly suggestion: string | undefined;
}

function findIdentifierAsts(nodeIdMapCollection: NodeIdMap.Collection): ReadonlyArray<Ast.Identifier> {
    const identifiers: Set<number> | undefined = nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.Identifier);

    if (identifiers === undefined) {
        return [];
    }

    const astNodeById: NodeIdMap.AstNodeById = nodeIdMapCollection.astNodeById;
    const result: Ast.Identifier[] = [];

    for (const identifierId of identifiers.values()) {
        const identifier: Ast.Identifier | undefined = astNodeById.get(identifierId) as Ast.Identifier;

        if (identifier !== undefined && identifier.identifierContextKind === Ast.IdentifierContextKind.Value) {
            result.push(identifier);
        }
    }

    return result;
}

function findUnknownIdentifiers(
    validationSettings: ValidationSettings,
    identifiersWithNodeScope: ReadonlyArray<IdentifierWithNodeScope>,
    correlationId: number,
): ReadonlyArray<UnknownIdentifier> {
    const trace: Trace = validationSettings.traceManager.entry(
        ValidationTraceConstant.Validation,
        findUnknownIdentifiers.name,
        correlationId,
    );

    const unknownIdentifiers: UnknownIdentifier[] = [];

    // Snapshot keys once, but normalize candidates only when a suggestion is needed.
    const libraryKeys: ReadonlyArray<string> = LibraryUtils.getDefinitionKeys(validationSettings.library);
    let libraryOptions: ReadonlyArray<PreparedJaroWinklerOption> | undefined;

    // Local names vary by scope, but the library is shared by every identifier in this validation.
    // Keeping them separate lets repeated misspellings reuse the expensive library-wide search.
    const libraryResultByLiteral: Map<string, [number, string]> = new Map();
    const normalizedLocalIdentifierByValue: Map<string, string> = new Map();
    const scoreCache: JaroWinklerScoreCache = new JaroWinklerScoreCache();

    const suggestionByScopeMap: WeakMap<
        Inspection.ScopeMap<Inspection.TScopeItem>,
        Map<string, string | undefined>
    > = new WeakMap();

    for (const identifierWithNodeScope of identifiersWithNodeScope) {
        if (ResultUtils.isError(identifierWithNodeScope.triedNodeScope)) {
            continue;
        }

        const identifier: Ast.Identifier | Ast.IdentifierExpression = identifierWithNodeScope.identifier;
        const nodeScope: Inspection.NodeScope = identifierWithNodeScope.triedNodeScope.value;
        const parsed: ParsedIdentifier.TParsedIdentifier = identifierWithNodeScope.parsed;
        const literal: string = parsed.sourceSpelling;

        if (
            Inspection.ScopeUtils.findScopeItemByIdentifier(nodeScope, parsed) === undefined &&
            !LibraryUtils.hasDefinition(validationSettings.library, literal) &&
            !validationSettings.library.externalTypeResolver({
                kind: ExternalTypeRequestKind.Value,
                identifierLiteral: literal,
            })
        ) {
            const scopeItemByKey: Inspection.ScopeMap<Inspection.TScopeItem> = nodeScope.scopeItemByKey;

            let suggestionsByLiteral: Map<string, string | undefined> | undefined =
                suggestionByScopeMap.get(scopeItemByKey);

            if (suggestionsByLiteral === undefined) {
                suggestionsByLiteral = new Map();
                suggestionByScopeMap.set(scopeItemByKey, suggestionsByLiteral);
            }

            let suggestion: string | undefined = suggestionsByLiteral.get(literal);

            if (!suggestionsByLiteral.has(literal)) {
                const normalizedLiteral: string = literal.toLowerCase();
                let libraryResult: [number, string] | undefined = libraryResultByLiteral.get(normalizedLiteral);

                if (libraryResult === undefined) {
                    libraryOptions ??= prepareJaroWinklerOptions(libraryKeys);

                    // An empty library contributes no candidate, but local names can still provide a suggestion.
                    libraryResult =
                        libraryOptions.length === 0
                            ? [0, ""]
                            : calculateJaroWinklersWithPreparedOptions(literal, libraryOptions);

                    libraryResultByLiteral.set(normalizedLiteral, libraryResult);
                }

                const [libraryScore, librarySpelling]: [number, string] = libraryResult;

                const normalizedName: string | undefined = IdentifierUtils.getNormalizedIdentifier(parsed);
                const prefix: string = parsed.isInclusive ? "@" : "";

                const match: string | undefined = findJaroWinklerSuggestionWithBaseline(
                    normalizedName === undefined ? literal : `${prefix}${normalizedName}`,
                    scopeSuggestionOptions(scopeItemByKey, parsed.isInclusive),
                    normalizedLocalIdentifierByValue,
                    libraryScore,
                    JaroWinklerSuggestionThreshold,
                    scoreCache,
                );

                if (match !== undefined) {
                    // Prefer an ordinary binding on a tie with an inclusive spelling (e.g. #"@x").
                    const inclusive: boolean =
                        parsed.isInclusive ||
                        (match.startsWith("@") &&
                            Inspection.ScopeBindingsUtils.scopeMapGetKey(scopeItemByKey, match) === undefined);

                    const normalizedKey: string = inclusive ? match.slice(1) : match;

                    const item: Inspection.TScopeItem = Assert.asDefined(
                        Inspection.ScopeBindingsUtils.scopeMapGetKey(scopeItemByKey, normalizedKey, inclusive),
                    );

                    suggestion = Inspection.ScopeUtils.scopeItemReferenceSpelling({ normalizedKey, item }, inclusive);
                } else {
                    suggestion = libraryScore > JaroWinklerSuggestionThreshold ? librarySpelling : undefined;
                }

                suggestionsByLiteral.set(literal, suggestion);
            }

            unknownIdentifiers.push({
                identifier,
                parsed,
                suggestion,
            });
        }
    }

    trace.exit();

    return unknownIdentifiers;
}

function* scopeSuggestionOptions(
    scope: Inspection.ScopeMap<Inspection.TScopeItem>,
    inclusive: boolean,
): IterableIterator<string> {
    for (const key of Inspection.ScopeBindingsUtils.scopeMapKeys(scope, inclusive)) {
        yield inclusive ? `@${key}` : key;
    }

    if (!inclusive) {
        for (const [key, item] of Inspection.ScopeBindingsUtils.scopeMapEntries(scope, true)) {
            if (item.isRecursive) {
                yield `@${key}`;
            }
        }
    }
}

function unknownIdentifiersToDiagnostics(
    validationSettings: ValidationSettings,
    unknownIdentifiers: ReadonlyArray<UnknownIdentifier>,
): Diagnostic[] {
    const templates: ILocalizationTemplates = LocalizationUtils.getLocalizationTemplates(validationSettings.locale);

    return unknownIdentifiers.map((unknownIdentifier: UnknownIdentifier) => ({
        code: DiagnosticErrorCode.UnknownIdentifier,
        message: Localization.error_validation_unknownIdentifier(
            templates,
            unknownIdentifier.parsed.sourceSpelling,
            unknownIdentifier.suggestion,
        ),
        range: PositionUtils.rangeFromTokenRange(unknownIdentifier.identifier.tokenRange),
        severity: DiagnosticSeverity.Error,
        source: validationSettings.source,
    }));
}
