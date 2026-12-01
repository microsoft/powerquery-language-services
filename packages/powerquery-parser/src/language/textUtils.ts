// Copyright (c) Microsoft Corporation.
// Licensed under the MIT license.

export function escape(text: string): string {
    let result: string = text;

    for (const [regexp, escaped] of UnescapedWhitespaceRegexp) {
        result = result.replace(regexp, escaped);
    }

    return result;
}

export function unescape(text: string): string {
    return text.replace(/""|#\(([^)]*)\)/gm, (match: string, sequence: string | undefined) => {
        if (sequence === undefined) {
            return '"';
        }

        const characters: string[] = [];

        for (const escape of sequence.split(",")) {
            const namedCharacter: string | undefined = NamedCharacterEscapes.get(escape);

            if (namedCharacter !== undefined) {
                characters.push(namedCharacter);
            } else if (/^(?:[0-9a-fA-F]{4}|[0-9a-fA-F]{8})$/.test(escape)) {
                const codePoint: number = parseInt(escape, 16);

                if (codePoint > 0x10ffff) {
                    return match;
                }

                characters.push(String.fromCodePoint(codePoint));
            } else {
                return match;
            }
        }

        return characters.join("");
    });
}

const NamedCharacterEscapes: ReadonlyMap<string, string> = new Map([
    ["cr", "\r"],
    ["lf", "\n"],
    ["tab", "\t"],
    ["#", "#"],
]);

const UnescapedWhitespaceRegexp: ReadonlyArray<[RegExp, string]> = [
    [/#/gm, "#(#)"],
    [/\r\n/gm, `#(cr,lf)`],
    [/\r/gm, `#(cr)`],
    [/\n/gm, `#(lf)`],
    [/\t/gm, `#(tab)`],
    [/"/gm, `""`],
];
