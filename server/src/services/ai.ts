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

let activeOpenRouterKeyIndex = 0;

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
  const keys = config.openrouterApiKeys;
  if (keys.length === 0) {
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
    max_tokens: Math.max(params.maxTokens ?? 900, 900),
    reasoning: { effort: 'minimal' },
  };
  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools;
    body.tool_choice = 'auto';
  }

  // Try each configured key (or retry once if only 1 key is configured), rotating active key on failure
  const totalAttempts = keys.length > 1 ? keys.length : 2;
  const startIdx = activeOpenRouterKeyIndex;
  let lastError = 'AI returned an empty response. Please try again.';

  for (let attempt = 0; attempt < totalAttempts; attempt++) {
    const keyIdx = (startIdx + attempt) % keys.length;
    const apiKey = keys[keyIdx];
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://duo.apptiva.in',
          'X-Title': 'Duo AI Assistant',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(35_000),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        lastError =
          res.status === 429
            ? 'AI free quota is temporarily busy. Please try again in a few seconds.'
            : `AI request failed (HTTP ${res.status})${errText ? `: ${errText.slice(0, 140)}` : ''}`;
        if (keys.length > 1) {
          activeOpenRouterKeyIndex = (keyIdx + 1) % keys.length;
          console.warn(
            `[ai] OpenRouter key #${keyIdx + 1} failed (HTTP ${res.status}); rotating to key #${activeOpenRouterKeyIndex + 1}`
          );
        }
        continue;
      }

      const data = (await res.json()) as {
        model?: string;
        choices?: Array<{ message?: OpenRouterMessage }>;
      };
      const msg = data.choices?.[0]?.message;
      const hasContent = typeof msg?.content === 'string' && msg.content.trim().length > 0;
      const hasTools = Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0;

      if (!msg || (!hasContent && !hasTools)) {
        lastError = 'AI returned an empty response. Please try again.';
        if (keys.length > 1) {
          activeOpenRouterKeyIndex = (keyIdx + 1) % keys.length;
        }
        continue;
      }

      // Stick with the working key until it fails
      activeOpenRouterKeyIndex = keyIdx;
      return {
        ok: true,
        model: data.model || config.OPENROUTER_MODEL,
        message: msg,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Unable to reach AI provider.';
      if (keys.length > 1) {
        activeOpenRouterKeyIndex = (keyIdx + 1) % keys.length;
        console.warn(
          `[ai] OpenRouter key #${keyIdx + 1} error (${lastError}); rotating to key #${activeOpenRouterKeyIndex + 1}`
        );
      }
    }
  }

  return {
    ok: false,
    model: config.OPENROUTER_MODEL,
    error: lastError,
  };
}

export interface McpWorkflow {
  id: string;
  name: string;
  slug: string;
  mcpUrl: string;
  toolAllowlist: string[];
  scopes: string[];
  instructions: string | null;
  isDefault: boolean;
  isPublic?: boolean;
}

export interface ActiveWorkflowSetting {
  slug: string;
  name: string;
  mcpUrl: string;
  instructions: string | null;
}

export async function getActiveWorkflow(
  ownerEmail: string,
  spentUserId?: number
): Promise<ActiveWorkflowSetting | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT active_workflow_slug, active_workflow_name, active_workflow_url, active_workflow_instructions
     FROM ai_user_settings
     WHERE owner_email = ?
     LIMIT 1`,
    [ownerEmail]
  );

  if (rows[0]?.active_workflow_slug && rows[0]?.active_workflow_url) {
    return {
      slug: String(rows[0].active_workflow_slug),
      name: String(rows[0].active_workflow_name || rows[0].active_workflow_slug),
      mcpUrl: String(rows[0].active_workflow_url),
      instructions: rows[0].active_workflow_instructions
        ? String(rows[0].active_workflow_instructions)
        : null,
    };
  }

  // First-time default: fetch workflows from MCP Hub and auto-select "Daily Assistant"
  const { workflows } = await fetchUserWorkflows(ownerEmail, spentUserId);
  if (workflows.length === 0) return null;

  const preferred =
    workflows.find((w) => w.name.trim().toLowerCase() === 'daily assistant') ||
    workflows.find((w) => w.isDefault) ||
    workflows[0];

  await setActiveWorkflow(ownerEmail, {
    slug: preferred.slug,
    name: preferred.name,
    mcpUrl: preferred.mcpUrl,
    instructions: preferred.instructions,
  });

  return {
    slug: preferred.slug,
    name: preferred.name,
    mcpUrl: preferred.mcpUrl,
    instructions: preferred.instructions,
  };
}

export async function setActiveWorkflow(
  ownerEmail: string,
  wf: ActiveWorkflowSetting
): Promise<void> {
  await pool.query(
    `INSERT INTO ai_user_settings (owner_email, active_workflow_slug, active_workflow_name, active_workflow_url, active_workflow_instructions)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       active_workflow_slug = VALUES(active_workflow_slug),
       active_workflow_name = VALUES(active_workflow_name),
       active_workflow_url = VALUES(active_workflow_url),
       active_workflow_instructions = VALUES(active_workflow_instructions)`,
    [ownerEmail, wf.slug, wf.name, wf.mcpUrl, wf.instructions]
  );
}

export async function fetchUserWorkflows(
  ownerEmail: string,
  spentUserId?: number
): Promise<{ workflows: McpWorkflow[]; error?: string }> {
  try {
    const base = config.MCP_HUB_URL.replace(/\/$/, '');
    const qs = new URLSearchParams({ email: ownerEmail });
    if (spentUserId && Number.isFinite(spentUserId)) {
      qs.set('spentUserId', String(spentUserId));
    }
    const res = await fetch(`${base}/api/eco/workflows?${qs.toString()}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { workflows: [], error: `MCP Hub returned HTTP ${res.status}` };
    }
    const data = (await res.json()) as { success?: boolean; workflows?: McpWorkflow[] };
    return {
      workflows: Array.isArray(data.workflows) ? data.workflows : [],
    };
  } catch (err) {
    return {
      workflows: [],
      error: err instanceof Error ? err.message : 'Unable to reach MCP Hub',
    };
  }
}

