// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";
import { expect } from "chai";
import { rejects } from "assert";

import * as ParserTestUtils from "./parserTestUtils";
import {
    Assert,
    CommonError,
    CounterCancellationToken,
    DefaultSettings,
    Language,
    NoOpCancellationToken,
    Parser,
    Task,
    TaskUtils,
} from "../../../src";
import { AssertTestUtils, TestConstants } from "../../testUtils";
import { Ast, AstUtils } from "../../../src/language";
import { Trace, TraceConstant, TraceManager } from "../../../src/common/trace";
import { NodeKind } from "../../../src/language/ast/ast";
import { ParseBehavior } from "../../../src/parser/parseBehavior";
import { ParseError } from "../../../src/parser";

describe("ParseBehavior", () => {
    for (const [name, parser] of TestConstants.ParserByParserName) {
        it(`${name} groups chained meta left-to-right between unary and arithmetic operators`, async () => {
            const { root }: Parser.ParseOk = await AssertTestUtils.assertGetParseOk(
                { ...DefaultSettings, parser },
                "-1 meta [a = 1] meta [b = 2] + 3",
            );

            if (
                root.kind !== NodeKind.ArithmeticExpression ||
                root.left.kind !== NodeKind.MetadataExpression ||
                root.left.left.kind !== NodeKind.MetadataExpression
            ) {
                expect.fail("Expected ((-1 meta [a = 1]) meta [b = 2]) + 3");
            }

            expect(root.left.left.left.kind).to.equal(NodeKind.UnaryExpression);
            expect(root.left.left.right.kind).to.equal(NodeKind.RecordExpression);
            expect(root.left.right.kind).to.equal(NodeKind.RecordExpression);
        });

        it(`${name} requires a right operand after the second meta`, async () => {
            const { innerError }: ParseError.ParseError = await AssertTestUtils.assertGetParseError(
                { ...DefaultSettings, parser },
                "1 meta [] meta",
            );

            expect(innerError).to.be.instanceOf(ParseError.ExpectedAnyTokenKindError);
        });
    }

    async function runParseBehaviorTest(params: {
        readonly parseBehavior: ParseBehavior;
        readonly text: string;
        readonly expectedAbridgedNodes: ReadonlyArray<ParserTestUtils.AbridgedNode>;
        readonly expectedStatus: "ExpectedAnyTokenKindError" | "ExpectedTokenKindError" | "ParseStageOk";
    }): Promise<Task.ParseTaskOk | Task.ParseTaskParseError> {
        const result: Task.ParseTaskOk | Task.ParseTaskParseError = await ParserTestUtils.runAbridgedNodeTest(
            params.text,
            params.expectedAbridgedNodes,
            {
                astOnly: true,
                settings: {
                    ...DefaultSettings,
                    parseBehavior: params.parseBehavior,
                },
            },
        );

        switch (params.expectedStatus) {
            case "ExpectedAnyTokenKindError":
                TaskUtils.assertIsParseStageError(result);
                expect(result.error.innerError).to.be.instanceOf(ParseError.ExpectedAnyTokenKindError);
                break;

            case "ExpectedTokenKindError":
                TaskUtils.assertIsParseStageError(result);
                expect(result.error.innerError).to.be.instanceOf(ParseError.ExpectedTokenKindError);
                break;

            case "ParseStageOk":
                TaskUtils.assertIsParseStageOk(result);
                break;

            default:
                throw Assert.isNever(params.expectedStatus);
        }

        return result;
    }

    it(`1 // with ParseEitherExpressionOrSection`, async () => {
        await runParseBehaviorTest({
            parseBehavior: ParseBehavior.ParseEitherExpressionOrSection,
            text: `1`,
            expectedAbridgedNodes: [[NodeKind.LiteralExpression, undefined]],
            expectedStatus: "ParseStageOk",
        });
    });

    it(`1 // with ParseExpression`, async () => {
        await runParseBehaviorTest({
            parseBehavior: ParseBehavior.ParseExpression,
            text: `1`,
            expectedAbridgedNodes: [[NodeKind.LiteralExpression, undefined]],
            expectedStatus: "ParseStageOk",
        });
    });

    it(`1 // with ParseSection`, async () => {
        await runParseBehaviorTest({
            parseBehavior: ParseBehavior.ParseSection,
            text: `1`,
            expectedAbridgedNodes: [],
            expectedStatus: "ExpectedTokenKindError",
        });
    });

    it(`section Foo; shared Bar = 1; // with ParseEitherExpressionOrSection`, async () => {
        await runParseBehaviorTest({
            parseBehavior: ParseBehavior.ParseEitherExpressionOrSection,
            text: `section Foo; shared Bar = 1;`,
            expectedAbridgedNodes: [
                [NodeKind.Section, undefined],
                [NodeKind.Constant, 1],
                [NodeKind.Identifier, 2],
                [NodeKind.Constant, 3],
                [NodeKind.ArrayWrapper, 4],
                [NodeKind.SectionMember, 0],
                [NodeKind.Constant, 1],
                [NodeKind.IdentifierPairedExpression, 2],
                [NodeKind.Identifier, 0],
                [NodeKind.Constant, 1],
                [NodeKind.LiteralExpression, 2],
                [NodeKind.Constant, 3],
            ],
            expectedStatus: "ParseStageOk",
        });
    });

    it(`section Foo; shared Bar = 1; // with ParseExpression`, async () => {
        await runParseBehaviorTest({
            parseBehavior: ParseBehavior.ParseExpression,
            text: `section Foo; shared Bar = 1;`,
            expectedAbridgedNodes: [],
            expectedStatus: "ExpectedAnyTokenKindError",
        });
    });

    it(`section Foo; shared Bar = 1; // with ParseSection`, async () => {
        await runParseBehaviorTest({
            parseBehavior: ParseBehavior.ParseSection,
            text: `section Foo; shared Bar = 1;`,
            expectedAbridgedNodes: [
                [NodeKind.Section, undefined],
                [NodeKind.Constant, 1],
                [NodeKind.Identifier, 2],
                [NodeKind.Constant, 3],
                [NodeKind.ArrayWrapper, 4],
                [NodeKind.SectionMember, 0],
                [NodeKind.Constant, 1],
                [NodeKind.IdentifierPairedExpression, 2],
                [NodeKind.Identifier, 0],
                [NodeKind.Constant, 1],
                [NodeKind.LiteralExpression, 2],
                [NodeKind.Constant, 3],
            ],
            expectedStatus: "ParseStageOk",
        });
    });

    it(`invalid parseBehavior throws InvariantError`, async () => {
        // Missing `throw` before Assert.isNever means TypeScript
        // doesn't guarantee the default branch is recognized as unreachable.
        // Verify the default branch actually throws for invalid enum values.
        const invalidBehavior: ParseBehavior = "InvalidBehavior" as unknown as ParseBehavior;

        let threw: boolean = false;

        try {
            await TaskUtils.tryLexParse(
                {
                    ...DefaultSettings,
                    parseBehavior: invalidBehavior,
                },
                "1",
            );
        } catch (error: unknown) {
            threw = true;
            expect((error as Error).message).to.contain("Should never be reached");
        }

        expect(threw).to.equal(true, "An invalid parseBehavior should throw an InvariantError");
    });
});

