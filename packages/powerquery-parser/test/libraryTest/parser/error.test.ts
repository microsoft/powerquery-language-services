// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";
import { expect } from "chai";

import {
    Assert,
    CommonError,
    DefaultSettings,
    Lexer,
    Localization,
    Settings,
    Task,
    TaskUtils,
    Templates,
} from "../../../src";
import {
    CombinatorialParserV2,
    Disambiguation,
    ParseError,
    Parser,
    ParseState,
    ParseStateUtils,
    RecursiveDescentParser,
} from "../../../src/parser";
import { AssertTestUtils } from "../../testUtils";
import { Ast } from "../../../src/language";

const DefaultSettingsWithStrict: Settings = {
    ...DefaultSettings,
    newParseState: (lexerSnapshot: Lexer.LexerSnapshot, overrides: Partial<ParseState> | undefined) => {
        overrides = overrides ?? {};

        return ParseStateUtils.newState(lexerSnapshot, {
            ...overrides,
            disambiguationBehavior: overrides.disambiguationBehavior ?? Disambiguation.DismabiguationBehavior.Strict,
        });
    },
};

async function assertGetCsvContinuationError(text: string): Promise<ParseError.ExpectedCsvContinuationError> {
    const innerError: ParseError.TInnerParseError = (
        await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
    ).innerError;

    Assert.isTrue(
        innerError instanceof ParseError.ExpectedCsvContinuationError,
        "innerError instanceof ParseError.ExpectedCsvContinuationError",
    );

    return innerError as ParseError.ExpectedCsvContinuationError;
}

describe("Common.MaxDepthReachedError", () => {
    it("preserves the error and formats its threshold in the requested locale", () => {
        const locale: string = "fr-FR";
        const threshold: number = 137;

        const template: string = Assert.asDefined(
            Templates.TemplatesByLocale.get(locale.toLowerCase()),
        ).error_common_maxDepthReached;

        const error: CommonError.MaxDepthReachedError = new CommonError.MaxDepthReachedError(threshold, locale);
        const commonError: CommonError.CommonError = CommonError.ensureCommonError(error, locale);

        expect(commonError.innerError).to.equal(error);
        expect(commonError.message).to.equal(template.replace("{threshold}", threshold.toString()));
    });

    it("includes the configured threshold in every supported locale", () => {
        for (const locale of Templates.TemplatesByLocale.keys()) {
            const error: CommonError.MaxDepthReachedError = new CommonError.MaxDepthReachedError(137, locale);
            expect(error.message, locale).to.include("137");
        }
    });
});

