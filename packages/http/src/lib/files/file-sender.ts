import { open } from 'node:fs/promises';

import type { Outgoing } from '../payload.js';
import type { Delivery } from '../request-scope.js';
import { StreamBody } from '../streaming.js';
import { LoadedFile } from './file-memory.js';
import { FileBody } from './file.js';
import {
  type FilePlan,
  type FileVersion,
  planFile,
  readFile,
  versionOnDisk,
} from './send-file.js';
import {
  discard,
  openStored,
  StoredFileBody,
  versionOf,
} from './stored-file.js';

const ATTEMPTS = 3;

interface Writer {
  readonly finishHeaders: (headers: Record<string, string>) => void;
  readonly pump: (
    delivery: Delivery,
    response: Outgoing,
    body: StreamBody,
  ) => Promise<void>;
  readonly settle: (closing: unknown) => void;
}

interface Sending {
  readonly delivery: Delivery;
  readonly response: Outgoing;
}

export type AnyFileBody = FileBody | StoredFileBody;

export function isFileBody(body: unknown): body is AnyFileBody {
  return body instanceof FileBody || body instanceof StoredFileBody;
}

export class FileSender {
  constructor(private readonly writer: Writer) {}

  send(sending: Sending, body: AnyFileBody): Promise<void> | undefined {
    if (body instanceof LoadedFile) {
      this.sendLoaded(sending, body);
      return undefined;
    }
    return body instanceof StoredFileBody
      ? this.sendStored(sending, body)
      : this.sendFromDisk(sending, body);
  }

  private plan(
    { delivery, response }: Sending,
    version: FileVersion,
  ): FilePlan {
    const { status, headers } = response;
    const plan = planFile(
      delivery.request,
      { status, headers: { ...headers } },
      version,
    );
    this.writer.finishHeaders(plan.headers);
    if (plan.status !== 304) {
      plan.headers['content-length'] = String(plan.length);
    }
    return plan;
  }

  private sendLoaded(sending: Sending, { bytes, stats }: LoadedFile): void {
    const encoding = sending.response.headers['content-encoding'];
    const plan = this.plan(sending, versionOnDisk(stats, encoding));
    const { start, length, withBody } = plan;
    sendWhole(
      sending,
      plan,
      withBody ? bytes.subarray(start, start + length) : undefined,
    );
  }

  private async sendFromDisk(
    sending: Sending,
    { path }: FileBody,
  ): Promise<void> {
    const encoding = sending.response.headers['content-encoding'];
    const handle = await open(path, 'r');
    try {
      const version = versionOnDisk(await handle.stat(), encoding);
      const plan = this.plan(sending, version);
      if (!plan.withBody) {
        sendWhole(sending, plan);
        return;
      }
      await this.pump(
        sending,
        plan,
        new StreamBody((signal) => readFile(handle, plan, signal)),
      );
    } finally {
      await handle.close();
    }
  }

  private async sendStored(
    sending: Sending,
    body: StoredFileBody,
  ): Promise<void> {
    let { info } = body;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const plan = this.plan(sending, versionOf(info));
      if (!plan.withBody) {
        sendWhole(sending, plan);
        return;
      }
      const content = await openStored(body, plan);
      if (sending.delivery.sink.aborted) {
        this.writer.settle(discard(content));
        return;
      }
      if (content.etag === info.etag) {
        await this.pump(sending, plan, new StreamBody(() => content.body));
        return;
      }
      this.writer.settle(discard(content));
      info = content;
    }
    throw new Error(
      `The stored file ${JSON.stringify(body.key)} keeps changing while it is being sent.`,
    );
  }

  private pump(
    { delivery, response }: Sending,
    { status, headers }: FilePlan,
    body: StreamBody,
  ): Promise<void> {
    return this.writer.pump(
      delivery,
      { ...response, status, headers, body },
      body,
    );
  }
}

function sendWhole(
  { delivery, response: { cookies } }: Sending,
  { status, headers }: FilePlan,
  body?: Uint8Array,
): void {
  delivery.sink.send({
    status,
    headers,
    body,
    head: body === undefined,
    cookies,
  });
}
