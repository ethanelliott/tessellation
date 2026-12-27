const UWS_MODULE = 'uWebSockets.js';

export async function testTransports(): Promise<('bun' | 'node' | 'uws')[]> {
  if (process.versions['bun'] !== undefined) {
    return ['node', 'bun'];
  }
  try {
    await import(UWS_MODULE);
    return ['node', 'uws'];
  } catch (error) {
    process.emitWarning(
      `Skipping the uws transport tests: ${error instanceof Error ? error.message : String(error)}`,
    );
    return ['node'];
  }
}