describe("Parser.Error", () => {
    it("allows the parsing limit and returns a common error past it", async () => {
        const settings: (parsing: number) => Settings = (parsing: number): Settings => ({
            ...DefaultSettings,
            maxDepthThreshold: { parsing },
        });

        const allowed: Task.TriedLexParseTask = await TaskUtils.tryLexParse(settings(2), "1");
        expect(TaskUtils.isParseStageOk(allowed)).to.equal(true);

        const stopped: Task.TriedLexParseTask = await TaskUtils.tryLexParse(settings(1), "1");
        TaskUtils.assertIsParseStageCommonError(stopped);
        expect(stopped.error.innerError).to.be.instanceOf(CommonError.MaxDepthReachedError);
        expect(stopped.error.innerError).to.have.property("threshold", 1);
    });

    for (const [description, text, parser, limit] of [
        ["a flat binary operator chain", "1 + 1 + 1 + 1 + 1", DefaultSettings.parser, 6],
        ["a binary operator with a deep right operand", "1 + [a=1][a][a][a]", DefaultSettings.parser, 8],
        ["a left-associative chain in recursive descent", `1${" as number".repeat(6)}`, RecursiveDescentParser, 8],
    ] as const) {
        it(`counts reparented descendants in ${description}`, async () => {
            function settings(parsing: number): Settings {
                return {
                    ...DefaultSettings,
                    parser,
                    maxDepthThreshold: { parsing },
                };
            }

            const allowed: Task.TriedLexParseTask = await TaskUtils.tryLexParse(settings(limit), text);
            expect(TaskUtils.isParseStageOk(allowed)).to.equal(true);

            const stopped: Task.TriedLexParseTask = await TaskUtils.tryLexParse(settings(limit - 1), text);
            TaskUtils.assertIsParseStageCommonError(stopped);

            expect(stopped.error.innerError).to.be.instanceOf(CommonError.MaxDepthReachedError);
            expect(stopped.error.innerError).to.have.property("threshold", limit - 1);
        });
    }

    it("does not charge lookahead-resolved parentheses or brackets to the disambiguation limit", async () => {
        const text: string = `${"(".repeat(21)}[a = [b = 1]]${")".repeat(21)}`;
        const settings: Settings = { ...DefaultSettings, maxDepthThreshold: { disambiguation: 0 } };

        expect(TaskUtils.isParseStageOk(await TaskUtils.tryLexParse(settings, text))).to.equal(true);

        const stopped: Task.TriedLexParseTask = await TaskUtils.tryLexParse(
            { ...settings, maxDepthThreshold: { disambiguation: 0, parsing: 10 } },
            text,
        );

        TaskUtils.assertIsParseStageCommonError(stopped);
        expect(stopped.error.innerError).to.be.instanceOf(CommonError.MaxDepthReachedError);
        expect(stopped.error.innerError).to.have.property("threshold", 10);
    });

    it("allows nested speculative reads at the limit and stops them past it", async () => {
        const text: string = "((1";

        const allowed: Task.TriedLexParseTask = await TaskUtils.tryLexParse(
            { ...DefaultSettings, maxDepthThreshold: { disambiguation: 2 } },
            text,
        );

        expect(TaskUtils.isParseStageParseError(allowed)).to.equal(true);

        const stopped: Task.TriedLexParseTask = await TaskUtils.tryLexParse(
            { ...DefaultSettings, maxDepthThreshold: { disambiguation: 1 } },
            text,
        );

        TaskUtils.assertIsParseStageCommonError(stopped);
        expect(stopped.error.innerError).to.be.instanceOf(CommonError.MaxDepthReachedError);
        expect(stopped.error.innerError).to.have.property("threshold", 1);
    });

    it("does not try section parsing after expression parsing reaches its depth limit", async () => {
        const tried: Task.TriedLexParseTask = await TaskUtils.tryLexParse(
            {
                ...DefaultSettings,
                maxDepthThreshold: { parsing: 1 },
                parser: {
                    ...DefaultSettings.parser,
                    readSectionDocument: () => {
                        throw new Error("Section fallback must not run after a depth failure");
                    },
                },
            },
            "1",
        );

        TaskUtils.assertIsParseStageCommonError(tried);
        expect(tried.error.innerError).to.be.instanceOf(CommonError.MaxDepthReachedError);
    });

    it("RequiredParameterAfterOptionalParameterError: (optional x, y) => x", async () => {
        const text: string = "(optional x, y) => x";

        const innerError: ParseError.TInnerParseError = (
            await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
        ).innerError;

        expect(innerError instanceof ParseError.RequiredParameterAfterOptionalParameterError).to.equal(
            true,
            innerError.message,
        );
    });

    it("UnterminatedSequence (Bracket): let x = [", async () => {
        const text: string = "let x = [";

        const innerError: ParseError.TInnerParseError = (
            await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
        ).innerError;

        expect(innerError instanceof ParseError.UnterminatedSequence).to.equal(true, innerError.message);

        expect((innerError as ParseError.UnterminatedSequence).kind).to.equal(
            ParseError.SequenceKind.Bracket,
            innerError.message,
        );
    });

    it("UnterminatedSequence (Parenthesis): let x = (1", async () => {
        const text: string = "let x = (1";

        const innerError: ParseError.TInnerParseError = (
            await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
        ).innerError;

        expect(innerError instanceof ParseError.UnterminatedSequence).to.equal(true, innerError.message);

        expect((innerError as ParseError.UnterminatedSequence).kind).to.equal(
            ParseError.SequenceKind.Parenthesis,
            innerError.message,
        );
    });

    describe(`UnusedTokensRemainError`, () => {
        it("default parser", async () => {
            const text: string = "1 1";

            const innerError: ParseError.TInnerParseError = (
                await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
            ).innerError;

            expect(innerError instanceof ParseError.UnusedTokensRemainError).to.equal(true, innerError.message);
        });

        it("custom start", async () => {
            const customSettings: Settings = {
                ...DefaultSettings,
                parser: RecursiveDescentParser,
                // eslint-disable-next-line require-await
                parserEntryPoint: async (state: ParseState, parser: Parser): Promise<Ast.TNode> =>
                    parser.readIdentifier(state, parser, Ast.IdentifierContextKind.Value, undefined),
            };

            const text: string = "a b";

            const innerError: ParseError.TInnerParseError = (
                await AssertTestUtils.assertGetParseError(customSettings, text)
            ).innerError;

            expect(innerError instanceof ParseError.UnusedTokensRemainError).to.equal(true, innerError.message);
        });
    });

    describe(`Dangling comma`, () => {
        it(`LetExpression`, async () => {
            const text: string = "let a = 1, in 1";

            const continuationError: ParseError.ExpectedCsvContinuationError =
                await assertGetCsvContinuationError(text);

            expect(continuationError.message).to.equal(
                Localization.error_parse_csvContinuation(
                    Templates.DefaultTemplates,
                    ParseError.CsvContinuationKind.LetExpression,
                ),
            );
        });

        it(`ListExpression`, async () => {
            const text: string = "{1, }";

            const continuationError: ParseError.ExpectedCsvContinuationError =
                await assertGetCsvContinuationError(text);

            expect(continuationError.message).to.equal(
                Localization.error_parse_csvContinuation(
                    Templates.DefaultTemplates,
                    ParseError.CsvContinuationKind.DanglingComma,
                ),
            );
        });

        it(`FunctionExpression`, async () => {
            const text: string = "(a, ) => a";

            const continuationError: ParseError.ExpectedCsvContinuationError =
                await assertGetCsvContinuationError(text);

            expect(continuationError.message).to.equal(
                Localization.error_parse_csvContinuation(
                    Templates.DefaultTemplates,
                    ParseError.CsvContinuationKind.DanglingComma,
                ),
            );
        });

        it(`FunctionType`, async () => {
            const text: string = "type function (a as number, ) as number";

            const continuationError: ParseError.ExpectedCsvContinuationError =
                await assertGetCsvContinuationError(text);

            expect(continuationError.message).to.equal(
                Localization.error_parse_csvContinuation(
                    Templates.DefaultTemplates,
                    ParseError.CsvContinuationKind.DanglingComma,
                ),
            );
        });

        it(`RecordExpression`, async () => {
            const text: string = "[a = 1,]";

            const continuationError: ParseError.ExpectedCsvContinuationError =
                await assertGetCsvContinuationError(text);

            expect(continuationError.message).to.equal(
                Localization.error_parse_csvContinuation(
                    Templates.DefaultTemplates,
                    ParseError.CsvContinuationKind.DanglingComma,
                ),
            );
        });

        it(`RecordType`, async () => {
            const text: string = "type [a = 1,]";

            const continuationError: ParseError.ExpectedCsvContinuationError =
                await assertGetCsvContinuationError(text);

            expect(continuationError.message).to.equal(
                Localization.error_parse_csvContinuation(
                    Templates.DefaultTemplates,
                    ParseError.CsvContinuationKind.DanglingComma,
                ),
            );
        });

        it(`TableType`, async () => {
            const text: string = "type table [a = 1,]";

            const continuationError: ParseError.ExpectedCsvContinuationError =
                await assertGetCsvContinuationError(text);

            expect(continuationError.message).to.equal(
                Localization.error_parse_csvContinuation(
                    Templates.DefaultTemplates,
                    ParseError.CsvContinuationKind.DanglingComma,
                ),
            );
        });
    });

    describe(`Expected comma`, () => {
        it(`LetExpression`, async () => {
            const text: string = "let foo = 1 bar = 1 in foo + bar";

            const innerError: ParseError.TInnerParseError = (
                await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
            ).innerError;

            expect(innerError instanceof ParseError.ExpectedClosingTokenKind).to.equal(true, innerError.message);
        });

        it(`ListExpression`, async () => {
            const text: string = "{1 2}";

            const innerError: ParseError.TInnerParseError = (
                await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
            ).innerError;

            expect(innerError instanceof ParseError.ExpectedClosingTokenKind).to.equal(true, innerError.message);
        });

        it(`RecordExpression`, async () => {
            const text: string = "[foo = 1 bar = 1]";

            const innerError: ParseError.TInnerParseError = (
                await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
            ).innerError;

            expect(innerError instanceof ParseError.ExpectedClosingTokenKind).to.equal(true, innerError.message);
        });

        it(`RecordLiteral`, async () => {
            const text: string = "[foo = 1 bar = 2]section baz;";

            const innerError: ParseError.TInnerParseError = (
                await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
            ).innerError;

            expect(innerError instanceof ParseError.ExpectedClosingTokenKind).to.equal(true, innerError.message);
        });

        it(`RecordType`, async () => {
            const text: string = "type [foo = number bar = number]";

            const innerError: ParseError.TInnerParseError = (
                await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
            ).innerError;

            expect(innerError instanceof ParseError.ExpectedClosingTokenKind).to.equal(true, innerError.message);
        });

        it(`TableType`, async () => {
            const text: string = "type table [a = 1 b = 2]";

            const innerError: ParseError.TInnerParseError = (
                await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
            ).innerError;

            expect(innerError instanceof ParseError.ExpectedClosingTokenKind).to.equal(true, innerError.message);
        });
    });

    it(`catch doesn't allow parameter typing`, async () => {
        const text: string = `try 1 catch (x as number) => 0`;

        const innerError: ParseError.TInnerParseError = (
            await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
        ).innerError;

        expect(innerError instanceof ParseError.InvalidCatchFunctionError).to.equal(true, innerError.message);
    });

    it(`catch doesn't allow return typing`, async () => {
        const text: string = `try 1 catch (x) as number => 0`;

        const innerError: ParseError.TInnerParseError = (
            await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
        ).innerError;

        expect(innerError instanceof ParseError.InvalidCatchFunctionError).to.equal(true, innerError.message);
    });

    it(`catch doesn't allow multiple parameters`, async () => {
        const text: string = `try 1 catch (x, y) => 0`;

        const innerError: ParseError.TInnerParseError = (
            await AssertTestUtils.assertGetParseError(DefaultSettingsWithStrict, text)
        ).innerError;

        expect(innerError instanceof ParseError.InvalidCatchFunctionError).to.equal(true, innerError.message);
    });

    describe(`Invalid binary operator sequences`, () => {
        for (const [parserName, parser] of [
            ["CombinatorialParserV2", CombinatorialParserV2],
            ["RecursiveDescentParser", RecursiveDescentParser],
        ] as const) {
            describe(parserName, () => {
                const parserSettings: Settings = {
                    ...DefaultSettings,
                    parser,
                };

                for (const [text, expectedTokenData] of [
                    ["a as number = b", "="],
                    ["1 as number + 1", "+"],
                    ["1 is number as number", "as"],
                    ["1 is number = true", "="],
                    ["1 as nullable number + 1", "+"],
                    ["1 is nullable number as number", "as"],
                    ["1 as type + 1", "+"],
                    ["1 meta [] meta []", "meta"],
                    ["1 as number meta []", "meta"],
                    ["1 is number meta []", "meta"],
                    ["1 ?? 2 as number + 3", "+"],
                    ["1 + 2 as number + 3", "+"],
                ] as const) {
                    it(`reports UnusedTokensRemainError for: ${text}`, async () => {
                        const innerError: ParseError.TInnerParseError = (
                            await AssertTestUtils.assertGetParseError(parserSettings, text)
                        ).innerError;

                        expect(innerError).to.be.instanceOf(ParseError.UnusedTokensRemainError, innerError.message);

                        expect((innerError as ParseError.UnusedTokensRemainError).firstUnusedToken.data).to.equal(
                            expectedTokenData,
                        );
                    });
                }

                it(`reports ExpectedTokenKindError for: (1 as number + 1)`, async () => {
                    const innerError: ParseError.TInnerParseError = (
                        await AssertTestUtils.assertGetParseError(parserSettings, "(1 as number + 1)")
                    ).innerError;

                    expect(innerError).to.be.instanceOf(ParseError.ExpectedTokenKindError, innerError.message);
                    expect((innerError as ParseError.ExpectedTokenKindError).foundToken?.token.data).to.equal("+");
                });

                for (const text of ["let x = 1 as number + 1 in x", "{1 as number + 1}"]) {
                    it(`reports ExpectedClosingTokenKind for: ${text}`, async () => {
                        const innerError: ParseError.TInnerParseError = (
                            await AssertTestUtils.assertGetParseError(parserSettings, text)
                        ).innerError;

                        expect(innerError).to.be.instanceOf(ParseError.ExpectedClosingTokenKind, innerError.message);

                        expect((innerError as ParseError.ExpectedClosingTokenKind).foundToken?.token.data).to.equal(
                            "+",
                        );
                    });
                }

                for (const [text, expectedKind] of [
                    ["(1 as number) + 1", Ast.NodeKind.ArithmeticExpression],
                    ["1 as number is number", Ast.NodeKind.IsExpression],
                    ["1 as number and true", Ast.NodeKind.LogicalExpression],
                    ["1 is number and true", Ast.NodeKind.LogicalExpression],
                    ["1 + 2 meta []", Ast.NodeKind.ArithmeticExpression],
                    ["1 ?? 2 as number", Ast.NodeKind.NullCoalescingExpression],
                ] as const) {
                    it(`parses valid contrast expression: ${text}`, async () => {
                        const ok: Task.ParseTaskOk = await AssertTestUtils.assertGetLexParseOk(parserSettings, text);
                        expect(ok.ast.kind).to.equal(expectedKind);
                    });
                }

                it(`stops readEqualityExpression before lower-precedence operators`, async () => {
                    const customSettings: Settings = {
                        ...parserSettings,
                        parserEntryPoint: (state: ParseState, p: Parser): Promise<Ast.TNode> =>
                            p.readEqualityExpression(state, p, undefined),
                    };

                    const innerError: ParseError.TInnerParseError = (
                        await AssertTestUtils.assertGetParseError(customSettings, "1 = 2 as logical")
                    ).innerError;

                    expect(innerError).to.be.instanceOf(ParseError.UnusedTokensRemainError, innerError.message);
                    expect((innerError as ParseError.UnusedTokensRemainError).firstUnusedToken.data).to.equal("as");
                });
            });
        }
    });
});
