export interface StorageErrorOptions extends ErrorOptions {
  readonly code: string;
  readonly status?: number;
}

/** The storage service refused a request, or could not be reached. */
export class StorageError extends Error {
  override readonly name = 'StorageError';

  /** The service's code, such as `AccessDenied`. */
  readonly code: string;
  /** The HTTP status, or undefined when there was no answer. */
  readonly status: number | undefined;

  constructor(message: string, { code, status, cause }: StorageErrorOptions) {
    super(message, { cause });
    this.code = code;
    this.status = status;
  }
}
