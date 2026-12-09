export class OriginList {
  readonly any: boolean;
  private readonly exact: Set<string>;
  private readonly patterns: RegExp[];

  constructor(origins: readonly string[]) {
    this.any = origins.includes('*');
    this.exact = new Set(origins.filter((origin) => !origin.includes('*')));
    this.patterns = origins
      .filter((origin) => origin !== '*' && origin.includes('*'))
      .map(originPattern);
  }

  get empty(): boolean {
    return !this.any && this.exact.size === 0 && this.patterns.length === 0;
  }

  lists(origin: string): boolean {
    return (
      this.exact.has(origin) ||
      this.patterns.some((pattern) => pattern.test(origin))
    );
  }

  matches(origin: string): boolean {
    return this.any || this.lists(origin);
  }
}

function originPattern(pattern: string): RegExp {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('(?:[a-z0-9-]+\\.)*[a-z0-9-]+');
  return new RegExp(`^${source}$`, 'i');
}
