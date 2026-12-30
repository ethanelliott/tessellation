const OLDEST = 23;

export class OldDatabase extends Error {}

export function checkVersion(version: string): string {
  if (Number.parseInt(version, 10) < OLDEST) {
    throw new OldDatabase(
      `@tessellation/oracle needs Oracle Database 23ai or later, not ${version}.`,
    );
  }
  return version;
}
