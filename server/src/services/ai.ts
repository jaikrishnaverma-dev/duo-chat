import { RowDataPacket } from 'mysql2/promise';
import { config } from '../config/env.js';
import { pool } from '../db/pool.js';

export interface AiToolEvent {
  serverId: number;
  serverName: string;
  toolName: string;
  ok: boolean;
  summary: string;
}

export interface McpServerRow {
  id: number;
  ownerEmail: string;
  name: string;
  serverUrl: string;
  authToken: string | null;
  description: string | null;
  enabled: boolean;
  isDefault: boolean;
  disabledTools: string[];
}

export interface DiscoveredTool {
  serverId: number;
  serverName: string;
  name: string;
  qualifiedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  disabled: boolean;
}

interface OpenRouterMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

function parseJsonArray<T>(val: unknown): T[] {
  if (Array.isArray(val)) return val as T[];
  if (typeof val === 'string' && val.trim()) {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function mapServerRow(row: RowDataPacket): McpServerRow {
  return {
    id: Number(row.id),
    ownerEmail: String(row.owner_email),
    name: String(row.name),
    serverUrl: String(row.server_url),
    authToken: row.auth_token ? String(row.auth_token) : null,
    description: row.description ? String(row.description) : null,
    enabled: Boolean(row.enabled),
    isDefault: Boolean(row.is_default),
    disabledTools: parseJsonArray<string>(row.disabled_tools),
  };
}

export async function ensureDefaultMcpServers(ownerEmail: string): Promise<McpServerRow[]> {
  const [existing] = await pool.query<RowDataPacket[]>(
    'SELECT * FROM ai_mcp_servers WHERE owner_email = ? ORDER BY is_default DESC, id ASC',
    [ownerEmail]
  );

  if (existing.length === 0) {
    const mcpHubBase = config.MCP_HUB_URL.replace(/\/$/, '');
    await pool.query(
      `INSERT IGNORE INTO ai_mcp_servers (owner_email, name, server_url, description, enabled, is_default)
       VALUES (?, ?, ?, ?, 1, 1)`,
      [
        ownerEmail,
        'MCP Hub',
        mcpHubBase,
        'Tasks, reminders & daily brief from mcphub.apptiva.in (add your /mcp/<slug> URL to enable live tools)',
      ]
    );
    const [fresh] = await pool.query<RowDataPacket[]>(
      'SELECT * FROM ai_mcp_servers WHERE owner_email = ? ORDER BY is_default DESC, id ASC',
      [ownerEmail]
    );
    return fresh.map(mapServerRow);
  }

  return existing.map(mapServerRow);
}

/**
 * Parse Streamable HTTP MCP response (handles both JSON and text/event-stream SSE).
 */
async function parseMcpResponse(res: Response): Promise<Record<string, unknown>> {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  if (!text.trim()) return {};

  if (ct.includes('text/event-stream')) {
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (line.startsWith('data:')) {
        const payload = line.slice(5).trim();
        if (payload && payload !== '[DONE]') {
          return JSON.parse(payload) as Record<string, unknown>;
        }
      }
    }
    return {};
  }

  return JSON.parse(text) as Record<string, unknown>;
}

async function mcpRpc(
  server: McpServerRow,
  method: string,
  params: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (server.authToken) {
    headers.Authorization = server.authToken.toLowerCase().startsWith('bearer ')
      ? server.authToken
      : `Bearer ${server.authToken}`;
  }

  const res = await fetch(server.serverUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method,
      params,
    }),
    signal: AbortSignal.timeout(12_000),
  });

  if (!res.ok) {
    throw new Error(`MCP HTTP ${res.status}`);
  }

  const parsed = await parseMcpResponse(res);
  if (parsed.error && typeof parsed.error === 'object') {
    const msg = (parsed.error as { message?: string }).message || 'MCP error';
    throw new Error(msg);
  }
  return (parsed.result as Record<string, unknown>) || {};
}

export async function discoverToolsForServer(server: McpServerRow): Promise<{
  tools: DiscoveredTool[];
  error?: string;
}> {
  // If user kept bare MCP Hub root URL (not a /mcp/<slug> endpoint yet), probe public catalog gracefully
  const isBareMcpHub = /^https?:\/\/mcphub\.apptiva\.in\/?$/i.test(server.serverUrl.trim());
  if (isBareMcpHub) {
    return {
      tools: [],
      error:
        'Paste your personal MCP endpoint URL (e.g. https://mcphub.apptiva.in/mcp/<your-slug>) in settings to activate live tools.',
    };
  }

  try {
    const result = await mcpRpc(server, 'tools/list', {});
    const rawTools = Array.isArray(result.tools) ? result.tools : [];
    const disabledSet = new Set(server.disabledTools);

    const tools: DiscoveredTool[] = rawTools
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object' && typeof t.name === 'string'))
      .map((t) => {
        const name = String(t.name);
        const safePrefix = server.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 14) || 'mcp';
        const qualifiedName = `s${server.id}_${safePrefix}__${name}`.slice(0, 64);
        return {
          serverId: server.id,
          serverName: server.name,
          name,
          qualifiedName,
          description: typeof t.description === 'string' ? t.description : `Tool ${name} from ${server.name}`,
          inputSchema:
            t.inputSchema && typeof t.inputSchema === 'object'
              ? (t.inputSchema as Record<string, unknown>)
              : { type: 'object', properties: {} },
          disabled: disabledSet.has(name),
        };
      });

    return { tools };
  } catch (err) {
    return {
      tools: [],
      error: err instanceof Error ? err.message : 'Unable to reach MCP server',
    };
  }
}

