import { fileURLToPath } from 'node:url';

export interface StackFrame {
  readonly filename: string;
  readonly function: string;
  readonly lineno: number;
  readonly colno: number;
  readonly in_app: boolean;
}

const FRAME =
  /^[ \t]*at (?:async )?(?:(?<name>[^(\n]*?) \()?(?<file>[^()\n]+?):(?<line>\d+):(?<column>\d+)\)?$/gm;

export function stackFrames(stack: string): StackFrame[] {
  return Array.from(stack.matchAll(FRAME), ({ groups = {} }) =>
    frameOf(groups),
  ).reverse();
}

function frameOf({
  name = '<anonymous>',
  file,
  line,
  column,
}: Record<string, string>): StackFrame {
  return {
    filename: file.startsWith('file://') ? fileURLToPath(file) : file,
    function: name,
    lineno: Number(line),
    colno: Number(column),
    in_app: !/^(?:node:|bun:|native$)|[/\\]node_modules[/\\]/.test(file),
  };
}