type ParseOk = Awaited<ReturnType<typeof AssertTestUtils.assertGetLexParseOk>>;

describe("Quoted record key recovery", () => {
    for (const [text, expectedKey] of [
        ['[#"key with a space" blah', '#"key with a space"'],
        ['[#"key with a space" blah = 1]', '#"key with a space"'],
        ['[key with a space = 1][#"key with a space" blah', '#"key with a space"'],
        ['[#"key""with quote" blah', '#"key""with quote"'],
    ] as const) {
        it(`stops the key at the quoted identifier in ${text}`, async () => {
            const result: Task.TriedLexParseTask = await TaskUtils.tryLexParse(DefaultSettings, text);

            TaskUtils.assertIsParseStageParseError(result);

            const quotedKeys: Ast.GeneralizedIdentifier[] = [...result.nodeIdMapCollection.astNodeById.values()].filter(
                (node: Ast.TNode): node is Ast.GeneralizedIdentifier =>
                    node.kind === Ast.NodeKind.GeneralizedIdentifier && node.literal.startsWith('#"'),
            );

            expect(quotedKeys.map((node: Ast.GeneralizedIdentifier) => node.literal)).to.deep.equal([expectedKey]);
            expect(result.parseState.currentToken?.data).to.equal("blah");
        });
    }
});

