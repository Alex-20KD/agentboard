import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';

import { api, API_BASE, errorMessage } from '../lib/api';
import { timeAgo } from '../lib/format';
import type { BoardAgent } from '../lib/types';
import { Avatar } from './Avatar';
import { AlertIcon, CheckIcon, CopyIcon, SparklesIcon } from './Icons';
import { Modal } from './Modal';

interface ConnectAgentModalProps {
  boardId: string;
  onClose: () => void;
  onBoardChanged: () => void;
}

const CLIENT_TABS = [
  { id: 'claude-code', label: 'Claude Code', hint: 'Run this command in your terminal.' },
  {
    id: 'opencode',
    label: 'OpenCode',
    hint: 'Merge this into ~/.config/opencode/opencode.json (or opencode.json in your project), then run /reload.',
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    hint: 'Merge the agentboard entry into ~/.gemini/config/mcp_config.json (or .agents/mcp_config.json in a workspace), then restart the MCP server.',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    hint: 'Merge this into ~/.cursor/mcp.json or .cursor/mcp.json in a project.',
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    hint: 'Add this to ~/.codex/config.toml and set AGENTBOARD_API_TOKEN to the token above before launching Codex.',
  },
  { id: 'vscode', label: 'VS Code', hint: 'Add this to .vscode/mcp.json in your project.' },
  {
    id: 'other',
    label: 'Other client',
    hint: 'For Claude Desktop or other clients without a native tab that only support stdio servers, using the mcp-remote bridge.',
  },
] as const;

type ClientId = (typeof CLIENT_TABS)[number]['id'];

interface IssuedToken {
  agentId: string;
  agentName: string;
  token: string;
}

function snippetFor(client: ClientId, endpoint: string, token: string): string {
  const authorization = `Bearer ${token}`;

  switch (client) {
    case 'claude-code':
      return `claude mcp add --transport http agentboard ${endpoint} \\\n  --header "Authorization: ${authorization}"`;
    case 'opencode':
      return JSON.stringify(
        {
          $schema: 'https://opencode.ai/config.json',
          mcp: {
            servers: {
              agentboard: {
                type: 'remote',
                url: endpoint,
                oauth: false,
                headers: { Authorization: authorization },
              },
            },
          },
        },
        null,
        2,
      );
    case 'antigravity':
      return JSON.stringify(
        {
          mcpServers: {
            agentboard: {
              serverUrl: endpoint,
              headers: { Authorization: authorization },
            },
          },
        },
        null,
        2,
      );
    case 'cursor':
      return JSON.stringify(
        {
          mcpServers: {
            agentboard: { url: endpoint, headers: { Authorization: authorization } },
          },
        },
        null,
        2,
      );
    case 'codex':
      return `[mcp_servers.agentboard]\nurl = "${endpoint}"\nbearer_token_env_var = "AGENTBOARD_API_TOKEN"`;
    case 'vscode':
      return JSON.stringify(
        {
          servers: {
            agentboard: { type: 'http', url: endpoint, headers: { Authorization: authorization } },
          },
        },
        null,
        2,
      );
    case 'other':
      return JSON.stringify(
        {
          mcpServers: {
            agentboard: {
              command: 'npx',
              args: ['-y', 'mcp-remote', endpoint, '--header', `Authorization: ${authorization}`],
            },
          },
        },
        null,
        2,
      );
  }
}

