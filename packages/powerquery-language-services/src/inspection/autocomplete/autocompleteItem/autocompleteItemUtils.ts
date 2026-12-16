// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { CompletionItemKind, InsertTextFormat, MarkupKind, Range, TextEdit } from "vscode-languageserver-types";
import {
    IdentifierUtils,
    Keyword,
    NormalizedIdentifier,
    ParsedIdentifier,
    Type,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { Assert } from "@microsoft/powerquery-parser";
import { XorNodeUtils } from "@microsoft/powerquery-parser/lib/powerquery-parser/parser";

import type { AutocompleteItem } from "./autocompleteItem";
import { calculateJaroWinkler } from "../../../jaroWinkler";
import { Inspection } from "../../..";
import { Library } from "../../../library";

export function identifierMatchText(
    text: string | undefined,
    context: ParsedIdentifier.IdentifierContext,
): string | undefined {
    return text === undefined
        ? undefined
        : (IdentifierUtils.getNormalizedIdentifier(IdentifierUtils.parseIdentifier(text, { context })) ?? text);
}

export function fromKeywordKind(label: Keyword.KeywordKind, other?: string): AutocompleteItem {
    const jaroWinklerScore: number = other !== undefined ? calculateJaroWinkler(label, other) : 1;

    return {
        jaroWinklerScore,
        kind: CompletionItemKind.Keyword,
        label,
        commitCharacters: [" "],
        powerQueryType: Type.NotApplicableInstance,
    };
}

export function fromLibraryDefinition(
    normalizedKey: NormalizedIdentifier,
    libraryDefinition: Library.TLibraryDefinition,
    other?: string,
): Inspection.AutocompleteItem {
    const jaroWinklerScore: number = other !== undefined ? calculateJaroWinkler(normalizedKey, other) : 1;

    const isFunction: boolean = libraryDefinition.kind === Library.LibraryDefinitionKind.Function;

    return {
        jaroWinklerScore,
        kind: libraryDefinition.completionItemKind,
        label: IdentifierUtils.formatReference(normalizedKey),
        documentation: { kind: MarkupKind.PlainText, value: libraryDefinition.description },
        commitCharacters: isFunction ? ["("] : undefined,
        powerQueryType: libraryDefinition.asPowerQueryType,
    };
}

export function fromScopeItem(
    label: string,
    scopeItem: Inspection.TScopeItem,
    powerQueryType: Type.TPowerQueryType,
    editRange: Range | undefined,
    matchScore: number,
): AutocompleteItem | undefined {
    switch (scopeItem.kind) {
        case Inspection.ScopeItemKind.LetVariable:
        case Inspection.ScopeItemKind.RecordField:
        case Inspection.ScopeItemKind.SectionMember:
            if (scopeItem.value === undefined) {
                return undefined;
            }

            break;

        case Inspection.ScopeItemKind.Each:
            return undefined;

        case Inspection.ScopeItemKind.Parameter: {
            break;
        }

        case Inspection.ScopeItemKind.Undefined: {
            if (XorNodeUtils.isContext(scopeItem.xorNode)) {
                return undefined;
            }

            break;
        }

        default:
            throw Assert.isNever(scopeItem);
    }

    return {
        jaroWinklerScore: matchScore,
        kind: CompletionItemKind.Variable,
        label,
        commitCharacters: [".", "["],
        powerQueryType,
        textEdit: editRange ? TextEdit.replace(editRange, label) : undefined,
    };
}

export function createSnippetItems(): ReadonlyArray<AutocompleteItem> {
    return [
        createSnippetItem("let...in", "let\n\t${1:name} = ${2:value}\nin\n\t${0:result}"),
        createSnippetItem("if...then...else", "if ${1:condition} then ${2:trueValue} else ${3:falseValue}"),
        createSnippetItem("try...otherwise", "try ${1:expression} otherwise ${2:default}"),
        createSnippetItem("each", "each ${0:expression}"),
    ];
}

function createSnippetItem(label: string, insertText: string): AutocompleteItem {
    return {
        jaroWinklerScore: 1,
        kind: CompletionItemKind.Snippet,
        label,
        insertText,
        insertTextFormat: InsertTextFormat.Snippet,
        powerQueryType: Type.NotApplicableInstance,
    };
}

export function comparer(left: AutocompleteItem, right: AutocompleteItem): number {
    const jaroWinklerScoreDiff: number = right.jaroWinklerScore - left.jaroWinklerScore;

    if (jaroWinklerScoreDiff !== 0) {
        return jaroWinklerScoreDiff;
    } else if (left.label < right.label) {
        return -1;
    } else if (left.label > right.label) {
        return 1;
    } else {
        return 0;
    }
}