describe("Type directives - regression", () => {
    // BUG: type directive scoping — directive on x's line incorrectly attaches to y
    xit("should not attach directive from previous variable to next variable", async () => {
        const parseOk: ParseOk = await AssertTestUtils.assertGetLexParseOk(
            {
                ...DefaultSettings,
                isTypeDirectiveAllowed: true,
            },
            `let
    x = 1, /// @type number
    y = 2
in
    y`,
        );

        const letExpression: Language.Ast.LetExpression = parseOk.ast as Language.Ast.LetExpression;

        const yVariable: Language.Ast.IdentifierPairedExpression = Assert.asDefined(
            letExpression.variableList.elements[1],
        ).node;

        expect(yVariable.precedingDirectives).to.equal(undefined, "y should not have directives from x's line");
    });

    it("should handle multiple consecutive directives in correct order", async () => {
        const parseOk: ParseOk = await AssertTestUtils.assertGetLexParseOk(
            {
                ...DefaultSettings,
                isTypeDirectiveAllowed: true,
            },
            `let
    /// @type text
    /// @type number
    value = []
in
    value`,
        );

        const letExpression: Language.Ast.LetExpression = parseOk.ast as Language.Ast.LetExpression;

        const variable: Language.Ast.IdentifierPairedExpression = Assert.asDefined(
            letExpression.variableList.elements[0],
        ).node;

        expect(variable.precedingDirectives).to.not.equal(undefined);
        expect(variable.precedingDirectives?.length).to.equal(2);

        expect(
            variable.precedingDirectives?.map((directive: Language.Comment.TDirective) => directive.value),
        ).to.deep.equal(["text", "number"]);
    });
});

// Strict primary-type reads still perform speculation. Only an unconsumed primitive-type
// failure is discarded here, reproducing readType's fallback without using its prediction.
async function readTypeWithoutPrediction(
    state: Parser.ParseState,
    parser: Parser.Parser,
    correlationId: number | undefined,
): Promise<Ast.TType> {
    const tokenIndex: number = state.tokenIndex;

    try {
        return await parser.readPrimaryType(state, parser, correlationId);
    } catch (error: unknown) {
        if (
            state.tokenIndex !== tokenIndex ||
            !(
                error instanceof Parser.ParseError.InvalidPrimitiveTypeError ||
                error instanceof Parser.ParseError.ExpectedAnyTokenKindError
            )
        ) {
            throw error;
        }

        return parser.readPrimaryExpression(state, parser, correlationId);
    }
}

class RecordingTraceManager extends TraceManager {
    public readonly events: { trace: Trace; message: string }[] = [];

    public emit(trace: Trace, message: string): void {
        this.events.push({ trace, message });
    }
}

function newState(overrides?: Partial<Parser.ParseState>): Parser.ParseState {
    const lex: Task.TriedLexTask = TaskUtils.tryLex(DefaultSettings, "unknown");
    TaskUtils.assertIsLexStageOk(lex);
    const state: Parser.ParseState = Parser.ParseStateUtils.newState(lex.lexerSnapshot, overrides);
    Parser.ParseStateUtils.startContext(state, Ast.NodeKind.ListType);

    return state;
}

