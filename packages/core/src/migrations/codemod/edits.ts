interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export class Edits {
  private readonly edits: Edit[] = [];

  replace(start: number, end: number, text: string): void {
    this.edits.push({ start, end, text });
  }

  insert(position: number, text: string): void {
    this.replace(position, position, text);
  }

  applyTo(source: string): string {
    const ordered = this.edits.toSorted((a, b) =>
      a.start === b.start ? a.end - b.end : a.start - b.start,
    );
    let result = '';
    let position = 0;
    for (const { start, end, text } of ordered) {
      result += source.slice(position, start) + text;
      position = end;
    }
    return result + source.slice(position);
  }
}
