// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";
import { expect } from "chai";

import { DefaultSettings, Lexer, ResultUtils, TaskUtils } from "../../src";
import { IdentifierUtils, Token } from "../../src/language";

describe("IdentifierUtils", () => {
    describe("parseIdentifier", () => {
        const {
            parseIdentifier,
            parseIdentifierReference,
            getIdentifierLookupKey,
            getNormalizedSourceSpelling,
            getAllowedIdentifierSpellings,
        }: typeof IdentifierUtils = IdentifierUtils;

        const reference: { readonly context: IdentifierUtils.IdentifierContext.Reference } = {
            context: IdentifierUtils.IdentifierContext.Reference,
        };

        it("uses the position to determine when quotes are optional, not to change the decoded name", () => {
            const source: string = '#"Order Total"';

            for (const context of [
                IdentifierUtils.IdentifierContext.FieldName,
                IdentifierUtils.IdentifierContext.LetBinding,
                IdentifierUtils.IdentifierContext.Reference,
            ] as const) {
                const parsed: IdentifierUtils.TParsedIdentifier = parseIdentifier(source, { context });

                expect(parsed).to.deep.include({
                    context,
                    kind: IdentifierUtils.ParsedIdentifierKind.Quoted,
                    sourceSpelling: source,
                    bodySpelling: "Order Total",
                });

                expect(parsed).not.to.have.property("lookupKey");
                expect(getIdentifierLookupKey(parsed)).to.equal("Order Total");

                expect(getNormalizedSourceSpelling(parsed)).to.equal(
                    context === IdentifierUtils.IdentifierContext.FieldName ? "Order Total" : source,
                );

                const bare: IdentifierUtils.TParsedIdentifier = parseIdentifier("Order Total", { context });

                expect(bare.kind).to.equal(
                    context === IdentifierUtils.IdentifierContext.FieldName
                        ? IdentifierUtils.ParsedIdentifierKind.Generalized
                        : IdentifierUtils.ParsedIdentifierKind.Invalid,
                );

                expect(getIdentifierLookupKey(bare)).to.equal(
                    context === IdentifierUtils.IdentifierContext.FieldName ? "Order Total" : undefined,
                );
            }
        });

        it("separates the inclusive reference marker from the escaped body and generated forms", () => {
            const parsed: IdentifierUtils.TParsedIdentifier = parseIdentifierReference('@#"@A#(0042)"', reference);

            expect(parsed).to.deep.include({
                kind: IdentifierUtils.ParsedIdentifierKind.Quoted,
                sourceSpelling: '@#"@A#(0042)"',
                identifierSpelling: '#"@A#(0042)"',
                isInclusive: true,
                isQuoted: true,
                bodySpelling: "@A#(0042)",
            });

            expect(getIdentifierLookupKey(parsed)).to.equal("@AB");
            expect(getNormalizedSourceSpelling(parsed)).to.equal('#"@A#(0042)"');
            expect(getIdentifierLookupKey(parseIdentifierReference("@foo", reference))).to.equal("foo");
            expect(getIdentifierLookupKey(parseIdentifierReference('#"@foo"', reference))).to.equal("@foo");
            const inclusive: IdentifierUtils.TParsedIdentifier = parseIdentifierReference("@foo", reference);
            expect(getAllowedIdentifierSpellings(inclusive)).to.deep.equal(["foo", '#"foo"']);

            expect(getAllowedIdentifierSpellings(inclusive, { includeInclusive: true })).to.deep.equal([
                "foo",
                '#"foo"',
                "@foo",
                '@#"foo"',
            ]);
        });

        it("rejects misplaced or repeated prefixes without changing the source", () => {
            for (const parsed of [
                parseIdentifier("@foo", reference),
                parseIdentifierReference("@", reference),
                parseIdentifierReference("@@foo", reference),
                parseIdentifierReference('#"foo"tail', reference),
            ]) {
                expect(parsed).to.deep.include({
                    context: IdentifierUtils.IdentifierContext.Reference,
                    kind: IdentifierUtils.ParsedIdentifierKind.Invalid,
                });

                for (const spelling of ['#"optional"', "optional"]) {
                    it(`renders ${spelling} safely in a parameter declaration without changing its lookup key`, async () => {
                        const parsed: IdentifierUtils.TParsedIdentifier = parseIdentifier(spelling, {
                            context: IdentifierUtils.IdentifierContext.Parameter,
                        });

                        const normalized: string | undefined = getNormalizedSourceSpelling(parsed);

                        expect(getIdentifierLookupKey(parsed)).to.equal("optional");
                        expect(getAllowedIdentifierSpellings(parsed)).to.deep.equal(['#"optional"']);

                        expect(
                            TaskUtils.isParseStageOk(
                                await TaskUtils.tryLexParse(DefaultSettings, `(${normalized}) => optional`),
                            ),
                        ).to.equal(/* value */ true);
                    });
                }

                expect(parsed).to.have.property("reason");
                expect(getIdentifierLookupKey(parsed)).to.be.undefined;
            }
        });

        it("separates hash syntax, recognized intrinsics, and ordinary quoted names", () => {
            for (const spelling of ["#date", "#Date", "#unknown"]) {
                const parsed: IdentifierUtils.TParsedIdentifier = parseIdentifierReference(spelling, reference);
                expect(parsed.kind).to.equal(IdentifierUtils.ParsedIdentifierKind.HashReference);
                expect(getIdentifierLookupKey(parsed)).to.be.undefined;
                expect(getNormalizedSourceSpelling(parsed)).to.equal(spelling === "#date" ? spelling : undefined);
            }

            expect(getIdentifierLookupKey(parseIdentifierReference('#"#date"', reference))).to.equal("#date");
        });

        it("preserves required quotes and does not repair malformed escapes or padded names", () => {
            for (const word of ["let", "null"]) {
                expect(parseIdentifier(word, reference).kind).to.equal(IdentifierUtils.ParsedIdentifierKind.Invalid);
                expect(getNormalizedSourceSpelling(parseIdentifier(`#"${word}"`, reference))).to.equal(`#"${word}"`);

                expect(
                    getNormalizedSourceSpelling(
                        parseIdentifier(`#"${word}"`, { context: IdentifierUtils.IdentifierContext.FieldName }),
                    ),
                ).to.equal(word);
            }

            const malformed: IdentifierUtils.TParsedIdentifier = parseIdentifier('#"A#(invalid)"', reference);
            expect(getNormalizedSourceSpelling(malformed)).to.equal('#"A#(invalid)"');
            expect(getIdentifierLookupKey(malformed)).to.be.undefined;

            expect(
                getNormalizedSourceSpelling(
                    parseIdentifier('#" a "', { context: IdentifierUtils.IdentifierContext.FieldName }),
                ),
            ).to.equal('#" a "');

            expect(
                getIdentifierLookupKey(
                    parseIdentifier(" a ", { context: IdentifierUtils.IdentifierContext.FieldName }),
                ),
            ).to.be.undefined;

            const trailing: IdentifierUtils.TParsedIdentifier = parseIdentifier("A.", reference);
            expect(getIdentifierLookupKey(trailing)).to.equal("A.");
            expect(getNormalizedSourceSpelling(trailing)).to.equal("A.");
        });
    });

    describe("isQuotedIdentifier", () => {
        for (const [text, expected] of [
            ['#"foo"', true],
            ['#"my value"', true],
            ['#""', true],
            ['#""""', true],
            ['#"foo""bar"', true],
            ['#"foo"""', true],
            ['#"a""""b"', true],
            ['#"line\nbreak"', true],
            ['#"let"', true],
            ['#"null"', true],
            ["", false],
            ["foo", false],
            ["let", false],
            ["null", false],
            ['"foo"', false],
            ['@#"foo"', false],
            [' #"foo"', false],
            ['#"foo" ', false],
            ['#"foo"junk', false],
            ['#"foo"junk"', false],
            ['#"foo"#"bar"', false],
            ['#"', false],
            ['#"foo', false],
            ['#"""', false],
            ['#"foo""', false],
            ['#"foo""""', false],
        ] as const) {
            it(JSON.stringify(text), () => {
                expect(IdentifierUtils.isQuotedIdentifier(text)).to.equal(expected);

                if (text.startsWith('#"')) {
                    const triedLex: Lexer.TriedLex = Lexer.tryLex(DefaultSettings, text);

                    const isCompleteIdentifier: boolean =
                        ResultUtils.isOk(triedLex) &&
                        triedLex.value.tokens.length === 1 &&
                        triedLex.value.tokens[0]?.kind === Token.TokenKind.Identifier &&
                        triedLex.value.tokens[0]?.data === text;

                    expect(isCompleteIdentifier, "lexer agrees on complete quoted identifiers").to.equal(expected);
                }
            });
        }
    });

    describe("field name round trips", () => {
        for (const [source, key, sourceSpelling] of [
            ['#"First Name"', "First Name", "First Name"],
            ['#"1"', "1", "1"],
            ['#"Name 1"', "Name 1", "Name 1"],
            ['#"A.B.C"', "A.B.C", "A.B.C"],
            ['#"Name#(lf)"', "Name\n", '#"Name#(lf)"'],
            ['#"A#(0042)"', "AB", "AB"],
            ['#"A-B"', "A-B", '#"A-B"'],
            ['#"#""A-B"""', '#"A-B"', '#"#(#)""A-B"""'],
            ['#".a"', ".a", '#".a"'],
            ['#"0x"', "0x", '#"0x"'],
            ['#""', "", '#""'],
        ] as const) {
            it(`normalizes ${JSON.stringify(source)} and formats the key as M syntax`, async () => {
                expect(
                    IdentifierUtils.getIdentifierLookupKey(
                        IdentifierUtils.parseIdentifier(source, {
                            context: IdentifierUtils.IdentifierContext.FieldName,
                        }),
                    ),
                ).to.equal(key);

                expect(IdentifierUtils.formatFieldName(key)).to.equal(sourceSpelling);

                expect(
                    IdentifierUtils.getIdentifierLookupKey(
                        IdentifierUtils.parseIdentifier(sourceSpelling, {
                            context: IdentifierUtils.IdentifierContext.FieldName,
                        }),
                    ),
                ).to.equal(key);

                expect(
                    TaskUtils.isParseStageOk(await TaskUtils.tryLexParse(DefaultSettings, `r[${sourceSpelling}]`)),
                ).to.equal(/* value */ true);
            });
        }
    });
});
