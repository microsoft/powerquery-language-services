// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";
import {
    Assert,
    CommonError,
    ExpiredCancellationToken,
    ICancellationToken,
    NoOpCancellationToken,
    Result,
    ResultUtils,
} from "@microsoft/powerquery-parser";
import { FoldingRange, SemanticTokenModifiers, SemanticTokenTypes } from "vscode-languageserver-types";
import { Trace, TraceConstant, TraceManager } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";
import type { Range } from "vscode-languageserver-textdocument";

import {
    Analysis,
    AnalysisSettings,
    Inspection,
    Library,
    NullSymbolProvider,
    PartialSemanticToken,
    Position,
    SignatureHelp,
} from "../../src";
import { TestConstants, TestUtils } from "..";
import { AutocompleteItem } from "../../src/inspection";
import { expect } from "chai";
import { removeOverlappingTokens } from "../../src/providers/localDocumentProvider/partialSemanticToken";

describe(`SimpleLocalDocumentSymbolProvider`, () => {
    const IsolatedAnalysisSettings: AnalysisSettings = {
        ...TestConstants.SimpleLibraryAnalysisSettings,
        languageAutocompleteItemProviderFactory: () => NullSymbolProvider.singleton(),
        libraryProviderFactory: (_library: Library.ILibrary) => NullSymbolProvider.singleton(),
    };

    async function runTest(params: {
        readonly textWithPipe: string;
        readonly expected: {
            readonly labels: ReadonlyArray<string>;
            readonly isTextEdit: boolean;
        };
        readonly cancellationToken?: ICancellationToken;
    }): Promise<void> {
        const actual: ReadonlyArray<AutocompleteItem> | undefined = await TestUtils.assertAutocompleteAnalysis({
            ...params,
            analysisSettings: IsolatedAnalysisSettings,
        });

        TestUtils.assertEqualAbridgedAutocompleteItems({
            expected: params.expected.labels.map((label: string) => ({
                label,
                isTextEdit: params.expected.isTextEdit,
            })),
            actual: (actual ?? []).map(TestUtils.abridgedAutocompleteItem),
        });
    }

    describe(`getAutocompleteItems`, () => {
        describe(`scope`, () => {
            describe(`${Inspection.ScopeItemKind.LetVariable}`, () => {
                it(`match all`, async () =>
                    await runTest({
                        textWithPipe: `let foo = 1, bar = 2, foobar = 3 in |`,
                        expected: {
                            labels: [
                                `foo`,
                                `@foo`,
                                `#"foo"`,
                                `@#"foo"`,
                                `bar`,
                                `@bar`,
                                `#"bar"`,
                                `@#"bar"`,
                                `foobar`,
                                `@foobar`,
                                `#"foobar"`,
                                `@#"foobar"`,
                            ],
                            isTextEdit: false,
                        },
                    }));

                it(`match some`, async () =>
                    await runTest({
                        textWithPipe: `let foo = 1, bar = 2, foobar = 3 in foo|`,
                        expected: {
                            labels: [
                                `foo`,
                                `@foo`,
                                `#"foo"`,
                                `@#"foo"`,
                                `bar`,
                                `@bar`,
                                `#"bar"`,
                                `@#"bar"`,
                                `foobar`,
                                `@foobar`,
                                `#"foobar"`,
                                `@#"foobar"`,
                            ],
                            isTextEdit: true,
                        },
                    }));
            });

            describe(`${Inspection.ScopeItemKind.Parameter}`, () => {
                it(`match all`, async () =>
                    await runTest({
                        textWithPipe: `(foo, bar, foobar) => |`,
                        expected: {
                            labels: [`foo`, `#"foo"`, `bar`, `#"bar"`, `foobar`, `#"foobar"`],
                            isTextEdit: false,
                        },
                    }));

                it(`match some`, async () =>
                    await runTest({
                        textWithPipe: `(foo, bar, foobar) => foo|`,
                        expected: {
                            labels: [`foo`, `#"foo"`, `bar`, `#"bar"`, `foobar`, `#"foobar"`],
                            isTextEdit: true,
                        },
                    }));
            });

            describe(`${Inspection.ScopeItemKind.RecordField}`, () => {
                it(`match all`, async () =>
                    await runTest({
                        textWithPipe: `[foo = 1, bar = 2, foobar = 3, x = |][`,
                        expected: {
                            labels: [
                                `foo`,
                                `@foo`,
                                `#"foo"`,
                                `@#"foo"`,
                                `bar`,
                                `@bar`,
                                `#"bar"`,
                                `@#"bar"`,
                                `foobar`,
                                `@foobar`,
                                `#"foobar"`,
                                `@#"foobar"`,
                                `@x`,
                                `@#"x"`,
                            ],
                            isTextEdit: false,
                        },
                    }));

                it(`match some`, async () =>
                    await runTest({
                        textWithPipe: `[foo = 1, bar = 2, foobar = 3, x = foo|`,
                        expected: {
                            labels: [
                                `foo`,
                                `@foo`,
                                `#"foo"`,
                                `@#"foo"`,
                                `bar`,
                                `@bar`,
                                `#"bar"`,
                                `@#"bar"`,
                                `foobar`,
                                `@foobar`,
                                `#"foobar"`,
                                `@#"foobar"`,
                                `@x`,
                                `@#"x"`,
                            ],
                            isTextEdit: true,
                        },
                    }));
            });

            describe(`${Inspection.ScopeItemKind.SectionMember}`, () => {
                it(`match all`, async () =>
                    await runTest({
                        textWithPipe: `section; foo = 1; bar = 2; foobar = 3; x = |`,
                        expected: {
                            labels: [
                                `foo`,
                                `@foo`,
                                `#"foo"`,
                                `@#"foo"`,
                                `bar`,
                                `@bar`,
                                `#"bar"`,
                                `@#"bar"`,
                                `foobar`,
                                `@foobar`,
                                `#"foobar"`,
                                `@#"foobar"`,
                                `@x`,
                                `@#"x"`,
                            ],
                            isTextEdit: false,
                        },
                    }));

                it(`match some`, async () =>
                    await runTest({
                        textWithPipe: `section; foo = 1; bar = 2; foobar = 3; x = foo|`,
                        expected: {
                            labels: [
                                `foo`,
                                `@foo`,
                                `#"foo"`,
                                `@#"foo"`,
                                `bar`,
                                `@bar`,
                                `#"bar"`,
                                `@#"bar"`,
                                `foobar`,
                                `@foobar`,
                                `#"foobar"`,
                                `@#"foobar"`,
                                `@x`,
                                `@#"x"`,
                            ],
                            isTextEdit: true,
                        },
                    }));
            });
        });

        describe(`fieldAccess`, () => {
            describe(`fieldProjection`, () => {
                it(`match all`, async () =>
                    await runTest({
                        textWithPipe: `[foo = 1, bar = 2, foobar = 3][|`,
                        expected: {
                            labels: [`foo`, `bar`, `foobar`],
                            isTextEdit: false,
                        },
                    }));

                it(`match some`, async () =>
                    await runTest({
                        textWithPipe: `[foo = 1, bar = 2, foobar = 3][[foo|`,
                        expected: {
                            labels: [`foo`, `bar`, `foobar`],
                            isTextEdit: true,
                        },
                    }));

                it(`no repeats`, async () =>
                    await runTest({
                        textWithPipe: `[foo = 1, bar = 2, foobar = 3][[foo], [|`,
                        expected: {
                            labels: [`foo`, `bar`, `foobar`],
                            isTextEdit: false,
                        },
                    }));
            });

            describe(`fieldSelection`, () => {
                it(`match all`, async () =>
                    await runTest({
                        textWithPipe: `[foo = 1, bar = 2, foobar = 3][|`,
                        expected: {
                            labels: [`foo`, `bar`, `foobar`],
                            isTextEdit: false,
                        },
                    }));

                it(`match some`, async () =>
                    await runTest({
                        textWithPipe: `[foo = 1, bar = 2, foobar = 3][foo|`,
                        expected: {
                            labels: [`foo`, `bar`, `foobar`],
                            isTextEdit: true,
                        },
                    }));
            });
        });
    });

    describe(`getDefinition`, () => {
        async function assertDefinition(params: {
            readonly textWithPipe: string;
            readonly expected: Range[] | undefined;
            readonly cancellationToken?: ICancellationToken;
        }): Promise<void> {
            await TestUtils.assertEqualDefinitionAnalysis({ ...params, analysisSettings: IsolatedAnalysisSettings });
        }

        it(`no definition`, async () =>
            await assertDefinition({
                textWithPipe: `let foo = 1 in baz|`,
                expected: undefined,
            }));

        it(`let expression`, async () =>
            await assertDefinition({
                textWithPipe: `let foobar = 1 in foobar|`,
                expected: [
                    {
                        end: { character: 10, line: 0 },
                        start: { character: 4, line: 0 },
                    },
                ],
            }));

        it(`record expression`, async () =>
            await assertDefinition({
                textWithPipe: `[foo = 1, bar = foo|]`,
                expected: [
                    {
                        end: { character: 4, line: 0 },
                        start: { character: 1, line: 0 },
                    },
                ],
            }));

        it(`record expression, not on key`, async () =>
            await assertDefinition({
                textWithPipe: `[foo = 1, bar = [foo| = 2]]`,
                expected: undefined,
            }));

        it(`section expression`, async () =>
            await assertDefinition({
                textWithPipe: `section foo; bar = 1; baz = bar|`,
                expected: [
                    {
                        end: { character: 16, line: 0 },
                        start: { character: 13, line: 0 },
                    },
                ],
            }));

        it(`parameter`, async () =>
            await assertDefinition({
                textWithPipe: `(foo as number) => foo|`,
                expected: [
                    {
                        end: { character: 4, line: 0 },
                        start: { character: 1, line: 0 },
                    },
                ],
            }));
    });

    describe(`getFoldingRanges`, () => {
        async function assertFoldingRanges(params: {
            readonly text: string;
            readonly expected: FoldingRange[];
        }): Promise<void> {
            await TestUtils.assertEqualFoldingRangesAnalysis({
                ...params,
                analysisSettings: TestConstants.SimpleLibraryAnalysisSettings,
            });
        }

        it(`LetExpression`, async () =>
            await assertFoldingRanges({
                text: `let \n foo = 1 \n in \n baz`,
                expected: [
                    {
                        endCharacter: 4,
                        endLine: 3,
                        startCharacter: 0,
                        startLine: 0,
                    },
                ],
            }));

        it(`MetaExpression`, async () =>
            await assertFoldingRanges({
                text: `1 meta [ \n foo = number \n ]`,
                expected: [
                    {
                        endCharacter: 2,
                        endLine: 2,
                        startCharacter: 0,
                        startLine: 0,
                    },
                    {
                        endCharacter: 2,
                        endLine: 2,
                        startCharacter: 7,
                        startLine: 0,
                    },
                ],
            }));

        it(`RecordExpression`, async () =>
            await assertFoldingRanges({
                text: `[ \n a=1, \n b=2 \n ]`,
                expected: [
                    {
                        endCharacter: 2,
                        endLine: 3,
                        startCharacter: 0,
                        startLine: 0,
                    },
                ],
            }));

        it(`RecordLiteral`, async () =>
            await assertFoldingRanges({
                text: `[ \n a=1, \n b=2 \n ] \n section foo; bar = 1`,
                expected: [
                    {
                        endCharacter: 2,
                        endLine: 3,
                        startCharacter: 0,
                        startLine: 0,
                    },
                ],
            }));

        it(`SectionMember`, async () =>
            await assertFoldingRanges({
                text: `[ \n a=1, \n b=2 \n ] \n section foo; bar = \n let \n foo = 1 \n in \n 1`,
                expected: [
                    {
                        endCharacter: 2,
                        endLine: 8,
                        startCharacter: 1,
                        startLine: 5,
                    },
                    {
                        endCharacter: 2,
                        endLine: 3,
                        startCharacter: 0,
                        startLine: 0,
                    },
                ],
            }));
    });

    describe(`getHover`, () => {
        async function assertHover(params: {
            readonly textWithPipe: string;
            readonly expected: string | undefined;
        }): Promise<void> {
            await TestUtils.assertEqualHoverAnalysis({ ...params, analysisSettings: IsolatedAnalysisSettings });
        }

        describe(`simple`, () => {
            it(`let-variable`, async () =>
                await assertHover({
                    textWithPipe: `let x = 1 in x|`,
                    expected: `[let-variable] x: 1`,
                }));

            it(`displays the inferred logical literal in hover`, async () =>
                await assertHover({
                    textWithPipe: `let b = true in if b| then 1 else "x"`,
                    expected: `[let-variable] b: true`,
                }));

            it(`parameter`, async () =>
                await assertHover({
                    textWithPipe: `(x as number) => x|`,
                    expected: `[parameter] x: number`,
                }));

            it(`record-field`, async () =>
                await assertHover({
                    textWithPipe: `[x = 1, y = x|]`,
                    expected: `[record-field] x: 1`,
                }));

            it(`section-member`, async () =>
                await assertHover({
                    textWithPipe: `section; x = 1; y = x|;`,
                    expected: `[section-member] x: 1`,
                }));

            it(`undefined`, async () =>
                await assertHover({
                    textWithPipe: `x|`,
                    expected: undefined,
                }));

            it(`undefined on parameter hover`, async () =>
                await assertHover({
                    textWithPipe: `let foo = 10, bar = (foo| as number) => foo in foo`,
                    expected: undefined,
                }));
        });

        describe(`hover the value when over key`, () => {
            it(`let-variable`, async () =>
                await assertHover({
                    textWithPipe: `let foo| = 1 in foo`,
                    expected: `[let-variable] foo: 1`,
                }));

            it(`record-field expression`, async () =>
                await assertHover({
                    textWithPipe: `[foo| = 1]`,
                    expected: `[record-field] foo: 1`,
                }));

            it(`record-field literal`, async () =>
                await assertHover({
                    textWithPipe: `[foo| = 1] section; bar = 1;`,
                    expected: `[record-field] foo: 1`,
                }));

            it(`section-member`, async () =>
                await assertHover({
                    textWithPipe: `section; foo| = 1;`,
                    expected: `[section-member] foo: 1`,
                }));
        });
    });

    describe(`getPartialSemanticTokens`, () => {
        async function assertSemanticTokens(params: {
            readonly text: string;
            readonly expected: ReadonlyArray<PartialSemanticToken> | undefined;
        }): Promise<void> {
            await TestUtils.assertEqualPartialSemanticTokensAnalysis({
                ...params,
                analysisSettings: IsolatedAnalysisSettings,
            });
        }

        it(`removes duplicate and partially overlapping tokens while preserving distinct tokens`, () => {
            const functionToken: PartialSemanticToken = {
                range: {
                    end: { character: 3, line: 0 },
                    start: { character: 0, line: 0 },
                },
                tokenModifiers: [],
                tokenType: SemanticTokenTypes.function,
            };

            const adjacentToken: PartialSemanticToken = {
                range: {
                    end: { character: 4, line: 0 },
                    start: { character: 3, line: 0 },
                },
                tokenModifiers: [],
                tokenType: SemanticTokenTypes.number,
            };

            const emptyToken: PartialSemanticToken = {
                range: {
                    end: { character: 1, line: 0 },
                    start: { character: 1, line: 0 },
                },
                tokenModifiers: [],
                tokenType: SemanticTokenTypes.operator,
            };

            expect(
                removeOverlappingTokens([
                    functionToken,
                    {
                        ...functionToken,
                        tokenType: SemanticTokenTypes.variable,
                    },
                    {
                        ...functionToken,
                        range: {
                            end: { character: 4, line: 0 },
                            start: { character: 2, line: 0 },
                        },
                        tokenType: SemanticTokenTypes.parameter,
                    },
                    adjacentToken,
                    emptyToken,
                ]),
            ).to.deep.equal([functionToken, adjacentToken, emptyToken]);
        });

        it(`preserves producer order for many distinct token ranges`, () => {
            const tokens: PartialSemanticToken[] = Array.from({ length: 10_000 }, (_: unknown, index: number) => ({
                range: {
                    end: { character: 1, line: 9_999 - index },
                    start: { character: 0, line: 9_999 - index },
                },
                tokenModifiers: [],
                tokenType: SemanticTokenTypes.variable,
            }));

            expect(removeOverlappingTokens(tokens)).to.deep.equal(tokens);
        });

        it(`checks cancellation while filtering overlapping tokens`, () => {
            const token: PartialSemanticToken = {
                range: {
                    end: { character: 1, line: 0 },
                    start: { character: 0, line: 0 },
                },
                tokenModifiers: [],
                tokenType: SemanticTokenTypes.variable,
            };

            expect(() => removeOverlappingTokens([token], ExpiredCancellationToken)).to.throw();
        });

        it(`returns the cancellation error when cancelled during scope construction`, async () => {
            let scopeConstructionStarted: boolean = false;

            const cancellationToken: ICancellationToken = {
                ...NoOpCancellationToken,
                throwIfCancelled: () => {
                    if (scopeConstructionStarted) {
                        throw cancellationError;
                    }
                },
            };

            const cancellationError: CommonError.CancellationError = new CommonError.CancellationError(
                cancellationToken,
                "Cancelled during semantic token scope construction",
            );

            const traceManager: TraceManager = new (class extends TraceManager {
                public emit(trace: Trace, message: string): void {
                    if (trace.task === "inspectScope" && message === TraceConstant.Entry) {
                        scopeConstructionStarted = true;
                    }
                }
            })();

            const analysis: Analysis = TestUtils.assertAnalysisFromText({
                analysisSettings: {
                    ...TestConstants.StandardLibraryAnalysisSettings,
                    traceManager,
                },
                text: `let items = {1} in List.Count(items)`,
            });

            const result: Result<PartialSemanticToken[] | undefined, CommonError.CommonError> =
                await analysis.getPartialSemanticTokens(cancellationToken);

            expect(scopeConstructionStarted).to.equal(true);
            expect(ResultUtils.assertError(result).innerError).to.equal(cancellationError);
        });

        for (const scopeResolution of [650, 1500]) {
            it(`honors configured scope depth ${scopeResolution} for deep library references`, async () => {
                const settings: AnalysisSettings = TestConstants.StandardLibraryAnalysisSettings;

                const analysis: Analysis = TestUtils.assertAnalysisFromText({
                    text: `List.Count({1})${" + 1".repeat(700)}`,
                    analysisSettings: {
                        ...settings,
                        inspectionSettings: {
                            ...settings.inspectionSettings,
                            maxDepthThreshold: { parsing: 5000, scopeResolution },
                        },
                    },
                });

                const result: Result<PartialSemanticToken[] | undefined, CommonError.CommonError> =
                    await analysis.getPartialSemanticTokens();

                if (scopeResolution === 650) {
                    expect(ResultUtils.assertError(result).innerError).to.be.instanceOf(
                        CommonError.MaxDepthReachedError,
                    );
                } else {
                    const tokens: PartialSemanticToken[] = Assert.asDefined(ResultUtils.assertOk(result));

                    expect(tokens).to.have.length(1402);

                    expect(tokens[0]).to.deep.equal({
                        range: {
                            end: { character: 10, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenType: SemanticTokenTypes.function,
                        tokenModifiers: [SemanticTokenModifiers.defaultLibrary],
                    });
                }
            });
        }

        it(`function invocation takes precedence over variable classification`, async () =>
            await assertSemanticTokens({
                text: `foo()`,
                expected: [
                    {
                        range: {
                            end: { character: 3, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.function,
                    },
                ],
            }));

        it(`preserves defaultLibrary on a single built-in function invocation token`, async () =>
            await TestUtils.assertEqualPartialSemanticTokensAnalysis({
                analysisSettings: TestConstants.StandardLibraryAnalysisSettings,
                text: `List.Count({1})`,
                expected: [
                    {
                        range: {
                            end: { character: 10, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [SemanticTokenModifiers.defaultLibrary],
                        tokenType: SemanticTokenTypes.function,
                    },
                    {
                        range: {
                            end: { character: 13, line: 0 },
                            start: { character: 12, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.number,
                    },
                ],
            }));

        for (const [text, invocation, isDefaultLibrary] of [
            [`#"List.Count"({1})`, `#"List.Count"`, true],
            [`@List.Count({1})`, `@List.Count`, true],
            [`let List.Count = (items) => 0 in List.Count({1})`, `List.Count`, false],
            [`(List.Count as function) => List.Count({1})`, `List.Count`, false],
            [`(List.Count) => @List.Count({1})`, `@List.Count`, false],
            [`(List.Count) => @#"List.Count"({1})`, `@#"List.Count"`, false],
            [`[List.Count = (items) => 0, result = List.Count({1})]`, `List.Count`, false],
            [
                `section Example; shared List.Count = (items) => 0; shared Result = List.Count({1});`,
                `List.Count`,
                false,
            ],
            [`let #"List.Count" = (items) => 0 in List.Count({1})`, `List.Count`, false],
            [`let List.Count = (items) => 0 in #"List.Count"({1})`, `#"List.Count"`, false],
            [`let List.Count = (items) => @List.Count(items) in 0`, `@List.Count`, false],
            [`let Count = List.Count in Count({1})`, `Count`, false],
            [`let List.Count = List.Count({1}) in List.Count`, `List.Count`, true],
            [`let local = (List.Count as function) => List.Count({1}) in List.Count({1})`, `List.Count`, true],
            [`#"List#(002E)Count"({1})`, `#"List#(002E)Count"`, true],
            [`let #"List#(002E)Count" = (x) => 0 in List.Count({1})`, `List.Count`, false],
            [`let List.Count = (x) => 0 in #"List#(002E)Count"({1})`, `#"List#(002E)Count"`, false],
        ] as const) {
            it(`classifies library membership by invocation scope: ${text}`, async () => {
                const tokens: PartialSemanticToken[] = Assert.asDefined(
                    await TestUtils.assertPartialSemanticTokens({
                        analysisSettings: TestConstants.StandardLibraryAnalysisSettings,
                        text,
                    }),
                );

                const start: number = text.lastIndexOf(`${invocation}(`);
                const end: number = start + invocation.length;

                const overlappingTokens: PartialSemanticToken[] = tokens.filter(
                    (token: PartialSemanticToken) =>
                        token.range.start.character < end && token.range.end.character > start,
                );

                expect(overlappingTokens).to.deep.equal([
                    {
                        range: {
                            end: { character: end, line: 0 },
                            start: { character: start, line: 0 },
                        },
                        tokenModifiers: isDefaultLibrary ? [SemanticTokenModifiers.defaultLibrary] : [],
                        tokenType: SemanticTokenTypes.function,
                    },
                ]);
            });
        }

        for (const invocation of ["_", '#"_"', "@_", '@#"_"']) {
            it(`resolves ${invocation} to the implicit each parameter instead of the library`, async () => {
                const settings: AnalysisSettings = TestConstants.StandardLibraryAnalysisSettings;
                const library: Library.ILibrary = settings.inspectionSettings.library;

                const tokens: PartialSemanticToken[] | undefined = await TestUtils.assertPartialSemanticTokens({
                    text: `each ${invocation}()`,
                    analysisSettings: {
                        ...settings,
                        inspectionSettings: {
                            ...settings.inspectionSettings,
                            library: {
                                ...library,
                                libraryDefinitions: {
                                    ...library.libraryDefinitions,
                                    staticLibraryDefinitions: new Map([
                                        ...library.libraryDefinitions.staticLibraryDefinitions,
                                        [
                                            "_",
                                            Assert.asDefined(
                                                library.libraryDefinitions.staticLibraryDefinitions.get("List.Count"),
                                            ),
                                        ],
                                    ]),
                                },
                            },
                        },
                    },
                });

                expect(tokens).to.deep.equal([
                    {
                        range: {
                            end: { character: 4, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 5 + invocation.length, line: 0 },
                            start: { character: 5, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.function,
                    },
                ]);
            });
        }

        for (const staticKey of ['#"Query1"', '#"Query#(0031)"']) {
            for (const [text, reference, tokenType, isDefaultLibrary] of [
                ["Query1()", "Query1", SemanticTokenTypes.function, true],
                ['#"Query1"()', '#"Query1"', SemanticTokenTypes.function, true],
                ['#"Query#(0031)"()', '#"Query#(0031)"', SemanticTokenTypes.function, true],
                ["@Query1()", "@Query1", SemanticTokenTypes.function, true],
                ['#"Query1"', '#"Query1"', SemanticTokenTypes.variable, true],
                ["Query1", "Query1", SemanticTokenTypes.variable, true],
                ["let Query1 = () => 0 in Query1()", "Query1", SemanticTokenTypes.function, false],
                ['let Query1 = () => 0 in #"Query1"()', '#"Query1"', SemanticTokenTypes.function, false],
                ['let #"Query#(0031)" = () => 0 in Query1()', "Query1", SemanticTokenTypes.function, false],
                ["Dynamic1()", "Dynamic1", SemanticTokenTypes.function, false],
            ] as const) {
                it(`classifies static key ${staticKey} without querying dynamic definitions: ${text}`, async () => {
                    const settings: AnalysisSettings = TestConstants.StandardLibraryAnalysisSettings;
                    const library: Library.ILibrary = settings.inspectionSettings.library;

                    const definition: Library.TLibraryDefinition = Assert.asDefined(
                        library.libraryDefinitions.staticLibraryDefinitions.get("List.Count"),
                    );

                    const tokens: PartialSemanticToken[] = Assert.asDefined(
                        await TestUtils.assertPartialSemanticTokens({
                            text,
                            analysisSettings: {
                                ...settings,
                                inspectionSettings: {
                                    ...settings.inspectionSettings,
                                    library: {
                                        ...library,
                                        libraryDefinitions: {
                                            staticLibraryDefinitions: new Map([[staticKey, definition]]),
                                            dynamicLibraryDefinitions: () => {
                                                throw new Error("Semantic tokens must not query dynamic definitions");
                                            },
                                        },
                                    },
                                },
                            },
                        }),
                    );

                    const start: number = text.lastIndexOf(reference);
                    const end: number = start + reference.length;

                    expect(
                        tokens.filter(
                            (token: PartialSemanticToken) =>
                                token.range.start.character < end && token.range.end.character > start,
                        ),
                    ).to.deep.equal([
                        {
                            range: {
                                end: { character: end, line: 0 },
                                start: { character: start, line: 0 },
                            },
                            tokenModifiers: isDefaultLibrary ? [SemanticTokenModifiers.defaultLibrary] : [],
                            tokenType,
                        },
                    ]);
                });
            }
        }

        it(`does not mark shadowed library identifier references as defaultLibrary`, async () => {
            const tokens: PartialSemanticToken[] | undefined = await TestUtils.assertPartialSemanticTokens({
                analysisSettings: TestConstants.StandardLibraryAnalysisSettings,
                text: `let List.Count = (items) => 0 in List.Count`,
            });

            expect(
                tokens?.filter((token: PartialSemanticToken) =>
                    token.tokenModifiers.includes(SemanticTokenModifiers.defaultLibrary),
                ),
            ).to.deep.equal([]);
        });

        it(`field projection`, async () =>
            await assertSemanticTokens({
                text: `a[[b]]?`,
                expected: [
                    {
                        range: {
                            end: { character: 4, line: 0 },
                            start: { character: 3, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.variable,
                    },
                    {
                        range: {
                            end: { character: 7, line: 0 },
                            start: { character: 6, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.operator,
                    },
                    {
                        range: {
                            end: { character: 1, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.variable,
                    },
                ],
            }));

        it(`field selector`, async () =>
            await assertSemanticTokens({
                text: `a[b]?`,
                expected: [
                    {
                        range: {
                            end: { character: 3, line: 0 },
                            start: { character: 2, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.variable,
                    },
                    {
                        range: {
                            end: { character: 5, line: 0 },
                            start: { character: 4, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.operator,
                    },
                    {
                        range: {
                            end: { character: 1, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.variable,
                    },
                ],
            }));

        it(`numeric literal`, async () =>
            await assertSemanticTokens({
                text: `1`,
                expected: [
                    {
                        range: {
                            end: { character: 1, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.number,
                    },
                ],
            }));

        it(`nullable primitive type`, async () =>
            await assertSemanticTokens({
                text: `1 is nullable number`,
                expected: [
                    {
                        range: {
                            end: { character: 1, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.number,
                    },
                    {
                        range: {
                            end: { character: 13, line: 0 },
                            start: { character: 5, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 20, line: 0 },
                            start: { character: 14, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.type,
                    },
                    {
                        range: {
                            end: { character: 4, line: 0 },
                            start: { character: 2, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                ],
            }));

        it(`primitive type`, async () =>
            await assertSemanticTokens({
                text: `text`,
                expected: [
                    {
                        range: {
                            end: { character: 4, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.variable,
                    },
                ],
            }));

        it(`parameter`, async () =>
            await assertSemanticTokens({
                text: `(optional foo as number) => foo`,
                expected: [
                    {
                        range: {
                            end: { character: 16, line: 0 },
                            start: { character: 14, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 9, line: 0 },
                            start: { character: 1, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 13, line: 0 },
                            start: { character: 10, line: 0 },
                        },
                        tokenModifiers: [SemanticTokenModifiers.declaration],
                        tokenType: SemanticTokenTypes.parameter,
                    },
                    {
                        range: {
                            end: { character: 23, line: 0 },
                            start: { character: 17, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.type,
                    },
                    {
                        range: {
                            end: { character: 31, line: 0 },
                            start: { character: 28, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.variable,
                    },
                ],
            }));

        it(`record literal`, async () =>
            await assertSemanticTokens({
                text: `[foo = 1]section bar;`,
                expected: [
                    {
                        range: {
                            end: { character: 4, line: 0 },
                            start: { character: 1, line: 0 },
                        },
                        tokenModifiers: [SemanticTokenModifiers.declaration, SemanticTokenModifiers.readonly],
                        tokenType: SemanticTokenTypes.variable,
                    },
                    {
                        range: {
                            end: { character: 8, line: 0 },
                            start: { character: 7, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.number,
                    },
                ],
            }));

        it(`record expression`, async () =>
            await assertSemanticTokens({
                text: `[foo = 1]`,
                expected: [
                    {
                        range: {
                            end: { character: 4, line: 0 },
                            start: { character: 1, line: 0 },
                        },
                        tokenModifiers: [SemanticTokenModifiers.declaration, SemanticTokenModifiers.readonly],
                        tokenType: SemanticTokenTypes.variable,
                    },
                    {
                        range: {
                            end: { character: 8, line: 0 },
                            start: { character: 7, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.number,
                    },
                ],
            }));

        it(`record with function value`, async () =>
            await assertSemanticTokens({
                text: `[fn = (x) => x]`,
                expected: [
                    {
                        range: {
                            end: { character: 3, line: 0 },
                            start: { character: 1, line: 0 },
                        },
                        tokenModifiers: [SemanticTokenModifiers.declaration, SemanticTokenModifiers.readonly],
                        tokenType: SemanticTokenTypes.function,
                    },
                    {
                        range: {
                            end: { character: 8, line: 0 },
                            start: { character: 7, line: 0 },
                        },
                        tokenModifiers: [SemanticTokenModifiers.declaration],
                        tokenType: SemanticTokenTypes.parameter,
                    },
                    {
                        range: {
                            end: { character: 14, line: 0 },
                            start: { character: 13, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.variable,
                    },
                ],
            }));

        it(`each expression`, async () =>
            await assertSemanticTokens({
                text: `each 1`,
                expected: [
                    {
                        range: {
                            end: { character: 4, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 6, line: 0 },
                            start: { character: 5, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.number,
                    },
                ],
            }));

        it(`let expression`, async () =>
            await assertSemanticTokens({
                text: `let x = 1 in x`,
                expected: [
                    {
                        range: {
                            end: { character: 5, line: 0 },
                            start: { character: 4, line: 0 },
                        },
                        tokenModifiers: [SemanticTokenModifiers.declaration, SemanticTokenModifiers.readonly],
                        tokenType: SemanticTokenTypes.variable,
                    },
                    {
                        range: {
                            end: { character: 3, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 12, line: 0 },
                            start: { character: 10, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 9, line: 0 },
                            start: { character: 8, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.number,
                    },
                    {
                        range: {
                            end: { character: 14, line: 0 },
                            start: { character: 13, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.variable,
                    },
                ],
            }));

        it(`if expression`, async () =>
            await assertSemanticTokens({
                text: `if true then 1 else 2`,
                expected: [
                    {
                        range: {
                            end: { character: 2, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 12, line: 0 },
                            start: { character: 8, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 19, line: 0 },
                            start: { character: 15, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 7, line: 0 },
                            start: { character: 3, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 14, line: 0 },
                            start: { character: 13, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.number,
                    },
                    {
                        range: {
                            end: { character: 21, line: 0 },
                            start: { character: 20, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.number,
                    },
                ],
            }));

        it(`logical literal true`, async () =>
            await assertSemanticTokens({
                text: `true`,
                expected: [
                    {
                        range: {
                            end: { character: 4, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                ],
            }));

        it(`logical literal false`, async () =>
            await assertSemanticTokens({
                text: `false`,
                expected: [
                    {
                        range: {
                            end: { character: 5, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                ],
            }));

        it(`null literal`, async () =>
            await assertSemanticTokens({
                text: `null`,
                expected: [
                    {
                        range: {
                            end: { character: 4, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                ],
            }));

        it(`function definition vs variable`, async () =>
            await assertSemanticTokens({
                text: `let fn = (x) => x in fn(1)`,
                expected: [
                    {
                        range: {
                            end: { character: 6, line: 0 },
                            start: { character: 4, line: 0 },
                        },
                        tokenModifiers: [SemanticTokenModifiers.declaration, SemanticTokenModifiers.readonly],
                        tokenType: SemanticTokenTypes.function,
                    },
                    {
                        range: {
                            end: { character: 23, line: 0 },
                            start: { character: 21, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.function,
                    },
                    {
                        range: {
                            end: { character: 3, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 20, line: 0 },
                            start: { character: 18, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 25, line: 0 },
                            start: { character: 24, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.number,
                    },
                    {
                        range: {
                            end: { character: 11, line: 0 },
                            start: { character: 10, line: 0 },
                        },
                        tokenModifiers: [SemanticTokenModifiers.declaration],
                        tokenType: SemanticTokenTypes.parameter,
                    },
                    {
                        range: {
                            end: { character: 17, line: 0 },
                            start: { character: 16, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.variable,
                    },
                ],
            }));

        it(`table type`, async () =>
            await assertSemanticTokens({
                text: `type table [optional foo = nullable number]`,
                expected: [
                    {
                        range: {
                            end: { character: 20, line: 0 },
                            start: { character: 12, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 35, line: 0 },
                            start: { character: 27, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.keyword,
                    },
                    {
                        range: {
                            end: { character: 42, line: 0 },
                            start: { character: 36, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.type,
                    },
                    {
                        range: {
                            end: { character: 10, line: 0 },
                            start: { character: 5, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.type,
                    },
                    {
                        range: {
                            end: { character: 4, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.type,
                    },
                ],
            }));

        it(`text literal`, async () =>
            await assertSemanticTokens({
                text: `""`,
                expected: [
                    {
                        range: {
                            end: { character: 2, line: 0 },
                            start: { character: 0, line: 0 },
                        },
                        tokenModifiers: [],
                        tokenType: SemanticTokenTypes.string,
                    },
                ],
            }));

        it(`non-parsable text returns undefined`, async () =>
            await assertSemanticTokens({
                text: `"`,
                expected: undefined,
            }));
    });

    describe(`getSignatureHelp`, () => {
        async function assertSignatureHelp(params: {
            readonly textWithPipe: string;
            readonly expected: SignatureHelp | undefined;
        }): Promise<void> {
            await TestUtils.assertEqualSignatureHelpAnalysis({ ...params, analysisSettings: IsolatedAnalysisSettings });
        }

        it(`no closing bracket`, async () =>
            await assertSignatureHelp({
                textWithPipe: `let fn = (x as number, y as number) => x + y in fn(1|`,
                expected: {
                    activeParameter: 0,
                    activeSignature: 0,
                    signatures: [
                        {
                            label: `fn(x: number, y: number)`,
                            parameters: [
                                {
                                    label: `x`,
                                },
                                {
                                    label: `y`,
                                },
                            ],
                        },
                    ],
                },
            }));

        it(`closing bracket`, async () =>
            await assertSignatureHelp({
                textWithPipe: `let fn = (x as number, y as number) => x + y in fn(1|)`,
                expected: {
                    activeParameter: 0,
                    activeSignature: 0,
                    signatures: [
                        {
                            label: `fn(x: number, y: number)`,
                            parameters: [
                                {
                                    label: `x`,
                                },
                                {
                                    label: `y`,
                                },
                            ],
                        },
                    ],
                },
            }));
    });

    describe(`.pq tests`, () => {
        it(`DirectQueryForSQL file`, async () => {
            const position: Position = {
                line: 40,
                character: 25,
            };

            const analysis: Analysis = TestUtils.assertAnalysisFromText({
                text: TestUtils.readFile(`DirectQueryForSQL.pq`),
                analysisSettings: IsolatedAnalysisSettings,
            });

            const actual: Result<Inspection.AutocompleteItem[] | undefined, CommonError.CommonError> =
                await analysis.getAutocompleteItems(position);

            const expected: string[] = [
                `ConnectionString`,
                `Credential`,
                `CredentialConnectionString`,
                `Database`,
                `DirectSQL`,
                `DirectSQL.UI`,
                `DirectSQL.Icons`,
                `server`,
                `database`,
            ];

            ResultUtils.assertIsOk(actual);
            Assert.isDefined(actual.value);

            const actualLabels: ReadonlyArray<string> = actual.value.map(
                (item: Inspection.AutocompleteItem) => item.label,
            );

            expect(actualLabels).to.include.members(expected);
        });
    });
});
