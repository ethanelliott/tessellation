/** How a route is offered as a tool, where its documentation does not say it. */
export interface ToolOptions {
  /** Defaults to the route's `operationId` or `name`, else its method and path. */
  name?: string;
  /** For people. Defaults to the route's `summary`. */
  title?: string;
  /** Tells a model what the tool does and when to use it. Defaults to the route's `summary` and `description`. */
  description?: string;
  /** The tool changes nothing. Defaults to true for GET. */
  readOnly?: boolean;
  /** The tool may delete or overwrite something. Defaults to true for PUT, PATCH and DELETE. */
  destructive?: boolean;
  /** Calling the tool again with the same arguments changes nothing more. Defaults to true for GET, PUT and DELETE. */
  idempotent?: boolean;
}
