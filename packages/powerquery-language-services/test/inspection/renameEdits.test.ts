// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";

import { CommonError, ResultUtils, Task, TaskUtils } from "@microsoft/powerquery-parser";
import { expect } from "chai";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { TextEdit } from "vscode-languageserver-types";

import type { Analysis, AnalysisSettings, Position } from "../../src";
import { TestConstants, TestUtils } from "..";

describe(`Inspection - RenameEdits - Identifiers`, () => {
    async function runTest(params: {
        readonly textWithPipe: string;
        readonly newName: string;
        readonly expected: TextEdit[] | undefined;
    }): Promise<void> {
        await TestUtils.assertEqualRenameEdits({
            ...params,
            analysisSettings: TestConstants.SimpleLibraryAnalysisSettings,
        });
    }

    describe("Rename identifiers", () => {
        for (const textWithPipe of [
            'section S; a| = 1; b = #"a"; c = let d = a in d;',
            'section S; a = 1; b = #"a"|; c = let d = a in d;',
        ]) {
            it(`renames every section member reference from ${textWithPipe}`, async () => {
                const edits: TextEdit[] | undefined = await TestUtils.assertRenameEdits({
                    textWithPipe,
                    newName: "x",
                    analysisSettings: TestConstants.SimpleLibraryAnalysisSettings,
                });

                const [text]: [string, Position] = TestUtils.extractPosition(textWithPipe);

                expect(TextDocument.applyEdits(TestUtils.mockDocument(text), edits ?? [])).to.equal(
                    "section S; x = 1; b = x; c = let d = x in d;",
                );
            });
        }

        it("leaves a let binding that shadows a section member alone", async () => {
            const textWithPipe: string = "section S; a| = 1; b = let a = 2 in a; c = a;";

            const edits: TextEdit[] | undefined = await TestUtils.assertRenameEdits({
                textWithPipe,
                newName: "x",
                analysisSettings: TestConstants.SimpleLibraryAnalysisSettings,
            });

            const [text]: [string, Position] = TestUtils.extractPosition(textWithPipe);

            expect(TextDocument.applyEdits(TestUtils.mockDocument(text), edits ?? [])).to.equal(
                "section S; x = 1; b = let a = 2 in a; c = x;",
            );
        });

        it("leaves the inclusive each parameter alone when renaming an outer underscore", async () =>
            await runTest({
                textWithPipe: "(_| as number) => each @_",
                newName: "outer",
                expected: [
                    { range: { start: { line: 0, character: 1 }, end: { line: 0, character: 2 } }, newText: "outer" },
                ],
            }));

        it("keeps a trailing period separate from a following range operator", async () => {
            const textWithPipe: string = "let foo| = 1 in {foo..3}";

            const edits: TextEdit[] | undefined = await TestUtils.assertRenameEdits({
                textWithPipe,
                newName: "last.",
                analysisSettings: TestConstants.SimpleLibraryAnalysisSettings,
            });

            const [text]: [string, Position] = TestUtils.extractPosition(textWithPipe);
            const renamed: string = TextDocument.applyEdits(TestUtils.mockDocument(text), edits ?? []);
            expect(renamed).to.equal('let #"last." = 1 in {#"last."..3}');

            expect(
                TaskUtils.isParseStageOk(await TaskUtils.tryLexParse(TestConstants.SimpleInspectionSettings, renamed)),
            ).to.equal(true);
        });

        it("renames the parameter, not the outer binding, from an inclusive reference", async () => {
            const textWithPipe: string = "let x = 1 in ((x) => @x|)(2)";

            const edits: TextEdit[] | undefined = await TestUtils.assertRenameEdits({
                textWithPipe,
                newName: "y",
                analysisSettings: TestConstants.SimpleLibraryAnalysisSettings,
            });

            const [text]: [string, Position] = TestUtils.extractPosition(textWithPipe);

            expect(TextDocument.applyEdits(TestUtils.mockDocument(text), edits ?? [])).to.equal(
                "let x = 1 in ((y) => @y)(2)",
            );
        });

        for (const textWithPipe of [
            'let A|B = () => @#"A#(0042)" in {#"AB", let AB = 2 in AB}',
            'let AB = () => @#"A#(0042)" in {#"AB"|, let AB = 2 in AB}',
        ]) {
            it(`renames equivalent spellings without touching shadowed bindings: ${textWithPipe}`, async () => {
                const edits: TextEdit[] | undefined = await TestUtils.assertRenameEdits({
                    textWithPipe,
                    newName: "renamed",
                    analysisSettings: TestConstants.SimpleLibraryAnalysisSettings,
                });

                const [text]: [string, Position] = TestUtils.extractPosition(textWithPipe);

                expect(TextDocument.applyEdits(TestUtils.mockDocument(text), edits ?? [])).to.equal(
                    "let renamed = () => @renamed in {renamed, let AB = 2 in AB}",
                );
            });
        }

        it("quotes a parameter renamed to optional only in the declaration", async () => {
            const textWithPipe: string = "(x|) => x";

            const edits: TextEdit[] | undefined = await TestUtils.assertRenameEdits({
                textWithPipe,
                newName: "optional",
                analysisSettings: TestConstants.SimpleLibraryAnalysisSettings,
            });

            const [text]: [string, Position] = TestUtils.extractPosition(textWithPipe);
            const renamed: string = TextDocument.applyEdits(TestUtils.mockDocument(text), edits ?? []);

            expect(renamed).to.equal('(#"optional") => optional');

            const [analysis, position]: [Analysis, Position] = TestUtils.assertAnalysisAndPositionFromText({
                textWithPipe: `${renamed}|`,
                analysisSettings: TestConstants.SimpleLibraryAnalysisSettings,
            });

            expect(ResultUtils.assertOk(await analysis.getDefinition(position))).to.have.lengthOf(1);
        });

        it("quotes a type field renamed to optional", async () => {
            const textWithPipe: string = "type [o|ld = number]";

            const edits: TextEdit[] | undefined = await TestUtils.assertRenameEdits({
                textWithPipe,
                newName: "optional",
                analysisSettings: TestConstants.SimpleLibraryAnalysisSettings,
            });

            const [text]: [string, Position] = TestUtils.extractPosition(textWithPipe);

            expect(TextDocument.applyEdits(TestUtils.mockDocument(text), edits ?? [])).to.equal(
                'type [#"optional" = number]',
            );
        });

        for (const [description, textWithPipe, scopeResolution] of [
            ["the selected reference", "let x = 1 in x|", 1],
            ["a deeper reference to the selected declaration", "let x| = 1 in x + (((x)))", 5],
        ] as const) {
            it(`returns no partial rename when scope resolution fails for ${description}`, async () => {
                function analysisAtLimit(limit: number): [Analysis, Position] {
                    const base: AnalysisSettings = TestConstants.SimpleLibraryAnalysisSettings;

                    return TestUtils.assertAnalysisAndPositionFromText({
                        textWithPipe,
                        analysisSettings: {
                            ...base,
                            inspectionSettings: {
                                ...base.inspectionSettings,
                                maxDepthThreshold: { scopeResolution: limit },
                            },
                        },
                    });
                }

                const [limited, position]: [Analysis, Position] = analysisAtLimit(scopeResolution);

                const error: CommonError.CommonError = ResultUtils.assertError(
                    await limited.getRenameEdits(position, "y"),
                );

                expect(error.innerError).to.be.instanceOf(CommonError.MaxDepthReachedError);
                expect(error.innerError).to.have.property("threshold", scopeResolution);

                const [allowed]: [Analysis, Position] = analysisAtLimit(7);
                const edits: TextEdit[] | undefined = ResultUtils.assertOk(await allowed.getRenameEdits(position, "y"));
                const [text]: [string, Position] = TestUtils.extractPosition(textWithPipe);

                expect(TextDocument.applyEdits(TestUtils.mockDocument(text), edits ?? [])).to.equal(
                    text.replace(/x/g, "y"),
                );
            });
        }

        function renameOneIdentifier(textWithPipe: string): Promise<void> {
            return runTest({
                textWithPipe,
                newName: "newName",
                expected: [
                    {
                        newText: "newName",
                        range: {
                            end: {
                                character: 21,
                                line: 6,
                            },
                            start: {
                                character: 20,
                                line: 6,
                            },
                        },
                    },
                    {
                        newText: "newName",
                        range: {
                            end: {
                                character: 21,
                                line: 4,
                            },
                            start: {
                                character: 20,
                                line: 4,
                            },
                        },
                    },
                ],
            });
        }

        it(`Rename one in-expression identifier`, async () =>
            await renameOneIdentifier(
                `let
                    _message = if (message <> null) then message else "(no message)",
                    #"message 1#" = if (message <> null) then message else "(no message 1)",
                    #"message 3#" = if (#"message 1#" <> null) then message else "(no message 1)",
                    a = "Hello from ThirdPQConn: " & #"message 3#"
                in
                    a|`,
            ));

        it(`Rename one in-expression identifier from left`, async () =>
            await renameOneIdentifier(
                `let
                    _message = if (message <> null) then message else "(no message)",
                    #"message 1#" = if (message <> null) then message else "(no message 1)",
                    #"message 3#" = if (#"message 1#" <> null) then message else "(no message 1)",
                    a = "Hello from ThirdPQConn: " & #"message 3#"
                in
                    |a`,
            ));

        it(`Rename one constructor identifier`, async () =>
            await renameOneIdentifier(
                `let
                    _message = if (message <> null) then message else "(no message)",
                    #"message 1#" = if (message <> null) then message else "(no message 1)",
                    #"message 3#" = if (#"message 1#" <> null) then message else "(no message 1)",
                    a| = "Hello from ThirdPQConn: " & #"message 3#"
                in
                    a`,
            ));

        it(`Rename one constructor identifier from left`, async () =>
            await renameOneIdentifier(
                `let
                    _message = if (message <> null) then message else "(no message)",
                    #"message 1#" = if (message <> null) then message else "(no message 1)",
                    #"message 3#" = if (#"message 1#" <> null) then message else "(no message 1)",
                    |a = "Hello from ThirdPQConn: " & #"message 3#"
                in
                    a`,
            ));
    });

    describe("Rename generalized identifiers", () => {
        it(`Rename one record-expression identifier`, async () =>
            await runTest({
                textWithPipe: `let
                    foo = 1,
                    bar = 1,
                    ThirdPQConn = [
                        Authentication = [
                            Implicit = [],
                            foo = foo|
                        ],
                        Label = Extension.LoadString("DataSourceLabel")
                    ]
                in
                    ThirdPQConn`,
                newName: `foo1`,
                expected: [
                    {
                        newText: "foo1",
                        range: {
                            end: {
                                character: 23,
                                line: 1,
                            },
                            start: {
                                character: 20,
                                line: 1,
                            },
                        },
                    },
                    {
                        newText: "foo1",
                        range: {
                            end: {
                                character: 37,
                                line: 6,
                            },
                            start: {
                                character: 34,
                                line: 6,
                            },
                        },
                    },
                ],
            }));

        it(`Rename one identifier in its paired assignment expression creator`, async () =>
            await runTest({
                textWithPipe: `let
                    |foo = 1,
                    bar = 1,
                    ThirdPQConn = [
                        Authentication = [
                            Implicit = [],
                            foo = foo
                        ],
                        Label = Extension.LoadString("DataSourceLabel")
                    ]
                in
                    ThirdPQConn`,
                newName: `foo2`,
                expected: [
                    {
                        newText: "foo2",
                        range: {
                            end: {
                                character: 23,
                                line: 1,
                            },
                            start: {
                                character: 20,
                                line: 1,
                            },
                        },
                    },
                    {
                        newText: "foo2",
                        range: {
                            end: {
                                character: 37,
                                line: 6,
                            },
                            start: {
                                character: 34,
                                line: 6,
                            },
                        },
                    },
                ],
            }));

        it(`Rename one record-expression identifier creator`, async () =>
            await runTest({
                textWithPipe: `let
                foo = 1,
                bar = 1,
                ThirdPQConn = [
                    Authentication = [
                        Implicit = [],
                        |foo = foo
                    ],
                    Label = Extension.LoadString("DataSourceLabel")
                ]
            in
                ThirdPQConn`,
                newName: `foo2`,
                expected: [
                    {
                        newText: "foo2",
                        range: {
                            end: {
                                character: 27,
                                line: 6,
                            },
                            start: {
                                character: 24,
                                line: 6,
                            },
                        },
                    },
                ],
            }));

        it(`Rename one identifier within a statement`, async () =>
            await runTest({
                textWithPipe: `let
                    foo| = 1,
                    bar = 1,
                    ThirdPQConn = [
                        Authentication = [
                            Implicit = [],
                            foo = foo
                        ],
                        Label = Extension.LoadString("DataSourceLabel")
                    ]
                in
                    ThirdPQConn`,
                newName: `foo3`,
                expected: [
                    {
                        newText: "foo3",
                        range: {
                            end: {
                                character: 23,
                                line: 1,
                            },
                            start: {
                                character: 20,
                                line: 1,
                            },
                        },
                    },
                    {
                        newText: "foo3",
                        range: {
                            end: {
                                character: 37,
                                line: 6,
                            },
                            start: {
                                character: 34,
                                line: 6,
                            },
                        },
                    },
                ],
            }));

        it(`Rename one generalized identifier within a statement with constant at symbol`, async () =>
            await runTest({
                textWithPipe: `let
                    foo = 1,
                    bar = 1,
                    ThirdPQConn = [
                        Authentication = [
                            |Implicit = [],
                            foo = @Implicit
                        ],
                        Label = Extension.LoadString("DataSourceLabel")
                    ]
                in
                    ThirdPQConn`,
                newName: "Implicit4",
                expected: [
                    {
                        newText: "Implicit4",
                        range: {
                            end: {
                                character: 36,
                                line: 5,
                            },
                            start: {
                                character: 28,
                                line: 5,
                            },
                        },
                    },
                    {
                        newText: "Implicit4",
                        range: {
                            end: {
                                character: 43,
                                line: 6,
                            },
                            start: {
                                character: 35,
                                line: 6,
                            },
                        },
                    },
                ],
            }));

        it(`Rename one referred generalized identifier within a statement with constant at symbol`, async () =>
            await runTest({
                textWithPipe: `let
                    foo = 1,
                    bar = 1,
                    ThirdPQConn = [
                        Authentication = [
                            Implicit = [],
                            foo = @Implicit|
                        ],
                        Label = Extension.LoadString("DataSourceLabel")
                    ]
                in
                    ThirdPQConn`,

                newName: "Implicit4",
                expected: [
                    {
                        newText: "Implicit4",
                        range: {
                            end: {
                                character: 36,
                                line: 5,
                            },
                            start: {
                                character: 28,
                                line: 5,
                            },
                        },
                    },
                    {
                        newText: "Implicit4",
                        range: {
                            end: {
                                character: 43,
                                line: 6,
                            },
                            start: {
                                character: 35,
                                line: 6,
                            },
                        },
                    },
                ],
            }));
    });
});

