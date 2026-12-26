/** Whether requests are traced, for a route or a group. */
export interface TraceOption {
  /** Set false to leave requests, and all that handling them does, out of traces. Defaults to what the enclosing group says, or true. */
  trace?: boolean;
}
