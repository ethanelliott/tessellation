type InsertRow = readonly [string, unknown][];

export function insertBatches(
  rows: readonly InsertRow[],
  maxParameters: number,
): InsertRow[][] {
  const batches: InsertRow[][] = [];
  let shape: string | undefined;
  let room = 0;
  for (const row of rows) {
    const next = shapeOf(row);
    if (next !== shape || room === 0) {
      shape = next;
      room =
        row.length === 0
          ? 1
          : Math.max(1, Math.floor(maxParameters / row.length));
      batches.push([]);
    }
    batches.at(-1)?.push(row);
    room -= 1;
  }
  return batches;
}

function shapeOf(row: readonly [string, unknown][]): string {
  return row.map(([key]) => key).join('\0');
}
