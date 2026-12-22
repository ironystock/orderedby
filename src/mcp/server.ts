import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import {
  type McpToolDefinition,
  type McpToolRuntimeContext,
  buildMcpTools,
  createDefaultMcpContext,
  redactSecrets,
} from "./tools.js";

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export const MCP_SERVER_INFO = {
  name: "orderedby",
  version: "0.3.0",
};

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

function makeError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcErrorResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  };
}

function negotiateProtocolVersion(clientVersion: unknown): string {
  if (
    typeof clientVersion === "string" &&
    (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(clientVersion)
  ) {
    return clientVersion;
  }
  return SUPPORTED_MCP_PROTOCOL_VERSIONS[1];
}

export class OrderedByMcpServer {
  private readonly ctx: McpToolRuntimeContext;
  private readonly tools: Map<string, McpToolDefinition>;

  constructor(contextOverrides: Partial<McpToolRuntimeContext> = {}) {
    this.ctx = createDefaultMcpContext(contextOverrides);
    this.tools = new Map(buildMcpTools().map((t) => [t.name, t]));
  }

  public getVisibleTools(): McpToolDefinition[] {
    return [...this.tools.values()].filter(
      (tool) => !this.ctx.readOnly || !tool.mutating,
    );
  }

  public async handleMessage(raw: unknown): Promise<JsonRpcResponse | null> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return makeError(null, -32600, "Invalid Request: expected JSON object");
    }

    const msg = raw as Partial<JsonRpcRequest>;
    const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
    const id = hasId ? (msg.id ?? null) : null;

    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return makeError(id, -32600, "Invalid Request: missing jsonrpc '2.0' or method");
    }

    // Notifications (no id) do not receive a JSON-RPC response
    if (!hasId) {
      return null;
    }

    const params =
      msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
        ? (msg.params as Record<string, unknown>)
        : {};

    switch (msg.method) {
      case "initialize": {
        const protocolVersion = negotiateProtocolVersion(params.protocolVersion);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: {
                listChanged: false,
              },
            },
            serverInfo: MCP_SERVER_INFO,
            instructions:
              "OrderedBy MCP server for declarative Discord server validation, inspection, planning, and reconciliation. Always run blueprint_validate, guild_doctor, and guild_plan before calling guild_apply.",
          },
        };
      }

      case "ping": {
        return {
          jsonrpc: "2.0",
          id,
          result: {},
        };
      }

      case "tools/list": {
        const tools = this.getVisibleTools().map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: tool.annotations,
        }));
        return {
          jsonrpc: "2.0",
          id,
          result: { tools },
        };
      }

      case "tools/call": {
        const toolName = params.name;
        if (typeof toolName !== "string" || !toolName) {
          return makeError(id, -32602, "Invalid params: 'name' must be a non-empty string");
        }

        const tool = this.tools.get(toolName);
        if (!tool) {
          return makeError(id, -32602, `Unknown tool: ${toolName}`);
        }

        if (this.ctx.readOnly && tool.mutating) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                {
                  type: "text",
                  text: `Tool "${toolName}" is disabled because the OrderedBy MCP server was started in --read-only mode.`,
                },
              ],
              isError: true,
            },
          };
        }

        const rawArgs =
          params.arguments &&
          typeof params.arguments === "object" &&
          !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};

        try {
          const data = await tool.handler(rawArgs, this.ctx);
          const serialized = redactSecrets(JSON.stringify(data, null, 2), this.ctx.env);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                {
                  type: "text",
                  text: serialized,
                },
              ],
              structuredContent: data,
              isError: false,
            },
          };
        } catch (err) {
          const rawErr = err instanceof Error ? err.message : String(err);
          const safeErr = redactSecrets(rawErr, this.ctx.env);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                {
                  type: "text",
                  text: `Error running ${toolName}: ${safeErr}`,
                },
              ],
              isError: true,
            },
          };
        }
      }

      default:
        return makeError(id, -32601, `Method not found: ${msg.method}`);
    }
  }

  public async serveStdio(
    input: Readable = process.stdin,
    output: Writable = process.stdout,
  ): Promise<void> {
    const rl = createInterface({
      input,
      crlfDelay: Infinity,
    });

    const writeResponse = (res: JsonRpcResponse) => {
      output.write(`${JSON.stringify(res)}\n`);
    };

    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (err) {
        writeResponse(
          makeError(
            null,
            -32700,
            `Parse error: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
        continue;
      }

      const response = await this.handleMessage(parsed);
      if (response) {
        writeResponse(response);
      }
    }
  }
}
