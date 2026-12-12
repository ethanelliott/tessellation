const FLUSH_AT = 64 * 1024;

class LineBuffer {
  private pending = '';
  private scheduled = false;

  constructor(private readonly stream: NodeJS.WritableStream) {
    process.once('exit', this.flush);
  }

  write(line: string): void {
    this.pending += `${line}\n`;
    if (this.pending.length >= FLUSH_AT) {
      this.flush();
    } else if (!this.scheduled) {
      this.scheduled = true;
      setImmediate(this.flush);
    }
  }

  readonly flush = (): void => {
    this.scheduled = false;
    if (this.pending === '') {
      return;
    }
    const text = this.pending;
    this.pending = '';
    this.stream.write(text);
  };
}

let stdout: LineBuffer | undefined;

export function stdoutLines(): LineBuffer {
  stdout ??= new LineBuffer(process.stdout);
  return stdout;
}
