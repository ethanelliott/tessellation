import type { Deprecation } from './deprecation.js';
import type { ToolOptions } from './tool-options.js';

/** A route's name, and its OpenAPI documentation. */
export interface RouteDocs {
  /** Names the route, to build its URL with `urlFor()`. */
  name?: string;
  summary?: string;
  description?: string;
  /** Added to the tags of enclosing groups. */
  tags?: readonly string[];
  /** Defaults to the route's `name`. */
  operationId?: string;
  /** Marks the route as deprecated in OpenAPI. With a date, responses tell clients too. */
  deprecated?: boolean | Deprecation;
  /** Leave the route out of the OpenAPI document. */
  hidden?: boolean;
  /**
   * Offer the route as a tool for language models, with `provideMcp()` from
   * `@tessellation/mcp`. Defaults to what the enclosing group says.
   */
  tool?: boolean | ToolOptions;
}