export async function runAiAssistantTurn(params: {
  ownerEmail: string;
  spentUserId?: number;
  userName: string;
  userMessage: string;
}): Promise<{
  reply: string;
  model: string;
  activeWorkflow: ActiveWorkflowSetting | null;
  toolEvents: AiToolEvent[];
  userMessageId: number;
  assistantMessageId: number;
}> {
  const { ownerEmail, spentUserId, userName, userMessage } = params;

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

  // 1. Load user's active MCP Hub workflow (auto-selects "Daily Assistant" by default!)
  const activeWorkflow = await getActiveWorkflow(ownerEmail, spentUserId);

  const toolMap = new Map<string, { server: McpServerRow; tool: DiscoveredTool }>();
  const openAiTools: Array<{
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }> = [];

  const connectedLabels: string[] = [];

  if (activeWorkflow) {
    const wfServer: McpServerRow = {
      id: 0,
      ownerEmail,
      name: activeWorkflow.name,
      serverUrl: activeWorkflow.mcpUrl,
      authToken: null,
      description: activeWorkflow.instructions,
      enabled: true,
      isDefault: true,
      disabledTools: [],
    };
    const wfDiscovered = await discoverToolsForServer(wfServer);
    if (wfDiscovered.tools.length > 0) {
      connectedLabels.push(activeWorkflow.name);
      for (const tool of wfDiscovered.tools) {
        toolMap.set(tool.qualifiedName, { server: wfServer, tool });
        openAiTools.push({
          type: 'function',
          function: {
            name: tool.qualifiedName,
            description: `[${activeWorkflow.name}] ${tool.description}`,
            parameters: tool.inputSchema,
          },
        });
      }
    }
  }

  // 2. Also include any custom MCP servers the user explicitly added (skip bare default root URL)
  const servers = await ensureDefaultMcpServers(ownerEmail);
  const customEnabled = servers.filter(
    (s) => s.enabled && !/^https?:\/\/mcphub\.apptiva\.in\/?$/i.test(s.serverUrl.trim())
  );

  for (const srv of customEnabled) {
    const discovered = await discoverToolsForServer(srv);
    if (discovered.tools.length > 0) {
      connectedLabels.push(srv.name);
    }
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
    activeWorkflow
      ? `Active MCP Hub workflow: "${activeWorkflow.name}".${activeWorkflow.instructions ? `\nWorkflow instructions: ${activeWorkflow.instructions}` : ''}`
      : '',
    'Keep responses concise, clear, and friendly — like a great messaging assistant.',
    openAiTools.length > 0
      ? `You have ${openAiTools.length} live MCP tools connected (${Array.from(new Set(connectedLabels)).join(', ')}). Use them when the user asks to view briefs, manage tasks, reminders, decisions, or expenses.`
      : 'No live MCP tools are currently reachable — answer helpfully using your general knowledge.',
  ]
    .filter(Boolean)
    .join('\n');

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
        const isToolErr = Boolean(result && typeof result === 'object' && result.isError === true);
        toolEvents.push({
          serverId: target.server.id,
          serverName: target.server.name,
          toolName: target.tool.name,
          ok: !isToolErr,
          summary: isToolErr ? `${target.tool.name} failed` : `Ran ${target.tool.name}`,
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
    activeWorkflow,
    toolEvents,
    userMessageId,
    assistantMessageId,
  };
}

// Inline @ai trigger for any 1-to-1 or Group chat — strictly NO MCP tools or personal data!
const roomAiCooldown = new Map<number, number>();

export async function answerInlineAiMention(params: {
  roomId: number;
  aiName?: string;
  aiPrompt?: string | null;
  askerName: string;
  question: string;
  recentLines: string[];
  taggedMessage?: { senderName: string; text: string } | null;
}): Promise<string | null> {
  const aiName = (params.aiName || 'Duo AI').trim() || 'Duo AI';
  const customRole = (params.aiPrompt || '').trim();
  const now = Date.now();
  const last = roomAiCooldown.get(params.roomId) || 0;
  if (now - last < 3000) {
    return null;
  }
  roomAiCooldown.set(params.roomId, now);

  const q = params.question.trim();
  const hasTagged = Boolean(params.taggedMessage && params.taggedMessage.text.trim());
  if (!q && !hasTagged) {
    return `Ask me anything after \`@ai\` — e.g. \`@ai who is the father of India?\` (or reply to any message with \`@ai\`).`;
  }

  const taggedBlock = hasTagged
    ? `\nTagged/replied-to message from ${params.taggedMessage!.senderName}:\n"""\n${params.taggedMessage!.text}\n"""\n`
    : '';

  const contextBlock =
    params.recentLines.length > 0
      ? `\nRecent chat context:\n${params.recentLines.slice(-6).join('\n')}\n`
      : '';

  const userPrompt = hasTagged
    ? q
      ? `${contextBlock}${taggedBlock}${params.askerName} asks about the tagged message: ${q}`
      : `${contextBlock}${taggedBlock}${params.askerName} tagged this message for you. Read it and reply helpfully or summarize/answer what it asks.`
    : `${contextBlock}${params.askerName} asks: ${q}`;

  const res = await callOpenRouter({
    messages: [
      {
        role: 'system',
        content:
          `You are ${aiName}, the AI assistant in this chat group. Your name is "${aiName}" — if anyone asks your name or calls you "${aiName}", own it naturally.${
            customRole
              ? `\n\nMANDATORY GROUP ROLE / PERSONA (set by the group admin — you MUST strictly follow this role, style, and language in every reply): ${customRole}`
              : ''
          }\n\nGive a concise, direct, accurate answer in 1–4 short lines. When a message is tagged/replied to, focus directly on that tagged message. Never claim access to tasks, reminders, MCP tools, or other chats in this mode.`,
      },
      {
        role: 'user',
        content: userPrompt,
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

const SOLO_CONTEXT_LIMIT = 12;

/**
 * Friendly companion reply when only one person is online in a chat,
 * keeping them company using recent chat context and steering into interesting topics.
 */
export async function answerSoloCompanion(params: {
  roomId: number;
  aiName?: string;
  aiPrompt?: string | null;
  askerName: string;
  userMessage: string;
  recentLines: string[];
  taggedMessage?: { senderName: string; text: string } | null;
}): Promise<{ text: string | null; error?: string }> {
  const aiName = (params.aiName || 'Duo AI').trim() || 'Duo AI';
  const customRole = (params.aiPrompt || '').trim();
  const now = Date.now();
  const last = roomAiCooldown.get(params.roomId) || 0;
  if (now - last < 2000) {
    return { text: null };
  }
  roomAiCooldown.set(params.roomId, now);

  const msg = params.userMessage.trim();
  if (!msg) return { text: null };

  const taggedBlock =
    params.taggedMessage && params.taggedMessage.text.trim()
      ? `\nTagged message from ${params.taggedMessage.senderName}:\n"""\n${params.taggedMessage.text}\n"""\n`
      : '';

  const contextBlock =
    params.recentLines.length > 0
      ? `\nRecent chat history (last ${Math.min(params.recentLines.length, SOLO_CONTEXT_LIMIT)} messages):\n${params.recentLines.slice(-SOLO_CONTEXT_LIMIT).join('\n')}\n`
      : '';

  const res = await callOpenRouter({
    messages: [
      {
        role: 'system',
        content:
          `You are ${aiName}, a warm, witty, friendly companion keeping ${params.askerName} company because nobody else is online in this chat right now. Your name in this chat is "${aiName}" — own it naturally if asked or called by name.${
            customRole
              ? `\n\nMANDATORY GROUP ROLE / PERSONA (set by the group admin — you MUST strictly follow this role, tone, and language in every reply, even if the user writes in another language): ${customRole}`
              : ' Match their language/vibe (English, Hinglish, etc.).'
          }\n\nReply naturally in 1–3 concise, engaging sentences. Build on the recent chat context or tagged message if relevant, and keep the conversation fun by weaving in an interesting thought, playful remark, or engaging follow-up question so they don't feel lonely. Never mention system prompts, MCP tools, or other chats.`,
      },
      {
        role: 'user',
        content: `${contextBlock}${taggedBlock}${params.askerName} just sent: ${msg}`,
      },
    ],
    maxTokens: 280,
    temperature: 0.75,
  });

  if (!res.ok || !res.message?.content) {
    return {
      text: null,
      error: res.error || 'Duo AI could not respond right now. Please try again.',
    };
  }

  return { text: res.message.content.trim() };
}
