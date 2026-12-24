import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { provideCommand, type Provider } from '@tessellation/core';

export function openApiCommand(
  document: (version?: string) => unknown,
): Provider {
  return provideCommand({
    name: 'openapi',
    description: 'Writes the OpenAPI document to a file, or to the output',
    usage: '[<file>]',
    options: {
      'api-version': {
        type: 'string',
        description: 'The API version to describe, instead of the newest',
      },
    },
    start: false,
    run: async ({ args, values }) => {
      const file = args.at(0);
      const text = `${JSON.stringify(document(values['api-version']), null, 2)}\n`;
      if (file === undefined) {
        process.stdout.write(text);
        return;
      }
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text);
      process.stderr.write(`Wrote ${file}\n`);
    },
  });
}
