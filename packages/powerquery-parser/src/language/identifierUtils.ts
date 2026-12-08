// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import * as Pattern from "../common/patterns";

import * as KeywordUtils from "./keyword/keywordUtils";
import * as TextUtils from "./textUtils";

import { Assert, StringUtils } from "../common";
import {
    IdentifierContext,
    ParsedIdentifierBase,
    ParsedIdentifierKind,
    ParseIdentifierOptions,
    TParsedIdentifier,
} from "./parsedIdentifier";
import { KeywordKind } from "./keyword/keyword";
import { LanguageConstant } from "./constant/constant";

export { IdentifierContext, ParsedIdentifierKind } from "./parsedIdentifier";
export type { ParseIdentifierOptions, TParsedIdentifier } from "./parsedIdentifier";

const IdentifierStartAtPosition: RegExp = new RegExp(
    Pattern.IdentifierStartCharacter.source,
    `${Pattern.IdentifierStartCharacter.flags}y`,
);

const IdentifierPartAtPosition: RegExp = new RegExp(
    Pattern.IdentifierPartCharacters.source,
    `${Pattern.IdentifierPartCharacters.flags}y`,
);

// A spelling that needs no quotes in its context is either regular or, for field names, generalized.
type BareKind = ParsedIdentifierKind.Regular | ParsedIdentifierKind.Generalized;

export function parseIdentifier(sourceSpelling: string, options: ParseIdentifierOptions): TParsedIdentifier {
    return parseSpelling(sourceSpelling, options, false);
}

export function parseIdentifierReference(
    sourceSpelling: string,
    options: ParseIdentifierOptions & { readonly context: IdentifierContext.Reference },
): TParsedIdentifier {
    return parseSpelling(sourceSpelling, options, sourceSpelling.startsWith("@"));
}

function parseSpelling(
    sourceSpelling: string,
    options: ParseIdentifierOptions,
    isInclusive: boolean,
): TParsedIdentifier {
    const identifierSpelling: string = isInclusive ? sourceSpelling.slice(1) : sourceSpelling;

    const common: ParsedIdentifierBase = {
        context: options.context,
        sourceSpelling,
        identifierSpelling,
        isInclusive,
    };

    if (identifierSpelling.startsWith('#"')) {
        return isQuotedIdentifier(identifierSpelling)
            ? {
                  ...common,
                  kind: ParsedIdentifierKind.Quoted,
                  isQuoted: true,
                  bodySpelling: stripQuotes(identifierSpelling),
              }
            : { ...common, kind: ParsedIdentifierKind.Invalid, isQuoted: true, reason: "Malformed quoted identifier" };
    }

    if (
        options.context === IdentifierContext.Reference &&
        !isInclusive &&
        identifierSpelling.startsWith("#") &&
        isRegularIdentifier(identifierSpelling.slice(1))
    ) {
        return { ...common, kind: ParsedIdentifierKind.HashReference, isQuoted: false };
    }

    const kind: BareKind | undefined = bareKind(identifierSpelling, options.context);

    return kind === undefined
        ? {
              ...common,
              kind: ParsedIdentifierKind.Invalid,
              isQuoted: false,
              reason: "Not an identifier in this context",
          }
        : { ...common, kind, isQuoted: false };
}

function bareKind(text: string, context: IdentifierContext): BareKind | undefined {
    if (isRegularIdentifier(text) && !KeywordUtils.isKeyword(text) && text !== "null") {
        return ParsedIdentifierKind.Regular;
    }

    return (context === IdentifierContext.FieldName || context === IdentifierContext.FieldSpecification) &&
        isGeneralizedIdentifier(text) &&
        isWritableGeneralizedIdentifier(text)
        ? ParsedIdentifierKind.Generalized
        : undefined;
}

// The generalized shape check alone also matches padding and unlexable words (e.g. `.a` or `0x`).
function isWritableGeneralizedIdentifier(text: string): boolean {
    if (text.trim() !== text) {
        return false;
    }

    return text.split(/ +/).every((word: string) => {
        let index: number = 0;

        while (index < word.length) {
            const identifierLength: number | undefined = getIdentifierLength(word, index, {
                allowTrailingPeriod: true,
            });

            if (identifierLength !== undefined) {
                index += identifierLength;

                continue;
            }

            const rest: string = word.slice(index);
            const pattern: RegExp = /^0x/i.test(rest) ? Pattern.Hex : Pattern.Numeric;
            const length: number | undefined = StringUtils.regexMatchLength(pattern, word, index);

            if (length === undefined || (rest.startsWith(".") && !/^\.[1-9]/.test(rest))) {
                return false;
            }

            index += length;
        }

        return true;
    });
}

