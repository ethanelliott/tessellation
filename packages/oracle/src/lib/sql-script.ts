const TOKEN =
  /--[^\n]*|\/\*[\s\S]*?\*\/|[nN]?[qQ]'(?:\[[\s\S]*?\]|\{[\s\S]*?\}|\([\s\S]*?\)|<[\s\S]*?>|([^\s[{(<])[\s\S]*?\1)'|'(?:[^']|'')*'|"[^"]*"|^[ \t]*\/[ \t]*(?:\n|$)|;|[^\s;'"/-]+|\s+|[\s\S]/gm;

const COMMENT = /^(?:--|\/\*)/;
const STORED_CODE =
  /^create(?: or replace)?(?: editionable| noneditionable)?(?: function| library| mle| package| procedure| trigger| type)\b/;

export function statementsIn(script: string): string[] {
  const statements: string[] = [];
  let text = '';
  let words = '';
  const finish = (): void => {
    if (words !== '') {
      statements.push(text.trim());
    }
    text = '';
    words = '';
  };
  for (const [token] of script.matchAll(TOKEN)) {
    if (/^[ \t]*\/[ \t]*\n?$/.test(token) && atLineStart(text)) {
      finish();
    } else if (token === ';' && !isBlock(words)) {
      finish();
    } else {
      text += token;
      words = COMMENT.test(token) ? words : opening(words, token);
    }
  }
  finish();
  return statements;
}

function atLineStart(text: string): boolean {
  return /(?:^|\n)[ \t]*$/.test(text);
}

function opening(words: string, token: string): string {
  return words.length > 80
    ? words
    : `${words}${token}`.replaceAll(/\s+/g, ' ').trimStart().toLowerCase();
}

function isBlock(words: string): boolean {
  return /^(?:begin|declare)\b/.test(words) || STORED_CODE.test(words);
}
