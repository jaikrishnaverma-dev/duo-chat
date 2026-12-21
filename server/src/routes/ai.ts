import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/pool.js';
import { extractEcoUserFromCookies } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import {
  discoverToolsForServer,
  ensureDefaultMcpServers,
  fetchUserWorkflows,
  getActiveWorkflow,
  runAiAssistantTurn,
  setActiveWorkflow,
} from '../services/ai.js';

const setWorkflowSchema = z.object({
  slug: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(120),
  mcpUrl: z.string().trim().url().max(512),
  instructions: z.string().max(4000).nullable().optional(),
});

const chatSchema = z.object({
  message: z.string().trim().min(1, 'Message is required').max(4000),
});

const createServerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80),
  serverUrl: z.string().trim().url('Enter a valid http(s) URL').max(512),
  authToken: z.string().trim().max(512).optional().nullable(),
  description: z.string().trim().max(255).optional().nullable(),
});

const updateServerSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  serverUrl: z.string().trim().url().max(512).optional(),
  authToken: z.string().trim().max(512).optional().nullable(),
  description: z.string().trim().max(255).optional().nullable(),
  enabled: z.boolean().optional(),
  disabledTools: z.array(z.string()).optional(),
});

function setNoStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
}

function parseJsonVal<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === 'object') return raw as T;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export function createAiRouter(): Router {
  const router = Router();

  // Load AI Assistant conversation history
  router.get(
    '/messages',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App to use Duo AI Assistant.' });
        return;
      }

      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT id, role, content, model, tool_events, created_at
         FROM ai_messages
         WHERE owner_email = ?
         ORDER BY id ASC
         LIMIT 200`,
        [ecoUser.email]
      );

      res.json({
        messages: rows.map((r) => ({
          id: Number(r.id),
          role: String(r.role) as 'user' | 'assistant',
          content: String(r.content),
          model: r.model ? String(r.model) : null,
          toolEvents: parseJsonVal(r.tool_events, []),
          createdAt: new Date(r.created_at).toISOString(),
        })),
      });
    })
  );

  // List all MCP Hub workflows for the signed-in user (auto-selects Daily Assistant by default)
  router.get(
    '/workflows',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App.' });
        return;
      }

      const [{ workflows, error }, active] = await Promise.all([
        fetchUserWorkflows(ecoUser.email, ecoUser.spentUserId),
        getActiveWorkflow(ecoUser.email, ecoUser.spentUserId),
      ]);

      res.json({
        workflows,
        activeWorkflow: active,
        activeSlug: active?.slug ?? null,
        error,
      });
    })
  );

  // Switch the single active MCP Hub workflow (one workflow active at a time)
  router.put(
    '/workflows/active',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App.' });
        return;
      }

      const parsed = setWorkflowSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid workflow' });
        return;
      }

      await setActiveWorkflow(ecoUser.email, {
        slug: parsed.data.slug,
        name: parsed.data.name,
        mcpUrl: parsed.data.mcpUrl,
        instructions: parsed.data.instructions ?? null,
      });

      res.json({
        ok: true,
        activeWorkflow: {
          slug: parsed.data.slug,
          name: parsed.data.name,
          mcpUrl: parsed.data.mcpUrl,
          instructions: parsed.data.instructions ?? null,
        },
      });
    })
  );

  // Send a message to Duo AI Assistant (with active MCP Hub workflow + tool calling!)
  router.post(
    '/chat',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App to use Duo AI Assistant.' });
        return;
      }

      const parsed = chatSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid message' });
        return;
      }

      const result = await runAiAssistantTurn({
        ownerEmail: ecoUser.email,
        spentUserId: ecoUser.spentUserId,
        userName: ecoUser.name,
        userMessage: parsed.data.message,
      });

      res.json({
        ok: true,
        userMessageId: result.userMessageId,
        activeWorkflow: result.activeWorkflow,
        assistantMessage: {
          id: result.assistantMessageId,
          role: 'assistant',
          content: result.reply,
          model: result.model,
          toolEvents: result.toolEvents,
          createdAt: new Date().toISOString(),
        },
      });
    })
  );

  // Clear AI Assistant conversation history
  router.delete(
    '/messages',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      await pool.query('DELETE FROM ai_messages WHERE owner_email = ?', [ecoUser.email]);
      res.json({ ok: true });
    })
  );

  // List configured MCP servers (with optional live tool discovery via ?discover=1)
  router.get(
    '/mcp-servers',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App.' });
        return;
      }

      const discover = req.query.discover === '1';
      const servers = await ensureDefaultMcpServers(ecoUser.email);

      const out = await Promise.all(
        servers.map(async (srv) => {
          let tools: Array<{
            name: string;
            description: string;
            disabled: boolean;
          }> = [];
          let statusError: string | undefined;

          if (discover && srv.enabled) {
            const d = await discoverToolsForServer(srv);
            tools = d.tools.map((t) => ({
              name: t.name,
              description: t.description,
              disabled: t.disabled,
            }));
            statusError = d.error;
          }

          return {
            id: srv.id,
            name: srv.name,
            serverUrl: srv.serverUrl,
            hasAuthToken: Boolean(srv.authToken),
            description: srv.description,
            enabled: srv.enabled,
            isDefault: srv.isDefault,
            disabledTools: srv.disabledTools,
            tools,
            statusError,
          };
        })
      );

      res.json({ servers: out });
    })
  );

  // Add a custom MCP server
  router.post(
    '/mcp-servers',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App.' });
        return;
      }

      const parsed = createServerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid server config' });
        return;
      }

      const { name, serverUrl, authToken, description } = parsed.data;
      if (!/^https?:\/\//i.test(serverUrl)) {
        res.status(400).json({ error: 'Only http:// or https:// MCP URLs are supported.' });
        return;
      }

      const [result] = await pool.query<ResultSetHeader>(
        `INSERT INTO ai_mcp_servers (owner_email, name, server_url, auth_token, description, enabled, is_default)
         VALUES (?, ?, ?, ?, ?, 1, 0)
         ON DUPLICATE KEY UPDATE
           name = VALUES(name),
           auth_token = COALESCE(VALUES(auth_token), auth_token),
           description = VALUES(description),
           enabled = 1`,
        [ecoUser.email, name, serverUrl, authToken || null, description || null]
      );

      res.status(201).json({ ok: true, id: result.insertId });
    })
  );

  // Update / enable / disable an MCP server or individual tools
  router.patch(
    '/mcp-servers/:id',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App.' });
        return;
      }
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid server ID' });
        return;
      }

      const parsed = updateServerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update' });
        return;
      }

      const data = parsed.data;
      const fields: string[] = [];
      const values: unknown[] = [];

      if (data.name !== undefined) {
        fields.push('name = ?');
        values.push(data.name);
      }
      if (data.serverUrl !== undefined) {
        fields.push('server_url = ?');
        values.push(data.serverUrl);
      }
      if (data.authToken !== undefined) {
        fields.push('auth_token = ?');
        values.push(data.authToken || null);
      }
      if (data.description !== undefined) {
        fields.push('description = ?');
        values.push(data.description || null);
      }
      if (data.enabled !== undefined) {
        fields.push('enabled = ?');
        values.push(data.enabled ? 1 : 0);
      }
      if (data.disabledTools !== undefined) {
        fields.push('disabled_tools = ?');
        values.push(JSON.stringify(data.disabledTools));
      }

      if (fields.length === 0) {
        res.json({ ok: true });
        return;
      }

      values.push(id, ecoUser.email);
      await pool.query(
        `UPDATE ai_mcp_servers SET ${fields.join(', ')} WHERE id = ? AND owner_email = ?`,
        values
      );

      res.json({ ok: true });
    })
  );

  // Delete an MCP server
  router.delete(
    '/mcp-servers/:id',
    asyncHandler(async (req: Request, res: Response) => {
      setNoStore(res);
      const ecoUser = extractEcoUserFromCookies(req.cookies);
      if (!ecoUser) {
        res.status(401).json({ error: 'Please sign in with Spent App.' });
        return;
      }
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid server ID' });
        return;
      }
      await pool.query('DELETE FROM ai_mcp_servers WHERE id = ? AND owner_email = ?', [
        id,
        ecoUser.email,
      ]);
      res.json({ ok: true });
    })
  );

  return router;
}
