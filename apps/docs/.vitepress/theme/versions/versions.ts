export interface Versions {
  readonly latest: string;
  readonly next: string;
}

export function versionsAt(url: string, isReleased: boolean): Versions {
  return isReleased
    ? { latest: url, next: new URL('next/', url).href }
    : { latest: new URL('..', url).href, next: url };
}

export function pagePath(file: string): string {
  return file.replace(/(^|\/)index\.md$|\.md$/, '$1');
}
