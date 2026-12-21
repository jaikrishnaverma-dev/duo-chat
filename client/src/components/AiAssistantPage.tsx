import React, { useEffect, useRef, useState } from 'react';
import { ActiveWorkflow, api, AiChatMessage, AiMcpServer, AiMcpWorkflow, EcoUser } from '../lib/api';
import { ChevronLeftIcon, CloseIcon, SendIcon, TrashIcon } from './Icons';

interface AiAssistantPageProps {
  ecoUser: EcoUser | null;
  onBack: () => void;
}

const SUGGESTIONS = [
  'Show my daily brief',
  'Add a task: Call plumber tomorrow morning',
  'Set a reminder for 6 PM to check emails',
  'What can you help me organize?',
];

export function AiAssistantPage({ ecoUser, onBack }: AiAssistantPageProps) {
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // MCP Hub workflows (single active workflow at a time; Daily Assistant by default)
  const [mcpOpen, setMcpOpen] = useState(false);
  const [workflows, setWorkflows] = useState<AiMcpWorkflow[]>([]);
  const [activeWorkflow, setActiveWorkflow] = useState<ActiveWorkflow | null>(null);
  const [loadingWorkflows, setLoadingWorkflows] = useState(false);
  const [switchingSlug, setSwitchingSlug] = useState<string | null>(null);
  const [showCustomMcp, setShowCustomMcp] = useState(false);

  const [servers, setServers] = useState<AiMcpServer[]>([]);
  const [loadingServers, setLoadingServers] = useState(false);
  const [editingServerId, setEditingServerId] = useState<number | null>(null);
  const [editUrl, setEditUrl] = useState('');
  const [editToken, setEditToken] = useState('');

  // Add new MCP server form
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newToken, setNewToken] = useState('');
  const [savingMcp, setSavingMcp] = useState(false);

  const endRef = useRef<HTMLDivElement | null>(null);

  const loadWorkflows = async () => {
    if (!ecoUser) return;
    setLoadingWorkflows(true);
    try {
      const res = await api.getAiWorkflows();
      setWorkflows(res.workflows || []);
      setActiveWorkflow(res.activeWorkflow || null);
    } catch {
      // ignore
    } finally {
      setLoadingWorkflows(false);
    }
  };

  useEffect(() => {
    if (!ecoUser) {
      setLoading(false);
      return;
    }
    loadWorkflows();
    api
      .getAiMessages()
      .then((res) => setMessages(res.messages || []))
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load AI chat'))
      .finally(() => setLoading(false));
  }, [ecoUser]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const loadServers = async (discover = true) => {
    if (!ecoUser) return;
    setLoadingServers(true);
    try {
      const res = await api.getMcpServers(discover);
      setServers(res.servers || []);
    } catch {
      // ignore
    } finally {
      setLoadingServers(false);
    }
  };

  useEffect(() => {
    if (mcpOpen) {
      loadWorkflows();
      if (showCustomMcp) loadServers(true);
    }
  }, [mcpOpen, showCustomMcp]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSelectWorkflow = async (wf: AiMcpWorkflow) => {
    setSwitchingSlug(wf.slug);
    try {
      const res = await api.setActiveAiWorkflow({
        slug: wf.slug,
        name: wf.name,
        mcpUrl: wf.mcpUrl,
        instructions: wf.instructions,
      });
      setActiveWorkflow(res.activeWorkflow);
    } finally {
      setSwitchingSlug(null);
    }
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || sending || !ecoUser) return;
    setError(null);
    setInput('');
    setSending(true);

    const tempUser: AiChatMessage = {
      id: -Date.now(),
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, tempUser]);

    try {
      const res = await api.sendAiMessage(text);
      setMessages((prev) => [
        ...prev.map((m) => (m.id === tempUser.id ? { ...m, id: res.userMessageId } : m)),
        res.assistantMessage,
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI could not respond right now.');
    } finally {
      setSending(false);
    }
  };

  const handleClear = async () => {
    if (!window.confirm('Clear your Duo AI Assistant chat history?')) return;
    await api.clearAiMessages().catch(() => undefined);
    setMessages([]);
  };

  const toggleServerEnabled = async (srv: AiMcpServer) => {
    await api.updateMcpServer(srv.id, { enabled: !srv.enabled });
    await loadServers(true);
  };

  const toggleTool = async (srv: AiMcpServer, toolName: string) => {
    const disabled = new Set(srv.disabledTools);
    if (disabled.has(toolName)) disabled.delete(toolName);
    else disabled.add(toolName);
    await api.updateMcpServer(srv.id, { disabledTools: Array.from(disabled) });
    await loadServers(true);
  };

  const handleSaveServerEdit = async (id: number) => {
    setSavingMcp(true);
    try {
      await api.updateMcpServer(id, {
        serverUrl: editUrl.trim(),
        ...(editToken.trim() ? { authToken: editToken.trim() } : {}),
      });
      setEditingServerId(null);
      setEditToken('');
      await loadServers(true);
    } finally {
      setSavingMcp(false);
    }
  };

  const handleAddServer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newUrl.trim()) return;
    setSavingMcp(true);
    try {
      await api.addMcpServer({
        name: newName.trim(),
        serverUrl: newUrl.trim(),
        authToken: newToken.trim() || undefined,
      });
      setNewName('');
      setNewUrl('');
      setNewToken('');
      await loadServers(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add MCP server');
    } finally {
      setSavingMcp(false);
    }
  };

  const handleDeleteServer = async (srv: AiMcpServer) => {
    if (!window.confirm(`Remove MCP server "${srv.name}"?`)) return;
    await api.deleteMcpServer(srv.id);
    await loadServers(true);
  };

  const customServers = servers.filter(
    (s) => !/^https?:\/\/mcphub\.apptiva\.in\/?$/i.test(s.serverUrl.trim())
  );

  return (
    <div className="flex flex-col w-full max-w-2xl mx-auto h-full bg-surface-light dark:bg-surface-dark relative overflow-hidden">
      {/* Header matching Duo 1-to-1 Chat */}
      <header className="safe-top shrink-0 z-20 px-2.5 pb-2 border-b border-stone-200/80 dark:border-white/10 bg-surface-lightCard/90 dark:bg-surface-card/90 backdrop-blur-md flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to chats"
            className="min-w-[40px] min-h-[44px] rounded-full flex items-center justify-center text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
          >
            <ChevronLeftIcon className="w-5 h-5" />
          </button>

          <div className="relative w-10 h-10 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-white flex items-center justify-center text-lg shrink-0">
            ✨
            <span className="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-500 border-2 border-surface-lightCard dark:border-surface-card" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="font-semibold text-base leading-tight truncate">Duo AI</h1>
              <span className="px-1.5 py-0.5 rounded-md bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 text-[9px] font-bold uppercase tracking-wide shrink-0">
                AI + MCP
              </span>
            </div>
            <p className="text-xs text-stone-500 dark:text-stone-400 truncate">
              {sending
                ? 'Thinking...'
                : activeWorkflow
                  ? `Workflow: ${activeWorkflow.name}`
                  : 'Assistant · Daily Assistant & MCP Hub'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {ecoUser && (
            <>
              <button
                type="button"
                onClick={() => setMcpOpen(true)}
                className="max-w-[140px] truncate px-2.5 min-h-[36px] rounded-xl bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 text-xs font-semibold"
                title="Switch MCP Hub workflow"
              >
                {activeWorkflow ? activeWorkflow.name : 'Workflows'}
              </button>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={handleClear}
                  aria-label="Clear chat"
                  title="Clear history"
                  className="min-w-[38px] min-h-[38px] rounded-full flex items-center justify-center text-stone-500 hover:bg-red-500/10 hover:text-red-500"
                >
                  <TrashIcon className="w-4 h-4" />
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {/* Conversation Area */}
      <main className="flex-1 overflow-y-auto px-3 py-4 space-y-3">
        {!ecoUser ? (
          <div className="max-w-sm mx-auto mt-14 rounded-3xl bg-surface-lightCard dark:bg-surface-card border border-stone-200/80 dark:border-white/10 p-6 text-center space-y-3">
            <div className="text-3xl">✨</div>
            <h2 className="text-lg font-semibold">Meet Duo AI Assistant</h2>
            <p className="text-sm text-stone-500 dark:text-stone-400">
              Sign in with your Spent App account to chat with AI, organize reminders, and connect your MCP Hub tools.
            </p>
            <a
              href="/api/auth/eco/start?returnTo=/ai"
              className="w-full min-h-[44px] rounded-2xl bg-accent text-white text-sm font-semibold flex items-center justify-center"
            >
              Continue with Spent App
            </a>
          </div>
        ) : loading ? (
          <div className="text-center text-xs text-stone-500 py-8">Loading assistant...</div>
        ) : messages.length === 0 ? (
          <div className="max-w-md mx-auto mt-6 space-y-4">
            <div className="text-center space-y-1.5">
              <div className="text-3xl">✨</div>
              <h2 className="text-lg font-semibold">Your personal AI assistant</h2>
              <p className="text-xs text-stone-500 dark:text-stone-400">
                Manage tasks, reminders, daily brief &amp; custom MCP tools. Tip: in any 1-to-1 or group chat, type <strong>@ai your question</strong> for quick answers!
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => handleSend(s)}
                  className="text-left p-3 rounded-2xl bg-surface-lightCard dark:bg-surface-card border border-stone-200/80 dark:border-white/10 hover:border-indigo-400 text-xs font-medium transition-colors"
                >
                  {s}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setMcpOpen(true)}
              className="w-full py-2.5 rounded-2xl border border-dashed border-indigo-400/50 text-indigo-600 dark:text-indigo-300 text-xs font-semibold hover:bg-indigo-500/5"
            >
              ⚙️ Configure MCP Hub &amp; custom MCP servers
            </button>
          </div>
        ) : (
          messages.map((m) => {
            const isUser = m.role === 'user';
            return (
              <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[85%] rounded-[18px] px-3.5 py-2.5 text-[14.5px] leading-snug whitespace-pre-wrap break-words ${
                    isUser
                      ? 'bg-accent text-white rounded-br-[5px]'
                      : 'bg-surface-lightPartner dark:bg-surface-partner text-stone-900 dark:text-stone-100 rounded-bl-[5px] shadow-sm dark:shadow-none'
                  }`}
                >
                  {!isUser && m.toolEvents && m.toolEvents.length > 0 && (
                    <div className="flex flex-wrap gap-1 mb-2">
                      {m.toolEvents.map((ev, idx) => (
                        <span
                          key={idx}
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            ev.ok
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-red-500/15 text-red-600 dark:text-red-400'
                          }`}
                        >
                          {ev.ok ? '✓' : '⚠'} {ev.toolName}
                        </span>
                      ))}
                    </div>
                  )}
                  <div>{m.content}</div>
                  {!isUser && m.model && (
                    <div className="mt-1.5 text-[10px] text-stone-400 dark:text-stone-500">
                      {m.model}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {sending && (
          <div className="flex justify-start">
            <div className="rounded-[18px] rounded-bl-[5px] px-4 py-2.5 bg-surface-lightPartner dark:bg-surface-partner text-xs text-stone-500">
              Thinking…
            </div>
          </div>
        )}

        {error && (
          <div className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 rounded-xl px-3.5 py-2 text-center">
            {error}
          </div>
        )}
        <div ref={endRef} />
      </main>

      {/* Input Bar */}
      {ecoUser && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
          className="safe-bottom shrink-0 px-3 py-2.5 border-t border-stone-200/80 dark:border-white/10 bg-surface-lightCard/95 dark:bg-surface-card/95 backdrop-blur-md flex items-end gap-2"
        >
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Ask Duo AI anything..."
            className="flex-1 min-w-0 min-h-[44px] max-h-28 px-4 py-2.5 leading-5 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm resize-none overflow-y-auto focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            aria-label="Send message"
            className="w-11 h-11 rounded-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white flex items-center justify-center shrink-0 transition-colors"
          >
            <SendIcon className="w-5 h-5" />
          </button>
        </form>
      )}

      {/* MCP Servers & Tools Configuration Drawer */}
      {mcpOpen && (
        <div
          className="fixed inset-0 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 z-50"
          onClick={() => setMcpOpen(false)}
        >
          <div
            className="w-full sm:max-w-lg max-h-[88vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-surface-lightCard dark:bg-surface-card border border-stone-200 dark:border-white/10 overflow-hidden safe-bottom"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-stone-200/80 dark:border-white/10 flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold">MCP Hub Workflows</h2>
                <p className="text-xs text-stone-500 dark:text-stone-400">
                  Choose 1 active workflow at a time · Synced from mcphub.apptiva.in
                </p>
              </div>
              <button type="button" onClick={() => setMcpOpen(false)} className="p-1 text-stone-400">
                <CloseIcon className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {loadingWorkflows ? (
                <div className="text-xs text-center text-stone-500 py-4">
                  Loading workflows from MCP Hub...
                </div>
              ) : workflows.length === 0 ? (
                <div className="text-xs text-center text-stone-500 bg-stone-100 dark:bg-surface-elevated rounded-2xl p-4">
                  No workflows found from MCP Hub right now. Try refreshing in a moment.
                </div>
              ) : (
                <div className="space-y-2">
                  {workflows.map((wf) => {
                    const selected = activeWorkflow?.slug === wf.slug;
                    const busy = switchingSlug === wf.slug;
                    return (
                      <button
                        key={wf.slug}
                        type="button"
                        disabled={Boolean(switchingSlug)}
                        onClick={() => handleSelectWorkflow(wf)}
                        className={`w-full text-left rounded-2xl p-3.5 border transition-colors ${
                          selected
                            ? 'bg-indigo-500/12 border-indigo-500'
                            : 'bg-stone-100 dark:bg-surface-elevated border-transparent hover:border-indigo-400/50'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-sm font-semibold">{wf.name}</span>
                              {wf.isDefault && (
                                <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9px] font-bold uppercase">
                                  Default
                                </span>
                              )}
                              <span className="text-[10px] text-stone-500">
                                {wf.toolAllowlist.length} tools
                              </span>
                            </div>
                            {wf.instructions && (
                              <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-1 line-clamp-2">
                                {wf.instructions}
                              </p>
                            )}
                            {wf.toolAllowlist.length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-2">
                                {wf.toolAllowlist.slice(0, 5).map((t) => (
                                  <span
                                    key={t}
                                    className="px-1.5 py-0.5 rounded-md bg-black/5 dark:bg-white/10 font-mono text-[9px] text-stone-600 dark:text-stone-300"
                                  >
                                    {t}
                                  </span>
                                ))}
                                {wf.toolAllowlist.length > 5 && (
                                  <span className="px-1.5 py-0.5 text-[9px] text-stone-500">
                                    +{wf.toolAllowlist.length - 5} more
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                          <span
                            className={`mt-0.5 w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                              selected
                                ? 'border-indigo-600 bg-indigo-600 text-white'
                                : 'border-stone-300 dark:border-stone-600'
                            }`}
                          >
                            {busy ? (
                              <span className="text-[9px]">…</span>
                            ) : selected ? (
                              <span className="text-[11px] font-bold">✓</span>
                            ) : null}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Subtle Advanced Section: Custom MCP Servers */}
              <div className="pt-2 border-t border-stone-200/70 dark:border-white/10">
                <button
                  type="button"
                  onClick={() => setShowCustomMcp((v) => !v)}
                  className="text-xs font-semibold text-stone-500 hover:text-indigo-500"
                >
                  {showCustomMcp ? '▾ Hide custom MCP servers' : '▸ Advanced: Add custom MCP server'}
                </button>
              </div>

              {showCustomMcp && (
                <div className="space-y-3">
              {loadingServers ? (
                <div className="text-xs text-center text-stone-500 py-2">Loading custom servers...</div>
              ) : (
                customServers.map((srv) => (
                  <div
                    key={srv.id}
                    className="rounded-2xl bg-stone-100 dark:bg-surface-elevated p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold truncate">{srv.name}</div>
                        <div className="text-[11px] text-stone-500 truncate">{srv.serverUrl}</div>
                      </div>
                      <label className="flex items-center gap-1.5 text-xs font-medium shrink-0 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={srv.enabled}
                          onChange={() => toggleServerEnabled(srv)}
                          className="w-4 h-4 accent-indigo-600"
                        />
                        <span>{srv.enabled ? 'On' : 'Off'}</span>
                      </label>
                    </div>

                    {srv.statusError && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-500/10 rounded-xl px-2.5 py-1.5">
                        {srv.statusError}
                      </p>
                    )}

                    {editingServerId === srv.id ? (
                      <div className="space-y-2 pt-1">
                        <input
                          type="url"
                          value={editUrl}
                          onChange={(e) => setEditUrl(e.target.value)}
                          placeholder="https://mcphub.apptiva.in/mcp/your-slug"
                          className="w-full min-h-[38px] px-3 rounded-xl bg-white dark:bg-surface-card text-xs border border-stone-200 dark:border-white/10"
                        />
                        <input
                          type="password"
                          value={editToken}
                          onChange={(e) => setEditToken(e.target.value)}
                          placeholder="Optional Bearer token (leave blank to keep)"
                          className="w-full min-h-[38px] px-3 rounded-xl bg-white dark:bg-surface-card text-xs border border-stone-200 dark:border-white/10"
                        />
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={savingMcp}
                            onClick={() => handleSaveServerEdit(srv.id)}
                            className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-semibold"
                          >
                            Save &amp; Connect
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingServerId(null)}
                            className="px-3 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 text-xs"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingServerId(srv.id);
                            setEditUrl(srv.serverUrl);
                            setEditToken('');
                          }}
                          className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-300 hover:underline"
                        >
                          Configure URL / Token
                        </button>
                        {!srv.isDefault && (
                          <button
                            type="button"
                            onClick={() => handleDeleteServer(srv)}
                            className="text-[11px] font-semibold text-red-500 hover:underline ml-auto"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    )}

                    {/* Per-tool enable/disable toggles */}
                    {srv.tools.length > 0 && (
                      <div className="pt-2 border-t border-stone-200/70 dark:border-white/10 space-y-1.5">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">
                          Tools ({srv.tools.filter((t) => !t.disabled).length}/{srv.tools.length} enabled)
                        </div>
                        <div className="max-h-36 overflow-y-auto space-y-1">
                          {srv.tools.map((tool) => (
                            <label
                              key={tool.name}
                              className="flex items-start justify-between gap-2 text-xs px-2 py-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="font-mono text-[11px] font-semibold truncate">
                                  {tool.name}
                                </div>
                                <div className="text-[10px] text-stone-500 line-clamp-1">
                                  {tool.description}
                                </div>
                              </div>
                              <input
                                type="checkbox"
                                checked={!tool.disabled}
                                onChange={() => toggleTool(srv, tool.name)}
                                className="mt-0.5 accent-indigo-600 shrink-0"
                              />
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ))
              )}

              {/* Add Custom MCP Server */}
              <form
                onSubmit={handleAddServer}
                className="rounded-2xl border border-dashed border-stone-300 dark:border-white/15 p-3.5 space-y-2.5"
              >
                <div className="text-xs font-semibold">+ Add custom MCP server</div>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Server name (e.g. Spent App MCP)"
                  className="w-full min-h-[38px] px-3 rounded-xl bg-stone-100 dark:bg-surface-elevated text-xs"
                />
                <input
                  type="url"
                  required
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                  placeholder="https://mcphub.apptiva.in/mcp/<slug>"
                  className="w-full min-h-[38px] px-3 rounded-xl bg-stone-100 dark:bg-surface-elevated text-xs"
                />
                <input
                  type="password"
                  value={newToken}
                  onChange={(e) => setNewToken(e.target.value)}
                  placeholder="Bearer token (optional)"
                  className="w-full min-h-[38px] px-3 rounded-xl bg-stone-100 dark:bg-surface-elevated text-xs"
                />
                <button
                  type="submit"
                  disabled={savingMcp}
                  className="w-full min-h-[38px] rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold"
                >
                  Add MCP Server
                </button>
              </form>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