function needsQuotesAtModifierPosition(text: string, context: IdentifierContext): boolean {
    return (
        (context === IdentifierContext.Parameter && text === LanguageConstant.Optional) ||
        (context === IdentifierContext.FieldSpecification &&
            (text === LanguageConstant.Optional || text.startsWith(`${LanguageConstant.Optional} `)))
    );
}

// Returns the identifier portion, never the reference prefix. Do not decode source escapes.
export function getNormalizedSourceSpelling(parsed: TParsedIdentifier): string | undefined {
    switch (parsed.kind) {
        case ParsedIdentifierKind.Quoted:
            return bareKind(parsed.bodySpelling, parsed.context) === undefined ||
                needsQuotesAtModifierPosition(parsed.bodySpelling, parsed.context)
                ? parsed.identifierSpelling
                : parsed.bodySpelling;
        case ParsedIdentifierKind.Regular:
        case ParsedIdentifierKind.Generalized:
            return needsQuotesAtModifierPosition(parsed.identifierSpelling, parsed.context)
                ? makeQuoted(parsed.identifierSpelling)
                : parsed.identifierSpelling;
        case ParsedIdentifierKind.HashReference:
            return AllowedHashKeywords.has(parsed.identifierSpelling) ? parsed.identifierSpelling : undefined;
        case ParsedIdentifierKind.Invalid:
            return undefined;
        default:
            throw Assert.isNever(parsed);
    }
}

export function getIdentifierLookupKey(parsed: TParsedIdentifier): string | undefined {
    switch (parsed.kind) {
        case ParsedIdentifierKind.Quoted:
            return TextUtils.isValidQuotedTextBody(parsed.bodySpelling)
                ? TextUtils.unescape(parsed.bodySpelling)
                : undefined;
        case ParsedIdentifierKind.Regular:
        case ParsedIdentifierKind.Generalized:
            return parsed.identifierSpelling;
        case ParsedIdentifierKind.HashReference:
        case ParsedIdentifierKind.Invalid:
            return undefined;
        default:
            throw Assert.isNever(parsed);
    }
}

export function getAllowedIdentifierSpellings(
    parsed: TParsedIdentifier,
    options?: { readonly includeInclusive?: boolean },
): ReadonlyArray<string> {
    const source: string | undefined = getNormalizedSourceSpelling(parsed);
    let forms: string[];

    if (source === undefined) {
        return [];
    } else if (parsed.kind === ParsedIdentifierKind.HashReference) {
        return [source];
    } else if (parsed.kind === ParsedIdentifierKind.Quoted) {
        if (!TextUtils.isValidQuotedTextBody(parsed.bodySpelling)) {
            return [];
        }

        forms = source === parsed.bodySpelling ? [parsed.identifierSpelling, source] : [parsed.identifierSpelling];
    } else if (source !== parsed.identifierSpelling) {
        forms = [source];
    } else {
        forms =
            parsed.kind === ParsedIdentifierKind.Generalized
                ? [makeQuoted(source), source]
                : [source, makeQuoted(source)];
    }

    if (!options?.includeInclusive) {
        return forms;
    }

    // A generalized field spelling may need its quotes back in an inclusive reference.
    const referenceForms: string[] = forms.filter(
        (form: string) => isQuotedIdentifier(form) || bareKind(form, IdentifierContext.Reference) !== undefined,
    );

    return forms.concat(referenceForms.map(prefixInclusiveConstant));
}

