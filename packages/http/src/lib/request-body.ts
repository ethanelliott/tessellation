import type { CompiledRoute } from './compile.js';
import { badRequest, HttpError } from './errors.js';
import type { RouteCall } from './request-scope.js';
import type { HttpRequest } from './request.js';
import type { BodyType } from './routes.js';
import { Upload, type UploadBody } from './upload.js';
import { Pending, validate, type ValidationIssue } from './validation.js';

const decoder = new TextDecoder();
const JSON_TYPE = /^application\/(?:[\w.+-]*\+)?json\b/i;
const FORM_TYPE = /^application\/x-www-form-urlencoded\b/i;
const MULTIPART_TYPE = /^multipart\/form-data\b/i;
const BODY_FORMATS: Record<BodyType, string> = {
  json: 'JSON (content-type: application/json)',
  form: 'a form (content-type: application/x-www-form-urlencoded)',
  multipart: 'multipart form data (content-type: multipart/form-data)',
};

/** Reads, parses and validates a request body, for a route with a body schema. */
export async function readBody(
  route: CompiledRoute,
  request: HttpRequest,
  issues: ValidationIssue[],
): Promise<unknown> {
  const schema = route.body;
  if (schema === undefined) {
    return undefined;
  }
  const bytes = await request.body();
  const value =
    bytes.byteLength > 0
      ? await parseBody(bytes, request.headers['content-type'] ?? '', route)
      : undefined;
  const output = validate(schema, value, { location: 'body', issues });
  return output instanceof Pending ? output.result : output;
}

/** Parses a body in a format the route accepts. Throws a 415 for any other. */
function parseBody(
  bytes: Uint8Array,
  type: string,
  route: CompiledRoute,
): Promise<unknown> {
  const accepts = route.bodyTypes;
  const format = bodyType(type);
  if (format === undefined || !accepts.includes(format)) {
    const expected = accepts.map((name) => BODY_FORMATS[name]);
    throw new HttpError(
      415,
      `The request body must be ${expected.join(' or ')}, not ${type === '' ? 'untyped' : type}.`,
      { code: 'unsupported_media_type' },
    );
  }
  return format === 'json'
    ? Promise.resolve(parseJson(bytes))
    : parseForm(bytes, { contentType: type, format });
}

/** Checks an upload's type and declared length, then streams its body. */
export function openUpload(
  spec: UploadBody,
  call: RouteCall,
  defaultLimit: number,
): Upload {
  const { request, scope } = call;
  const type = request.headers['content-type'];
  if (!spec.accepts(type)) {
    throw new HttpError(
      415,
      `The request body must be ${(spec.types ?? []).join(' or ')}, not ${type === undefined || type === '' ? 'untyped' : type}.`,
      { code: 'unsupported_media_type' },
    );
  }
  const limit = spec.limit ?? defaultLimit;
  const declared = request.headers['content-length'];
  const length =
    declared !== undefined && /^\d+$/.test(declared)
      ? Number(declared)
      : undefined;
  if (length !== undefined && length > limit) {
    throw new HttpError(
      413,
      `The request body exceeds the limit of ${limit} bytes.`,
      { code: 'body_too_large' },
    );
  }
  return new Upload(scope.upload ?? request.stream(limit), {
    contentType: type,
    length,
    signal: scope.signal,
  });
}

function bodyType(contentType: string): BodyType | undefined {
  if (JSON_TYPE.test(contentType)) {
    return 'json';
  }
  if (FORM_TYPE.test(contentType)) {
    return 'form';
  }
  if (MULTIPART_TYPE.test(contentType)) {
    return 'multipart';
  }
  return undefined;
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch (error) {
    throw badRequest(
      `The request body is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error, code: 'invalid_json' },
    );
  }
}

async function parseForm(
  bytes: Uint8Array,
  {
    contentType,
    format,
  }: { contentType: string; format: 'form' | 'multipart' },
): Promise<Record<string, unknown>> {
  let form: FormData;
  try {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- request bodies are never backed by a SharedArrayBuffer.
    form = await new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: { 'content-type': contentType },
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- the body is already read within bodyLimit, so parsing it in memory is bounded.
    }).formData();
  } catch (error) {
    throw badRequest(
      format === 'multipart'
        ? 'The request body is not valid multipart/form-data (check the boundary in its content-type).'
        : 'The request body is not a valid form.',
      { cause: error, code: 'invalid_form' },
    );
  }
  const fields: Record<string, unknown> = { __proto__: null };
  for (const [name, entry] of form) {
    const existing = fields[name];
    if (existing === undefined) {
      fields[name] = entry;
    } else if (Array.isArray(existing)) {
      existing.push(entry);
    } else {
      fields[name] = [existing, entry];
    }
  }
  return fields;
}