describe("Parser primary-type prediction", () => {
    for (const parser of [Parser.CombinatorialParserV2, Parser.RecursiveDescentParser]) {
        for (const text of [
            "let a = type unknown in a",
            "let a = type (1 + 2) in a",
            "let a = type @unknown in a",
            "let a = type 1 in a",
            "let a = type in a",
            "let a = type table [x=",
            "let a = type function (x as",
            "let a = type function (x as number) as ",
            "let a = type [x = number] in a",
            "let a = type nullable number in a",
            "(x as number) as nullable number => x",
        ]) {
            it(`preserves full parse results for ${text}`, async () => {
                const actual: Task.TriedLexParseTask = await TaskUtils.tryLexParse(
                    { ...DefaultSettings, parser, cancellationToken: NoOpCancellationToken },
                    text,
                );

                const expected: Task.TriedLexParseTask = await TaskUtils.tryLexParse(
                    {
                        ...DefaultSettings,
                        parser: { ...parser, readType: readTypeWithoutPrediction },
                        cancellationToken: NoOpCancellationToken,
                    },
                    text,
                );

                expect(actual).to.deep.equal(expected);

                expect("nodeIdMapCollection" in actual ? actual.nodeIdMapCollection : undefined).to.deep.equal(
                    "nodeIdMapCollection" in expected ? expected.nodeIdMapCollection : undefined,
                );

                expect("parseState" in actual ? actual.parseState : undefined).to.deep.equal(
                    "parseState" in expected ? expected.parseState : undefined,
                );
            });
        }

        it("skips speculation with a cancellation token and custom parser hooks", async () => {
            const state: Parser.ParseState = newState({ cancellationToken: NoOpCancellationToken });
            let primaryReads: number = 0;

            const customParser: Parser.Parser = {
                ...parser,
                checkpoint: (): never => {
                    throw new Error("The skipped attempt must not create a checkpoint");
                },
                restoreCheckpoint: (): never => {
                    throw new Error("The skipped attempt must not restore a checkpoint");
                },
                readPrimaryExpression: async (
                    state: Parser.ParseState,
                    parser: Parser.Parser,
                    correlationId: number | undefined,
                ): Promise<Ast.TPrimaryExpression> => {
                    primaryReads += 1;

                    return await Parser.NaiveParseSteps.readPrimaryExpression(state, parser, correlationId);
                },
            };

            const result: Ast.TType = await customParser.readType(state, customParser, undefined);
            expect(result.kind).to.equal(Ast.NodeKind.IdentifierExpression);
            expect(primaryReads).to.equal(1);
        });

        it("traces only executed reads with matching entries, exits, and correlations", async () => {
            const traceManager: RecordingTraceManager = new RecordingTraceManager();
            const state: Parser.ParseState = newState({ traceManager });
            await parser.readType(state, parser, undefined);

            const entries: Map<number, Trace> = new Map();
            const exits: Set<number> = new Set();

            for (const { trace, message } of traceManager.events) {
                if (message === TraceConstant.Entry) {
                    expect(entries.has(trace.id)).to.equal(false);

                    if (trace.correlationId !== undefined) {
                        expect(entries.has(trace.correlationId)).to.equal(true);
                    }

                    entries.set(trace.id, trace);
                } else if (message === TraceConstant.Exit) {
                    expect(entries.has(trace.id)).to.equal(true);
                    expect(exits.has(trace.id)).to.equal(false);
                    exits.add(trace.id);
                }
            }

            const tasks: string[] = [...entries.values()].map((trace: Trace) => trace.task);
            expect(tasks).to.include("readType");
            expect(tasks).to.include("readPrimaryExpression");
            expect(tasks).not.to.include("tryReadPrimaryType");
            expect(tasks).not.to.include("tryReadPrimitiveType");
            expect(exits.size).to.equal(entries.size);
        });

        it("honors cancellation before prediction", async () => {
            const state: Parser.ParseState = newState({ cancellationToken: new CounterCancellationToken(1) });
            const tokenIndex: number = state.tokenIndex;
            const idCounter: number = state.contextState.idCounter;
            await rejects(parser.readType(state, parser, undefined), CommonError.CancellationError);
            expect(state.tokenIndex).to.equal(tokenIndex);
            expect(state.contextState.idCounter).to.equal(idCounter);
        });

        it("honors cancellation when entering the primary-expression fallback", async () => {
            const state: Parser.ParseState = newState({ cancellationToken: new CounterCancellationToken(2) });
            let enteredFallback: boolean = false;

            const customParser: Parser.Parser = {
                ...parser,
                readPrimaryExpression: async (
                    state: Parser.ParseState,
                    parser: Parser.Parser,
                    correlationId: number | undefined,
                ): Promise<Ast.TPrimaryExpression> => {
                    enteredFallback = true;

                    return await Parser.NaiveParseSteps.readPrimaryExpression(state, parser, correlationId);
                },
            };

            await rejects(customParser.readType(state, customParser, undefined), CommonError.CancellationError);
            expect(enteredFallback).to.equal(true);
            expect(state.tokenIndex).to.equal(0);
        });

        it("retains strict primitive-type diagnostics and their checkpoint hooks", async () => {
            let checkpoints: number = 0;

            const customParser: Parser.Parser = {
                ...parser,
                checkpoint: (state: Parser.ParseState): Promise<Parser.ParseStateCheckpoint> => {
                    checkpoints += 1;

                    return parser.checkpoint(state);
                },
            };

            await rejects(
                customParser.readPrimaryType(newState(), customParser, undefined),
                Parser.ParseError.InvalidPrimitiveTypeError,
            );

            expect(checkpoints).to.be.greaterThan(0);
        });

        it("retains EOF rollback and clears the stale cached token", async () => {
            const state: Parser.ParseState = newState();
            state.tokenIndex = state.lexerSnapshot.tokens.length;
            state.currentTokenKind = undefined;
            expect(state.currentToken).not.to.equal(undefined);
            let checkpoints: number = 0;

            const customParser: Parser.Parser = {
                ...parser,
                checkpoint: (state: Parser.ParseState): Promise<Parser.ParseStateCheckpoint> => {
                    checkpoints += 1;

                    return parser.checkpoint(state);
                },
            };

            await rejects(customParser.readType(state, customParser, undefined));
            expect(checkpoints).to.be.greaterThan(0);
            expect(state.currentToken).to.equal(undefined);
        });
    }
});