// Returns the length of the identifier starting at the given index.
export function getIdentifierLength(
    text: string,
    index: number,
    options?: { readonly allowTrailingPeriod?: boolean },
): number | undefined {
    const allowTrailingPeriod: boolean = options?.allowTrailingPeriod ?? DefaultAllowTrailingPeriod;
    const startingIndex: number = index;
    const textLength: number = text.length;

    let state: IdentifierRegexpState = IdentifierRegexpState.Start;
    let matchLength: number | undefined;

    while (state !== IdentifierRegexpState.Done) {
        if (index === textLength) {
            return index - startingIndex;
        }

        switch (state) {
            case IdentifierRegexpState.Start:
                matchLength = StringUtils.regexMatchLength(IdentifierStartAtPosition, text, index);

                if (matchLength === undefined) {
                    state = IdentifierRegexpState.Done;
                } else {
                    state = IdentifierRegexpState.RegularIdentifier;
                    index += matchLength;
                }

                break;

            // We should allow a single period as part of the identifier,
            // but only if it's not the last character and not followed by another period.
            // Allow an exception for when it's the last character and allowTrailingPeriod is true.
            case IdentifierRegexpState.RegularIdentifier: {
                const currentChr: string | undefined = text[index];

                if (currentChr === undefined) {
                    state = IdentifierRegexpState.Done;
                } else if (currentChr === ".") {
                    const nextChr: string | undefined = text[index + 1];

                    // If we have a single period we might include it as part of the identifier when:
                    // 1. It's not the last character and not followed by another period
                    // 2. It's the last character and allowTrailingPeriod is true
                    if ((nextChr && nextChr !== ".") || (nextChr === undefined && allowTrailingPeriod)) {
                        index += 1;
                    } else {
                        state = IdentifierRegexpState.Done;
                    }
                } else {
                    matchLength = StringUtils.regexMatchLength(IdentifierPartAtPosition, text, index);

                    if (matchLength === undefined) {
                        state = IdentifierRegexpState.Done;
                    } else {
                        index += matchLength;
                    }
                }

                break;
            }

            default:
                throw Assert.isNever(state);
        }
    }

    return index !== startingIndex ? index - startingIndex : undefined;
}

// Returns true only when the entire text is one quoted identifier, including doubled quote escapes.
export function isQuotedIdentifier(text: string): boolean {
    return findQuotedIdentifierQuotes(text, 0)?.indexEnd === text.length;
}

// The input is a lookup key, not already-quoted source.
export function quoteIdentifier(lookupKey: string): string {
    return makeQuoted(TextUtils.escape(lookupKey));
}

// When rendering a stored field name, produce valid M source without treating the name itself as source spelling.
export function formatFieldName(name: string): string {
    return bareKind(name, IdentifierContext.FieldName) === undefined ? quoteIdentifier(name) : name;
}

const enum IdentifierRegexpState {
    Done = "Done",
    RegularIdentifier = "RegularIdentifier",
    Start = "Start",
}

// Finds the locations of quotes in a quoted identifier.
// Returns undefined if the identifier is not quoted.
function findQuotedIdentifierQuotes(text: string, index: number): StringUtils.FoundQuotes | undefined {
    if (text[index] !== "#") {
        return undefined;
    }

    return StringUtils.findQuotes(text, index + 1);
}

// Assuming the text is a generalized identifier, returns the length of the identifier.
function getGeneralizedIdentifierLength(text: string, index: number): number | undefined {
    const startingIndex: number = index;
    const textLength: number = text.length;

    let continueMatching: boolean = true;

    while (continueMatching) {
        const currentChr: string | undefined = text[index];

        if (currentChr === " ") {
            index += 1;
        } else if (currentChr === ".") {
            if (text[index - 1] === ".") {
                break;
            }

            index += 1;
        } else {
            const matchLength: number | undefined = StringUtils.regexMatchLength(
                Pattern.IdentifierPartCharacters,
                text,
                index,
            );

            if (matchLength === undefined) {
                break;
            }

            index += matchLength;
        }

        if (index >= textLength) {
            continueMatching = false;
        }
    }

    return index !== startingIndex ? index - startingIndex : undefined;
}

function makeQuoted(text: string): string {
    return `#"${text}"`;
}

function prefixInclusiveConstant(text: string): string {
    return `@${text}`;
}

function isGeneralizedIdentifier(text: string): boolean {
    return text.length > 0 && getGeneralizedIdentifierLength(text, 0) === text.length;
}

function isRegularIdentifier(text: string): boolean {
    return text.length > 0 && getIdentifierLength(text, 0, { allowTrailingPeriod: true }) === text.length;
}

function stripQuotes(text: string): string {
    return text.slice(2, -1);
}

const DefaultAllowTrailingPeriod: boolean = false;

const AllowedHashKeywords: ReadonlySet<string> = new Set([
    KeywordKind.HashBinary,
    KeywordKind.HashDate,
    KeywordKind.HashDateTime,
    KeywordKind.HashDateTimeZone,
    KeywordKind.HashDuration,
    KeywordKind.HashInfinity,
    KeywordKind.HashNan,
    KeywordKind.HashSections,
    KeywordKind.HashShared,
    KeywordKind.HashTable,
    KeywordKind.HashTime,
]);
