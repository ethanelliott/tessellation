const TEXT =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"|[`{}/]/g;
const TEMPLATE = /(?:\\[\s\S]|\$(?!\{)|[^`\\$])*(?:`|\$\{|$)/y;
const REGEX = /\/(?:\\[^\n]|\[(?:\\[^\n]|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/y;
const BEFORE_REGEX =
  /(?:^|[(,=:[!&|?{};+\-*%~^<>]|\b(?:return|typeof|case|do|else|in|of|void|await|yield))\s*$/;
const LOOK_BEHIND = 40;

export function maskSource(source: string): string {
  return new Masker(source).mask();
}

export function blank(text: string): string {
  return text.replaceAll(/[^\n]/g, ' ');
}

class Masker {
  private readonly parts: string[] = [];
  private readonly braces: ('block' | 'template')[] = [];
  private position = 0;

  constructor(private readonly source: string) {}

  mask(): string {
    for (
      let text = this.keepCode();
      text !== undefined;
      text = this.keepCode()
    ) {
      this.take(text);
    }
    return this.parts.join('');
  }

  private keepCode(): string | undefined {
    TEXT.lastIndex = this.position;
    const found = TEXT.exec(this.source);
    this.keep((found?.index ?? this.source.length) - this.position);
    return found?.[0];
  }

  private take(text: string): void {
    switch (text) {
      case '`': {
        this.drop(1);
        this.dropTemplate();
        break;
      }
      case '{': {
        this.braces.push('block');
        this.keep(1);
        break;
      }
      case '}': {
        this.closeBrace();
        break;
      }
      case '/': {
        this.takeSlash();
        break;
      }
      default: {
        this.takeText(text);
      }
    }
  }

  private closeBrace(): void {
    if (this.braces.pop() === 'template') {
      this.dropTemplate();
    } else {
      this.keep(1);
    }
  }

  private takeSlash(): void {
    const before = this.parts.slice(-3).join('').slice(-LOOK_BEHIND);
    if (!BEFORE_REGEX.test(before) || this.dropMatch(REGEX) === '') {
      this.keep(1);
    }
  }

  private takeText(text: string): void {
    if (text.startsWith('/')) {
      this.drop(text.length);
      return;
    }
    this.keep(1);
    this.drop(text.length - 2);
    this.keep(1);
  }

  private dropTemplate(): void {
    if (this.dropMatch(TEMPLATE).endsWith('${')) {
      this.braces.push('template');
    }
  }

  private dropMatch(pattern: RegExp): string {
    pattern.lastIndex = this.position;
    const [text = ''] = pattern.exec(this.source) ?? [];
    this.drop(text.length);
    return text;
  }

  private keep(length: number): void {
    this.parts.push(this.next(length));
  }

  private drop(length: number): void {
    this.parts.push(blank(this.next(length)));
  }

  private next(length: number): string {
    const start = this.position;
    this.position += length;
    return this.source.slice(start, this.position);
  }
}