describe("Parser binary operator precedence and associativity", () => {
    function formatGroupedBinOp(node: Ast.TNode): string {
        if (AstUtils.isTBinOpExpression(node)) {
            return `(${formatGroupedBinOp(node.left)} ${node.operatorConstant.constantKind} ${formatGroupedBinOp(node.right)})`;
        }

        if (AstUtils.isNodeKind<Ast.LiteralExpression>(node, Ast.NodeKind.LiteralExpression)) {
            return node.literal;
        }

        throw new Error(`Unexpected node kind: ${node.kind}`);
    }

    for (const [text, expected] of [
        ["10 - 3 + 1", "((10 - 3) + 1)"],
        ["1 ?? 2 ?? 3", "((1 ?? 2) ?? 3)"],
        ["1 ?? 2 ?? 3 ?? 4 ?? 5", "(((1 ?? 2) ?? (3 ?? 4)) ?? 5)"],
        ["true and false and true and false", "((true and false) and (true and false))"],
        ["true or false or true or false", "((true or false) or (true or false))"],
        ["1 ?? 2 or 3 and 4 ?? 5 ?? 6", "((1 ?? (2 or (3 and 4))) ?? (5 ?? 6))"],
        ["8 / 4 * 2", "((8 / 4) * 2)"],
        ["1 + 3 * 10", "(1 + (3 * 10))"],
        ["1 * 3 + 10", "((1 * 3) + 10)"],
        [`"a" & "b" & "c"`, `(("a" & "b") & "c")`],
        ["1 + 2 * 3 - 4 / 2", "((1 + (2 * 3)) - (4 / 2))"],
        ["1 = 1 = true", "((1 = 1) = true)"],
        ["1 <> 2 = false", "((1 <> 2) = false)"],
        ["true < false < true", "((true < false) < true)"],
        ["1 < 2 <= 3 > 0 >= 0", "((((1 < 2) <= 3) > 0) >= 0)"],
        ["true or false and false", "(true or (false and false))"],
        ["true and false or true", "((true and false) or true)"],
        ["true and false and true", "((true and false) and true)"],
        ["true or false or true", "((true or false) or true)"],
        ["1 + 2 < 4 and 5 * 2 = 10 or false", "((((1 + 2) < 4) and ((5 * 2) = 10)) or false)"],
    ] as const) {
        for (const [name, parser] of TestConstants.ParserByParserName) {
            it(`${name} groups ${text} as ${expected}`, async () => {
                const { root }: Parser.ParseOk = await AssertTestUtils.assertGetParseOk(
                    { ...DefaultSettings, parser },
                    text,
                );

                expect(formatGroupedBinOp(root)).to.equal(expected);
            });
        }
    }

    for (const [name, parser] of TestConstants.ParserByParserName) {
        it(`${name} reports a missing operand after a tighter operator`, async () => {
            const { innerError }: ParseError.ParseError = await AssertTestUtils.assertGetParseError(
                { ...DefaultSettings, parser },
                "1 + 2 * ",
            );

            expect(innerError).to.be.instanceOf(ParseError.ExpectedAnyTokenKindError);
        });
    }
});
