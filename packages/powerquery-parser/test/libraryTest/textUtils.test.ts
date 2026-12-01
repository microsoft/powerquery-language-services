// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

import "mocha";
import { expect } from "chai";

import { TextUtils } from "../../src/language";

describe("TextUtils", () => {
    for (const [escaped, expected] of [
        ["List#(002E)Count", "List.Count"],
        ["#(0000002E)", "."],
        ["#(0001F600)", "\u{1F600}"],
        ["#(cr,lf,tab,002E)", "\r\n\t."],
        ["#(#)(002E)", "#(002E)"],
        ["#(002E,invalid)", "#(002E,invalid)"],
        ["#(FFFFFFFF)", "#(FFFFFFFF)"],
    ] as const) {
        it(`decodes character escapes once: ${escaped}`, () => {
            expect(TextUtils.unescape(escaped)).to.equal(expected);
        });
    }

    it(`escape`, () => {
        const unescaped: string = 'Encode \t\t and \r\n and "quotes" but not this #(tab)';
        const escaped: string = 'Encode #(tab)#(tab) and #(cr,lf) and ""quotes"" but not this #(#)(tab)';

        expect(TextUtils.escape(unescaped)).to.equal(escaped);
        expect(TextUtils.unescape(escaped)).to.equal(unescaped);
    });
});
