import type { Html } from '../html.js';
import type { ForwardContext } from '../proxy.js';
import type { Reply } from '../reply.js';

export interface WebApp {
  readonly start: () => Promise<void>;
  readonly close: () => Promise<void>;
  readonly serve: (context: ForwardContext, file: string) => Promise<Reply>;
  readonly tags: (entry: string) => Promise<Html>;
}
