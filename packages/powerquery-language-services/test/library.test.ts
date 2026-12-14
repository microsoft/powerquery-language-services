// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { IdentifierUtils, Type } from "@microsoft/powerquery-parser/lib/powerquery-parser/language";
import { expect } from "chai";

import { CompletionItemKind, Library, LibraryDefinitionUtils, LibrarySymbolUtils } from "../src";
import { ExtendedTypeKind, TypeKind } from "@microsoft/powerquery-parser/lib/powerquery-parser/language/type/type";
import { FailedLibrarySymbolConversion, FailedLibrarySymbolConversionKind } from "../src/library/librarySymbolUtils";
import { LibraryDefinitionKind, TLibraryDefinition } from "../src/library/library";
import { LibrarySymbol, LibrarySymbolFunctionParameter } from "../src/library/librarySymbol";
import { Result, ResultUtils } from "@microsoft/powerquery-parser";
import { TestConstants } from ".";

describe("Library", () => {
    function createLibrary(params: {
        readonly staticLibraryDefinitions?: Library.LibraryDefinitionMap;
        readonly dynamicLibraryDefinitions?: () => Library.LibraryDefinitionMap;
    }): Library.ILibrary {
        const dynamicLibraryDefinitions: () => Library.LibraryDefinitionMap =
            params.dynamicLibraryDefinitions ?? TestConstants.EmptyLibrary.libraryDefinitions.dynamicLibraryDefinitions;

        const staticLibraryDefinitions: Library.LibraryDefinitionMap =
            params.staticLibraryDefinitions ?? TestConstants.EmptyLibrary.libraryDefinitions.staticLibraryDefinitions;

        return {
            ...TestConstants.EmptyLibrary,
            externalTypeResolver: TestConstants.EmptyLibrary.externalTypeResolver,
            libraryDefinitions: {
                ...TestConstants.EmptyLibrary.libraryDefinitions,
                dynamicLibraryDefinitions,
                staticLibraryDefinitions,
            },
        };
    }

    describe("LibraryDefinitionUtils", () => {
        describe("getDefinition and hasDefinition", () => {
            function runTest(params: {
                readonly library: Library.ILibrary;
                readonly key: string;
                readonly isExpected: boolean;
            }): void {
                const hasResult: boolean = LibraryDefinitionUtils.hasDefinition(
                    params.library.libraryDefinitions,
                    IdentifierUtils.fromDecodedName(params.key),
                );

                const getResult: Library.TLibraryDefinition | undefined = LibraryDefinitionUtils.getDefinition(
                    params.library.libraryDefinitions,
                    IdentifierUtils.fromDecodedName(params.key),
                );

                if (params.isExpected) {
                    expect(hasResult).to.equal(true);
                    expect(getResult).to.not.equal(undefined);
                } else {
                    expect(hasResult).to.equal(false);
                    expect(getResult).to.equal(undefined);
                }
            }

            const numberDefinition: Library.TLibraryDefinition = LibraryDefinitionUtils.constantDefinition(
                TestConstants.TestLibraryName.Number,
                "number",
                Type.NumberInstance,
                CompletionItemKind.Constant,
            );

            it("static ", () => {
                const library: Library.ILibrary = createLibrary({
                    staticLibraryDefinitions: new Map([
                        [IdentifierUtils.fromDecodedName(TestConstants.TestLibraryName.Number), numberDefinition],
                    ]),
                });

                runTest({ library, key: TestConstants.TestLibraryName.Number, isExpected: true });
                runTest({ library, key: "doesn't exist", isExpected: false });
            });

            it("dynamic ", () => {
                const library: Library.ILibrary = createLibrary({
                    dynamicLibraryDefinitions: () =>
                        new Map([
                            [IdentifierUtils.fromDecodedName(TestConstants.TestLibraryName.Number), numberDefinition],
                        ]),
                });

                runTest({ library, key: TestConstants.TestLibraryName.Number, isExpected: true });
                runTest({ library, key: "doesn't exist", isExpected: false });
            });
        });
    });

    describe("LibrarySymbolUtils", () => {
        describe("createLibraryDefinition", () => {
            function runTest(params: {
                readonly librarySymbol: LibrarySymbol;
                readonly expected: Result<Library.TLibraryDefinition, FailedLibrarySymbolConversionKind>;
            }): void {
                const result: Result<Library.TLibraryDefinition, FailedLibrarySymbolConversion> =
                    LibrarySymbolUtils.createLibraryDefinition(params.librarySymbol);

                if (ResultUtils.isOk(params.expected)) {
                    ResultUtils.assertIsOk(result);
                    expect(result.value).to.deep.equal(params.expected.value);
                } else {
                    ResultUtils.assertIsError(result);
                    expect(result.error.kind).to.equal(params.expected.error);
                }
            }

            const optionalParameter: LibrarySymbolFunctionParameter = {
                allowedValues: undefined,
                caption: undefined,
                defaultValue: undefined,
                description: undefined,
                enumCaptions: undefined,
                enumNames: undefined,
                fields: undefined,
                isNullable: false,
                isRequired: false,
                name: "parameterName",
                sampleValues: undefined,
                type: "any",
            };

            function createValidLibrarySymbol(overrides?: Partial<LibrarySymbol>): LibrarySymbol {
                return {
                    completionItemKind: CompletionItemKind.Property,
                    documentation: {
                        description: "description",
                        longDescription: "longDescription",
                    },
                    functionParameters: [optionalParameter],
                    isDataSource: true,
                    name: "name",
                    type: "any",
                    ...overrides,
                };
            }

            function createValidLibraryDefinition(overrides?: Partial<TLibraryDefinition>): TLibraryDefinition {
                return {
                    asPowerQueryType: {
                        extendedKind: ExtendedTypeKind.DefinedFunction,
                        isNullable: false,
                        kind: TypeKind.Function,
                        parameters: [
                            {
                                isNullable: false,
                                isOptional: true,
                                nameLiteral: "parameterName",
                                type: TypeKind.Any,
                            },
                        ],
                        returnType: {
                            extendedKind: undefined,
                            isNullable: false,
                            kind: TypeKind.Any,
                        },
                    },
                    completionItemKind: CompletionItemKind.Property,
                    description: "description",
                    kind: LibraryDefinitionKind.Function,
                    label: "(parameterName: optional any) => any",
                    parameters: [
                        {
                            documentation: undefined,
                            isNullable: false,
                            isOptional: true,
                            label: "parameterName",
                            typeKind: TypeKind.Any,
                        },
                    ],
                    ...overrides,
                };
            }

            it("keeps quoted-looking host names distinct when importing symbols", () => {
                const definitions: Library.LibraryDefinitionMap = ResultUtils.assertOk(
                    LibrarySymbolUtils.createLibraryDefinitions([
                        createValidLibrarySymbol({ name: "Foo" }),
                        createValidLibrarySymbol({ name: '#"Foo"' }),
                    ]),
                );

                expect([...definitions.keys()]).to.have.members(["Foo", '#"Foo"']);
            });

            it("preserves optionality in both the function type and library metadata", () => {
                runTest({
                    librarySymbol: createValidLibrarySymbol(),
                    expected: ResultUtils.ok(createValidLibraryDefinition()),
                });
            });

            it("unknown completionItemKind", () => {
                runTest({
                    librarySymbol: createValidLibrarySymbol({
                        completionItemKind: "unknown" as unknown as number,
                    }),
                    expected: ResultUtils.error(FailedLibrarySymbolConversionKind.CompletionItemKind),
                });
            });

            it("reports the invalid parameter index and retains successfully imported functions", () => {
                const required: LibrarySymbolFunctionParameter = { ...optionalParameter, isRequired: true };
                const valid: LibrarySymbol = createValidLibrarySymbol({ functionParameters: [required] });

                const invalid: LibrarySymbol = createValidLibrarySymbol({
                    name: "invalid",
                    functionParameters: [required, { ...optionalParameter, name: "other", type: "unknown" }],
                });

                const failure: LibrarySymbolUtils.IncompleteLibraryDefinitions = ResultUtils.assertError(
                    LibrarySymbolUtils.createLibraryDefinitions([valid, invalid]),
                );

                expect(failure.failedLibrarySymbolConversions).to.deep.equal([
                    { librarySymbol: invalid, kind: FailedLibrarySymbolConversionKind.Parameter, index: 1 },
                ]);

                expect([...failure.libraryDefinitions.keys()]).to.deep.equal([valid.name]);

                const definition: Library.LibraryFunction = LibraryDefinitionUtils.assertAsFunction(
                    failure.libraryDefinitions.get(IdentifierUtils.fromDecodedName(valid.name)),
                );

                expect(definition.parameters[0].isOptional).to.equal(false);
            });

            it("unknown type", () => {
                runTest({
                    librarySymbol: createValidLibrarySymbol({
                        type: "unknown" as unknown as string,
                    }),
                    expected: ResultUtils.error(FailedLibrarySymbolConversionKind.PrimitiveType),
                });
            });
        });
    });
});