describe("Analysis - rename edits", () => {
    for (const [newName, expected] of [
        ["my value", 'let #"my value" = 1 in #"my value"'],
        ["if", 'let #"if" = 1 in #"if"'],
        ["null", 'let #"null" = 1 in #"null"'],
        ['a"b', 'let #"a""b" = 1 in #"a""b"'],
        ["a#b", 'let #"a#(#)b" = 1 in #"a#(#)b"'],
        ['#"foo"junk', 'let #"#(#)""foo""junk" = 1 in #"#(#)""foo""junk"'],
        ['#"foo"junk"', 'let #"#(#)""foo""junk""" = 1 in #"#(#)""foo""junk"""'],
        ['#"my value"', 'let #"my value" = 1 in #"my value"'],
    ]) {
        it(`produces parseable code when renaming to ${newName}`, async () => {
            const textWithPipe: string = "let foo = 1 in foo|";
            const [text]: [string, { line: number; character: number }] = TestUtils.extractPosition(textWithPipe);

            const edits: TextEdit[] | undefined = await TestUtils.assertRenameEdits({
                textWithPipe,
                newName,
                analysisSettings: TestConstants.SimpleLibraryAnalysisSettings,
            });

            if (edits === undefined) {
                throw new Error("Expected rename edits");
            }

            expect(edits).to.have.length(2);

            const renamed: string = TextDocument.applyEdits(TestUtils.mockDocument(text), edits);
            expect(renamed).to.equal(expected);

            const result: Task.TriedLexParseTask = await TaskUtils.tryLexParse(
                TestConstants.SimpleInspectionSettings,
                renamed,
            );

            expect(TaskUtils.isParseStageOk(result), renamed).to.equal(true);
        });
    }
});
