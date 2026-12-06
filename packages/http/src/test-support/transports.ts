const UWS_MODULE = 'uWebSockets.js';

/**
 * The transports to run the tests on: `uws` as well as `node` when
 * uWebSockets.js loads on this platform. When it does not, a process warning
 * says why its tests were skipped.
 */
export async function testTransports(): Promise<('node' | 'uws')[]> {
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
