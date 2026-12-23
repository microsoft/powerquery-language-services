// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import { Parser } from "../../src";

export const ParserByParserName: ReadonlyMap<string, Parser.Parser> = new Map([
    ["CombinatorialParserV3", Parser.CombinatorialParserV3],
    ["CombinatorialParserV2", Parser.CombinatorialParserV2],
    ["RecursiveDescentParser", Parser.RecursiveDescentParser],
]);