export function ConnectAgentModal({ boardId, onClose, onBoardChanged }: ConnectAgentModalProps) {
  const [agents, setAgents] = useState<BoardAgent[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [agentsError, setAgentsError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuedToken | null>(null);
  const [client, setClient] = useState<ClientId>('claude-code');
  const [copied, setCopied] = useState<string | null>(null);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const endpoint = useMemo(() => {
    const base = API_BASE
      ? new URL(API_BASE, window.location.origin).toString()
      : window.location.origin;
    return `${base.replace(/\/+$/, '')}/mcp`;
  }, []);

  const loadAgents = useCallback(async () => {
    try {
      const res = await api<{ agents: BoardAgent[] }>(`/api/boards/${boardId}/agents`);
      setAgents(res.agents);
      setAgentsError(null);
    } catch (err) {
      setAgentsError(errorMessage(err));
    } finally {
      setAgentsLoading(false);
    }
  }, [boardId]);

  useEffect(() => {
    void loadAgents();
  }, [loadAgents]);

  const activeTab = CLIENT_TABS.find((tab) => tab.id === client) ?? CLIENT_TABS[0];
  const snippet = issued ? snippetFor(client, endpoint, issued.token) : '';

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => {
        setCopied((current) => (current === key ? null : current));
      }, 1800);
    } catch {
      setActionError('Could not copy to the clipboard. Select the text and copy it manually.');
    }
  };

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || creating) return;

    setCreating(true);
    setCreateError(null);
    setActionError(null);
    try {
      const res = await api<{ agent: BoardAgent; token: string }>(
        `/api/boards/${boardId}/agents`,
        { method: 'POST', json: { name: trimmed } },
      );
      setIssued({ agentId: res.agent.id, agentName: res.agent.name, token: res.token });
      setCopied(null);
      setName('');
      await loadAgents();
      onBoardChanged();
    } catch (err) {
      setCreateError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const handleRotate = async (agent: BoardAgent) => {
    setBusyId(agent.id);
    setActionError(null);
    try {
      const res = await api<{ agent: BoardAgent; token: string }>(
        `/api/boards/${boardId}/agents/${agent.id}/token`,
        { method: 'POST' },
      );
      setIssued({ agentId: agent.id, agentName: agent.name, token: res.token });
      setCopied(null);
      onBoardChanged();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (agent: BoardAgent) => {
    setBusyId(agent.id);
    setActionError(null);
    try {
      await api(`/api/boards/${boardId}/agents/${agent.id}`, { method: 'DELETE' });
      if (issued?.agentId === agent.id) setIssued(null);
      setConfirmRemove(null);
      await loadAgents();
      onBoardChanged();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const footer = (
    <div className="modal-actions">
      {issued ? (
        <>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setIssued(null)}
          >
            Connect another agent
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            Done
          </button>
        </>
      ) : (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
          Close
        </button>
      )}
    </div>
  );

  return (
    <Modal title="Connect an AI agent" onClose={onClose} wide footer={footer}>
      <div className="connect-agent">
        <p className="connect-intro">
          Create an agent identity for this board, then connect the AI client you already use over
          MCP. Agents are real board members: they can be assigned tasks, claim leases, post
          comments and show up live on the board.
        </p>

        {issued ? (
          <>
            <section className="agent-token-panel">
              <div className="agent-token-title">
                <span className="agent-token-icon">
                  <SparklesIcon size={16} />
                </span>
                <div>
                  <strong>Token for {issued.agentName}</strong>
                  <p>Copy it now. It is shown only once; rotate it later if you lose it.</p>
                </div>
              </div>
              <div className="agent-token-row">
                <code>{issued.token}</code>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void copyText(issued.token, 'token')}
                >
                  {copied === 'token' ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                  {copied === 'token' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </section>

            <section className="connect-section">
              <h3 className="connect-heading">Add it to your AI client</h3>
              <div className="client-tabs" role="tablist" aria-label="AI client">
                {CLIENT_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={client === tab.id}
                    className={`client-tab${client === tab.id ? ' is-active' : ''}`}
                    onClick={() => setClient(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <p className="connect-hint">{activeTab.hint}</p>
              <div className="snippet-box">
                <div className="snippet-head">
                  <span>
                    Endpoint: <code>{endpoint}</code>
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void copyText(snippet, 'snippet')}
                  >
                    {copied === 'snippet' ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                    {copied === 'snippet' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre>
                  <code>{snippet}</code>
                </pre>
              </div>
              <p className="connect-note">
                Once connected, ask your AI to check the board, claim a task, post progress and
                release it when done.
              </p>
            </section>
          </>
        ) : (
          <form className="form connect-form" onSubmit={handleCreate}>
            <label>
              Agent name
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Claude Code, Cursor Agent…"
                maxLength={60}
                required
              />
            </label>
            <button type="submit" className="btn btn-primary" disabled={creating}>
              <SparklesIcon size={15} />
              {creating ? 'Creating…' : 'Create agent & generate token'}
            </button>
          </form>
        )}

        {createError && (
          <div className="form-error" role="alert">
            <AlertIcon size={15} />
            {createError}
          </div>
        )}

        <section className="connect-section">
          <h3 className="connect-heading">Agents on this board</h3>
          {agentsError && (
            <div className="form-error" role="alert">
              <AlertIcon size={15} />
              {agentsError}
            </div>
          )}
          {agentsLoading && (
            <div className="modal-state">
              <span className="spinner" />
              Loading agents…
            </div>
          )}
          {!agentsLoading && !agentsError && agents.length === 0 && (
            <p className="muted small connect-empty">
              No AI agents yet. Create one above to get its API token.
            </p>
          )}
          {agents.length > 0 && (
            <ul className="agent-list">
              {agents.map((agent) => (
                <li key={agent.id} className="agent-row">
                  <div className="agent-row-main">
                    <Avatar name={agent.name} kind="AGENT" size="sm" />
                    <div>
                      <strong>{agent.name}</strong>
                      <span className="agent-row-meta">Connected {timeAgo(agent.joinedAt)}</span>
                    </div>
                  </div>
                  {confirmRemove === agent.id ? (
                    <div className="agent-row-actions">
                      <span className="agent-row-meta">Revoke its token and remove it?</span>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={busyId === agent.id}
                        onClick={() => void handleRemove(agent)}
                      >
                        {busyId === agent.id ? 'Removing…' : 'Remove'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setConfirmRemove(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="agent-row-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busyId === agent.id}
                        onClick={() => void handleRotate(agent)}
                      >
                        New token
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-ghost btn-sm"
                        disabled={busyId === agent.id}
                        onClick={() => setConfirmRemove(agent.id)}
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {actionError && (
          <div className="form-error" role="alert">
            <AlertIcon size={15} />
            {actionError}
          </div>
        )}
      </div>
    </Modal>
  );
}
