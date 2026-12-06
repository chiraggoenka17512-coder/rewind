import { RewindClient } from '../typescript/rewindClient.ts';

/**
 * LangGraph / LangChain DynamicStructuredTool-compatible adapter.
 * Drop these directly into `createReactAgent({ llm, tools: await createRewindLangGraphTools(client) })`
 * without rewriting your existing graph or prompt logic.
 */
export async function createRewindLangGraphTools(
  client: RewindClient,
  options?: { leaseId?: string },
) {
  const state = await client.getState();
  return state.tools.map((tool) => ({
    name: tool.name,
    description: `[Rewind ${tool.effectClass}] ${tool.description}`,
    schema: tool.inputSchema,
    async invoke(args: Record<string, unknown>) {
      const res = await client.callTool(tool.name, args, {
        idempotencyKey: RewindClient.generateIdempotencyKey(tool.name),
        leaseId: options?.leaseId,
      });
      return JSON.stringify({
        checkpointId: res.result.checkpoint.id,
        status: res.result.checkpoint.action.status,
        output: res.result.checkpoint.action.output,
        error: res.result.errorReason,
      });
    },
  }));
}

/**
 * Vercel AI SDK (`generateText({ model, tools })`) drop-in adapter.
 * Wraps every Rewind gateway tool with automatic idempotency keys and checkpoint tracking.
 */
export async function createRewindVercelTools(
  client: RewindClient,
  options?: { leaseId?: string },
) {
  const state = await client.getState();
  const toolMap: Record<
    string,
    {
      description: string;
      inputSchema: Record<string, unknown>;
      execute: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
    }
  > = {};

  for (const tool of state.tools) {
    toolMap[tool.name] = {
      description: `[Rewind ${tool.effectClass}] ${tool.description}`,
      inputSchema: tool.inputSchema,
      execute: async (args: Record<string, unknown>) => {
        const res = await client.callTool(tool.name, args, {
          idempotencyKey: RewindClient.generateIdempotencyKey(tool.name),
          leaseId: options?.leaseId,
        });
        return {
          checkpointId: res.result.checkpoint.id,
          status: res.result.checkpoint.action.status,
          output: res.result.checkpoint.action.output ?? {},
          error: res.result.errorReason,
        };
      },
    };
  }
  return toolMap;
}
