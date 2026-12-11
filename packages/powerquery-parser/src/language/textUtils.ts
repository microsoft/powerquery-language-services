// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

export function escape(text: string): string {
    let result: string = text;

    for (const [regexp, escaped] of UnescapedWhitespaceRegexp) {
        result = result.replace(regexp, escaped);
    }

    return result;
}

// Decode a quoted body, rejecting it entirely if any escape is malformed.
export function unescape(text: string): string | undefined {
    let result: string = "";
    let offset: number = 0;

    for (const match of text.matchAll(QuotedTextToken)) {
        const token: string = match[0];
        const decoded: string | undefined = unescapeToken(token);

        if (decoded === undefined) {
            return undefined;
        }

        result += text.slice(offset, match.index) + decoded;
        offset = match.index + token.length;
    }

    return result + text.slice(offset);
}

// While scanning quoted content, interpret one token and reject malformed quote or escape syntax.
function unescapeToken(token: string): string | undefined {
    if (token === '""') {
        return '"';
    } else if (token === '"' || !token.endsWith(/* searchString */ ")")) {
        return undefined;
    }

    let result: string = "";

    for (const escapeSequence of token.slice(/* start */ 2, /* end */ -1).split(/* separator */ ",")) {
        const decoded: string | undefined = decodeEscape(escapeSequence);

        if (decoded === undefined) {
            return undefined;
        }

        result += decoded;
    }

    return result;
}

// After splitting an escape token, interpret one named or numeric escape component.
function decodeEscape(escapeSequence: string): string | undefined {
    switch (escapeSequence) {
        case "cr":
            return "\r";

        case "lf":
            return "\n";

        case "tab":
            return "\t";

        case "#":
            return "#";

        default: {
            if ((escapeSequence.length !== 4 && escapeSequence.length !== 8) || /[^\da-f]/i.test(escapeSequence)) {
                return undefined;
            }

            const codePoint: number = Number.parseInt(escapeSequence, /* radix */ 16);

            return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : undefined;
        }
    }
}

const QuotedTextToken: RegExp = /""?|#\((?:[^#()"]|#(?!\())*\)?/g;

const UnescapedWhitespaceRegexp: ReadonlyArray<[RegExp, string]> = [
    [/#/gm, "#(#)"],
    [/\r\n/gm, `#(cr,lf)`],
    [/\r/gm, `#(cr)`],
    [/\n/gm, `#(lf)`],
    [/\t/gm, `#(tab)`],
    [/"/gm, `""`],
];
