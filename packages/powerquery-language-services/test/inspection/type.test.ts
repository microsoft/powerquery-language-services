// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";
import * as PQP from "@microsoft/powerquery-parser";
import {
    Ast,
    NormalizedIdentifier,
    Type,
    TypeUtils,
} from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { Assert } from "@microsoft/powerquery-parser";
import { expect } from "chai";
import { fromDecodedName } from "@microsoft/powerquery-parser/lib/powerquery-parser/language/identifierUtils";
import { NoOpTraceManagerInstance } from "@microsoft/powerquery-parser/lib/powerquery-parser/common/trace";

import { ExternalType, Inspection, InspectionSettings, Library, LibraryDefinitionUtils, TypeStrategy } from "../../src";
import { TestConstants, TestUtils } from "..";

describe(`Inspection - Type`, () => {
    for (const reference of ["a0", "a0()"]) {
        it(`bounds identifier dereferencing while inspecting ${reference}`, async () => {
            async function inspectChain(
                bindingCount: number,
                settings: InspectionSettings = ExtendedInspectionSettings,
            ): Promise<Inspection.TriedType> {
                const aliases: string = Array.from(
                    { length: bindingCount - 1 },
                    (_: unknown, index: number) => `a${index} = a${index + 1}, `,
                ).join("");

                const terminal: string = reference === "a0" ? "1" : "() => 1";

                const parsed: PQP.Task.TriedLexParseTask = await PQP.TaskUtils.tryLexParse(
                    settings,
                    `let ${aliases}a${bindingCount - 1} = ${terminal} in ${reference}`,
                );

                PQP.TaskUtils.assertIsParseStageOk(parsed);

                return Inspection.tryType(
                    settings,
                    parsed.nodeIdMapCollection,
                    parsed.ast.id,
                    Inspection.TypeCacheUtils.emptyCache(),
                );
            }

            const allowed: Inspection.TriedType = await inspectChain(10);
            expect(PQP.ResultUtils.assertOk(allowed).kind).to.equal(Type.TypeKind.Number);

            const rejected: Inspection.TriedType = await inspectChain(11);
            const error: PQP.CommonError.TInnerCommonError = PQP.ResultUtils.assertError(rejected).innerError;
            expect(error).to.be.instanceOf(PQP.CommonError.MaxDepthReachedError);
            expect(error).to.have.property("threshold", 10);

            const overridden: Inspection.TriedType = await inspectChain(11, {
                ...ExtendedInspectionSettings,
                maxDepthThreshold: { dereferencing: 11 },
            });

            expect(PQP.ResultUtils.assertOk(overridden).kind).to.equal(Type.TypeKind.Number);
        });
    }

    it("preserves scope depth errors when resolving list item access through an identifier", async () => {
        const parsed: PQP.Task.TriedLexParseTask = await PQP.TaskUtils.tryLexParse(
            PQP.DefaultSettings,
            "let a = {1} in a{0}",
        );

        PQP.TaskUtils.assertIsParseStageOk(parsed);

        const triedType: Inspection.TriedType = await Inspection.tryType(
            {
                ...ExtendedInspectionSettings,
                maxDepthThreshold: { scopeResolution: 2 },
            },
            parsed.nodeIdMapCollection,
            parsed.ast.id,
            Inspection.TypeCacheUtils.emptyCache(),
        );

        const error: PQP.CommonError.TInnerCommonError = PQP.ResultUtils.assertError(triedType).innerError;
        expect(error).to.be.instanceOf(PQP.CommonError.MaxDepthReachedError);
        expect(error).to.have.property("threshold", 2);
    });

    it("enforces the configured depth of uncached type inspections and allows a retry", async () => {
        const parsed: PQP.Task.TriedLexParseTask = await PQP.TaskUtils.tryLexParse(PQP.DefaultSettings, "(1)");
        PQP.TaskUtils.assertIsParseStageOk(parsed);
        const cache: Inspection.TypeCache = Inspection.TypeCacheUtils.emptyCache();

        function settings(typeResolution: number): InspectionSettings {
            return {
                ...PQP.DefaultSettings,
                eachScopeById: undefined,
                isWorkspaceCacheAllowed: false,
                library: Library.NoOpLibrary,
                typeStrategy: TypeStrategy.Extended,
                maxDepthThreshold: { typeResolution },
            };
        }

        const rejected: Inspection.TriedType = await Inspection.tryType(
            settings(1),
            parsed.nodeIdMapCollection,
            parsed.ast.id,
            cache,
        );

        expect(PQP.ResultUtils.assertError(rejected).innerError).to.be.instanceOf(PQP.CommonError.MaxDepthReachedError);

        const allowed: Inspection.TriedType = await Inspection.tryType(
            settings(2),
            parsed.nodeIdMapCollection,
            parsed.ast.id,
            cache,
        );

        expect(PQP.ResultUtils.isOk(allowed)).to.equal(true);
    });

    const ExternalTypeResolver: ExternalType.TExternalTypeResolverFn = (request: ExternalType.TExternalTypeRequest) => {
        switch (request.kind) {
            case ExternalType.ExternalTypeRequestKind.Invocation: {
                if (request.identifierKey !== `foo`) {
                    return undefined;
                }

                return request.args.length === 0 ? Type.TextInstance : Type.NumberInstance;
            }

            case ExternalType.ExternalTypeRequestKind.Value:
                return request.identifierKey === `foo` ? Type.FunctionInstance : undefined;

            default:
                throw Assert.isNever(request);
        }
    };

    const anyUnion: (unionedTypePairs: ReadonlyArray<Type.TPowerQueryType>) => Type.TPowerQueryType = (
        unionedTypePairs: ReadonlyArray<Type.TPowerQueryType>,
    ) => TypeUtils.anyUnion(unionedTypePairs, NoOpTraceManagerInstance, undefined);

    function definedTable(
        fields: ReadonlyArray<[string, Type.TPowerQueryType]>,
        rows?: ReadonlyArray<Type.UnorderedFields>,
    ): Type.DefinedTable {
        return TypeUtils.definedTable(false, new PQP.OrderedMap(definedRow(fields)), rows);
    }

    function openDefinedTable(
        fields: ReadonlyArray<[string, Type.TPowerQueryType]>,
        rows: ReadonlyArray<Type.UnorderedFields>,
    ): Type.DefinedTable {
        return {
            kind: Type.TypeKind.Table,
            extendedKind: Type.ExtendedTypeKind.DefinedTable,
            isNullable: false,
            fields: new PQP.OrderedMap(definedRow(fields)),
            isOpen: true,
            rows,
        };
    }

    function definedRow(fields: ReadonlyArray<[string, Type.TPowerQueryType]>): Type.UnorderedFields {
        return new Map(fields.map(([name, type]: [string, Type.TPowerQueryType]) => [fromDecodedName(name), { type }]));
    }

    function definedRecord(fields: ReadonlyArray<[string, Type.TPowerQueryType]>): Type.DefinedRecord {
        return TypeUtils.definedRecord(false, definedRow(fields), false);
    }

    async function assertEqualRootType(params: {
        readonly text: string;
        readonly expected: Type.TPowerQueryType;
        readonly settings?: InspectionSettings;
    }): Promise<void> {
        await TestUtils.assertEqualRootType({
            text: params.text,
            expected: params.expected,
            settings: params.settings ?? ExtendedInspectionSettings,
        });
    }

    async function assertFunctionReturnType(params: { text: string; expected: Type.TPowerQueryType }): Promise<void> {
        const inferred: Type.TPowerQueryType = await TestUtils.assertRootType({
            text: params.text,
            inspectionSettings: ExtendedInspectionSettings,
        });

        if (!TypeUtils.isDefinedFunction(inferred)) {
            expect.fail(`Expected a function for ${params.text}`);
        }

        expect(TypeUtils.isEqualType(inferred.returnType, params.expected), params.text).to.equal(true);
    }

    async function assertEqualScopeType(params: {
        readonly textWithPipe: string;
        readonly expected: ReadonlyMap<string, Type.TPowerQueryType>;
    }): Promise<void> {
        const actual: ReadonlyMap<string, Type.TPowerQueryType> = await TestUtils.assertScopeType({
            textWithPipe: params.textWithPipe,
            inspectionSettings: ExtendedInspectionSettings,
        });

        TestUtils.assertEqualScopeType({ expected: params.expected, actual });
    }

    const ExtendedInspectionSettings: InspectionSettings = {
        ...PQP.DefaultSettings,
        isWorkspaceCacheAllowed: false,
        library: {
            externalTypeResolver: ExternalTypeResolver,
            libraryDefinitions: {
                dynamicLibraryDefinitions: () => new Map(),
                staticLibraryDefinitions: new Map(),
            },
        },
        eachScopeById: undefined,
        typeStrategy: TypeStrategy.Extended,
    };

    const PrimitiveInspectionSettings: InspectionSettings = {
        ...ExtendedInspectionSettings,
        typeStrategy: TypeStrategy.Primitive,
    };

    describe(`extended static analysis`, () => {
        describe(`BinOpExpression`, () => {
            it(`1 + 1`, async () =>
                await assertEqualRootType({
                    text: `1 + 1`,
                    expected: Type.NumberInstance,
                }));

            it(`true and false`, async () =>
                await assertEqualRootType({
                    text: `true and false`,
                    expected: Type.FalseInstance,
                }));

            for (const [text, expected] of [
                ["((false)) and unreachable", Type.FalseInstance],
                ["true or unreachable", Type.TrueInstance],
            ] as const) {
                it(`skips the right operand of ${text}`, async () =>
                    await assertEqualRootType({
                        text,
                        expected,
                        settings: {
                            ...ExtendedInspectionSettings,
                            library: {
                                ...ExtendedInspectionSettings.library,
                                externalTypeResolver: () => {
                                    throw new Error("Unreachable operand must not be inspected");
                                },
                            },
                        },
                    }));
            }

            for (const text of ['true and (error "reachable")', 'false or (error "reachable")']) {
                it(text, async () => await assertEqualRootType({ text, expected: Type.NoneInstance }));
            }

            for (const [parameterType, expression, expected] of [
                ["logical", 'x and (error "bad")', anyUnion([Type.FalseInstance, Type.NoneInstance])],
                ["logical", "x or 1", anyUnion([Type.TrueInstance, Type.NoneInstance])],
                ["any", 'x or (error "bad")', anyUnion([Type.TrueInstance, Type.NoneInstance])],
                ["any", "x and false", anyUnion([Type.FalseInstance, Type.NoneInstance])],
                ["any", "x or true", anyUnion([Type.TrueInstance, Type.NoneInstance])],
                [
                    "nullable logical",
                    "x and (if b then null else 1)",
                    anyUnion([Type.NullableFalseInstance, Type.NoneInstance]),
                ],
            ] as const) {
                it(`infers reachable outcomes for (${parameterType}) ${expression}`, async () =>
                    await assertEqualRootType({
                        text: `(x as ${parameterType}, b as logical) => ${expression}`,
                        expected: TypeUtils.definedFunction(
                            false,
                            [
                                {
                                    nameLiteral: "x",
                                    type: parameterType === "any" ? Type.TypeKind.Any : Type.TypeKind.Logical,
                                    isOptional: false,
                                    isNullable: parameterType === "nullable logical",
                                },
                                { nameLiteral: "b", type: Type.TypeKind.Logical, isOptional: false, isNullable: false },
                            ],
                            expected,
                        ),
                    }));
            }

            it(`"hello" & "world"`, async () =>
                await assertEqualRootType({
                    text: `"hello" & "world"`,
                    expected: Type.TextInstance,
                }));

            it(`true + 1`, async () =>
                await assertEqualRootType({
                    text: `true + 1`,
                    expected: Type.NoneInstance,
                }));

            for (const [text, expected] of [
                ["(1 + null) ?? 7", TypeUtils.numberLiteral(false, 7)],
                ["null / 2", Type.NullInstance],
                [
                    "let ratio = (a as duration, b as duration) => a / b in ratio(#duration(2,0,0,0), #duration(1,0,0,0))",
                    Type.NumberInstance,
                ],
                [
                    "let ratio = (a as duration, b as nullable duration) => a / b in ratio(#duration(2,0,0,0), null)",
                    Type.NullableNumberInstance,
                ],
                ["null <= null", Type.NullInstance],
                ['"a" & null', Type.NullInstance],
                ["true and null", Type.NullInstance],
                ["null or (true)", Type.TrueInstance],
                ["null and null", Type.NullInstance],
                [
                    "(b as logical) => b or null",
                    TypeUtils.definedFunction(
                        false,
                        [{ nameLiteral: "b", type: Type.TypeKind.Logical, isOptional: false, isNullable: false }],
                        Type.NullableTrueInstance,
                    ),
                ],
                ["null + true", Type.NoneInstance],
                ["{} & null", Type.NoneInstance],
            ] as const) {
                it(text, async () => await assertEqualRootType({ text, expected }));
            }

            describe(`nullable operands with an invalid non-null pair`, () => {
                const nullOrError: Type.TPowerQueryType = anyUnion([Type.NullInstance, Type.NoneInstance]);

                const cases: ReadonlyArray<[string, Type.TPowerQueryType]> = [
                    ["(x as nullable text) => x + 1", nullOrError],
                    ["(x as nullable text) => 1 + x", nullOrError],
                    ["(x as nullable text) => x * true", Type.NoneInstance],
                    ["(x as nullable number, t as time) => x & t", nullOrError],
                    ["(x as nullable number, t as time) => t & x", Type.NoneInstance],
                    ["(xs as nullable list, r as nullable record) => xs < r", nullOrError],
                    ["(x as nullable number) => x and true", nullOrError],
                    ["(x as nullable number) => x or false", nullOrError],
                ];

                for (const [text, expected] of cases) {
                    it(text, async () => {
                        const actual: Type.TPowerQueryType = await TestUtils.assertRootType({
                            text,
                            inspectionSettings: ExtendedInspectionSettings,
                        });

                        if (!TypeUtils.isDefinedFunction(actual)) {
                            expect.fail("Expected a function");
                        }

                        expect(TypeUtils.isEqualType(actual.returnType, expected), text).to.equal(true);
                    });
                }
            });

            describe(`equality`, () => {
                for (const operator of [`=`, `<>`]) {
                    for (const [left, right] of [
                        [`1`, `"x"`],
                        [`"x"`, `1`],
                        [`{1}`, `[a = 1]`],
                        [`(() => 1)`, `(() => 2)`],
                        [`(type number)`, `(type text)`],
                        [`(() => 1)`, `(type number)`],
                        [`null`, `null`],
                        [`null`, `1`],
                        [`1`, `null`],
                        [`n`, `2`],
                        [`1`, `n`],
                        [`n`, `t`],
                    ]) {
                        const text: string = `${left} ${operator} ${right}`;

                        it(
                            text,
                            async () =>
                                await assertFunctionReturnType({
                                    text: `(n as nullable number, t as nullable text) => ${text}`,
                                    expected: Type.LogicalInstance,
                                }),
                        );
                    }

                    for (const [left, right] of [
                        [`(error "fail")`, `1`],
                        [`null`, `(error "fail")`],
                        [`missing`, `null`],
                        [`1`, `missing`],
                    ]) {
                        const text: string = `${left} ${operator} ${right}`;

                        it(
                            text,
                            async () =>
                                await assertEqualRootType({
                                    text,
                                    expected: Type.NoneInstance,
                                }),
                        );
                    }

                    const unionCases: ReadonlyArray<[string, string, Type.TPowerQueryType]> = [
                        [`(if b then null else 1)`, `(if b then "x" else 2)`, Type.LogicalInstance],
                        [
                            `(if b then (error "fail") else n)`,
                            `null`,
                            anyUnion([Type.NoneInstance, Type.LogicalInstance]),
                        ],
                        [
                            `null`,
                            `(if b then (error "fail") else n)`,
                            anyUnion([Type.NoneInstance, Type.LogicalInstance]),
                        ],
                    ];

                    for (const [left, right, expected] of unionCases) {
                        const text: string = `${left} ${operator} ${right}`;

                        it(`combines union equality results: ${text}`, async () =>
                            await assertFunctionReturnType({
                                text: `(b as logical, n as nullable number) => ${text}`,
                                expected,
                            }));
                    }
                }
            });

            describe(`union operands`, () => {
                for (const body of ["x + 1", "1 + x"]) {
                    it(`infers possible arithmetic outcomes for ${body}`, async () =>
                        await assertEqualRootType({
                            text: `let f = (x as any) => ${body} in f(2)`,
                            expected: anyUnion([Type.NumberInstance, Type.NullInstance, Type.NoneInstance]),
                        }));
                }

                for (const text of [`foo + 1`, `1 + foo`]) {
                    it(`preserves outer union nullability: ${text}`, async () =>
                        await assertEqualRootType({
                            text,
                            expected: Type.NullableNumberInstance,
                            settings: {
                                ...ExtendedInspectionSettings,
                                library: {
                                    ...ExtendedInspectionSettings.library,
                                    externalTypeResolver: (request: ExternalType.TExternalTypeRequest) =>
                                        request.kind === ExternalType.ExternalTypeRequestKind.Value &&
                                        request.identifierKey === `foo`
                                            ? {
                                                  ...anyUnion([
                                                      TypeUtils.numberLiteral(false, 1),
                                                      TypeUtils.numberLiteral(false, 2),
                                                  ]),
                                                  isNullable: true,
                                              }
                                            : undefined,
                                },
                            },
                        }));
                }

                const cases: ReadonlyArray<[string, Type.TPowerQueryType]> = [
                    [`(if b then 1 else 2) + 1`, Type.NumberInstance],
                    [`1 - (if b then 2 else 3)`, Type.NumberInstance],
                    [`(if b then 1 else 2) * (if b then 3 else 4)`, Type.NumberInstance],
                    [`(if b then 1 else "two") + 1`, anyUnion([Type.NoneInstance, Type.NumberInstance])],
                    [`(if b then "one" else "two") + 1`, Type.NoneInstance],
                    [`(if b then true + 1 else 2) + 1`, anyUnion([Type.NoneInstance, Type.NumberInstance])],
                    [`(if b then {1}{0}? else 2) + 1`, Type.NumberInstance],
                    [`(1 as any) + 1`, Type.NumberInstance],
                    [`((error "fail") as any) + 1`, Type.NoneInstance],
                    [`missing + 1`, Type.NoneInstance],
                    [
                        `(if b then [a = 1] else [a = 2]) & [z = "x"]`,
                        anyUnion([
                            definedRecord([
                                [`a`, TypeUtils.numberLiteral(false, 1)],
                                [`z`, TypeUtils.textLiteral(false, `"x"`)],
                            ]),
                            definedRecord([
                                [`a`, TypeUtils.numberLiteral(false, 2)],
                                [`z`, TypeUtils.textLiteral(false, `"x"`)],
                            ]),
                        ]),
                    ],
                    [
                        `(if b then #table(type table [a = number], {{1}})
                            else #table(type table [a = number], {{2}}))
                            & #table(type table [a = number], {{3}})`,
                        anyUnion([
                            definedTable(
                                [[`a`, Type.NumberInstance]],
                                [
                                    definedRow([[`a`, TypeUtils.numberLiteral(false, 1)]]),
                                    definedRow([[`a`, TypeUtils.numberLiteral(false, 3)]]),
                                ],
                            ),
                            definedTable(
                                [[`a`, Type.NumberInstance]],
                                [
                                    definedRow([[`a`, TypeUtils.numberLiteral(false, 2)]]),
                                    definedRow([[`a`, TypeUtils.numberLiteral(false, 3)]]),
                                ],
                            ),
                        ]),
                    ],
                ];

                for (const [expression, returnType] of cases) {
                    it(
                        expression,
                        async () =>
                            await assertEqualRootType({
                                text: `(b as logical) => ${expression}`,
                                expected: TypeUtils.definedFunction(
                                    false,
                                    [
                                        {
                                            nameLiteral: `b`,
                                            type: Type.TypeKind.Logical,
                                            isNullable: false,
                                            isOptional: false,
                                        },
                                    ],
                                    returnType,
                                ),
                            }),
                    );
                }
            });
        });

        describe(`${Ast.NodeKind.AsNullablePrimitiveType}`, () => {
            it(`(foo as number, bar as nullable number) => foo + bar|`, async () =>
                await assertEqualScopeType({
                    textWithPipe: `(foo as number, bar as nullable number) => foo + bar|`,
                    expected: new Map([
                        [`foo`, Type.NumberInstance],

                        [`bar`, Type.NullableNumberInstance],
                    ]),
                }));
        });

        describe(`${Ast.NodeKind.AsExpression}`, () => {
            for (const [text, expected] of [
                [`1 as number`, TypeUtils.numberLiteral(false, 1)],
                [`1 as text`, Type.NoneInstance],
                [`1 as any`, TypeUtils.numberLiteral(false, 1)],
                [`(error "x") as nullable number`, Type.NoneInstance],
                [`([k = 1] as record)[k]`, TypeUtils.numberLiteral(false, 1)],
                [`(1 as nullable number) ?? (error "bad")`, TypeUtils.numberLiteral(false, 1)],
                [`null as number`, Type.NoneInstance],
                [`null as anynonnull`, Type.NoneInstance],
            ] as const) {
                it(text, async () => await assertEqualRootType({ text, expected }));
            }

            for (const [text, expected] of [
                [`(x as anynonnull) => x as nullable number`, Type.NumberInstance],
                [
                    `(b as logical) => (if b then [k = 1] else error "x") as record`,
                    anyUnion([definedRecord([["k", TypeUtils.numberLiteral(false, 1)]]), Type.NoneInstance]),
                ],
                [`(x as nullable text) => x as nullable number`, anyUnion([Type.NullInstance, Type.NoneInstance])],
            ] as const) {
                it(text, async () => await assertFunctionReturnType({ text, expected }));
            }
        });

        describe(`${Ast.NodeKind.EachExpression}`, () => {
            it(`each 1`, async () =>
                await assertEqualRootType({
                    text: `each 1`,
                    expected: TypeUtils.definedFunction(
                        false,
                        [
                            {
                                isNullable: false,
                                isOptional: false,
                                type: Type.TypeKind.Any,
                                nameLiteral: `_`,
                            },
                        ],
                        TypeUtils.numberLiteral(false, `1`),
                    ),
                }));

            describe(`each _`, () => {
                it(`without specifying eachScopeById`, async () =>
                    await assertEqualRootType({
                        text: `each _`,
                        expected: TypeUtils.definedFunction(
                            false,
                            [
                                {
                                    isNullable: false,
                                    isOptional: false,
                                    type: Type.TypeKind.Any,
                                    nameLiteral: `_`,
                                },
                            ],
                            Type.AnyInstance,
                        ),
                    }));

                it(`with specifying eachScopeById`, async () =>
                    await assertEqualRootType({
                        text: `each _`,
                        expected: TypeUtils.definedFunction(
                            false,
                            [
                                {
                                    isNullable: false,
                                    isOptional: false,
                                    type: Type.TypeKind.Any,
                                    nameLiteral: `_`,
                                },
                            ],
                            TypeUtils.numberLiteral(false, 42),
                        ),
                        settings: {
                            ...ExtendedInspectionSettings,
                            eachScopeById: new Map([[1, TypeUtils.numberLiteral(false, 42)]]),
                        },
                    }));
            });

            it(`each [foo] with a table parameter selects a column`, async () =>
                await assertEqualRootType({
                    text: `each [foo]`,
                    expected: TypeUtils.definedFunction(
                        false,
                        [
                            {
                                isNullable: false,
                                isOptional: false,
                                type: Type.TypeKind.Any,
                                nameLiteral: `_`,
                            },
                        ],
                        TypeUtils.definedList(false, [TypeUtils.numberLiteral(false, `1`)]),
                    ),
                    settings: {
                        ...ExtendedInspectionSettings,
                        eachScopeById: new Map([
                            [
                                1,
                                TypeUtils.definedTable(
                                    false,
                                    new PQP.OrderedMap([
                                        [fromDecodedName(`foo`), { type: TypeUtils.numberLiteral(false, 1) }],
                                    ]),
                                    [definedRow([[`foo`, TypeUtils.numberLiteral(false, 1)]])],
                                ),
                            ],
                        ]),
                    },
                }));
        });

        describe(`intrinsic identifiers`, () => {
            const functionIntrinsics: ReadonlyArray<string> = [
                `#binary`,
                `#date`,
                `#datetime`,
                `#datetimezone`,
                `#duration`,
                `#table`,
                `#time`,
            ];

            for (const intrinsic of functionIntrinsics) {
                it(`${intrinsic} is a function`, async () =>
                    await assertEqualRootType({
                        text: intrinsic,
                        expected: Type.FunctionInstance,
                    }));
            }
        });

        describe(`#table`, () => {
            it(`preserves exact list-valued cells in typed tables`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [xs = list], {{{1, 2}}}){0}[xs]{0}`,
                    expected: TypeUtils.numberLiteral(false, 1),
                }));

            it(`infers columns from a literal list`, async () =>
                await assertEqualRootType({
                    text: `let Source = #table({"Name", "Score"}, {}) in Source`,
                    expected: definedTable(
                        [
                            [`Name`, Type.AnyInstance],
                            [`Score`, Type.AnyInstance],
                        ],
                        [],
                    ),
                }));

            it(`preserves an explicit table type`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [Name = text, Score = number], {{"Betty", 42}})`,
                    expected: definedTable(
                        [
                            [`Name`, Type.TextInstance],
                            [`Score`, Type.NumberInstance],
                        ],
                        [
                            definedRow([
                                [`Name`, TypeUtils.textLiteral(false, `"Betty"`)],
                                [`Score`, TypeUtils.numberLiteral(false, 42)],
                            ]),
                        ],
                    ),
                }));

            it(`preserves null rows for a nullable explicit table type`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [Value = nullable number], {{null}})`,
                    expected: definedTable(
                        [[`Value`, Type.NullableNumberInstance]],
                        [definedRow([[`Value`, Type.NullInstance]])],
                    ),
                }));

            it(`preserves the schema for rows that conflict with an explicit table type`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [Value = number], {{"x"}})`,
                    expected: definedTable([[`Value`, Type.NumberInstance]]),
                }));

            it(`preserves parsed fields for an incomplete explicit table type`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [Name = text, ...], {{"Betty"}})`,
                    expected: definedTable([[`Name`, Type.TextInstance]]),
                }));

            it(`stores literal column names as decoded names`, async () =>
                await assertEqualRootType({
                    text: `#table({"Display ""Name"""}, {})`,
                    expected: definedTable([[`Display "Name"`, Type.AnyInstance]], []),
                }));

            it(`infers a column name from a quoted identifier`, async () =>
                await assertEqualRootType({
                    text: `let key = "foobar", tbl = #table({#"key"}, {}) in tbl`,
                    expected: definedTable([[`foobar`, Type.AnyInstance]], []),
                }));

            it(`infers a column name from an identifier that requires quotes`, async () =>
                await assertEqualRootType({
                    text: `let #"column name" = "foobar", tbl = #table({#"column name"}, {}) in tbl`,
                    expected: definedTable([[`foobar`, Type.AnyInstance]], []),
                }));

            it(`falls back to table for duplicate column names`, async () =>
                await assertEqualRootType({
                    text: `#table({"Name", "Name"}, {})`,
                    expected: Type.TableInstance,
                }));

            it(`falls back to table for a non-text column name`, async () =>
                await assertEqualRootType({
                    text: `#table({"Name", 1}, {})`,
                    expected: Type.TableInstance,
                }));

            it(`retains exact literal rows`, async () => {
                const betty: Type.UnorderedFields = definedRow([
                    [`Name`, TypeUtils.textLiteral(false, `"Betty"`)],
                    [`Score`, TypeUtils.numberLiteral(false, 42)],
                ]);

                const alex: Type.UnorderedFields = definedRow([
                    [`Name`, TypeUtils.textLiteral(false, `"Alex"`)],
                    [`Score`, TypeUtils.numberLiteral(false, 17)],
                ]);

                await assertEqualRootType({
                    text: `#table({"Name", "Score"}, {{"Betty", 42}, {"Alex", 17}})`,
                    expected: definedTable(
                        [
                            [`Name`, Type.AnyInstance],
                            [`Score`, Type.AnyInstance],
                        ],
                        [betty, alex],
                    ),
                });
            });

            it(`retains generalized value types in exact rows`, async () =>
                await assertFunctionReturnType({
                    text: `(value as number) => #table({"Value"}, {{value}})`,
                    expected: definedTable(
                        [[`Value`, Type.AnyInstance]],
                        [definedRow([[`Value`, Type.NumberInstance]])],
                    ),
                }));

            it(`retains heterogeneous row values without changing the column type`, async () =>
                await assertEqualRootType({
                    text: `#table({"Value"}, {{1}, {"two"}})`,
                    expected: definedTable(
                        [[`Value`, Type.AnyInstance]],
                        [
                            definedRow([[`Value`, TypeUtils.numberLiteral(false, 1)]]),
                            definedRow([[`Value`, TypeUtils.textLiteral(false, `"two"`)]]),
                        ],
                    ),
                }));

            it(`retains a zero-column row`, async () =>
                await assertEqualRootType({
                    text: `#table({}, {{}})`,
                    expected: definedTable([], [definedRow([])]),
                }));

            it(`uses exact rows for item access`, async () =>
                await assertEqualRootType({
                    text: `let Source = #table({"Name", "Score"}, {{"Betty", 42}, {"Alex", 17}}) in Source{0}`,
                    expected: definedRecord([
                        [`Name`, TypeUtils.textLiteral(false, `"Betty"`)],
                        [`Score`, TypeUtils.numberLiteral(false, 42)],
                    ]),
                }));

            it(`returns none for exact item access beyond the retained rows`, async () =>
                await assertEqualRootType({
                    text: `let Source = #table({"Name"}, {{"Betty"}}) in Source{1}`,
                    expected: Type.NoneInstance,
                }));

            it(`uses the schema for item access when rows are unknown`, async () =>
                await assertFunctionReturnType({
                    text: `(rows as list) => #table(type table [Name = text], rows){0}`,
                    expected: definedRecord([[`Name`, Type.TextInstance]]),
                }));

            it(`projects exact rows`, async () =>
                await assertEqualRootType({
                    text: `let Source = #table({"Name", "Score"}, {{"Betty", 42}}) in Source[[Name]]`,
                    expected: definedTable(
                        [[`Name`, Type.AnyInstance]],
                        [definedRow([[`Name`, TypeUtils.textLiteral(false, `"Betty"`)]])],
                    ),
                }));

            it(`projects the schema when rows are unknown`, async () =>
                await assertFunctionReturnType({
                    text: `(rows as list) => #table(type table [Name = text, Score = number], rows)[[Name]]`,
                    expected: definedTable([[`Name`, Type.TextInstance]]),
                }));

            it(`projects every exact row`, async () =>
                await assertEqualRootType({
                    text: `let Source = #table({"Name", "Score"}, {{"Betty", 42}, {"Alex", 17}}) in Source[[Name]]`,
                    expected: definedTable(
                        [[`Name`, Type.AnyInstance]],
                        [
                            definedRow([[`Name`, TypeUtils.textLiteral(false, `"Betty"`)]]),
                            definedRow([[`Name`, TypeUtils.textLiteral(false, `"Alex"`)]]),
                        ],
                    ),
                }));

            it(`preserves the schema for malformed row widths`, async () =>
                await assertEqualRootType({
                    text: `#table({"Name", "Score"}, {{"Betty"}})`,
                    expected: definedTable([
                        [`Name`, Type.AnyInstance],
                        [`Score`, Type.AnyInstance],
                    ]),
                }));

            it(`preserves the schema for rows with extra values`, async () =>
                await assertEqualRootType({
                    text: `#table({"Name"}, {{"Betty", 42}})`,
                    expected: definedTable([[`Name`, Type.AnyInstance]]),
                }));

            it(`preserves the schema when a row is not a list`, async () =>
                await assertEqualRootType({
                    text: `#table({"Value"}, {1})`,
                    expected: definedTable([[`Value`, Type.AnyInstance]]),
                }));

            it(`concatenates exact rows with the same schema`, async () =>
                await assertEqualRootType({
                    text: `#table({"Value"}, {{1}}) & #table({"Value"}, {{2}})`,
                    expected: definedTable(
                        [[`Value`, Type.AnyInstance]],
                        [
                            definedRow([[`Value`, TypeUtils.numberLiteral(false, 1)]]),
                            definedRow([[`Value`, TypeUtils.numberLiteral(false, 2)]]),
                        ],
                    ),
                }));

            it(`normalizes exact rows to the combined schema`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [A = number], {{1}}) & #table(type table [B = text], {{"two"}})`,
                    expected: definedTable(
                        [
                            [`A`, anyUnion([Type.NumberInstance, Type.NullInstance])],
                            [`B`, anyUnion([Type.TextInstance, Type.NullInstance])],
                        ],
                        [
                            definedRow([
                                [`A`, TypeUtils.numberLiteral(false, 1)],
                                [`B`, Type.NullInstance],
                            ]),
                            definedRow([
                                [`A`, Type.NullInstance],
                                [`B`, TypeUtils.textLiteral(false, `"two"`)],
                            ]),
                        ],
                    ),
                }));

            it(`unions shared column types when concatenating exact tables`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [Value = number], {{1}}) & #table(type table [Value = text], {{"two"}})`,
                    expected: definedTable(
                        [[`Value`, anyUnion([Type.NumberInstance, Type.TextInstance])]],
                        [
                            definedRow([[`Value`, TypeUtils.numberLiteral(false, 1)]]),
                            definedRow([[`Value`, TypeUtils.textLiteral(false, `"two"`)]]),
                        ],
                    ),
                }));

            it(`uses concatenated exact rows for item access`, async () =>
                await assertEqualRootType({
                    text: `let Source = #table({"Value"}, {{1}}) & #table({"Value"}, {{2}}) in Source{1}`,
                    expected: definedRecord([[`Value`, TypeUtils.numberLiteral(false, 2)]]),
                }));

            it(`preserves the schema when concatenated rows exceed the limit`, async () => {
                const leftRows: string = Array.from({ length: 50 }, (_: unknown, index: number) => `{${index}}`).join(
                    `, `,
                );

                const rightRows: string = Array.from(
                    { length: 51 },
                    (_: unknown, index: number) => `{${index + 50}}`,
                ).join(`, `);

                await assertEqualRootType({
                    text: `#table({"Value"}, {${leftRows}}) & #table({"Value"}, {${rightRows}})`,
                    expected: definedTable([[`Value`, Type.AnyInstance]]),
                });
            });

            it(`preserves the schema when either concatenated operand has dynamic rows`, async () =>
                await assertFunctionReturnType({
                    text: `(rows as list) => #table({"Value"}, {{1}}) & #table({"Value"}, rows)`,
                    expected: definedTable([[`Value`, Type.AnyInstance]]),
                }));

            it(`limits retained rows`, async () => {
                const rows: string = Array.from({ length: 101 }, (_: unknown, index: number) => `{${index}}`).join(
                    `, `,
                );

                await assertEqualRootType({
                    text: `#table({"Value"}, {${rows}})`,
                    expected: definedTable([[`Value`, Type.AnyInstance]]),
                });
            });

            it(`retains rows at the limit`, async () => {
                const rowValues: ReadonlyArray<number> = Array.from(
                    { length: 100 },
                    (_: unknown, index: number) => index,
                );

                await assertEqualRootType({
                    text: `#table({"Value"}, {${rowValues.map((value: number) => `{${value}}`).join(`, `)}})`,
                    expected: definedTable(
                        [[`Value`, Type.AnyInstance]],
                        rowValues.map((value: number) =>
                            definedRow([[`Value`, TypeUtils.numberLiteral(false, value)]]),
                        ),
                    ),
                });
            });

            it(`preserves the schema for dynamic rows`, async () =>
                await assertFunctionReturnType({
                    text: `(rows as list) => #table({"Value"}, rows)`,
                    expected: definedTable([[`Value`, Type.AnyInstance]]),
                }));

            it(`falls back to table for an unknown schema`, async () =>
                await assertFunctionReturnType({
                    text: `(columns as list) => #table(columns, {})`,
                    expected: Type.TableInstance,
                }));

            it(`uses the primitive table type with the primitive strategy`, async () =>
                await assertEqualRootType({
                    text: `#table({"Name"}, {})`,
                    expected: Type.TableInstance,
                    settings: PrimitiveInspectionSettings,
                }));
        });

        describe(`${Ast.NodeKind.ErrorHandlingExpression}`, () => {
            it(`try 1`, async () =>
                await assertEqualRootType({
                    text: `try 1`,
                    expected: Type.RecordInstance,
                }));

            it(`try error returns a record`, async () =>
                await assertEqualRootType({
                    text: `try error "failure"`,
                    expected: Type.RecordInstance,
                }));

            it(`does not use the protected value as the result of a bare try`, async () =>
                await assertEqualRootType({
                    text: `(try 1) + 1`,
                    expected: Type.NoneInstance,
                }));

            it(`does not include the fallback after a successful literal`, async () =>
                await assertEqualRootType({
                    text: `try 1 otherwise "x"`,
                    expected: TypeUtils.numberLiteral(false, 1),
                }));

            it(`returns only the otherwise value after a known failure`, async () =>
                await assertEqualRootType({
                    text: `try error "x" otherwise 1`,
                    expected: TypeUtils.numberLiteral(false, 1),
                }));

            it(`does not treat null as a failure`, async () =>
                await assertEqualRootType({
                    text: `try null otherwise 1`,
                    expected: Type.NullInstance,
                }));

            it(`follows only the selected branch of a literal conditional`, async () =>
                await assertEqualRootType({
                    text: `try (if (false) then error "x" else 1) otherwise 2`,
                    expected: TypeUtils.numberLiteral(false, 1),
                }));

            it(`preserves the successful branch and replaces only the failing branch`, async () =>
                await assertFunctionReturnType({
                    text: `(flag as logical) => try if flag then 1 else error "x" otherwise "fallback"`,
                    expected: anyUnion([TypeUtils.numberLiteral(false, 1), TypeUtils.textLiteral(false, "fallback")]),
                }));

            it(`preserves null carried by the protected union itself`, async () =>
                await assertEqualRootType({
                    text: `try Protected otherwise "fallback"`,
                    expected: anyUnion([
                        Type.NumberInstance,
                        Type.NullInstance,
                        TypeUtils.textLiteral(false, "fallback"),
                    ]),
                    settings: {
                        ...ExtendedInspectionSettings,
                        library: {
                            ...ExtendedInspectionSettings.library,
                            externalTypeResolver: () => ({
                                kind: Type.TypeKind.Any,
                                extendedKind: Type.ExtendedTypeKind.AnyUnion,
                                isNullable: true,
                                unionedTypePairs: [Type.NumberInstance, Type.NoneInstance],
                            }),
                        },
                    },
                }));

            it(`keeps the fallback for a possibly failing call with a known return type`, async () =>
                await assertFunctionReturnType({
                    text: `(x) => let f = (n as number) => 1 in try f(x) otherwise "fallback"`,
                    expected: anyUnion([TypeUtils.numberLiteral(false, 1), TypeUtils.textLiteral(false, "fallback")]),
                }));

            it(`does not force an unused let binding`, async () =>
                await assertEqualRootType({
                    text: `try (let deferred = error "x" in 1) otherwise 2`,
                    expected: TypeUtils.numberLiteral(false, 1),
                }));

            it(`does not catch an error deferred in a record field`, async () =>
                await assertEqualRootType({
                    text: `try [deferred = error "x"] otherwise 1`,
                    expected: definedRecord([["deferred", Type.NoneInstance]]),
                }));

            it(`does catch the error when the protected expression accesses the field`, async () =>
                await assertEqualRootType({
                    text: `try [deferred = error "x"][deferred] otherwise 1`,
                    expected: TypeUtils.numberLiteral(false, 1),
                }));

            it(`does not catch an error deferred in a list item`, async () =>
                await assertEqualRootType({
                    text: `try {error "x"} otherwise 1`,
                    expected: TypeUtils.definedList(false, [Type.NoneInstance]),
                }));

            it(`preserves an error raised by the handler itself`, async () =>
                await assertEqualRootType({
                    text: `try error "x" otherwise error "handler failed"`,
                    expected: Type.NoneInstance,
                }));

            it(`preserves an error from a handler with an unconstrained successful path`, async () =>
                await assertFunctionReturnType({
                    text: `(r as record) => try r[x] otherwise error "handler"`,
                    expected: {
                        kind: Type.TypeKind.Any,
                        extendedKind: Type.ExtendedTypeKind.AnyUnion,
                        isNullable: false,
                        unionedTypePairs: [Type.AnyInstance, Type.NoneInstance],
                    },
                }));

            it(`preserves a null fallback with an unconstrained successful path`, async () =>
                await assertFunctionReturnType({
                    text: `(r as record) => try r[x] otherwise null`,
                    expected: Type.NullableAnyInstance,
                }));

            it(`does not catch an error deferred in an annotated function`, async () =>
                await assertEqualRootType({
                    text: `try (() as number => error "later") otherwise "caught"`,
                    expected: TypeUtils.definedFunction(false, [], Type.NoneInstance),
                }));

            it(`keeps the annotated closure value in primitive inference`, async () =>
                await assertEqualRootType({
                    text: `try (() as number => error "later") otherwise "caught"`,
                    expected: Type.FunctionInstance,
                    settings: PrimitiveInspectionSettings,
                }));

            it(`retains a closure reached through a binding as a possible successful outcome`, async () =>
                await assertEqualRootType({
                    text: `let f = () as number => error "later" in try f otherwise "caught"`,
                    expected: anyUnion([
                        TypeUtils.definedFunction(false, [], Type.NoneInstance),
                        TypeUtils.textLiteral(false, "caught"),
                    ]),
                }));

            for (const parameters of [`x, x`, `x, #"x"`, `x, #"#(0078)"`]) {
                it(`retains the editor fallback for unverified function parameters: (${parameters})`, async () =>
                    await assertEqualRootType({
                        text: `try ((${parameters}) => 1) otherwise 3`,
                        expected: anyUnion([
                            TypeUtils.definedFunction(
                                false,
                                parameters.split(", ").map((nameLiteral: string) => ({
                                    nameLiteral,
                                    isNullable: true,
                                    isOptional: false,
                                    type: undefined,
                                })),
                                TypeUtils.numberLiteral(false, 1),
                            ),
                            TypeUtils.numberLiteral(false, 3),
                        ]),
                    }));
            }

            it(`prunes the fallback for distinct quoted and unquoted function parameters`, async () =>
                await assertEqualRootType({
                    text: `try ((x, #"y") => 1) otherwise 3`,
                    expected: TypeUtils.definedFunction(
                        false,
                        [
                            { nameLiteral: "x", isNullable: true, isOptional: false, type: undefined },
                            { nameLiteral: '#"y"', isNullable: true, isOptional: false, type: undefined },
                        ],
                        TypeUtils.numberLiteral(false, 1),
                    ),
                }));

            it(`retains the editor fallback for an unverified text escape`, async () =>
                await assertEqualRootType({
                    text: `try "#(garbage)" otherwise 3`,
                    expected: anyUnion([TypeUtils.textLiteral(false, "#(garbage)"), TypeUtils.numberLiteral(false, 3)]),
                }));

            it(`prunes the fallback for a text literal with no character escape`, async () =>
                await assertEqualRootType({
                    text: `try "a ""quote"" #" otherwise 3`,
                    expected: TypeUtils.textLiteral(false, `"a ""quote"" #"`),
                }));

            for (const protectedExpression of [`[A = 1, #"#(0041)" = 2][A]`, `(let A = 1, #"#(0041)" = 2 in 1)`]) {
                it(`retains the fallback when an escaped name might collide: ${protectedExpression}`, async () =>
                    await assertEqualRootType({
                        text: `try ${protectedExpression} otherwise 3`,
                        expected: anyUnion([TypeUtils.numberLiteral(false, 1), TypeUtils.numberLiteral(false, 3)]),
                    }));
            }

            it(`does not assume a record with escaped field names has unique fields`, async () =>
                await assertEqualRootType({
                    text: `try [A = 1, #"#(0041)" = 2] otherwise 3`,
                    expected: anyUnion([
                        definedRecord([
                            ["A", TypeUtils.numberLiteral(false, 1)],
                            ['#"#(0041)"', TypeUtils.numberLiteral(false, 2)],
                        ]),
                        TypeUtils.numberLiteral(false, 3),
                    ]),
                }));

            it(`try 1 otherwise`, async () =>
                await assertEqualRootType({
                    text: `try 1 otherwise`,
                    expected: anyUnion([Type.UnknownInstance, TypeUtils.numberLiteral(false, `1`)]),
                }));

            it(`keeps an unfinished fallback unknown after a known failure`, async () =>
                await assertEqualRootType({
                    text: `try error "x" otherwise`,
                    expected: Type.UnknownInstance,
                }));

            it(`ignores an unreachable catch body`, async () =>
                await assertEqualRootType({
                    text: `try 1 catch () => error "unreachable"`,
                    expected: TypeUtils.numberLiteral(false, 1),
                }));

            it(`returns the catch body result after a known failure`, async () =>
                await assertEqualRootType({
                    text: `try (error "x") catch (exc) => 1`,
                    expected: TypeUtils.numberLiteral(false, 1),
                }));

            it(`retains the provisional body type for an invalid two-parameter catch`, async () =>
                await assertEqualRootType({
                    text: `try 1 catch (x, y) => "recovery"`,
                    expected: anyUnion([TypeUtils.numberLiteral(false, 1), TypeUtils.textLiteral(false, "recovery")]),
                }));

            it(`try true catch`, async () =>
                await assertEqualRootType({
                    text: `try true catch`,
                    expected: anyUnion([Type.LogicalInstance, Type.UnknownInstance]),
                }));
        });

        describe(`${Ast.NodeKind.ErrorRaisingExpression}`, () => {
            it(`error 1`, async () =>
                await assertEqualRootType({
                    text: `error 1`,
                    expected: Type.NoneInstance,
                }));

            it(`error expression returns none`, async () =>
                await assertEqualRootType({
                    text: `error "fail"`,
                    expected: Type.NoneInstance,
                }));
        });

        describe(`${Ast.NodeKind.RangeExpression}`, () => {
            it(`nullable range operand returns list`, async () =>
                await assertFunctionReturnType({
                    text: `(x as nullable number) => {x..5}`,
                    expected: Type.ListInstance,
                }));

            for (const text of [`{1..3}`, `{1, 5..9, 11}`, `{-2..0, 3..4}`, `{2..2}`, `{3..1}`]) {
                it(`does not materialize range elements when inspecting a whole list: ${text}`, async () =>
                    await assertEqualRootType({
                        text,
                        expected: Type.ListInstance,
                    }));
            }

            for (const [text, value] of [
                [`{1..3}{0}`, 1],
                [`{1..3}{1}`, 2],
                [`{1, 5..9, 11}{6}`, 11],
                [`{1..2, 5..6, 9}{3}`, 6],
                [`{3..1, 7}{0}`, 7],
                [`{1..100}{99}`, 100],
                [`{10..1000000000}{5}`, 15],
                [`{0, 1..1000000000000, "tail"}{2}`, 2],
                [`{1..1000000000000}{999999999999}`, 1000000000000],
                [`{-2..0, 3..4}{4}`, 4],
                [`{9007199254740990..9007199254740991}{1}`, 9007199254740991],
                [`{{1..3}}{0}{1}`, 2],
                [`let xs = {10..1000000000}, alias = (xs) in alias{5}`, 15],
                [`let xs = {{10..1000000000}}, inner = xs{0} in inner{5}`, 15],
                [`(let xs = {10..1000000000} in xs){5}`, 15],
                [`let i = 5 in {10..1000000000}{i}`, 15],
                [`{10, 20}{0x1}`, 20],
                [`{0x10..0x12}{1}`, 17],
                [`{-0x2..0}{1}`, -1],
                [`let xs = {10..1000000000} in (let xs = {20..1000000000} in xs{5})`, 25],
            ] as const) {
                it(`range-aware positional access: ${text}`, async () =>
                    await assertEqualRootType({
                        text,
                        expected: TypeUtils.numberLiteral(false, value),
                    }));
            }

            it(`access beyond a known range returns none`, async () =>
                await assertEqualRootType({
                    text: `{1..1000000000000}{1000000000000}`,
                    expected: Type.NoneInstance,
                }));

            it(`optional access into an empty range returns null`, async () =>
                await assertEqualRootType({
                    text: `{3..1}{0}?`,
                    expected: Type.NullInstance,
                }));

            it(`list expressions remain nested alongside ranges`, async () =>
                await assertEqualRootType({
                    text: `{1..1000000000000, {3, 4}}{1000000000000}`,
                    expected: TypeUtils.definedList(false, [
                        TypeUtils.numberLiteral(false, 3),
                        TypeUtils.numberLiteral(false, 4),
                    ]),
                }));

            it(`selects a scalar after a large range`, async () =>
                await assertEqualRootType({
                    text: `{"first", 10..1000000000, "last"}{999999992}`,
                    expected: TypeUtils.textLiteral(false, "last"),
                }));

            it(`finds a present optional item in a large range`, async () =>
                await assertEqualRootType({
                    text: `{0, 1..1000000000000, "tail"}{1000}?`,
                    expected: TypeUtils.numberLiteral(false, 1000),
                }));

            for (const text of [
                `{1..101}`,
                `{1..1000000000000}`,
                `{9007199254740992..9007199254740994}`,
                `{-9007199254740991..9007199254740991}`,
                `{1..1e309}`,
                `{0.5..2.5}`,
            ]) {
                it(`range with unexpanded length returns a plain list: ${text}`, async () =>
                    await assertEqualRootType({
                        text,
                        expected: Type.ListInstance,
                    }));
            }

            for (const text of [
                `{0.5..2.5}{1}`,
                `{9007199254740992..9007199254740994}{1}`,
                `{-9007199254740991..9007199254740991}{1}`,
            ]) {
                it(`unexpanded range does not imply exact positions or bounds: ${text}`, async () =>
                    await assertEqualRootType({
                        text,
                        expected: Type.AnyInstance,
                    }));
            }

            for (const [text, expected] of [
                [`(x as number) => {0, x..5, "tail"}`, Type.ListInstance],
                [`(x as number) => {0, x..5, "tail"}{2}`, Type.AnyInstance],
                [`(x as number) => {0, x..5, "tail"}{2}?`, Type.NullableAnyInstance],
                [`(i as number) => {1..1000000000000}{i}`, Type.AnyInstance],
            ] as const) {
                it(text, async () => await assertFunctionReturnType({ text, expected }));
            }

            for (const text of [
                `{unrequested, 10..1000000000, unrequested}{6}`,
                `let xs = {unrequested, 10..1000000000, unrequested}, alias = xs in alias{6}`,
                `{{unrequested, 10..1000000000, unrequested}}{0}{6}`,
                `{{unrequested, 15}}{0}{1}`,
                `let xs = {15, unrequested..1000000000} in xs{0}`,
            ]) {
                it(`inspects only the selected item and needed range bounds: ${text}`, async () =>
                    await assertEqualRootType({
                        text,
                        expected: TypeUtils.numberLiteral(false, 15),
                        settings: {
                            ...ExtendedInspectionSettings,
                            library: {
                                ...ExtendedInspectionSettings.library,
                                externalTypeResolver: () => {
                                    throw new Error("Unselected list elements must not require external resolution");
                                },
                            },
                        },
                    }));
            }

            it(`retains errors in a selected optional item`, async () =>
                await assertEqualRootType({
                    text: `{1..1000000000000, error "selected"}{1000000000000}?`,
                    expected: Type.NoneInstance,
                }));

            it(`terminates recursive list item inference`, async () =>
                await assertEqualRootType({
                    text: `let xs = {@xs{0}} in xs{0}`,
                    expected: Type.AnyInstance,
                }));

            it(`preserves errors in the collection before optional access`, async () =>
                await assertEqualRootType({
                    text: `(error "collection"){0}?`,
                    expected: Type.NoneInstance,
                }));

            it(`reuses the external collection resolution when falling back to its type`, async () => {
                let resolutions: number = 0;

                await assertEqualRootType({
                    text: `external{0}`,
                    expected: TypeUtils.numberLiteral(false, 15),
                    settings: {
                        ...ExtendedInspectionSettings,
                        library: {
                            ...ExtendedInspectionSettings.library,
                            externalTypeResolver: () => {
                                resolutions += 1;

                                return TypeUtils.definedList(false, [TypeUtils.numberLiteral(false, 15)]);
                            },
                        },
                    },
                });

                expect(resolutions).to.equal(1);
            });

            it(`an unexpanded range inside a list expression remains nested`, async () =>
                await assertEqualRootType({
                    text: `{{1..1000000000000}}`,
                    expected: TypeUtils.definedList(false, [Type.ListInstance]),
                }));
        });

        describe(`${Ast.NodeKind.FieldProjection}`, () => {
            it("rejects duplicate table columns before projecting rows", async () =>
                await assertEqualRootType({
                    text: `#table({"A"}, {{1}})[[A], [A]]`,
                    expected: Type.NoneInstance,
                }));

            it("returns null for an optional projection with equivalent field spellings", async () =>
                await assertEqualRootType({
                    text: `[A = 1][[A], [#"#(0041)"]]?`,
                    expected: Type.NullInstance,
                }));

            it("projects the explicit record inside each", async () =>
                await assertFunctionReturnType({
                    text: `each [A = 1, B = 2][[A]]`,
                    expected: definedRecord([["A", TypeUtils.numberLiteral(false, 1)]]),
                }));

            for (const [declaration, projection] of [
                ['#"A#(002D)B"', '#"A#(002D)B"'],
                ['#"A#(002D)B"', '#"A-B"'],
                ['#"A-B"', '#"A#(002D)B"'],
            ]) {
                it(`projects an escaped field ${declaration} through ${projection}`, async () =>
                    await assertEqualRootType({
                        text: `[${declaration} = 1][[${projection}]]`,
                        expected: definedRecord([["A-B", TypeUtils.numberLiteral(false, 1)]]),
                    }));
            }

            for (const suffix of ["", "?"]) {
                it(`projects known and undeclared fields from an open record${suffix}`, async () =>
                    await assertEqualRootType({
                        text: `let project = (r as record) => (r & [a = 1])[[a], [b]]${suffix} in project([b = 2])`,
                        expected: definedRecord([
                            ["a", TypeUtils.numberLiteral(false, 1)],
                            ["b", Type.AnyInstance],
                        ]),
                    }));
            }

            it(`[a = 1][[a]]`, async () =>
                await assertEqualRootType({
                    text: `[a = 1][[a]]`,
                    expected: TypeUtils.definedRecord(
                        false,
                        new Map([[fromDecodedName(`a`), { type: TypeUtils.numberLiteral(false, `1`) }]]),
                        false,
                    ),
                }));

            it(`[a = 1][[b]]`, async () =>
                await assertEqualRootType({
                    text: `[a = 1][[b]]`,
                    expected: Type.NoneInstance,
                }));

            it(`[a = 1][[b]]?`, async () =>
                await assertEqualRootType({
                    text: `[a = 1][[b]]?`,
                    expected: Type.NullInstance,
                }));

            it(`projects from a primitive record`, async () =>
                await assertFunctionReturnType({
                    text: `(x as record) => x[[a]]`,
                    expected: TypeUtils.definedRecord(
                        false,
                        new Map([[fromDecodedName(`a`), { type: Type.AnyInstance }]]),
                        false,
                    ),
                }));

            it(`optionally projects from a primitive record`, async () =>
                await assertFunctionReturnType({
                    text: `(x as record) => x[[a]]?`,
                    expected: TypeUtils.definedRecord(
                        false,
                        new Map([[fromDecodedName(`a`), { type: Type.AnyInstance }]]),
                        false,
                    ),
                }));

            it(`(each [[foo]])([foo = "bar"])`, async () =>
                await assertEqualRootType({
                    text: `(each [[foo]])([foo = "bar"])`,
                    expected: Type.UnknownInstance,
                }));

            it(`(each [[foo]])([foo = "bar", spam = "eggs"])`, async () => {
                const expression: string = `(each [[foo]])([foo = "bar", spam = "eggs"])`;

                const expectedFields: Type.UnorderedFields = new Map([
                    [fromDecodedName(`foo`), { type: TypeUtils.textLiteral(false, `"bar"`) }],
                ]);

                const eachScope: Type.TPowerQueryType = TypeUtils.definedRecord(
                    false,
                    new Map([
                        ...expectedFields.entries(),
                        [fromDecodedName(`spam`), { type: TypeUtils.textLiteral(false, `"eggs"`) }],
                    ]),
                    false,
                );

                const testSettingsWithEachScope: InspectionSettings = {
                    ...ExtendedInspectionSettings,
                    eachScopeById: new Map([[4, eachScope]]),
                };

                await assertEqualRootType({
                    text: expression,
                    expected: TypeUtils.definedRecord(false, expectedFields, false),
                    settings: testSettingsWithEachScope,
                });
            });

            it(`preserves exact rows when projecting declared fields from an open table`, async () => {
                const row: Type.UnorderedFields = definedRow([[`Name`, TypeUtils.textLiteral(false, `"Betty"`)]]);

                const eachScope: Type.DefinedTable = openDefinedTable([[`Name`, Type.TextInstance]], [row]);

                await assertEqualRootType({
                    text: `(each [[Name]])([Name = "Betty"])`,
                    expected: definedTable([[`Name`, Type.TextInstance]], [row]),
                    settings: {
                        ...ExtendedInspectionSettings,
                        eachScopeById: new Map([[4, eachScope]]),
                    },
                });
            });

            it(`uses any for undeclared fields projected from an open table`, async () => {
                const eachScope: Type.DefinedTable = openDefinedTable(
                    [[`Name`, Type.TextInstance]],
                    [definedRow([[`Name`, TypeUtils.textLiteral(false, `"Betty"`)]])],
                );

                await assertEqualRootType({
                    text: `(each [[Other]])([Name = "Betty"])`,
                    expected: definedTable([[`Other`, Type.AnyInstance]]),
                    settings: {
                        ...ExtendedInspectionSettings,
                        eachScopeById: new Map([[4, eachScope]]),
                    },
                });
            });
        });

        describe(`${Ast.NodeKind.FieldSelector}`, () => {
            it("selects an explicit table column when a local binding shadows the each parameter", async () =>
                await assertFunctionReturnType({
                    text: `each let _ = 1 in #table({"A"}, {{1}})[A]`,
                    expected: TypeUtils.definedList(false, [TypeUtils.numberLiteral(false, 1)]),
                }));

            for (const [selector, value] of [
                ["a", 1],
                ['#"a"', 1],
                ['#"#""a"""', 2],
            ] as const) {
                it(`selects the column named by ${selector} rather than the selector spelling`, async () => {
                    await assertEqualRootType({
                        text: `#table({"a", "#""a"""}, {{1, 2}})[${selector}]`,
                        expected: TypeUtils.definedList(false, [TypeUtils.numberLiteral(false, value)]),
                    });
                });
            }

            it("reads projected table rows using the stored column key", async () => {
                await assertEqualRootType({
                    text: '#table({"A-B"}, {{1}})[[#"A-B"]][#"A-B"]',
                    expected: TypeUtils.definedList(false, [TypeUtils.numberLiteral(false, 1)]),
                });
            });

            it("retains known fields without claiming a complete shape for a malformed name", async () => {
                await assertEqualRootType({
                    text: '[#"A#(bad)" = 1, OK = 2]',
                    expected: TypeUtils.definedRecord(
                        false,
                        definedRow([["OK", TypeUtils.numberLiteral(false, 2)]]),
                        true,
                    ),
                });
            });

            it(`selects a table column as an exact list in row order`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [A = number, B = text], {{1, "x"}, {2, "y"}})[A]`,
                    expected: TypeUtils.definedList(false, [
                        TypeUtils.numberLiteral(false, 1),
                        TypeUtils.numberLiteral(false, 2),
                    ]),
                }));

            it(`indexes a selected table column`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [A = number], {{1}})[A]{0}`,
                    expected: TypeUtils.numberLiteral(false, 1),
                }));

            it(`preserves nullable column elements without making the list nullable`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [A = nullable number], {{null}, {1}})[A]?`,
                    expected: TypeUtils.definedList(false, [Type.NullInstance, TypeUtils.numberLiteral(false, 1)]),
                }));

            it(`selects an empty column as an exact empty list`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [A = number], {})[A]`,
                    expected: TypeUtils.definedList(false, []),
                }));

            it(`selects a column with unknown rows as a list value`, async () =>
                await assertFunctionReturnType({
                    text: `(rows as list) => #table(type table [A = number], rows)[A]`,
                    expected: Type.ListInstance,
                }));

            it(`selects a column from a nullable primitive table as a non-null list`, async () =>
                await assertFunctionReturnType({
                    text: `(t as nullable table) => t[A]`,
                    expected: Type.ListInstance,
                }));

            it(`allows null when an optional column has an unknown table schema`, async () =>
                await assertFunctionReturnType({
                    text: `(t as table) => t[B]?`,
                    expected: Type.NullableListInstance,
                }));

            it(`rejects a missing table column`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [A = number], {})[B]`,
                    expected: Type.NoneInstance,
                }));

            it(`returns null for an optional missing table column`, async () =>
                await assertEqualRootType({
                    text: `#table(type table [A = number], {})[B]?`,
                    expected: Type.NullInstance,
                }));

            it(`uses a list for an undeclared column of an open table`, async () =>
                await assertEqualRootType({
                    text: `(each [Other])([A = 1])`,
                    expected: Type.ListInstance,
                    settings: {
                        ...ExtendedInspectionSettings,
                        eachScopeById: new Map([
                            [
                                4,
                                openDefinedTable(
                                    [[`A`, Type.NumberInstance]],
                                    [definedRow([[`A`, TypeUtils.numberLiteral(false, 1)]])],
                                ),
                            ],
                        ]),
                    },
                }));

            it(`allows null for an optional undeclared column of an open table`, async () =>
                await assertEqualRootType({
                    text: `(each [Other]?)([A = 1])`,
                    expected: Type.NullableListInstance,
                    settings: {
                        ...ExtendedInspectionSettings,
                        eachScopeById: new Map([
                            [
                                4,
                                openDefinedTable(
                                    [[`A`, Type.NumberInstance]],
                                    [definedRow([[`A`, TypeUtils.numberLiteral(false, 1)]])],
                                ),
                            ],
                        ]),
                    },
                }));

            it(`[a = 1][a]`, async () =>
                await assertEqualRootType({
                    text: `[a = 1][a]`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`[a = 1][b]`, async () =>
                await assertEqualRootType({
                    text: `[a = 1][b]`,
                    expected: Type.NoneInstance,
                }));

            it(`[a = 1][b]?`, async () =>
                await assertEqualRootType({
                    text: `[a = 1][b]?`,
                    expected: Type.NullInstance,
                }));

            it(`selects from a primitive record`, async () =>
                await assertFunctionReturnType({
                    text: `(x as record) => x[a]`,
                    expected: Type.AnyInstance,
                }));

            it(`optionally selects from a primitive record`, async () =>
                await assertFunctionReturnType({
                    text: `(x as record) => x[a]?`,
                    expected: Type.AnyInstance,
                }));

            // Test for when FieldSelector is used in an EachExpression but wasn't a scope
            it(`(each [foo])([foo = "bar"])`, async () =>
                await assertEqualRootType({
                    text: `(each [foo])([foo = "bar"])`,
                    expected: Type.UnknownInstance,
                }));

            // Test for when FieldSelector is used and was given an eachScope
            it(`(each [foo])([foo = "bar"])`, async () => {
                const expression: string = `(each [foo])([foo = "bar"])`;
                const expected: Type.TPowerQueryType = TypeUtils.textLiteral(false, `"bar"`);

                const eachScope: Type.TPowerQueryType = TypeUtils.definedRecord(
                    false,
                    new Map([[fromDecodedName(`foo`), { type: expected }]]),
                    false,
                );

                const testSettingsWithEachScope: InspectionSettings = {
                    ...ExtendedInspectionSettings,
                    eachScopeById: new Map([[4, eachScope]]),
                };

                await assertEqualRootType({
                    text: expression,
                    expected,
                    settings: testSettingsWithEachScope,
                });
            });
        });

        describe(`${Ast.NodeKind.FunctionExpression}`, () => {
            it(`narrows an untyped parameter to the return annotation`, async () =>
                await assertEqualRootType({
                    text: `(x) as number => x`,
                    expected: TypeUtils.definedFunction(
                        false,
                        [{ nameLiteral: `x`, isNullable: true, isOptional: false, type: undefined }],
                        Type.NumberInstance,
                    ),
                }));

            it(`uses the return annotation for an incomplete body`, async () =>
                await assertEqualRootType({
                    text: `() as number =>`,
                    expected: TypeUtils.definedFunction(false, [], Type.NumberInstance),
                }));

            for (const [text, parameterType, returnType] of [
                [`(x as anynonnull) as number => x`, Type.AnyNonNullInstance, Type.NumberInstance],
                [`(x as nullable number) as anynonnull => x`, Type.NullableNumberInstance, Type.NumberInstance],
                [`(x as anynonnull) as nullable number => x`, Type.AnyNonNullInstance, Type.NumberInstance],
                [`(x as nullable number) as nullable text => x`, Type.NullableNumberInstance, Type.NullInstance],
            ] as const) {
                it(`infers the overlap with the return annotation: ${text}`, async () =>
                    await assertEqualRootType({
                        text,
                        expected: TypeUtils.definedFunction(
                            false,
                            [
                                {
                                    nameLiteral: `x`,
                                    isNullable: parameterType.isNullable,
                                    isOptional: false,
                                    type: parameterType.kind,
                                },
                            ],
                            returnType,
                        ),
                    }));
            }

            for (const [text, returnType] of [
                [`() as nullable number => null`, Type.NullInstance],
                [`() as nullable number => 1`, TypeUtils.numberLiteral(false, `1`)],
                [`() as number => (1 as nullable number)`, TypeUtils.numberLiteral(false, 1)],
                [`() as record => [a = 1]`, definedRecord([[`a`, TypeUtils.numberLiteral(false, `1`)]])],
            ] as const) {
                it(`retains compatible return detail: ${text}`, async () =>
                    await assertEqualRootType({
                        text,
                        expected: TypeUtils.definedFunction(false, [], returnType),
                    }));
            }

            for (const [text, returnType] of [
                [
                    `(condition as logical) as nullable number => if condition then 1 else null`,
                    anyUnion([TypeUtils.numberLiteral(false, `1`), Type.NullInstance]),
                ],
                [
                    `(condition as logical) as number => if condition then 1 else 2`,
                    anyUnion([TypeUtils.numberLiteral(false, `1`), TypeUtils.numberLiteral(false, `2`)]),
                ],
                [`(condition as logical) as number => if condition then 1 else missing`, Type.NumberInstance],
            ] as const) {
                it(`checks each union alternative: ${text}`, async () =>
                    await assertEqualRootType({
                        text,
                        expected: TypeUtils.definedFunction(
                            false,
                            [
                                {
                                    nameLiteral: `condition`,
                                    isNullable: false,
                                    isOptional: false,
                                    type: Type.TypeKind.Logical,
                                },
                            ],
                            returnType,
                        ),
                    }));
            }

            for (const text of [
                `(() as number => null)()`,
                `((x as anynonnull) as null => x)(1)`,
                `(() as nullable number => "text")()`,
                `((condition as logical) as nullable number => if condition then 1 else "text")(false)`,
                `((condition as logical) as number => if condition then 1 else null)(false)`,
                `(() as number => error "failure")()`,
                `((condition as logical) as number => if condition then 1 else error "failure")(false)`,
            ]) {
                it(`rejects incompatible annotated returns: ${text}`, async () =>
                    await assertEqualRootType({
                        text,
                        expected: Type.NoneInstance,
                    }));
            }

            it(`retains a parameter with an incomplete annotation`, async () =>
                await assertEqualRootType({
                    text: `(x as`,
                    expected: TypeUtils.definedFunction(
                        false,
                        [
                            {
                                nameLiteral: `x`,
                                isNullable: false,
                                isOptional: false,
                                type: Type.TypeKind.Unknown,
                            },
                        ],
                        Type.UnknownInstance,
                    ),
                }));

            it(`retains optionality and nullability for an incomplete nullable annotation`, async () =>
                await assertEqualRootType({
                    text: `(optional x as nullable`,
                    expected: TypeUtils.definedFunction(
                        false,
                        [
                            {
                                nameLiteral: `x`,
                                isNullable: true,
                                isOptional: true,
                                type: Type.TypeKind.Unknown,
                            },
                        ],
                        Type.UnknownInstance,
                    ),
                }));

            it(`(optional x as text) => if x <> null then 1 else 2`, async () =>
                await assertEqualRootType({
                    text: `(optional x as text) => if x <> null then 1 else 2`,
                    expected: TypeUtils.definedFunction(
                        false,
                        [
                            {
                                isNullable: false,
                                isOptional: true,
                                type: Type.TypeKind.Text,
                                nameLiteral: `x`,
                            },
                        ],
                        anyUnion([
                            {
                                isNullable: false,
                                kind: Type.TypeKind.Number,
                                literal: `1`,
                                extendedKind: Type.ExtendedTypeKind.NumberLiteral,
                                normalizedLiteral: 1,
                            },
                            {
                                isNullable: false,
                                kind: Type.TypeKind.Number,
                                literal: `2`,
                                extendedKind: Type.ExtendedTypeKind.NumberLiteral,
                                normalizedLiteral: 2,
                            },
                        ]),
                    ),
                }));

            it(`() => 1`, async () =>
                await assertEqualRootType({
                    text: `() => 1`,
                    expected: TypeUtils.definedFunction(false, [], TypeUtils.numberLiteral(false, `1`)),
                }));

            // Test AnyUnion return
            it(`(b as logical) => if b then 1 else ""`, async () =>
                await assertEqualRootType({
                    text: `(b as logical) => if b then 1 else ""`,
                    expected: TypeUtils.definedFunction(
                        false,
                        [
                            {
                                nameLiteral: `b`,
                                isNullable: false,
                                isOptional: false,
                                type: Type.TypeKind.Logical,
                            },
                        ],
                        anyUnion([TypeUtils.numberLiteral(false, `1`), TypeUtils.textLiteral(false, `""`)]),
                    ),
                }));

            it(`(a, b as number, c as nullable number, optional d) => 1`, async () =>
                await assertEqualRootType({
                    text: `(a, b as number, c as nullable number, optional d) => 1`,
                    expected: TypeUtils.definedFunction(
                        false,
                        [
                            {
                                nameLiteral: `a`,
                                isNullable: true,
                                isOptional: false,
                                type: undefined,
                            },
                            {
                                nameLiteral: `b`,
                                isNullable: false,
                                isOptional: false,
                                type: Type.TypeKind.Number,
                            },
                            {
                                nameLiteral: `c`,
                                isNullable: true,
                                isOptional: false,
                                type: Type.TypeKind.Number,
                            },
                            {
                                nameLiteral: `d`,
                                isNullable: true,
                                isOptional: true,
                                type: undefined,
                            },
                        ],
                        TypeUtils.numberLiteral(false, `1`),
                    ),
                }));
        });

        describe(`${Ast.NodeKind.FunctionType}`, () => {
            it(`dereferences parameter type aliases without dropping or reordering parameters`, async () =>
                await assertEqualRootType({
                    text: `let Base = type nullable number, Alias = Base in
                        type function (first as text, value as Alias, optional last as Alias) as text`,
                    expected: TypeUtils.functionType(
                        false,
                        [
                            {
                                nameLiteral: `first`,
                                isNullable: false,
                                isOptional: false,
                                type: Type.TypeKind.Text,
                            },
                            {
                                nameLiteral: `value`,
                                isNullable: true,
                                isOptional: false,
                                type: Type.TypeKind.Number,
                            },
                            {
                                nameLiteral: `last`,
                                isNullable: true,
                                isOptional: true,
                                type: Type.TypeKind.Number,
                            },
                        ],
                        Type.TextInstance,
                    ),
                }));

            it(`resolves a parameter annotation in the nearest lexical scope`, async () =>
                await assertEqualRootType({
                    text: `let T = type text in let T = type number in type function (value as T) as number`,
                    expected: TypeUtils.functionType(
                        false,
                        [
                            {
                                nameLiteral: `value`,
                                isNullable: false,
                                isOptional: false,
                                type: Type.TypeKind.Number,
                            },
                        ],
                        Type.NumberInstance,
                    ),
                }));

            for (const [annotation, typeKind] of [
                [`type [id = number]`, Type.TypeKind.Record],
                [`type table [id = number]`, Type.TypeKind.Table],
                [`type {number}`, Type.TypeKind.List],
                [`type function () as number`, Type.TypeKind.Function],
            ] as const) {
                it(`dereferences a ${typeKind} type alias to its parameter kind`, async () =>
                    await assertEqualRootType({
                        text: `let T = ${annotation} in type function (value as T) as number`,
                        expected: TypeUtils.functionType(
                            false,
                            [
                                {
                                    nameLiteral: `value`,
                                    isNullable: false,
                                    isOptional: false,
                                    type: typeKind,
                                },
                            ],
                            Type.NumberInstance,
                        ),
                    }));
            }

            it(`preserves nullability around a dereferenced structured type`, async () =>
                await assertEqualRootType({
                    text: `let T = type [id = number] in type function (value as nullable T) as number`,
                    expected: TypeUtils.functionType(
                        false,
                        [
                            {
                                nameLiteral: `value`,
                                isNullable: true,
                                isOptional: false,
                                type: Type.TypeKind.Record,
                            },
                        ],
                        Type.NumberInstance,
                    ),
                }));

            it(`terminates when parameter type aliases form a cycle`, async () =>
                await assertEqualRootType({
                    text: `let A = B, B = A in type function (value as A) as number`,
                    expected: TypeUtils.functionType(
                        false,
                        [
                            {
                                nameLiteral: `value`,
                                isNullable: false,
                                isOptional: false,
                                type: Type.TypeKind.Any,
                            },
                        ],
                        Type.NumberInstance,
                    ),
                }));

            it(`retains a parameter whose type alias is unknown`, async () =>
                await assertEqualRootType({
                    text: `type function (value as Missing, optional tail as text) as number`,
                    expected: TypeUtils.functionType(
                        false,
                        [
                            {
                                nameLiteral: `value`,
                                isNullable: false,
                                isOptional: false,
                                type: Type.TypeKind.Unknown,
                            },
                            {
                                nameLiteral: `tail`,
                                isNullable: false,
                                isOptional: true,
                                type: Type.TypeKind.Text,
                            },
                        ],
                        Type.NumberInstance,
                    ),
                }));

            it(`retains a parameter with an incomplete nullable annotation`, async () =>
                await assertEqualRootType({
                    text: `type function (value as nullable`,
                    expected: TypeUtils.functionType(
                        false,
                        [
                            {
                                nameLiteral: `value`,
                                isNullable: true,
                                isOptional: false,
                                type: Type.TypeKind.Unknown,
                            },
                        ],
                        Type.UnknownInstance,
                    ),
                }));

            it(`type function`, async () =>
                await assertEqualRootType({
                    text: `type function`,
                    expected: Type.FunctionInstance,
                }));

            it(`type function () as text`, async () =>
                await assertEqualRootType({
                    text: `type function () as text`,
                    expected: TypeUtils.functionType(false, [], Type.TextInstance),
                }));

            it(`type function (foo as number, bar as nullable text, optional baz as date) as text`, async () =>
                await assertEqualRootType({
                    text: `type function (foo as number, bar as nullable text, optional baz as date) as text`,
                    expected: TypeUtils.functionType(
                        false,
                        [
                            {
                                nameLiteral: `foo`,
                                isNullable: false,
                                isOptional: false,
                                type: Type.TypeKind.Number,
                            },
                            {
                                nameLiteral: `bar`,
                                isNullable: true,
                                isOptional: false,
                                type: Type.TypeKind.Text,
                            },
                            {
                                nameLiteral: `baz`,
                                isNullable: false,
                                isOptional: true,
                                type: Type.TypeKind.Date,
                            },
                        ],
                        Type.TextInstance,
                    ),
                }));
        });

        describe(`${Ast.NodeKind.IdentifierExpression}`, () => {
            it(`let x = true in x`, async () =>
                await assertEqualRootType({
                    text: `let x = true in x`,
                    expected: Type.LogicalInstance,
                }));

            it(`let x = 1 in x`, async () =>
                await assertEqualRootType({
                    text: `let x = 1 in x`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`let _ = 1 in 1`, async () =>
                await assertEqualRootType({
                    text: `let _ = 1 in 1`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));
        });

        describe(`${Ast.NodeKind.IfExpression}`, () => {
            it(`if true then true else false`, async () =>
                await assertEqualRootType({
                    text: `if true then true else false`,
                    expected: Type.LogicalInstance,
                }));

            it(`if true then 1 else false`, async () =>
                await assertEqualRootType({
                    text: `if true then 1 else false`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`(if true then null else 1)`, async () =>
                await assertEqualRootType({
                    text: `(if true then null else 1)`,
                    expected: Type.NullInstance,
                }));

            it(`(if false then null else 1)`, async () =>
                await assertEqualRootType({
                    text: `(if false then null else 1)`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`if false then 1 else "fallback"`, async () =>
                await assertEqualRootType({
                    text: `if false then 1 else "fallback"`,
                    expected: TypeUtils.textLiteral(false, `"fallback"`),
                }));

            it(`unknown logical condition retains both branches`, async () =>
                await assertEqualRootType({
                    text: `let select = (b as logical) => if b then 1 else false in select(true)`,
                    expected: anyUnion([TypeUtils.numberLiteral(false, `1`), Type.LogicalInstance]),
                }));

            it(`retains both branches and the error path of a mixed condition`, async () =>
                await assertEqualRootType({
                    text: `let f = (b as logical) => if (if b then true else 0) then 1 else 2 in f(true)`,
                    expected: anyUnion([
                        TypeUtils.numberLiteral(false, 1),
                        TypeUtils.numberLiteral(false, 2),
                        Type.NoneInstance,
                    ]),
                }));

            for (const condition of ["true", "false", "((true))", "((false))"]) {
                const isTrue: boolean = condition.includes("true");

                it(`if ${condition} ignores an unreachable error`, async () =>
                    await assertEqualRootType({
                        text: `if ${condition} then ${isTrue ? "1" : 'error "unused"'} else ${
                            isTrue ? 'error "unused"' : "2"
                        }`,
                        expected: TypeUtils.numberLiteral(false, isTrue ? `1` : `2`),
                    }));

                it(`if ${condition} preserves a reachable error`, async () =>
                    await assertEqualRootType({
                        text: `if ${condition} then ${isTrue ? 'error "reachable"' : "1"} else ${
                            isTrue ? "2" : 'error "reachable"'
                        }`,
                        expected: Type.NoneInstance,
                    }));
            }

            it(`does not resolve the unreachable branch`, async () =>
                await assertEqualRootType({
                    text: `if (false) then unreachable else 2`,
                    expected: TypeUtils.numberLiteral(false, `2`),
                    settings: {
                        ...ExtendedInspectionSettings,
                        library: {
                            ...ExtendedInspectionSettings.library,
                            externalTypeResolver: () => {
                                throw new Error("Unreachable branch must not be inspected");
                            },
                        },
                    },
                }));

            it(`if if true then true else false then 1 else ""`, async () =>
                await assertEqualRootType({
                    text: `if if true then true else false then 1 else ""`,
                    expected: anyUnion([TypeUtils.numberLiteral(false, `1`), TypeUtils.textLiteral(false, `""`)]),
                }));

            it(`if`, async () =>
                await assertEqualRootType({
                    text: `if`,
                    expected: Type.UnknownInstance,
                }));

            it(`if "a"`, async () =>
                await assertEqualRootType({
                    text: `if "a"`,
                    expected: Type.NoneInstance,
                }));

            it(`if true or "a"`, async () =>
                await assertEqualRootType({
                    text: `if true or "a"`,
                    expected: Type.UnknownInstance,
                }));

            it(`an any condition preserves the common branch type`, async () =>
                await assertFunctionReturnType({
                    text: `(x as any, a as text, b as text) => if x then a else b`,
                    expected: Type.TextInstance,
                }));

            it(`an any condition preserves distinct branch types`, async () =>
                await assertEqualRootType({
                    text: `let f = (x as any) => if x then "a" else "b" in f(true)`,
                    expected: anyUnion([TypeUtils.textLiteral(false, `"a"`), TypeUtils.textLiteral(false, `"b"`)]),
                }));

            it(`if true then 1`, async () =>
                await assertEqualRootType({
                    text: `if true then 1`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`if false then 1`, async () =>
                await assertEqualRootType({
                    text: `if false then 1`,
                    expected: Type.UnknownInstance,
                }));
        });

        describe(`${Ast.NodeKind.IsExpression}`, () => {
            it(`propagates an error evaluating the tested value`, async () => {
                await assertEqualRootType({ text: `(error "failed") is nullable number`, expected: Type.NoneInstance });
            });

            it(`preserves both logical and error outcomes for a mixed operand`, async () => {
                await assertEqualRootType({
                    text: `(b as logical, c as logical) => (if b then (if c then 1 else null) else error "failed") is number`,
                    expected: TypeUtils.definedFunction(
                        false,
                        ["b", "c"].map((nameLiteral: string) => ({
                            nameLiteral,
                            type: Type.TypeKind.Logical,
                            isNullable: false,
                            isOptional: false,
                        })),
                        anyUnion([Type.LogicalInstance, Type.NoneInstance]),
                    ),
                });
            });

            it(`1 is text`, async () => {
                await assertEqualRootType({
                    text: `1 is text`,
                    expected: Type.LogicalInstance,
                });
            });
        });

        describe(`${Ast.NodeKind.IsNullablePrimitiveType}`, () => {
            it(`1 is nullable text`, async () =>
                await assertEqualRootType({
                    text: `1 is nullable text`,
                    expected: Type.LogicalInstance,
                }));
        });

        describe(`${Ast.NodeKind.LetExpression}`, () => {
            it(`let a = "top level" in [a = a][a]`, async () =>
                await assertEqualRootType({
                    text: `let a = "top level" in [a = a][a]`,
                    expected: TypeUtils.textLiteral(false, "top level"),
                }));
        });

        describe(`${Ast.NodeKind.ListExpression}`, () => {
            it(`{1}`, async () =>
                await assertEqualRootType({
                    text: `{1}`,
                    expected: TypeUtils.definedList(false, [TypeUtils.numberLiteral(false, `1`)]),
                }));

            it(`{1, ""}`, async () =>
                await assertEqualRootType({
                    text: `{1, ""}`,
                    expected: TypeUtils.definedList(false, [
                        TypeUtils.numberLiteral(false, `1`),
                        TypeUtils.textLiteral(false, `""`),
                    ]),
                }));
        });

        describe(`${Ast.NodeKind.ListType}`, () => {
            it(`type { number }`, async () =>
                await assertEqualRootType({
                    text: `type { number }`,
                    expected: TypeUtils.listType(false, Type.NumberInstance),
                }));
        });

        describe(`${Ast.NodeKind.LiteralExpression}`, () => {
            for (const [text, normalizedLiteral] of [
                ["#infinity", Infinity],
                ["-#infinity", -Infinity],
                ["-+-#infinity", Infinity],
                ["#nan", NaN],
                ["+#nan", NaN],
                ["-#nan", NaN],
            ] as const) {
                it(`infers ${text} as a number literal`, async () => {
                    const actual: Type.TPowerQueryType = await TestUtils.assertRootType({
                        text,
                        inspectionSettings: ExtendedInspectionSettings,
                    });

                    expect(actual).to.deep.equal({
                        kind: Type.TypeKind.Number,
                        extendedKind: Type.ExtendedTypeKind.NumberLiteral,
                        isNullable: false,
                        literal: text,
                        normalizedLiteral,
                    });
                });
            }

            it(`true`, async () =>
                await assertEqualRootType({
                    text: `true`,
                    expected: Type.LogicalInstance,
                }));

            it(`false`, async () =>
                await assertEqualRootType({
                    text: `false`,
                    expected: Type.LogicalInstance,
                }));

            it(`1`, async () =>
                await assertEqualRootType({
                    text: `1`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`null`, async () =>
                await assertEqualRootType({
                    text: `null`,
                    expected: Type.NullInstance,
                }));

            it(`{}`, async () =>
                await assertEqualRootType({
                    text: `{}`,
                    expected: TypeUtils.definedList(false, []),
                }));

            it(`[]`, async () =>
                await assertEqualRootType({
                    text: `[]`,
                    expected: TypeUtils.definedRecord(false, new Map(), false),
                }));
        });

        describe(`${Ast.NodeKind.NullableType}`, () => {
            it(`type nullable number`, async () =>
                await assertEqualRootType({
                    text: `type nullable number`,
                    expected: Type.NullableNumberInstance,
                }));
        });

        describe(`${Ast.NodeKind.NullCoalescingExpression}`, () => {
            it(`preserves a coalescing fallback after simplifying a nullable numeric branch`, async () =>
                await assertFunctionReturnType({
                    text: `(b as logical, i as number) => (if b then i else {1}{i}?) ?? "fallback"`,
                    expected: anyUnion([Type.NumberInstance, TypeUtils.textLiteral(false, "fallback")]),
                }));

            it(`1 ?? 1`, async () =>
                await assertEqualRootType({
                    text: `1 ?? 1`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`1 ?? ""`, async () =>
                await assertEqualRootType({
                    text: `1 ?? ""`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`1 ?? (1 + "")`, async () =>
                await assertEqualRootType({
                    text: `1 ?? (1 + "")`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`1 ?? (error "unused")`, async () =>
                await assertEqualRootType({
                    text: `1 ?? (error "unused")`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`null ?? (error "reachable")`, async () =>
                await assertEqualRootType({
                    text: `null ?? (error "reachable")`,
                    expected: Type.NoneInstance,
                }));

            it(`an error fallback does not erase a nullable parameter's non-null result`, async () =>
                await assertEqualRootType({
                    text: `let f = (x as nullable number) => x ?? (error "reachable") in f(1)`,
                    expected: anyUnion([Type.NumberInstance, Type.NoneInstance]),
                }));

            it(`(error "left") ?? 1`, async () =>
                await assertEqualRootType({
                    text: `(error "left") ?? 1`,
                    expected: Type.NoneInstance,
                }));

            it(`normalized nullable union makes a later fallback unreachable`, async () =>
                await assertEqualRootType({
                    text: `let select = (b as logical) => ((if b then null else 1) ?? 2) ?? (error "unused") in select(true)`,
                    expected: anyUnion([TypeUtils.numberLiteral(false, `1`), TypeUtils.numberLiteral(false, `2`)]),
                }));

            it(`nullable fallback keeps a later fallback reachable`, async () =>
                await assertEqualRootType({
                    text: `let select = (b as logical) => ((if b then null else 1) ?? null) ?? (error "reachable") in select(true)`,
                    expected: anyUnion([TypeUtils.numberLiteral(false, 1), Type.NoneInstance]),
                }));

            it(`null coalescing strips nullability from left operand`, async () =>
                await assertFunctionReturnType({
                    text: `(x as nullable number) => x ?? 0`,
                    expected: anyUnion([
                        TypeUtils.primitiveType(false, Type.TypeKind.Number),
                        TypeUtils.numberLiteral(false, `0`),
                    ]),
                }));

            it(`null ?? 1`, async () =>
                await assertEqualRootType({
                    text: `null ?? 1`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`null ?? null`, async () =>
                await assertEqualRootType({
                    text: `null ?? null`,
                    expected: Type.NullInstance,
                }));

            it(`null ?? (null as nullable number)`, async () =>
                await assertEqualRootType({
                    text: `null ?? (null as nullable number)`,
                    expected: Type.NullInstance,
                }));

            it(`(if true then null else 1) ?? 2`, async () =>
                await assertEqualRootType({
                    text: `(if true then null else 1) ?? 2`,
                    expected: TypeUtils.numberLiteral(false, `2`),
                }));

            it(`(if false then null else 1) ?? 2`, async () =>
                await assertEqualRootType({
                    text: `(if false then null else 1) ?? 2`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));

            it(`removes null alternatives from the left union`, async () =>
                await assertEqualRootType({
                    text: `let select = (b as logical) => (if b then null else 1) ?? 2 in select(true)`,
                    expected: anyUnion([TypeUtils.numberLiteral(false, `1`), TypeUtils.numberLiteral(false, `2`)]),
                }));

            it(`strips nullability from every left union member`, async () =>
                await assertFunctionReturnType({
                    text: `(b as logical, n as nullable number, t as nullable text) => (if b then n else t) ?? false`,
                    expected: anyUnion([Type.NumberInstance, Type.TextInstance, Type.LogicalInstance]),
                }));

            it(`preserves nullable right union members`, async () =>
                await assertFunctionReturnType({
                    text: `(b as logical, n as nullable number) => (if b then null else n) ?? (if b then null else "fallback")`,
                    expected: anyUnion([
                        Type.NumberInstance,
                        Type.NullInstance,
                        TypeUtils.textLiteral(false, `"fallback"`),
                    ]),
                }));

            it(`preserves right nullability when nullable any absorbs the right type`, async () =>
                await assertFunctionReturnType({
                    text: `(x as nullable any, t as nullable text) => x ?? t`,
                    expected: Type.NullableAnyInstance,
                }));

            it(`removes null and nullability from nested left unions`, async () => {
                const nestedUnion: Type.AnyUnion = {
                    kind: Type.TypeKind.Any,
                    extendedKind: Type.ExtendedTypeKind.AnyUnion,
                    isNullable: true,
                    unionedTypePairs: [
                        Type.NullInstance,
                        {
                            kind: Type.TypeKind.Any,
                            extendedKind: Type.ExtendedTypeKind.AnyUnion,
                            isNullable: true,
                            unionedTypePairs: [Type.NullInstance, Type.NullableNumberInstance],
                        },
                        Type.NullableTextInstance,
                    ],
                };

                await assertEqualRootType({
                    text: `foo ?? false`,
                    expected: anyUnion([Type.NumberInstance, Type.TextInstance, Type.LogicalInstance]),
                    settings: {
                        ...ExtendedInspectionSettings,
                        library: {
                            ...ExtendedInspectionSettings.library,
                            externalTypeResolver: (request: ExternalType.TExternalTypeRequest) =>
                                request.kind === ExternalType.ExternalTypeRequestKind.Value &&
                                request.identifierKey === `foo`
                                    ? nestedUnion
                                    : undefined,
                        },
                    },
                });
            });
        });

        describe(`${Ast.NodeKind.Parameter}`, () => {
            it(`(foo as number) => foo|`, async () =>
                await assertEqualScopeType({
                    textWithPipe: `(foo as number) => foo|`,
                    expected: new Map([[`foo`, Type.NumberInstance]]),
                }));

            it(`(optional foo as number) => foo|`, async () =>
                await assertEqualScopeType({
                    textWithPipe: `(optional foo as number) => foo|`,
                    expected: new Map([[`foo`, Type.NullableNumberInstance]]),
                }));

            it(`(foo) => foo|`, async () =>
                await assertEqualScopeType({
                    textWithPipe: `(foo) => foo|`,
                    expected: new Map([[`foo`, Type.NullableAnyInstance]]),
                }));
        });

        describe(`${Ast.NodeKind.RecordExpression}`, () => {
            it(`[foo = 1] & [bar = 2] & [with space = 3 ] & [#"unneeded quoted" = 4]`, async () =>
                await assertEqualRootType({
                    text: `[foo = 1] & [bar = 2] & [with space = 3 ] & [#"unneeded quoted" = 4]`,
                    expected: TypeUtils.definedRecord(
                        false,
                        new Map([
                            [fromDecodedName(`foo`), { type: TypeUtils.numberLiteral(false, `1`) }],
                            [fromDecodedName(`bar`), { type: TypeUtils.numberLiteral(false, `2`) }],
                            [fromDecodedName(`with space`), { type: TypeUtils.numberLiteral(false, `3`) }],
                            [fromDecodedName(`unneeded quoted`), { type: TypeUtils.numberLiteral(false, `4`) }],
                        ]),
                        false,
                    ),
                }));

            it(`[] & [bar = 2]`, async () =>
                await assertEqualRootType({
                    text: `[] & [bar = 2]`,
                    expected: TypeUtils.definedRecord(
                        false,
                        new Map([[fromDecodedName("bar"), { type: TypeUtils.numberLiteral(false, "2") }]]),
                        false,
                    ),
                    settings: ExtendedInspectionSettings,
                }));

            it(`[foo = 1] & []`, async () => {
                await assertEqualRootType({
                    text: `[foo = 1] & []`,
                    expected: TypeUtils.definedRecord(
                        false,
                        new Map([[fromDecodedName(`foo`), { type: TypeUtils.numberLiteral(false, `1`) }]]),
                        false,
                    ),
                });
            });

            it(`[foo = 1] & [foo = ""]`, async () =>
                await assertEqualRootType({
                    text: `[foo = 1] & [foo = ""]`,
                    expected: TypeUtils.definedRecord(
                        false,
                        new Map([[fromDecodedName(`foo`), { type: TypeUtils.textLiteral(false, `""`) }]]),
                        false,
                    ),
                }));

            it(`a primitive record combined with known fields remains open`, async () =>
                await assertFunctionReturnType({
                    text: `(r as record) => r & [foo = 1]`,
                    expected: TypeUtils.definedRecord(
                        false,
                        new Map([[fromDecodedName(`foo`), { type: TypeUtils.numberLiteral(false, `1`) }]]),
                        true,
                    ),
                }));

            it(`([foo = 1]) & [] as record`, async () =>
                await assertEqualRootType({
                    text: `([foo = 1]) & [] as record`,
                    expected: definedRecord([[`foo`, TypeUtils.numberLiteral(false, 1)]]),
                }));

            it(`([] as record) & [] as record`, async () =>
                await assertEqualRootType({
                    text: `([] as record) & [] as record`,
                    expected: definedRecord([]),
                }));
        });

        describe(`${Ast.NodeKind.RecordType}`, () => {
            it("keeps valid field types around a malformed field name and leaves the schema open", async () => {
                await assertEqualRootType({
                    text: 'type [A = number, #"B#(bad)" = logical, C = text]',
                    expected: TypeUtils.recordType(
                        false,
                        definedRow([
                            ["A", Type.NumberInstance],
                            ["C", Type.TextInstance],
                        ]),
                        true,
                    ),
                });
            });

            it(`type [foo]`, async () =>
                await assertEqualRootType({
                    text: `type [foo]`,
                    expected: TypeUtils.recordType(
                        false,
                        new Map([[fromDecodedName(`foo`), { type: Type.AnyInstance }]]),
                        false,
                    ),
                }));

            it(`type [foo, ...]`, async () =>
                await assertEqualRootType({
                    text: `type [foo, ...]`,
                    expected: TypeUtils.recordType(
                        false,
                        new Map([[fromDecodedName(`foo`), { type: Type.AnyInstance }]]),
                        true,
                    ),
                }));

            it(`type [foo = number, bar = nullable text]`, async () => {
                await assertEqualRootType({
                    text: `type [foo = number, bar = nullable text]`,
                    expected: TypeUtils.recordType(
                        false,
                        new Map<NormalizedIdentifier, Type.Field>([
                            [fromDecodedName(`foo`), { type: Type.NumberInstance }],
                            [fromDecodedName(`bar`), { type: Type.NullableTextInstance }],
                        ]),
                        false,
                    ),
                });
            });
        });

        describe(`${Ast.NodeKind.RecursivePrimaryExpression}`, () => {
            describe(`any is allowed`, () => {
                it(`${Ast.NodeKind.InvokeExpression}`, async () =>
                    await assertEqualRootType({
                        text: `let f = (x as any) => x() in f(() => 1)`,
                        expected: Type.AnyInstance,
                    }));

                it(`${Ast.NodeKind.ItemAccessExpression}`, async () =>
                    await assertEqualRootType({
                        text: `let f = (x as any) => x{0} in f({1})`,
                        expected: Type.AnyInstance,
                    }));

                describe(`${Ast.NodeKind.ItemAccessExpression} - element type inference`, () => {
                    it(`list literal access with known index returns exact element type`, async () =>
                        await assertEqualRootType({
                            text: `{1, 2, 3}{0}`,
                            expected: TypeUtils.numberLiteral(false, `1`),
                        }));

                    it(`list literal access with second index`, async () =>
                        await assertEqualRootType({
                            text: `{1, "hello"}{1}`,
                            expected: TypeUtils.textLiteral(false, `"hello"`),
                        }));

                    it(`single-element list access`, async () =>
                        await assertEqualRootType({
                            text: `{1}{0}`,
                            expected: TypeUtils.numberLiteral(false, `1`),
                        }));

                    for (const text of ['{42}{"x"}', '{42}{(error "index")}?', "{42}{[A=1]}", "{42}{-1}?"]) {
                        it(text, async () => await assertEqualRootType({ text, expected: Type.NoneInstance }));
                    }

                    it(`optional access to a present item preserves its type`, async () =>
                        await assertEqualRootType({
                            text: `{1}{0}?`,
                            expected: TypeUtils.numberLiteral(false, `1`),
                        }));

                    it(`out-of-bounds index returns none`, async () =>
                        await assertEqualRootType({
                            text: `{1, "hello"}{8}`,
                            expected: Type.NoneInstance,
                        }));

                    it(`empty list access returns none`, async () =>
                        await assertEqualRootType({
                            text: `{}{0}`,
                            expected: Type.NoneInstance,
                        }));

                    for (const text of [
                        `{1}{5}?`,
                        `{}{0}?`,
                        `#table(type table [A = number], {{1}}){5}?`,
                        `#table(type table [A = number], {}){0}?`,
                        `let select = (b as logical) => (if b then {1} else #table(type table [A = number], {{1}})){5}? in select(true)`,
                    ]) {
                        it(`missing optional item returns null: ${text}`, async () =>
                            await assertEqualRootType({
                                text,
                                expected: Type.NullInstance,
                            }));
                    }

                    it(`optional access does not suppress an existing element error`, async () =>
                        await assertEqualRootType({
                            text: `{error "fail"}{0}?`,
                            expected: Type.NoneInstance,
                        }));

                    it(`optional access combines missing and present collection alternatives`, async () =>
                        await assertEqualRootType({
                            text: `let select = (b as logical) => (if b then {} else {1}){0}? in select(true)`,
                            expected: anyUnion([Type.NullInstance, TypeUtils.numberLiteral(false, `1`)]),
                        }));

                    it(`optional access preserves errors alongside missing collection alternatives`, async () =>
                        await assertEqualRootType({
                            text: `let select = (b as logical) => (if b then {} else {error "fail"}){0}? in select(true)`,
                            expected: anyUnion([Type.NullInstance, Type.NoneInstance]),
                        }));

                    it(`list access through let binding resolves element type`, async () =>
                        await assertEqualRootType({
                            text: `let x = {1, 2} in x{0}`,
                            expected: TypeUtils.numberLiteral(false, `1`),
                        }));
                });

                it(`${Ast.NodeKind.FieldProjection}`, async () =>
                    await assertEqualRootType({
                        text: `let f = (x as any) => x[[foo]] in f([foo = 1])`,
                        expected: anyUnion([
                            TypeUtils.definedRecord(
                                false,
                                new Map([[fromDecodedName(`foo`), { type: Type.AnyInstance }]]),
                                false,
                            ),
                            definedTable([[`foo`, Type.AnyInstance]]),
                        ]),
                    }));

                it(`${Ast.NodeKind.FieldProjection} on table`, async () =>
                    await assertEqualRootType({
                        text: `let x = (_ as table) in x[[foo]]`,
                        expected: definedTable([[`foo`, Type.AnyInstance]]),
                    }));
            });

            it(`let x = () as function => () as number => 1 in x()()`, async () =>
                await assertEqualRootType({
                    text: `let x = () as function => () as number => 1 in x()()`,
                    expected: TypeUtils.numberLiteral(false, `1`),
                }));
        });

        describe(`Recursive identifiers`, () => {
            it(`let foo = 1 in [foo = foo]`, async () =>
                await assertEqualRootType({
                    text: `let foo = 1 in [foo = foo]`,
                    expected: TypeUtils.definedRecord(
                        false,
                        new Map([[fromDecodedName(`foo`), { type: TypeUtils.numberLiteral(false, `1`) }]]),
                        false,
                    ),
                }));

            it(`let foo = 1 in [foo = foo, bar = foo]`, async () =>
                await assertEqualRootType({
                    text: `let foo = 1 in [foo = foo, bar = foo]`,
                    expected: TypeUtils.definedRecord(
                        false,
                        new Map([
                            [fromDecodedName(`foo`), { type: TypeUtils.numberLiteral(false, 1) }],
                            [fromDecodedName(`bar`), { type: TypeUtils.numberLiteral(false, 1) }],
                        ]),
                        false,
                    ),
                }));

            it(`let someIdentifier = 1, result = let someIdentifier = 2 in [ outer = someIdentifier, inner = @someIdentifier ] in result`, async () => {
                const expression: string = `
            let
                someIdentifier = 1,
                result =
                    let
                        someIdentifier = 2
                    in
                        [
                            outer = someIdentifier,
                            inner = @someIdentifier
                        ]
        in
            result`;

                const expected: Type.DefinedRecord = TypeUtils.definedRecord(
                    false,
                    new Map([
                        [fromDecodedName(`outer`), { type: TypeUtils.numberLiteral(false, 2) }],
                        [fromDecodedName(`inner`), { type: TypeUtils.numberLiteral(false, 2) }],
                    ]),
                    false,
                );

                await assertEqualRootType({
                    text: expression,
                    expected,
                });
            });
        });

        describe(`${Ast.NodeKind.TableType}`, () => {
            it(`type table [foo]`, async () =>
                await assertEqualRootType({
                    text: `type table [foo]`,
                    expected: TypeUtils.tableType(
                        false,
                        new Map([[fromDecodedName(`foo`), { type: Type.AnyInstance }]]),
                        false,
                    ),
                }));

            it(`type table [foo = number, bar = nullable text]`, async () =>
                await assertEqualRootType({
                    text: `type table [foo = number, bar = nullable text]`,
                    expected: TypeUtils.tableType(
                        false,
                        new Map<NormalizedIdentifier, Type.Field>([
                            [fromDecodedName(`foo`), { type: Type.NumberInstance }],
                            [fromDecodedName(`bar`), { type: Type.NullableTextInstance }],
                        ]),
                        false,
                    ),
                }));
        });

        describe(`${Ast.NodeKind.UnaryExpression}`, () => {
            function abstractUnaryFunction(
                parameter: Type.TPrimitiveType,
                outcomes: Type.TPowerQueryType[],
            ): Type.DefinedFunction {
                return TypeUtils.definedFunction(
                    false,
                    [
                        {
                            nameLiteral: "x",
                            isOptional: false,
                            isNullable: false,
                            type: parameter.kind,
                        },
                    ],
                    anyUnion(outcomes),
                );
            }

            const cases: ReadonlyArray<[string, Type.TPowerQueryType]> = [
                [`+null`, Type.NullInstance],
                [`-null`, Type.NullInstance],
                [`not null`, Type.NullInstance],
                [`not - null`, Type.NullInstance],
                [
                    `(x as anynonnull) => not x`,
                    abstractUnaryFunction(Type.AnyNonNullInstance, [Type.LogicalInstance, Type.NoneInstance]),
                ],
                [
                    `(x as any) => -x`,
                    abstractUnaryFunction(Type.AnyInstance, [
                        Type.NumberInstance,
                        Type.DurationInstance,
                        Type.NoneInstance,
                        Type.NullInstance,
                    ]),
                ],
                [
                    `(x as any) => not -x`,
                    abstractUnaryFunction(Type.AnyInstance, [Type.NoneInstance, Type.NullInstance]),
                ],
                [`let f = (x as nullable text) => -x in f(null)`, anyUnion([Type.NoneInstance, Type.NullInstance])],
                [
                    `let f = (x as nullable number) => not x in f(null)`,
                    anyUnion([Type.NoneInstance, Type.NullInstance]),
                ],
                [`let f = (x as nullable logical) => +x in f(null)`, anyUnion([Type.NoneInstance, Type.NullInstance])],
                [`let f = (d as duration) => -d in f(#duration(1, 0, 0, 0))`, Type.DurationInstance],
                [`let f = (d as nullable duration) => +d in f(null)`, Type.NullableDurationInstance],
                [`let f = (d as duration) => not d in f(#duration(1, 0, 0, 0))`, Type.NoneInstance],
                [
                    `let f = (b as logical) => -(if b then 1 else 2) in f(true)`,
                    anyUnion([TypeUtils.numberLiteral(false, `-1`), TypeUtils.numberLiteral(false, `-2`)]),
                ],
                [
                    `let f = (b as logical) => -(if b then 1 else "bad") in f(true)`,
                    anyUnion([TypeUtils.numberLiteral(false, `-1`), Type.NoneInstance]),
                ],
                [
                    `let f = (b as logical) => not (if b then true else null) in f(true)`,
                    anyUnion([Type.LogicalInstance, Type.NullInstance]),
                ],
            ];

            for (const [text, expected] of cases) {
                it(`infers unary operand alternatives: ${text}`, async () =>
                    await assertEqualRootType({ text, expected }));
            }

            for (const [text, operand, expected] of [
                [`-foo`, TypeUtils.numberLiteral(false, -Infinity), TypeUtils.numberLiteral(false, Infinity)],
                [`not foo`, Type.TrueInstance, Type.FalseInstance],
                [`not not foo`, Type.NullableFalseInstance, Type.NullableFalseInstance],
                [
                    `-foo`,
                    {
                        ...anyUnion([TypeUtils.numberLiteral(false, 1), TypeUtils.numberLiteral(false, 2)]),
                        isNullable: true,
                    },
                    anyUnion([
                        TypeUtils.numberLiteral(false, `-1`),
                        TypeUtils.numberLiteral(false, `-2`),
                        Type.NullInstance,
                    ]),
                ],
            ] as const) {
                it(`preserves unary value detail: ${text}`, async () =>
                    await assertEqualRootType({
                        text,
                        expected,
                        settings: {
                            ...ExtendedInspectionSettings,
                            library: {
                                ...ExtendedInspectionSettings.library,
                                externalTypeResolver: (request: ExternalType.TExternalTypeRequest) =>
                                    request.kind === ExternalType.ExternalTypeRequestKind.Value &&
                                    request.identifierKey === `foo`
                                        ? operand
                                        : undefined,
                            },
                        },
                    }));
            }

            it(`+1`, async () =>
                await assertEqualRootType({
                    text: `+1`,
                    expected: TypeUtils.numberLiteral(false, `+1`),
                }));

            it(`-1`, async () =>
                await assertEqualRootType({
                    text: `-1`,
                    expected: TypeUtils.numberLiteral(false, `-1`),
                }));

            it(`--1`, async () =>
                await assertEqualRootType({
                    text: `--1`,
                    expected: TypeUtils.numberLiteral(false, `--1`),
                }));

            it(`not true`, async () =>
                await assertEqualRootType({
                    text: `not true`,
                    expected: Type.LogicalInstance,
                }));

            it(`not false`, async () =>
                await assertEqualRootType({
                    text: `not false`,
                    expected: Type.LogicalInstance,
                }));

            it(`not 1`, async () =>
                await assertEqualRootType({
                    text: `not 1`,
                    expected: Type.NoneInstance,
                }));

            it(`+true`, async () =>
                await assertEqualRootType({
                    text: `+true`,
                    expected: Type.NoneInstance,
                }));
        });
    });

    describe(`primitive static analysis`, () => {
        it(`${Ast.NodeKind.ListExpression}`, async () =>
            await assertEqualRootType({
                text: `{1, 2}`,
                expected: Type.ListInstance,
                settings: PrimitiveInspectionSettings,
            }));

        it(`${Ast.NodeKind.ListType}`, async () =>
            await assertEqualRootType({
                text: `type { foo }`,
                expected: Type.TypePrimitiveInstance,
                settings: PrimitiveInspectionSettings,
            }));

        it(`${Ast.NodeKind.RangeExpression}`, async () =>
            await assertEqualRootType({
                text: `{0..1}`,
                expected: Type.ListInstance,
                settings: PrimitiveInspectionSettings,
            }));

        it(`${Ast.NodeKind.RecordExpression}`, async () =>
            await assertEqualRootType({
                text: `[foo = "bar"]`,
                expected: Type.RecordInstance,
                settings: PrimitiveInspectionSettings,
            }));

        it(`${Ast.NodeKind.RecordType}`, async () =>
            await assertEqualRootType({
                text: `type [foo]`,
                expected: Type.TypePrimitiveInstance,
                settings: PrimitiveInspectionSettings,
            }));

        it(`inclusve identifier`, async () =>
            await assertEqualRootType({
                text: `let foo = @foo in foo`,
                expected: Type.AnyInstance,
                settings: PrimitiveInspectionSettings,
            }));

        // GitHub issue #225: recursive function definitions should not cause infinite loops
        describe("recursive function definitions should not cause infinite loops", () => {
            it(`recursive function with self-call`, async () =>
                await assertEqualRootType({
                    text: `let count = (x as number) => if x = 0 then 0 else 1 + @count(x - 1) in @count(10)`,
                    expected: Type.AnyInstance,
                    settings: PrimitiveInspectionSettings,
                }));

            it(`recursive fibonacci`, async () =>
                await assertEqualRootType({
                    text: `let fib = (x as number) => if x = 0 or x = 1 then 1 else @fib(x - 1) + @fib(x - 2) in @fib(5)`,
                    expected: Type.AnyInstance,
                    settings: PrimitiveInspectionSettings,
                }));

            it(`mutually recursive let bindings`, async () =>
                await assertEqualRootType({
                    text: `let a = @b, b = @a in a`,
                    expected: Type.AnyInstance,
                    settings: PrimitiveInspectionSettings,
                }));
        });
    });

    describe(`external type`, () => {
        describe(`value`, () => {
            it(`resolves to external type`, async () =>
                await assertEqualRootType({
                    text: `foo`,
                    expected: Type.FunctionInstance,
                }));

            it(`indirect identifier resolves to external type`, async () =>
                await assertEqualRootType({
                    text: `let bar = foo in bar`,
                    expected: Type.FunctionInstance,
                }));

            it(`fails to resolve to external type`, async () =>
                await assertEqualRootType({
                    text: `bar`,
                    expected: Type.UnknownInstance,
                }));
        });

        describe(`invocation`, () => {
            it(`resolves with identifier`, async () =>
                await assertEqualRootType({
                    text: `foo()`,
                    expected: Type.TextInstance,
                }));

            it(`resolves with dereferenced identifier`, async () =>
                await assertEqualRootType({
                    text: `let bar = foo in bar()`,
                    expected: Type.TextInstance,
                }));

            it(`resolves based on argument`, async () => {
                await assertEqualRootType({
                    text: `foo("bar")`,
                    expected: Type.NumberInstance,
                });
            });

            it(`shares concurrent requests for the same node`, async () => {
                let invocationRequestCount: number = 0;

                const settings: InspectionSettings = {
                    ...ExtendedInspectionSettings,
                    library: {
                        ...ExtendedInspectionSettings.library,
                        externalTypeResolver: (request: ExternalType.TExternalTypeRequest) => {
                            if (request.kind === ExternalType.ExternalTypeRequestKind.Invocation) {
                                invocationRequestCount += 1;
                            }

                            return ExternalTypeResolver(request);
                        },
                    },
                };

                const triedParse: PQP.Task.ParseTaskOk | PQP.Task.ParseTaskParseError = await TestUtils.assertParse({
                    text: `foo()`,
                    settings,
                });

                const invokeExpressionIds: Set<number> = Assert.asDefined(
                    triedParse.nodeIdMapCollection.idsByNodeKind.get(Ast.NodeKind.InvokeExpression),
                );

                const invokeExpressionId: number = Assert.asDefined(Array.from(invokeExpressionIds)[0]);
                const typeCache: Inspection.TypeCache = Inspection.TypeCacheUtils.emptyCache();

                const [first, second]: [Inspection.TriedType, Inspection.TriedType] = await Promise.all([
                    Inspection.tryType(settings, triedParse.nodeIdMapCollection, invokeExpressionId, typeCache),
                    Inspection.tryType(settings, triedParse.nodeIdMapCollection, invokeExpressionId, typeCache),
                ]);

                expect(PQP.ResultUtils.assertOk(first)).to.deep.equal(Type.TextInstance);
                expect(PQP.ResultUtils.assertOk(second)).to.deep.equal(Type.TextInstance);
                expect(invocationRequestCount).to.equal(1);
            });
        });
    });

    describe(`library function invocation return type`, () => {
        // Create a library that uses the generic externalTypeResolver from LibraryDefinitionUtils
        const libraryWithGenericResolver: Library.ILibrary = {
            externalTypeResolver: LibraryDefinitionUtils.externalTypeResolver(TestConstants.SimpleLibraryDefinitions),
            libraryDefinitions: TestConstants.SimpleLibraryDefinitions,
        };

        const settingsWithGenericResolver: InspectionSettings = {
            ...PQP.DefaultSettings,
            isWorkspaceCacheAllowed: false,
            library: libraryWithGenericResolver,
            eachScopeById: undefined,
            typeStrategy: TypeStrategy.Extended,
        };

        async function assertLibraryRootType(params: {
            readonly text: string;
            readonly expected: Type.TPowerQueryType;
        }): Promise<void> {
            await TestUtils.assertEqualRootType({
                text: params.text,
                expected: params.expected,
                settings: settingsWithGenericResolver,
            });
        }

        describe(`direct invocation`, () => {
            it(`function returning record type`, async () => {
                // Test.CreateFooAndBarRecord returns a defined record with foo and bar fields
                await assertLibraryRootType({
                    text: `${TestConstants.TestLibraryName.CreateFooAndBarRecord}()`,
                    expected: TestConstants.CreateFooAndBarRecordDefinedFunction.returnType,
                });
            });

            it(`function returning text type`, async () => {
                // Test.DuplicateText returns text
                await assertLibraryRootType({
                    text: `${TestConstants.TestLibraryName.DuplicateText}("hello")`,
                    expected: Type.TextInstance,
                });
            });

            it(`function returning null type`, async () => {
                // Test.CombineNumberAndOptionalText returns null
                await assertLibraryRootType({
                    text: `${TestConstants.TestLibraryName.CombineNumberAndOptionalText}(1)`,
                    expected: Type.NullInstance,
                });
            });

            it(`function returning any type (unknown return)`, async () => {
                // Test.SquareIfNumber returns any
                await assertLibraryRootType({
                    text: `${TestConstants.TestLibraryName.SquareIfNumber}(5)`,
                    expected: Type.AnyInstance,
                });
            });
        });

        describe(`assigned to variable`, () => {
            it(`let variable has function return type`, async () => {
                await assertLibraryRootType({
                    text: `let Source = ${TestConstants.TestLibraryName.CreateFooAndBarRecord}() in Source`,
                    expected: TestConstants.CreateFooAndBarRecordDefinedFunction.returnType,
                });
            });

            it(`chained let variables preserve return type`, async () => {
                await assertLibraryRootType({
                    text: `let Source = ${TestConstants.TestLibraryName.DuplicateText}("x"), Result = Source in Result`,
                    expected: Type.TextInstance,
                });
            });
        });

        describe(`function reference (not invoked)`, () => {
            it(`referencing function returns function type`, async () => {
                await assertLibraryRootType({
                    text: `${TestConstants.TestLibraryName.CreateFooAndBarRecord}`,
                    expected: TestConstants.CreateFooAndBarRecordDefinedFunction,
                });
            });

            it(`let variable assigned to function reference`, async () => {
                await assertLibraryRootType({
                    text: `let fn = ${TestConstants.TestLibraryName.DuplicateText} in fn`,
                    expected: TestConstants.DuplicateTextDefinedFunction,
                });
            });

            it(`let variable assigned to function reference`, async () => {
                await assertLibraryRootType({
                    text: `let fn1 = ${TestConstants.TestLibraryName.DuplicateText}, fn2 = fn1 in fn2`,
                    expected: TestConstants.DuplicateTextDefinedFunction,
                });
            });
        });
    });
});
