// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";
import { expect } from "chai";

import { DefaultSettings, Lexer, NoOpCancellationToken, Parser, ResultUtils, Settings, TaskUtils } from "../../src";
import { IdentifierUtils, ParsedIdentifier, Token } from "../../src/language";

describe("IdentifierUtils", () => {
    describe("parseIdentifier", () => {
        const {
            parseIdentifier,
            getNormalizedIdentifier,
            getNormalizedSourceSpelling,
            getAllowedIdentifierSpellings,
        }: typeof IdentifierUtils = IdentifierUtils;

        const reference: { readonly context: ParsedIdentifier.IdentifierContext.Reference } = {
            context: ParsedIdentifier.IdentifierContext.Reference,
        };

        it("round-trips decoded names without interpreting embedded source syntax", () => {
            for (const name of ['#"Foo"', "@Foo", "A#(0042)"]) {
                const key: ParsedIdentifier.NormalizedIdentifier = IdentifierUtils.fromDecodedName(name);
                const spelling: string = IdentifierUtils.formatReference(key);

                expect(getNormalizedIdentifier(parseIdentifier(spelling, reference))).to.equal(name);
            }
        });

        it("uses the position to determine when quotes are optional, not to change the decoded name", () => {
            const source: string = '#"Order Total"';

            for (const context of [
                ParsedIdentifier.IdentifierContext.FieldName,
                ParsedIdentifier.IdentifierContext.LetBinding,
                ParsedIdentifier.IdentifierContext.Reference,
            ] as const) {
                const parsed: ParsedIdentifier.TParsedIdentifier = parseIdentifier(source, { context });

                expect(parsed).to.deep.include({
                    context,
                    kind: ParsedIdentifier.ParsedIdentifierKind.Quoted,
                    sourceSpelling: source,
                    bodySpelling: "Order Total",
                });

                expect(parsed).not.to.have.property("lookupKey");
                expect(getNormalizedIdentifier(parsed)).to.equal("Order Total");

                expect(getNormalizedSourceSpelling(parsed)).to.equal(
                    context === ParsedIdentifier.IdentifierContext.FieldName ? "Order Total" : source,
                );

                const bare: ParsedIdentifier.TParsedIdentifier = parseIdentifier("Order Total", { context });

                expect(bare.kind).to.equal(
                    context === ParsedIdentifier.IdentifierContext.FieldName
                        ? ParsedIdentifier.ParsedIdentifierKind.Generalized
                        : ParsedIdentifier.ParsedIdentifierKind.Invalid,
                );

                expect(getNormalizedIdentifier(bare)).to.equal(
                    context === ParsedIdentifier.IdentifierContext.FieldName ? "Order Total" : undefined,
                );
            }
        });

        it("decodes escaped and ordinary quoted spellings to the same name", () => {
            const escaped: ParsedIdentifier.TParsedIdentifier = parseIdentifier('#"List#(002E)Count"', reference);
            const ordinary: ParsedIdentifier.TParsedIdentifier = parseIdentifier('#"List.Count"', reference);

            expect(getNormalizedIdentifier(escaped)).to.equal("List.Count");
            expect(getNormalizedIdentifier(ordinary)).to.equal("List.Count");
            expect(getNormalizedSourceSpelling(escaped)).to.equal('#"List#(002E)Count"');
        });

        it("separates the inclusive reference marker from the escaped body and generated forms", () => {
            const parsed: ParsedIdentifier.TParsedIdentifier = parseIdentifier('@#"@A#(0042)"', reference);

            expect(parsed).to.deep.include({
                kind: ParsedIdentifier.ParsedIdentifierKind.Quoted,
                sourceSpelling: '@#"@A#(0042)"',
                identifierSpelling: '#"@A#(0042)"',
                isInclusive: true,
                isQuoted: true,
                bodySpelling: "@A#(0042)",
            });

            expect(getNormalizedIdentifier(parsed)).to.equal("@AB");
            expect(getNormalizedSourceSpelling(parsed)).to.equal('#"@A#(0042)"');
            expect(getNormalizedIdentifier(parseIdentifier("@foo", reference))).to.equal("foo");
            const quoted: ParsedIdentifier.TParsedIdentifier = parseIdentifier('#"@foo"', reference);
            expect(quoted.isInclusive).to.equal(false);
            expect(getNormalizedIdentifier(quoted)).to.equal("@foo");
            const inclusive: ParsedIdentifier.TParsedIdentifier = parseIdentifier("@foo", reference);
            expect(getAllowedIdentifierSpellings(inclusive)).to.deep.equal(["foo", '#"foo"']);
        });

        it("rejects misplaced or repeated prefixes without changing the source", () => {
            for (const [spelling, context] of [
                ["@foo", ParsedIdentifier.IdentifierContext.LetBinding],
                ["@", reference.context],
                ["@@foo", reference.context],
                ["@#date", reference.context],
                ['#"foo"tail', reference.context],
            ] as const) {
                const parsed: ParsedIdentifier.TParsedIdentifier = parseIdentifier(spelling, { context });

                expect(parsed).to.deep.include({
                    context,
                    kind: ParsedIdentifier.ParsedIdentifierKind.Invalid,
                    sourceSpelling: spelling,
                });

                expect(parsed).to.have.property("reason");
                expect(getNormalizedIdentifier(parsed)).to.be.undefined;
            }
        });

        for (const spelling of ['#"optional"', "optional"]) {
            it(`renders ${spelling} safely in a parameter declaration without changing its lookup key`, async () => {
                const parsed: ParsedIdentifier.TParsedIdentifier = parseIdentifier(spelling, {
                    context: ParsedIdentifier.IdentifierContext.Parameter,
                });

                const normalized: string | undefined = getNormalizedSourceSpelling(parsed);

                expect(getNormalizedIdentifier(parsed)).to.equal("optional");
                expect(getAllowedIdentifierSpellings(parsed)).to.deep.equal(['#"optional"']);

                expect(
                    TaskUtils.isParseStageOk(
                        await TaskUtils.tryLexParse(DefaultSettings, `(${normalized}) => optional`),
                    ),
                ).to.equal(/* value */ true);
            });
        }

        it("separates hash syntax, recognized intrinsics, and ordinary quoted names", () => {
            for (const spelling of ["#date", "#Date", "#unknown"]) {
                const parsed: ParsedIdentifier.TParsedIdentifier = parseIdentifier(spelling, reference);
                expect(parsed.kind).to.equal(ParsedIdentifier.ParsedIdentifierKind.HashReference);
                expect(getNormalizedIdentifier(parsed)).to.be.undefined;
                expect(getNormalizedSourceSpelling(parsed)).to.equal(spelling === "#date" ? spelling : undefined);
            }

            expect(getNormalizedIdentifier(parseIdentifier('#"#date"', reference))).to.equal("#date");
        });

        for (const parser of [Parser.CombinatorialParserV2, Parser.RecursiveDescentParser]) {
            const settings: Settings = { ...DefaultSettings, parser, cancellationToken: NoOpCancellationToken };
            const strategy: string = parser === Parser.CombinatorialParserV2 ? "combinatorial" : "recursive";

            for (const text of ["let a. = 1 in a.", "[a. = 2]", "[.5 = 2]", "[Order. Total = 1]"]) {
                it(`rejects an unquoted boundary period in ${text} (${strategy})`, async () => {
                    expect(TaskUtils.isError(await TaskUtils.tryLexParse(settings, text))).to.equal(true);
                });
            }

            for (const text of ["let a.b = .5 in a.b", '[#"a." = 2, #".5" = 3]', "{a..b}"]) {
                it(`preserves valid periods in ${text} (${strategy})`, async () => {
                    expect(TaskUtils.isParseStageOk(await TaskUtils.tryLexParse(settings, text))).to.equal(true);
                });
            }

            it(`round trips a field name with a period before a space (${strategy})`, async () => {
                const spelling: string = IdentifierUtils.formatFieldName("Order. Total");
                expect(spelling).to.equal('#"Order. Total"');

                expect(TaskUtils.isParseStageOk(await TaskUtils.tryLexParse(settings, `[${spelling} = 1]`))).to.equal(
                    true,
                );
            });
        }

        it("parses a generalized field name ending in a Unicode format character", async () => {
            const name: string = "A B\uFEFF";

            expect(
                getNormalizedIdentifier(
                    parseIdentifier(name, { context: ParsedIdentifier.IdentifierContext.FieldName }),
                ),
            ).to.equal(name);

            expect(TaskUtils.isParseStageOk(await TaskUtils.tryLexParse(DefaultSettings, `[${name} = 1]`))).to.equal(
                true,
            );
        });

        it("preserves required quotes and does not repair malformed escapes or padded names", () => {
            for (const word of ["let", "null"]) {
                expect(parseIdentifier(word, reference).kind).to.equal(ParsedIdentifier.ParsedIdentifierKind.Invalid);
                expect(getNormalizedSourceSpelling(parseIdentifier(`#"${word}"`, reference))).to.equal(`#"${word}"`);

                expect(
                    getNormalizedSourceSpelling(
                        parseIdentifier(`#"${word}"`, { context: ParsedIdentifier.IdentifierContext.FieldName }),
                    ),
                ).to.equal(word);
            }

            const malformed: ParsedIdentifier.TParsedIdentifier = parseIdentifier('#"A#(invalid)"', reference);
            expect(getNormalizedSourceSpelling(malformed)).to.equal('#"A#(invalid)"');
            expect(getNormalizedIdentifier(malformed)).to.be.undefined;

            expect(
                getNormalizedSourceSpelling(
                    parseIdentifier('#" a "', { context: ParsedIdentifier.IdentifierContext.FieldName }),
                ),
            ).to.equal('#" a "');

            expect(
                getNormalizedIdentifier(
                    parseIdentifier(" a ", { context: ParsedIdentifier.IdentifierContext.FieldName }),
                ),
            ).to.be.undefined;

            const trailing: ParsedIdentifier.TParsedIdentifier = parseIdentifier("A.", reference);
            expect(getNormalizedIdentifier(trailing)).to.equal("A.");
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
            ['#"Order.  Total"', "Order.  Total", '#"Order.  Total"'],
            ['#"Order.Total"', "Order.Total", "Order.Total"],
            ['#"Order Total"', "Order Total", "Order Total"],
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
                    IdentifierUtils.getNormalizedIdentifier(
                        IdentifierUtils.parseIdentifier(source, {
                            context: ParsedIdentifier.IdentifierContext.FieldName,
                        }),
                    ),
                ).to.equal(key);

                expect(IdentifierUtils.formatFieldName(key)).to.equal(sourceSpelling);

                expect(
                    IdentifierUtils.getNormalizedIdentifier(
                        IdentifierUtils.parseIdentifier(sourceSpelling, {
                            context: ParsedIdentifier.IdentifierContext.FieldName,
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
