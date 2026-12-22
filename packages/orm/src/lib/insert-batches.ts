export interface PlannedRow {
  readonly values: readonly [string, unknown][];
  readonly update?: readonly string[];
  readonly key?: string | undefined;
}

export function insertBatches(
  rows: readonly PlannedRow[],
  maxParameters: number,
): PlannedRow[][] {
  const batches: PlannedRow[][] = [];
  const keys = new Set<string>();
  let shape: string | undefined;
  let room = 0;
  for (const row of rows) {
    const next = shapeOf(row);
    const repeated = row.key !== undefined && keys.has(row.key);
    if (next !== shape || room === 0 || repeated) {
      shape = next;
      room = roomFor(row, maxParameters);
      keys.clear();
      batches.push([]);
    }
    batches.at(-1)?.push(row);
    if (row.key !== undefined) {
      keys.add(row.key);
    }
    room -= 1;
  }
  return batches;
}

function roomFor({ values }: PlannedRow, maxParameters: number): number {
  return values.length === 0
    ? 1
    : Math.max(1, Math.floor(maxParameters / values.length));
}

function shapeOf({ values, update = [] }: PlannedRow): string {
  return [...values.map(([key]) => key), '', ...update].join('\0');
}
