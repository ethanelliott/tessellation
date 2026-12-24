import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import {
  type RouteTool,
  ToolArgumentError,
} from '@tessellation/http/integration';

interface RouteResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
  readonly text: () => string;
  readonly json: () => unknown;
}

type Call = (
  args: Readonly<Record<string, unknown>>,
) => Promise<RouteResponse | undefined>;

type JsonObject = Record<string, unknown>;

interface JsonSchemaOnly {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => { readonly value: JsonObject };
    readonly jsonSchema: {
      readonly input: () => JsonObject;
      readonly output: () => JsonObject;
    };
  };
}

export function registerTool(
  server: McpServer,
  tool: RouteTool,
  call: Call,
): void {
  const { name, title, description, inputSchema, outputSchema } = tool;
  server.registerTool(
    name,
    {
      ...(title === undefined ? {} : { title }),
      description,
      inputSchema: describedBy(inputSchema),
      ...(outputSchema === undefined
        ? {}
        : { outputSchema: describedBy(outputSchema) }),
      annotations: {
        readOnlyHint: tool.readOnly,
        destructiveHint: tool.destructive,
        idempotentHint: tool.idempotent,
      },
    },
    (args) => resultOf(tool, () => call(isObject(args) ? args : {})),
  );
}

/** A schema that only describes: the route validates what it is called with. */
function describedBy(schema: JsonObject): JsonSchemaOnly {
  return {
    '~standard': {
      version: 1,
      vendor: 'tessellation',
      validate: (value) => ({ value: isObject(value) ? value : {} }),
      jsonSchema: { input: () => schema, output: () => schema },
    },
  };
}

async function resultOf(
  tool: RouteTool,
  call: () => Promise<RouteResponse | undefined>,
): Promise<CallToolResult> {
  try {
    const response = await call();
    return response === undefined
      ? failure(`There is no tool "${tool.name}".`)
      : answerOf(tool, response);
  } catch (error) {
    if (error instanceof ToolArgumentError) {
      return failure(error.message);
    }
    throw error;
  }
}

function answerOf(tool: RouteTool, response: RouteResponse): CallToolResult {
  const type = response.headers['content-type'] ?? '';
  if (response.status >= 400) {
    return failure(response.text());
  }
  if (type.startsWith('image/') || type.startsWith('audio/')) {
    return { content: [mediaOf(type, response.body)] };
  }
  if (response.body.byteLength > 0 && !isText(type)) {
    return failure(`The answer is ${type}, which a tool cannot return.`);
  }
  const content = [{ type: 'text' as const, text: textOf(response) }];
  if (tool.outputSchema === undefined) {
    return { content };
  }
  const value = response.body.byteLength === 0 ? undefined : response.json();
  return isObject(value)
    ? { content, structuredContent: value }
    : failure(`The answer has no body: ${statusText(response)}`);
}

function mediaOf(
  type: string,
  body: Buffer,
): CallToolResult['content'][number] {
  const mimeType = type.replace(/;.*$/, '');
  const kind = type.startsWith('image/') ? 'image' : 'audio';
  return { type: kind, mimeType, data: body.toString('base64') };
}

function textOf(response: RouteResponse): string {
  return response.body.byteLength === 0
    ? statusText(response)
    : response.text();
}

function statusText({ status, headers }: RouteResponse): string {
  const location = Object.hasOwn(headers, 'location')
    ? ` and location ${headers['location']}`
    : '';
  return `Done, with status ${status}${location}.`;
}

function failure(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

function isText(type: string): boolean {
  return (
    type.startsWith('text/') || /^application\/(?:[\w.-]+\+)?json\b/.test(type)
  );
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
