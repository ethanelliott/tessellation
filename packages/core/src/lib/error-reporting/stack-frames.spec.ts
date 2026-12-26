import { describe, expect, it } from 'vitest';

import { stackFrames } from './stack-frames.js';

describe('stackFrames', () => {
  it.each([
    {
      runtime: 'Node.js',
      stack: [
        'Error: Payment failed',
        '    at pay (file:///app/src/pay.ts:3:9)',
        '    at async run (/app/node_modules/queue/run.js:7:5)',
        '    at process.processTimers (node:internal/timers:618:7)',
      ],
    },
    {
      runtime: 'Bun',
      stack: [
        'Error: Payment failed',
        '    at pay (/app/src/pay.ts:3:9)',
        '    at map (native:1:11)',
        '    at /app/node_modules/queue/run.js:7:5',
        '    at emit (bun:main:2:3)',
      ],
    },
  ])("tells the application's code from the rest on $runtime", ({ stack }) => {
    const frames = stackFrames(stack.join('\n'));

    expect(frames).toHaveLength(stack.length - 1);
    expect(frames.filter((frame) => frame.in_app)).toEqual([
      {
        filename: '/app/src/pay.ts',
        function: 'pay',
        lineno: 3,
        colno: 9,
        in_app: true,
      },
    ]);
  });

  it('keeps file URLs that name no path', () => {
    const urls = ['file://elsewhere/x.js', 'file:///a%2Fb.js'];
    const stack = urls.map((url) => `    at run (${url}:1:1)`).join('\n');

    expect(stackFrames(stack).map(({ filename }) => filename)).toEqual(
      urls.toReversed(),
    );
  });
});
