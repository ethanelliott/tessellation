import {
  type CpuProfile,
  type HeapProfile,
  inject,
  Logger,
  recordCpuProfile,
  recordHeapProfile,
} from '@tessellation/core';

export type ProfileKind = 'cpu' | 'memory';

export interface Frame {
  readonly name: string;
  readonly location: string;
  readonly self: number;
  readonly total: number;
  readonly children: readonly Frame[];
}

interface CallFrame {
  readonly functionName: string;
  readonly url: string;
  readonly lineNumber: number;
}

export interface RecordedProfile {
  readonly kind: ProfileKind;
  readonly file: string;
  readonly json: string;
  readonly root: Frame;
}

const NOT_WORK = new Set(['(idle)', '(program)']);

export class DashboardProfiles {
  private readonly log = inject(Logger).child('dashboard');
  recordingUntil: number | undefined;
  latest: RecordedProfile | undefined;

  start(kind: ProfileKind, seconds: number): void {
    if (this.recordingUntil !== undefined) {
      return;
    }
    this.recordingUntil = Date.now() + seconds * 1000;
    this.record(kind, seconds * 1000)
      .then((profile) => {
        this.latest = profile;
      })
      .catch((error: unknown) => {
        this.log.error('Could not record a profile', { kind, err: error });
      })
      .finally(() => {
        this.recordingUntil = undefined;
      });
  }

  private async record(
    kind: ProfileKind,
    duration: number,
  ): Promise<RecordedProfile> {
    if (kind === 'cpu') {
      const profile = await recordCpuProfile({ duration });
      return {
        kind,
        file: fileName('cpuprofile'),
        json: JSON.stringify(profile),
        root: cpuFrames(profile),
      };
    }
    const profile = await recordHeapProfile({ duration });
    return {
      kind,
      file: fileName('heapprofile'),
      json: JSON.stringify(profile),
      root: heapFrames(profile.head),
    };
  }
}

function fileName(extension: string): string {
  const time = new Date()
    .toISOString()
    .replace(/\..*/, '')
    .replaceAll(':', '-');
  return `${time}.${extension}`;
}

function cpuFrames({
  nodes,
  samples = [],
  timeDeltas = [],
}: CpuProfile): Frame {
  const spent = new Map<number, number>();
  samples.forEach((id, index) => {
    spent.set(id, (spent.get(id) ?? 0) + (timeDeltas[index] ?? 0) / 1000);
  });
  const frames = new Map<number, Frame>();
  for (const { id, callFrame, children = [] } of nodes.toReversed()) {
    frames.set(
      id,
      frameOf(
        callFrame,
        spent.get(id) ?? 0,
        children.flatMap((child) => frames.get(child) ?? []),
      ),
    );
  }
  const root = frames.get(nodes[0].id) ?? frameOf(nodes[0].callFrame, 0, []);
  return withChildren(
    root,
    root.children.filter(({ name }) => !NOT_WORK.has(name)),
  );
}

function heapFrames({
  callFrame,
  selfSize,
  children,
}: HeapProfile['head']): Frame {
  return frameOf(callFrame, selfSize, children.map(heapFrames));
}

function frameOf(
  { functionName, url, lineNumber }: CallFrame,
  self: number,
  children: readonly Frame[],
): Frame {
  const file = url.replace(/^file:\/\//, '').replace(`${process.cwd()}/`, '');
  return withChildren(
    {
      name: functionName === '' ? '(anonymous)' : functionName,
      location: url === '' ? '' : `${file}:${lineNumber + 1}`,
      self: Math.max(self, 0),
    },
    children,
  );
}

function withChildren(
  { name, location, self }: Pick<Frame, 'name' | 'location' | 'self'>,
  children: readonly Frame[],
): Frame {
  const total = children.reduce((sum, child) => sum + child.total, self);
  return { name, location, self, total, children };
}

export interface FunctionCost {
  readonly name: string;
  readonly location: string;
  readonly self: number;
  readonly total: number;
}

export function costliest(root: Frame, count: number): FunctionCost[] {
  const costs = new Map<string, FunctionCost>();
  const visit = (frame: Frame, within: ReadonlySet<string>): void => {
    const { name, location, self, total, children } = frame;
    const key = `${name} ${location}`;
    const inside = new Set([...within, key]);
    for (const child of children) {
      visit(child, inside);
    }
    const known = costs.get(key) ?? { name, location, self: 0, total: 0 };
    costs.set(key, {
      ...known,
      self: known.self + self,
      total: known.total + (within.has(key) ? 0 : total),
    });
  };
  visit(root, new Set());
  return [...costs.values()]
    .filter(({ self }) => self > 0)
    .toSorted((a, b) => b.self - a.self)
    .slice(0, count);
}
