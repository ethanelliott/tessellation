const QUOTE = '"';

type Place = 'start' | 'plain' | 'quoted' | 'quote';

export class RowEnd {
  private place: Place = 'start';

  constructor(private readonly separator: string) {}

  restart(): void {
    this.place = 'start';
  }

  isIn(text: string): boolean {
    let at = 0;
    while (at < text.length) {
      if (this.place === 'quoted') {
        const quote = text.indexOf(QUOTE, at);
        if (quote === -1) {
          return false;
        }
        this.place = 'quote';
        at = quote + 1;
        continue;
      }
      if (text[at] === '\n') {
        return true;
      }
      this.place = this.after(text[at]);
      at += 1;
    }
    return false;
  }

  private after(character: string): Place {
    if (character === this.separator) {
      return 'start';
    }
    return character === QUOTE && this.place !== 'plain' ? 'quoted' : 'plain';
  }
}
