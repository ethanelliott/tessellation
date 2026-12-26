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
    filename: pathOf(file),
    function: name,
    lineno: Number(line),
    colno: Number(column),
    in_app: !/^(?:node:|bun:|native$)|[/\\]node_modules[/\\]/.test(file),
  };
}

function pathOf(file: string): string {
  if (!file.startsWith('file://')) {
    return file;
  }
  try {
    return fileURLToPath(file);
    // eslint-disable-next-line tessellation/require-error-cause -- a file URL that names no path here is reported as it is.
  } catch {
    return file;
  }
}
