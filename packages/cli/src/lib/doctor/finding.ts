import { styleText } from 'node:util';

export interface Finding {
  readonly level: 'advice' | 'problem';
  readonly message: string;
  readonly fix?: string;
}

export function report(findings: readonly Finding[]): string {
  const sorted = findings.toSorted(
    (a, b) => Number(a.level === 'advice') - Number(b.level === 'advice'),
  );
  return [
    '\nThe project:\n\n',
    ...(findings.length === 0
      ? [`  ${colored('green', '✓')} Nothing to fix.\n`]
      : sorted.map((finding) => shown(finding))),
  ].join('');
}

function shown({ level, message, fix }: Finding): string {
  const mark =
    level === 'problem' ? colored('red', '✗') : colored('yellow', '!');
  const how = fix === undefined ? '' : `    ${colored('dim', fix)}\n`;
  return `  ${mark} ${message}\n${how}`;
}

function colored(
  style: 'dim' | 'green' | 'red' | 'yellow',
  text: string,
): string {
  return styleText(style, text, { stream: process.stdout });
}
