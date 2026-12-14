// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";
import { expect } from "chai";

import { IdentifierUtils, NormalizedIdentifier, Type, TypeUtils } from "../../../../src/language";
import { NoOpTraceManagerInstance } from "../../../../src/common/trace";
import { OrderedMap } from "../../../../src";
import { TypeKind } from "../../../../src/language/type/type";

const noopCreateAnyUnion: (unionedTypePairs: ReadonlyArray<Type.TPowerQueryType>) => Type.TPowerQueryType = (
    unionedTypePairs: ReadonlyArray<Type.TPowerQueryType>,
) => TypeUtils.anyUnion(unionedTypePairs, NoOpTraceManagerInstance, undefined);

const noopIsCompatible: (left: Type.TPowerQueryType, right: Type.TPowerQueryType) => boolean | undefined = (
    left: Type.TPowerQueryType,
    right: Type.TPowerQueryType,
) => TypeUtils.isCompatible(left, right, NoOpTraceManagerInstance, undefined);

describe(`TypeUtils.isCompatible`, () => {
    describe(`primitive nullability`, () => {
        const kinds: ReadonlyArray<Type.TypeKind> = [
            Type.TypeKind.Action,
            Type.TypeKind.Binary,
            Type.TypeKind.Date,
            Type.TypeKind.DateTime,
            Type.TypeKind.DateTimeZone,
            Type.TypeKind.Duration,
            Type.TypeKind.Time,
        ];

        for (const kind of kinds) {
            describe(`${kind}`, () => {
                const nonNullable: Type.TPrimitiveType = TypeUtils.primitiveType(false, kind);
                const nullable: Type.TPrimitiveType = TypeUtils.primitiveType(true, kind);

                it(`non-nullable is compatible with nullable`, () => {
                    expect(noopIsCompatible(nonNullable, nullable)).to.equal(true);
                });

                it(`nullable is not compatible with non-nullable`, () => {
                    expect(noopIsCompatible(nullable, nonNullable)).to.equal(false);
                });

                it(`identical nullability remains compatible`, () => {
                    expect(noopIsCompatible(nonNullable, nonNullable)).to.equal(true);
                    expect(noopIsCompatible(nullable, nullable)).to.equal(true);
                });

                it(`different primitive kinds remain incompatible`, () => {
                    const otherKind: Type.TypeKind =
                        kind === Type.TypeKind.Date ? Type.TypeKind.DateTime : Type.TypeKind.Date;

                    expect(noopIsCompatible(TypeUtils.primitiveType(false, otherKind), nonNullable)).to.equal(false);
                    expect(noopIsCompatible(TypeUtils.primitiveType(false, otherKind), nullable)).to.equal(false);
                    expect(noopIsCompatible(TypeUtils.primitiveType(true, otherKind), nullable)).to.equal(false);
                });
            });
        }
    });

    describe(`${Type.TypeKind.AnyNonNull}`, () => {
        it(`null is not compatible`, () => {
            expect(noopIsCompatible(Type.NullInstance, Type.AnyNonNullInstance)).to.equal(false, undefined);
        });

        it(`nullable is not compatible`, () => {
            expect(noopIsCompatible(Type.NullableTextInstance, Type.AnyNonNullInstance)).to.equal(false, undefined);
        });

        it(`text is compatible`, () => {
            expect(noopIsCompatible(Type.TextInstance, Type.AnyNonNullInstance)).to.equal(true, undefined);
        });
    });

    it(`${Type.TypeKind.NotApplicable} should return undefined`, () => {
        const actual: boolean | undefined = noopIsCompatible(Type.NotApplicableInstance, Type.AnyInstance);
        expect(actual).to.equal(undefined, undefined);
    });

    it(`${Type.TypeKind.Unknown} should return undefined`, () => {
        const actual: boolean | undefined = noopIsCompatible(Type.UnknownInstance, Type.AnyInstance);
        expect(actual).to.equal(undefined, undefined);
    });

    describe(`any`, () => {
        it(`primitives compatible with any`, () => {
            const typeKinds: ReadonlyArray<Type.TypeKind> = [
                Type.TypeKind.Action,
                Type.TypeKind.Any,
                Type.TypeKind.AnyNonNull,
                Type.TypeKind.Binary,
                Type.TypeKind.Date,
                Type.TypeKind.DateTime,
                Type.TypeKind.DateTimeZone,
                Type.TypeKind.Duration,
                Type.TypeKind.Function,
                Type.TypeKind.List,
                Type.TypeKind.Logical,
                Type.TypeKind.Number,
                Type.TypeKind.Record,
                Type.TypeKind.Table,
                Type.TypeKind.Text,
                Type.TypeKind.Time,
                Type.TypeKind.Type,
            ];

            const expected: ReadonlyArray<[Type.TypeKind, boolean]> = typeKinds.map((typeKind: TypeKind) => [
                typeKind,
                true,
            ]);

            const actual: ReadonlyArray<[Type.TypeKind, boolean | undefined]> = typeKinds.map((typeKind: TypeKind) => [
                typeKind,
                noopIsCompatible(TypeUtils.primitiveType(false, typeKind), Type.AnyInstance),
            ]);

            expect(actual).deep.equal(expected);
        });

        it(`${Type.TypeKind.None} not compatible with any`, () => {
            const actual: boolean | undefined = noopIsCompatible(
                TypeUtils.primitiveType(false, Type.TypeKind.None),
                Type.AnyInstance,
            );

            expect(actual).to.equal(false, undefined);
        });

        it(`null compatible with any`, () => {
            expect(noopIsCompatible(Type.NullInstance, Type.AnyInstance)).to.equal(true, undefined);
        });

        it(`nullable type compatible with any`, () => {
            expect(noopIsCompatible(Type.NullableTextInstance, Type.AnyInstance)).to.equal(true, undefined);
        });

        it(`AnyUnion, basic`, () => {
            const actual: boolean | undefined = noopIsCompatible(
                Type.TextInstance,
                noopCreateAnyUnion([Type.TextInstance, Type.NumberInstance]),
            );

            expect(actual).to.equal(true, undefined);
        });
    });

    describe(`${Type.ExtendedTypeKind.AnyUnion}`, () => {
        const numberOrText: Type.TPowerQueryType = noopCreateAnyUnion([Type.NumberInstance, Type.TextInstance]);

        it(`accepts identity and separately constructed equivalent unions`, () => {
            expect(noopIsCompatible(numberOrText, numberOrText)).to.equal(true);

            expect(
                noopIsCompatible(numberOrText, noopCreateAnyUnion([Type.TextInstance, Type.NumberInstance])),
            ).to.equal(true);
        });

        it(`accepts a subset but rejects a superset`, () => {
            const wider: Type.TPowerQueryType = noopCreateAnyUnion([
                Type.NumberInstance,
                Type.TextInstance,
                Type.LogicalInstance,
            ]);

            expect(noopIsCompatible(numberOrText, wider)).to.equal(true);
            expect(noopIsCompatible(wider, numberOrText)).to.equal(false);
        });

        it(`rejects partially overlapping and disjoint unions`, () => {
            expect(
                noopIsCompatible(numberOrText, noopCreateAnyUnion([Type.TextInstance, Type.LogicalInstance])),
            ).to.equal(false);

            expect(
                noopIsCompatible(numberOrText, noopCreateAnyUnion([Type.LogicalInstance, Type.ListInstance])),
            ).to.equal(false);
        });

        it(`requires every source alternative to fit a non-union target`, () => {
            const numbers: Type.TPowerQueryType = noopCreateAnyUnion([
                TypeUtils.numberLiteral(false, 1),
                TypeUtils.numberLiteral(false, 2),
            ]);

            expect(noopIsCompatible(numbers, Type.NumberInstance)).to.equal(true);
            expect(noopIsCompatible(numberOrText, Type.NumberInstance)).to.equal(false);
        });

        it(`recursively compares unsimplified nested unions`, () => {
            const nested: Type.AnyUnion = {
                kind: Type.TypeKind.Any,
                extendedKind: Type.ExtendedTypeKind.AnyUnion,
                isNullable: false,
                unionedTypePairs: [numberOrText, Type.LogicalInstance],
            };

            const equivalent: Type.AnyUnion = {
                ...nested,
                unionedTypePairs: [Type.NumberInstance, noopCreateAnyUnion([Type.TextInstance, Type.LogicalInstance])],
            };

            expect(noopIsCompatible(nested, equivalent)).to.equal(true);
            expect(noopIsCompatible(equivalent, nested)).to.equal(true);
            expect(noopIsCompatible(nested, numberOrText)).to.equal(false);
        });

        it(`preserves outer union nullability even without a null member`, () => {
            const nullable: Type.AnyUnion = {
                kind: Type.TypeKind.Any,
                extendedKind: Type.ExtendedTypeKind.AnyUnion,
                isNullable: true,
                unionedTypePairs: [numberOrText],
            };

            expect(noopIsCompatible(nullable, nullable)).to.equal(true);
            expect(noopIsCompatible(numberOrText, nullable)).to.equal(true);
            expect(noopIsCompatible(nullable, numberOrText)).to.equal(false);
            expect(noopIsCompatible(nullable, Type.AnyNonNullInstance)).to.equal(false);
            expect(noopIsCompatible(nullable, Type.AnyInstance)).to.equal(true);
        });

        it(`matches nullable members against separate non-null and null alternatives`, () => {
            const nullableMember: Type.TPowerQueryType = noopCreateAnyUnion([
                Type.NullableNumberInstance,
                Type.TextInstance,
            ]);

            const explicitNull: Type.TPowerQueryType = noopCreateAnyUnion([
                Type.NumberInstance,
                Type.TextInstance,
                Type.NullInstance,
            ]);

            expect(noopIsCompatible(nullableMember, explicitNull)).to.equal(true);
            expect(noopIsCompatible(explicitNull, nullableMember)).to.equal(true);
            expect(noopIsCompatible(Type.NullableNumberInstance, numberOrText)).to.equal(false);
        });

        it(`preserves nullable date compatibility with a matching target alternative`, () => {
            const target: Type.TPowerQueryType = noopCreateAnyUnion([Type.NullableDateInstance, Type.TextInstance]);

            expect(noopIsCompatible(Type.NullableDateInstance, target)).to.equal(true);
            expect(noopIsCompatible(target, target)).to.equal(true);
        });

        for (const unknown of [Type.UnknownInstance, Type.NotApplicableInstance]) {
            it(`preserves ${unknown.kind} source uncertainty unless an alternative is incompatible`, () => {
                const uncertain: Type.TPowerQueryType = noopCreateAnyUnion([Type.NumberInstance, unknown]);
                const incompatible: Type.TPowerQueryType = noopCreateAnyUnion([Type.LogicalInstance, unknown]);

                expect(noopIsCompatible(unknown, unknown)).to.equal(undefined);
                expect(noopIsCompatible(uncertain, numberOrText)).to.equal(undefined);
                expect(noopIsCompatible(uncertain, Type.AnyInstance)).to.equal(undefined);
                expect(noopIsCompatible(incompatible, numberOrText)).to.equal(false);
            });

            it(`preserves ${unknown.kind} target uncertainty unless an alternative matches`, () => {
                const target: Type.TPowerQueryType = noopCreateAnyUnion([Type.NumberInstance, unknown]);

                expect(noopIsCompatible(Type.NumberInstance, target)).to.equal(true);
                expect(noopIsCompatible(Type.TextInstance, target)).to.equal(undefined);
                expect(noopIsCompatible(numberOrText, target)).to.equal(undefined);
            });
        }

        it(`does not treat None identity or a None source alternative as compatible`, () => {
            const withNone: Type.TPowerQueryType = noopCreateAnyUnion([Type.NumberInstance, Type.NoneInstance]);

            expect(noopIsCompatible(Type.NoneInstance, Type.NoneInstance)).to.equal(false);
            expect(noopIsCompatible(withNone, withNone)).to.equal(false);
            expect(noopIsCompatible(withNone, Type.AnyInstance)).to.equal(false);
            expect(noopIsCompatible(numberOrText, Type.NoneInstance)).to.equal(false);
        });
    });

    describe(`${Type.ExtendedTypeKind.DefinedList}`, () => {
        it(`is compatible with its primitive list supertype`, () => {
            const list: Type.DefinedList = TypeUtils.definedList(false, [TypeUtils.numberLiteral(false, 1)]);
            const nullableList: Type.DefinedList = { ...list, isNullable: true };

            expect(noopIsCompatible(list, Type.ListInstance)).to.equal(true);
            expect(noopIsCompatible(list, Type.NullableListInstance)).to.equal(true);
            expect(noopIsCompatible(nullableList, Type.NullableListInstance)).to.equal(true);
            expect(noopIsCompatible(nullableList, Type.ListInstance)).to.equal(false);
            expect(noopIsCompatible(Type.ListInstance, list)).to.equal(false);
        });

        it(`accepts defined lists as elements of a list-of-lists schema`, () => {
            const checked: TypeUtils.CheckedDefinedList = TypeUtils.typeCheckListWithListType(
                TypeUtils.definedList(false, [
                    TypeUtils.definedList(false, []),
                    TypeUtils.definedList(false, [Type.TextInstance]),
                ]),
                TypeUtils.listType(false, Type.ListInstance),
                NoOpTraceManagerInstance,
                undefined,
            );

            expect(checked.valid).to.deep.equal([0, 1]);
            expect(checked.invalid.size).to.equal(0);
        });

        describe(`identity`, () => {
            it(`empty`, () => {
                const definedList: Type.DefinedList = TypeUtils.definedList(false, []);
                expect(noopIsCompatible(definedList, definedList)).to.equal(true, undefined);
            });

            it(`non-empty`, () => {
                const definedList: Type.DefinedList = TypeUtils.definedList(false, [
                    Type.TextInstance,
                    Type.NumberInstance,
                ]);

                expect(noopIsCompatible(definedList, definedList)).to.equal(true, undefined);
            });
        });

        describe(`list item literal is compatible with parent type`, () => {
            it(`${Type.ExtendedTypeKind.LogicalLiteral}`, () => {
                const left: Type.DefinedList = TypeUtils.definedList(false, [TypeUtils.logicalLiteral(false, true)]);

                const right: Type.DefinedList = TypeUtils.definedList(false, [Type.LogicalInstance]);

                expect(noopIsCompatible(left, right)).to.equal(true, undefined);
            });

            it(`${Type.ExtendedTypeKind.NumberLiteral}`, () => {
                const left: Type.DefinedList = TypeUtils.definedList(false, [TypeUtils.numberLiteral(false, `1`)]);

                const right: Type.DefinedList = TypeUtils.definedList(false, [Type.NumberInstance]);

                expect(noopIsCompatible(left, right)).to.equal(true, undefined);
            });

            it(`${Type.ExtendedTypeKind.TextLiteral}`, () => {
                const left: Type.DefinedList = TypeUtils.definedList(false, [TypeUtils.textLiteral(false, `"foo"`)]);

                const right: Type.DefinedList = TypeUtils.definedList(false, [Type.TextInstance]);

                expect(noopIsCompatible(left, right)).to.equal(true, undefined);
            });
        });

        describe(`null`, () => {
            it(`null is not compatible with non-nullable`, () => {
                const definedList: Type.DefinedList = TypeUtils.definedList(false, []);
                expect(noopIsCompatible(Type.NullInstance, definedList)).to.equal(false, undefined);
            });

            it(`non-nullable is not compatible with null`, () => {
                const definedList: Type.DefinedList = TypeUtils.definedList(false, []);
                expect(noopIsCompatible(definedList, Type.NullInstance)).to.equal(false, undefined);
            });

            it(`null is compatible with nullable`, () => {
                const definedList: Type.DefinedList = TypeUtils.definedList(true, []);
                expect(noopIsCompatible(Type.NullInstance, definedList)).to.equal(true, undefined);
            });
        });
    });

    describe(`required fields and openness`, () => {
        const factories: ReadonlyArray<
            (isNullable: boolean, fields: Type.UnorderedFields, isOpen: boolean) => Type.TPowerQueryType
        > = [
            TypeUtils.definedRecord,
            TypeUtils.recordType,
            TypeUtils.tableType,
            (isNullable: boolean, fields: Type.UnorderedFields, isOpen: boolean): Type.DefinedTable => ({
                ...TypeUtils.definedTable(isNullable, new OrderedMap(fields)),
                isOpen,
            }),
        ];

        for (const createType of factories) {
            describe(`${createType(false, new Map(), false).extendedKind}`, () => {
                const required: Type.UnorderedFields = new Map([
                    [IdentifierUtils.fromDecodedName("a"), { type: Type.NumberInstance }],
                ]);

                const extra: Type.UnorderedFields = new Map<NormalizedIdentifier, Type.Field>([
                    [IdentifierUtils.fromDecodedName("a"), { type: Type.NumberInstance }],
                    [IdentifierUtils.fromDecodedName("b"), { type: Type.TextInstance }],
                ]);

                it(`rejects missing required fields regardless of openness`, () => {
                    for (const sourceIsOpen of [false, true]) {
                        for (const targetIsOpen of [false, true]) {
                            const target: Type.TPowerQueryType = createType(false, required, targetIsOpen);

                            expect(noopIsCompatible(createType(false, new Map(), sourceIsOpen), target)).to.equal(
                                false,
                            );

                            expect(
                                noopIsCompatible(
                                    createType(
                                        false,
                                        new Map([
                                            [IdentifierUtils.fromDecodedName("b"), { type: Type.NumberInstance }],
                                        ]),
                                        sourceIsOpen,
                                    ),
                                    target,
                                ),
                            ).to.equal(false);
                        }
                    }
                });

                it(`allows extra fields only in open targets`, () => {
                    for (const sourceIsOpen of [false, true]) {
                        const source: Type.TPowerQueryType = createType(false, extra, sourceIsOpen);

                        expect(noopIsCompatible(source, createType(false, required, true))).to.equal(true);
                        expect(noopIsCompatible(source, createType(false, required, false))).to.equal(false);
                        expect(noopIsCompatible(source, createType(false, new Map(), true))).to.equal(true);
                        expect(noopIsCompatible(source, createType(false, new Map(), false))).to.equal(false);
                    }
                });

                it(`rejects open sources for closed targets even with identical declared fields`, () => {
                    const closed: Type.TPowerQueryType = createType(false, required, false);
                    const open: Type.TPowerQueryType = createType(false, required, true);

                    expect(noopIsCompatible(open, closed)).to.equal(false);
                    expect(noopIsCompatible(closed, open)).to.equal(true);
                    expect(noopIsCompatible(open, open)).to.equal(true);
                });

                it(`compares source field values to target types while permitting extra fields`, () => {
                    const source: Type.TPowerQueryType = createType(
                        false,
                        new Map<NormalizedIdentifier, Type.Field>([
                            [IdentifierUtils.fromDecodedName("a"), { type: TypeUtils.numberLiteral(false, 1) }],
                            [IdentifierUtils.fromDecodedName("b"), { type: Type.TextInstance }],
                        ]),
                        false,
                    );

                    expect(noopIsCompatible(source, createType(false, required, true))).to.equal(true);

                    expect(
                        noopIsCompatible(
                            createType(false, extra, false),
                            createType(
                                false,
                                new Map([
                                    [IdentifierUtils.fromDecodedName("a"), { type: TypeUtils.numberLiteral(false, 1) }],
                                ]),
                                true,
                            ),
                        ),
                    ).to.equal(false);

                    expect(
                        noopIsCompatible(
                            source,
                            createType(
                                false,
                                new Map([[IdentifierUtils.fromDecodedName("a"), { type: Type.TextInstance }]]),
                                true,
                            ),
                        ),
                    ).to.equal(false);
                });

                it(`does not accept None or Unknown required field types`, () => {
                    const known: Type.TPowerQueryType = createType(false, required, true);

                    for (const fieldType of [Type.NoneInstance, Type.UnknownInstance]) {
                        const special: Type.TPowerQueryType = createType(
                            false,
                            new Map([[IdentifierUtils.fromDecodedName("a"), { type: fieldType }]]),
                            true,
                        );

                        expect(noopIsCompatible(special, known)).to.equal(false);
                        expect(noopIsCompatible(known, special)).to.equal(false);
                    }
                });
            });
        }
    });

    describe(`${Type.ExtendedTypeKind.DefinedRecord}`, () => {
        describe(`identity`, () => {
            it(`empty`, () => {
                const definedRecord: Type.DefinedRecord = TypeUtils.definedRecord(false, new Map(), false);
                expect(noopIsCompatible(definedRecord, definedRecord)).to.equal(true, undefined);
            });

            it(`non-empty`, () => {
                const definedRecord: Type.DefinedRecord = TypeUtils.definedRecord(
                    false,
                    new Map([[IdentifierUtils.fromDecodedName("number"), { type: Type.NumberInstance }]]),
                    false,
                );

                expect(noopIsCompatible(definedRecord, definedRecord)).to.equal(true, undefined);
            });
        });

        describe(`field member literal is compatible with parent type`, () => {
            it(`${Type.ExtendedTypeKind.LogicalLiteral}`, () => {
                const left: Type.DefinedRecord = TypeUtils.definedRecord(
                    false,
                    new Map([
                        [IdentifierUtils.fromDecodedName("logical"), { type: TypeUtils.logicalLiteral(false, true) }],
                    ]),
                    false,
                );

                const right: Type.DefinedRecord = TypeUtils.definedRecord(
                    false,
                    new Map([[IdentifierUtils.fromDecodedName("logical"), { type: Type.LogicalInstance }]]),
                    false,
                );

                expect(noopIsCompatible(left, right)).to.equal(true, undefined);
            });

            it(`${Type.ExtendedTypeKind.NumberLiteral}`, () => {
                const left: Type.DefinedRecord = TypeUtils.definedRecord(
                    false,
                    new Map([[IdentifierUtils.fromDecodedName("number"), { type: TypeUtils.numberLiteral(false, 1) }]]),
                    false,
                );

                const right: Type.DefinedRecord = TypeUtils.definedRecord(
                    false,
                    new Map([[IdentifierUtils.fromDecodedName("number"), { type: Type.NumberInstance }]]),
                    false,
                );

                expect(noopIsCompatible(left, right)).to.equal(true, undefined);
            });

            it(`${Type.ExtendedTypeKind.TextLiteral}`, () => {
                const left: Type.DefinedRecord = TypeUtils.definedRecord(
                    false,
                    new Map([[IdentifierUtils.fromDecodedName("text"), { type: TypeUtils.textLiteral(false, `""`) }]]),
                    false,
                );

                const right: Type.DefinedRecord = TypeUtils.definedRecord(
                    false,
                    new Map([[IdentifierUtils.fromDecodedName("text"), { type: Type.TextInstance }]]),
                    false,
                );

                expect(noopIsCompatible(left, right)).to.equal(true, undefined);
            });
        });

        describe(`null`, () => {
            it(`null is not compatible with non-nullable`, () => {
                const definedRecord: Type.DefinedRecord = TypeUtils.definedRecord(false, new Map(), false);
                expect(noopIsCompatible(Type.NullInstance, definedRecord)).to.equal(false, undefined);
            });

            it(`non-nullable is not compatible with null`, () => {
                const definedRecord: Type.DefinedRecord = TypeUtils.definedRecord(false, new Map(), false);
                expect(noopIsCompatible(definedRecord, Type.NullInstance)).to.equal(false, undefined);
            });

            it(`null is compatible with nullable`, () => {
                const definedRecord: Type.DefinedRecord = TypeUtils.definedRecord(true, new Map(), false);
                expect(noopIsCompatible(Type.NullInstance, definedRecord)).to.equal(true, undefined);
            });
        });
    });

    describe(`${Type.ExtendedTypeKind.DefinedTable}`, () => {
        describe(`identity`, () => {
            it(`empty`, () => {
                const definedTable: Type.DefinedTable = TypeUtils.definedTable(false, new OrderedMap(), []);
                expect(noopIsCompatible(definedTable, definedTable)).to.equal(true, undefined);
            });

            it(`non-empty`, () => {
                const definedTable: Type.DefinedTable = TypeUtils.definedTable(
                    false,
                    new OrderedMap([[IdentifierUtils.fromDecodedName("number"), { type: Type.NumberInstance }]]),
                    [],
                );

                expect(noopIsCompatible(definedTable, definedTable)).to.equal(true, undefined);
            });
        });

        describe(`field member literal is compatible with parent type`, () => {
            it(`${Type.ExtendedTypeKind.LogicalLiteral}`, () => {
                const left: Type.DefinedTable = TypeUtils.definedTable(
                    false,
                    new OrderedMap([
                        [IdentifierUtils.fromDecodedName("logical"), { type: TypeUtils.logicalLiteral(false, true) }],
                    ]),
                    [],
                );

                const right: Type.DefinedTable = TypeUtils.definedTable(
                    false,
                    new OrderedMap([[IdentifierUtils.fromDecodedName("logical"), { type: Type.LogicalInstance }]]),
                    [],
                );

                expect(noopIsCompatible(left, right)).to.equal(true, undefined);
            });

            it(`${Type.ExtendedTypeKind.NumberLiteral}`, () => {
                const left: Type.DefinedTable = TypeUtils.definedTable(
                    false,
                    new OrderedMap([
                        [IdentifierUtils.fromDecodedName("number"), { type: TypeUtils.numberLiteral(false, 1) }],
                    ]),
                    [],
                );

                const right: Type.DefinedTable = TypeUtils.definedTable(
                    false,
                    new OrderedMap([[IdentifierUtils.fromDecodedName("number"), { type: Type.NumberInstance }]]),
                    [],
                );

                expect(noopIsCompatible(left, right)).to.equal(true, undefined);
            });

            it(`${Type.ExtendedTypeKind.TextLiteral}`, () => {
                const left: Type.DefinedTable = TypeUtils.definedTable(
                    false,
                    new OrderedMap([
                        [IdentifierUtils.fromDecodedName("text"), { type: TypeUtils.textLiteral(false, `""`) }],
                    ]),
                    [],
                );

                const right: Type.DefinedTable = TypeUtils.definedTable(
                    false,
                    new OrderedMap([[IdentifierUtils.fromDecodedName("text"), { type: Type.TextInstance }]]),
                    [],
                );

                expect(noopIsCompatible(left, right)).to.equal(true, undefined);
            });
        });

        describe(`null`, () => {
            it(`null is not compatible with non-nullable`, () => {
                const definedTable: Type.DefinedTable = TypeUtils.definedTable(false, new OrderedMap(), []);
                expect(noopIsCompatible(Type.NullInstance, definedTable)).to.equal(false, undefined);
            });

            it(`non-nullable is not compatible with null`, () => {
                const definedTable: Type.DefinedTable = TypeUtils.definedTable(false, new OrderedMap(), []);
                expect(noopIsCompatible(definedTable, Type.NullInstance)).to.equal(false, undefined);
            });

            it(`null is compatible with nullable`, () => {
                const definedTable: Type.DefinedTable = TypeUtils.definedTable(true, new OrderedMap(), []);
                expect(noopIsCompatible(Type.NullInstance, definedTable)).to.equal(true, undefined);
            });
        });
    });

    describe(`literals are compatible with parent type`, () => {
        describe(`${Type.ExtendedTypeKind.LogicalLiteral}`, () => {
            it(`true`, () =>
                expect(noopIsCompatible(Type.TrueInstance, Type.LogicalInstance)).to.equal(true, undefined));

            it(`false`, () =>
                expect(noopIsCompatible(Type.FalseInstance, Type.LogicalInstance)).to.equal(true, undefined));
        });

        describe(`${Type.ExtendedTypeKind.NumberLiteral}`, () => {
            it(`1`, () => {
                expect(noopIsCompatible(TypeUtils.numberLiteral(false, `1`), Type.NumberInstance)).to.equal(
                    true,
                    undefined,
                );
            });

            it(`--1`, () => {
                expect(noopIsCompatible(TypeUtils.numberLiteral(false, `--1`), Type.NumberInstance)).to.equal(
                    true,
                    undefined,
                );
            });

            it(`+1`, () => {
                expect(noopIsCompatible(TypeUtils.numberLiteral(false, `+1`), Type.NumberInstance)).to.equal(
                    true,
                    undefined,
                );
            });
        });

        it(`${Type.ExtendedTypeKind.TextLiteral}`, () => {
            expect(noopIsCompatible(TypeUtils.textLiteral(false, `"foo"`), Type.TextInstance)).to.equal(
                true,
                undefined,
            );
        });
    });

    describe(`literals are compatible with literals`, () => {
        it(`1`, () => {
            expect(noopIsCompatible(TypeUtils.numberLiteral(false, `1`), TypeUtils.numberLiteral(false, `1`))).to.equal(
                true,
                undefined,
            );
        });

        it(`"foo"`, () => {
            expect(
                noopIsCompatible(TypeUtils.textLiteral(false, `"foo"`), TypeUtils.textLiteral(false, `"foo"`)),
            ).to.equal(true, undefined);
        });
    });
});