export async function callOpenRouter(params: {
  messages: OpenRouterMessage[];
  tools?: Array<{
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }>;
  maxTokens?: number;
  temperature?: number;
}): Promise<{
  ok: boolean;
  model: string;
  message?: OpenRouterMessage;
  error?: string;
}> {
  if (!config.OPENROUTER_API_KEY) {
    return {
      ok: false,
      model: config.OPENROUTER_MODEL,
      error: 'AI is not configured yet (OPENROUTER_API_KEY missing on server).',
    };
  }

  const body: Record<string, unknown> = {
    model: config.OPENROUTER_MODEL || 'openrouter/free',
    messages: params.messages,
    temperature: params.temperature ?? 0.4,
  };
  if (params.maxTokens) body.max_tokens = params.maxTokens;
  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools;
    body.tool_choice = 'auto';
  }

  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.OPENROUTER_API_KEY}`,
        'HTTP-Referer': 'https://duo.apptiva.in',
        'X-Title': 'Duo AI Assistant',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(35_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 429) {
        return {
          ok: false,
          model: config.OPENROUTER_MODEL,
          error: 'AI free quota is temporarily busy. Please try again in a few seconds.',
        };
      }
      return {
        ok: false,
        model: config.OPENROUTER_MODEL,
        error: `AI request failed (HTTP ${res.status})${errText ? `: ${errText.slice(0, 140)}` : ''}`,
      };
    }

    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: OpenRouterMessage }>;
    };
    const msg = data.choices?.[0]?.message;
    if (!msg) {
      return {
        ok: false,
        model: data.model || config.OPENROUTER_MODEL,
        error: 'AI returned an empty response. Please try again.',
      };
    }

    return {
      ok: true,
      model: data.model || config.OPENROUTER_MODEL,
      message: msg,
    };
  } catch (err) {
    return {
      ok: false,
      model: config.OPENROUTER_MODEL,
      error: err instanceof Error ? err.message : 'Unable to reach AI provider.',
    };
  }
}

export async function runAiAssistantTurn(params: {
  ownerEmail: string;
  userName: string;
  userMessage: string;
}): Promise<{
  reply: string;
  model: string;
  toolEvents: AiToolEvent[];
  userMessageId: number;
  assistantMessageId: number;
}> {
  const { ownerEmail, userName, userMessage } = params;

  // Persist user message
  const [userInsert] = await pool.query(
    'INSERT INTO ai_messages (owner_email, role, content) VALUES (?, ?, ?)',
    [ownerEmail, 'user', userMessage]
  );
  const userMessageId = Number((userInsert as { insertId: number }).insertId);

  // Load recent history (last 18 turns for fast, relevant context)
  const [histRows] = await pool.query<RowDataPacket[]>(
    `SELECT role, content FROM ai_messages
     WHERE owner_email = ?
     ORDER BY id DESC
     LIMIT 18`,
    [ownerEmail]
  );
  const history: OpenRouterMessage[] = histRows
    .reverse()
    .map((r) => ({
      role: String(r.role) as 'user' | 'assistant',
      content: String(r.content),
    }));

  // Discover enabled MCP tools across user's enabled MCP servers
  const servers = await ensureDefaultMcpServers(ownerEmail);
  const enabledServers = servers.filter((s) => s.enabled);
  const toolMap = new Map<string, { server: McpServerRow; tool: DiscoveredTool }>();
  const openAiTools: Array<{
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }> = [];

  for (const srv of enabledServers) {
    const discovered = await discoverToolsForServer(srv);
    for (const tool of discovered.tools) {
      if (tool.disabled) continue;
      toolMap.set(tool.qualifiedName, { server: srv, tool });
      openAiTools.push({
        type: 'function',
        function: {
          name: tool.qualifiedName,
          description: `[${srv.name}] ${tool.description}`,
          parameters: tool.inputSchema,
        },
      });
    }
  }

  const systemPrompt = [
    `You are Duo AI, a helpful personal assistant inside the Duo chat app for ${userName} (${ownerEmail}).`,
    `Current date/time (IST): ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}.`,
    'Keep responses concise, clear, and friendly — like a great messaging assistant.',
    openAiTools.length > 0
      ? `You have ${openAiTools.length} live MCP tools connected (${Array.from(new Set(enabledServers.map((s) => s.name))).join(', ')}). Use them when the user asks to manage tasks, reminders, daily briefs, or expenses.`
      : 'No live MCP tool endpoint is connected yet — answer helpfully and mention that the user can paste their MCP Hub /mcp/<slug> URL in the gear icon to unlock tasks & reminders.',
  ].join('\n');

  const messages: OpenRouterMessage[] = [
    { role: 'system', content: systemPrompt },
    ...history,
  ];

  const toolEvents: AiToolEvent[] = [];
  let finalReply = '';
  let usedModel = config.OPENROUTER_MODEL;

  // Agentic tool-calling loop (up to 5 rounds)
  for (let round = 0; round < 5; round++) {
    const res = await callOpenRouter({
      messages,
      tools: openAiTools.length > 0 ? openAiTools : undefined,
      maxTokens: 900,
      temperature: 0.35,
    });
    usedModel = res.model;

    if (!res.ok || !res.message) {
      finalReply = res.error || 'Sorry, I could not generate a reply right now.';
      break;
    }

    const aiMsg = res.message;
    const calls = aiMsg.tool_calls;

    if (!calls || calls.length === 0) {
      finalReply = (aiMsg.content || '').trim() || 'Done!';
      break;
    }

    messages.push({
      role: 'assistant',
      content: aiMsg.content || null,
      tool_calls: calls,
    });

    for (const call of calls) {
      const target = toolMap.get(call.function.name);
      if (!target) {
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({ error: `Unknown tool: ${call.function.name}` }),
        });
        continue;
      }

      let args: Record<string, unknown> = {};
      try {
        args = call.function.arguments ? (JSON.parse(call.function.arguments) as Record<string, unknown>) : {};
      } catch {
        args = {};
      }

      try {
        const result = await mcpRpc(target.server, 'tools/call', {
          name: target.tool.name,
          arguments: args,
        });
        const textOut = JSON.stringify(result).slice(0, 3000);
        toolEvents.push({
          serverId: target.server.id,
          serverName: target.server.name,
          toolName: target.tool.name,
          ok: true,
          summary: `Ran ${target.tool.name}`,
        });
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: textOut,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Tool call failed';
        toolEvents.push({
          serverId: target.server.id,
          serverName: target.server.name,
          toolName: target.tool.name,
          ok: false,
          summary: msg.slice(0, 120),
        });
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({ error: msg }),
        });
      }
    }
  }

  if (!finalReply) {
    finalReply = 'Done! I finished running the requested tools.';
  }

  const [assistantInsert] = await pool.query(
    'INSERT INTO ai_messages (owner_email, role, content, model, tool_events) VALUES (?, ?, ?, ?, ?)',
    [
      ownerEmail,
      'assistant',
      finalReply,
      usedModel,
      toolEvents.length > 0 ? JSON.stringify(toolEvents) : null,
    ]
  );
  const assistantMessageId = Number((assistantInsert as { insertId: number }).insertId);

  return {
    reply: finalReply,
    model: usedModel,
    toolEvents,
    userMessageId,
    assistantMessageId,
  };
}

// Inline @ai trigger for any 1-to-1 or Group chat — strictly NO MCP tools or personal data!
const roomAiCooldown = new Map<number, number>();

export async function answerInlineAiMention(params: {
  roomId: number;
  askerName: string;
  question: string;
  recentLines: string[];
}): Promise<string | null> {
  const now = Date.now();
  const last = roomAiCooldown.get(params.roomId) || 0;
  if (now - last < 3000) {
    return null;
  }
  roomAiCooldown.set(params.roomId, now);

  const q = params.question.trim();
  if (!q) {
    return 'Ask me anything after `@ai` — e.g. `@ai who is the father of India?`';
  }

  const contextBlock =
    params.recentLines.length > 0
      ? `\nRecent chat context:\n${params.recentLines.slice(-6).join('\n')}\n`
      : '';

  const res = await callOpenRouter({
    messages: [
      {
        role: 'system',
        content:
          'You are Duo AI replying inside a chat message triggered by @ai. Give a concise, direct, accurate answer in 1–4 short lines. Do NOT pretend to have access to tasks, reminders, or MCP tools in this mode.',
      },
      {
        role: 'user',
        content: `${contextBlock}${params.askerName} asks: ${q}`,
      },
    ],
    maxTokens: 450,
    temperature: 0.4,
  });

  if (!res.ok || !res.message?.content) {
    return res.error || 'AI is temporarily unavailable. Try again shortly.';
  }

  return res.message.content.trim();
}
