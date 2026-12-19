import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Avatar } from '../components/Avatar';
import { AlertIcon, PlusIcon, TrashIcon } from '../components/Icons';
import { Modal } from '../components/Modal';
import { TopBar } from '../components/TopBar';
import { useAuth } from '../context/auth-context';
import { api, errorMessage } from '../lib/api';
import { timeAgo } from '../lib/format';
import type { BoardSummary, BoardDetail } from '../lib/types';

export function BoardsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadBoards = useCallback(async () => {
    try {
      const res = await api<{ boards: BoardSummary[] }>('/api/boards');
      setBoards(res.boards);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBoards();
  }, [loadBoards]);

  const openCreate = () => {
    setName('');
    setDescription('');
    setCreateError(null);
    setCreateOpen(true);
  };

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const res = await api<{ board: BoardDetail }>('/api/boards', {
        method: 'POST',
        json: { name: trimmed, description: description.trim() || null },
      });
      setCreateOpen(false);
      navigate(`/boards/${res.board.id}`);
    } catch (err) {
      setCreateError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (board: BoardSummary) => {
    if (deletingId) return;
    const message =
      board._count.tasks > 0
        ? `Delete "${board.name}" and its ${board._count.tasks} task(s)? This cannot be undone.`
        : `Delete "${board.name}"? This cannot be undone.`;
    if (!window.confirm(message)) return;
    setDeletingId(board.id);
    try {
      await api(`/api/boards/${board.id}`, { method: 'DELETE' });
      setBoards((prev) => prev.filter((item) => item.id !== board.id));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="page">
      <TopBar />

      <main className="boards-main">
        <div className="page-heading">
          <div>
            <h1>Your boards</h1>
            <p className="muted">
              Plan work, invite agents, and keep humans and AI moving in the same direction.
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <PlusIcon size={16} />
            New board
          </button>
        </div>

        {error && (
          <div className="form-error" role="alert">
            <AlertIcon size={15} />
            {error}
          </div>
        )}

        {loading && (
          <div className="modal-state">
            <span className="spinner" />
            Loading boards…
          </div>
        )}

        {!loading && !error && boards.length === 0 && (
          <div className="empty-state">
            <div className="empty-icon">
              <PlusIcon size={22} />
            </div>
            <h2>No boards yet</h2>
            <p className="muted">
              Create your first board to start planning work with people and AI agents.
            </p>
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <PlusIcon size={16} />
              Create your first board
            </button>
          </div>
        )}

        {!loading && boards.length > 0 && (
          <div className="board-grid">
            {boards.map((board) => (
              <Link key={board.id} to={`/boards/${board.id}`} className="board-card">
                <div className="board-card-top">
                  <span className="board-card-badge" aria-hidden="true">
                    {board.name.slice(0, 1).toUpperCase()}
                  </span>
                  {user && board.ownerId === user.id && (
                    <button
                      type="button"
                      className="icon-btn icon-btn-xs board-delete"
                      aria-label={`Delete board ${board.name}`}
                      title="Delete board"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        void handleDelete(board);
                      }}
                      disabled={deletingId === board.id}
                    >
                      <TrashIcon size={14} />
                    </button>
                  )}
                </div>

                <h2>{board.name}</h2>
                <p className="board-card-desc">{board.description || 'No description'}</p>

                <div className="board-card-stats">
                  <span>
                    <strong>{board._count.tasks}</strong> tasks
                  </span>
                  <span>
                    <strong>{board._count.members}</strong> members
                  </span>
                  <span className="board-card-updated">Updated {timeAgo(board.updatedAt)}</span>
                </div>

                <div className="board-card-owner">
                  <Avatar name={board.owner.name} kind={board.owner.kind} size="xs" />
                  <span>{board.owner.name}</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </main>

      {createOpen && (
        <Modal title="Create a board" onClose={() => setCreateOpen(false)}>
          <form className="form" onSubmit={handleCreate}>
            <label>
              Board name
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Product launch"
                maxLength={100}
                autoFocus
                required
              />
            </label>
            <label>
              Description <span className="optional">(optional)</span>
              <textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="What is this board for?"
                rows={3}
                maxLength={500}
              />
            </label>
            {createError && (
              <div className="form-error" role="alert">
                <AlertIcon size={15} />
                {createError}
              </div>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setCreateOpen(false)}
                disabled={creating}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={!name.trim() || creating}>
                {creating ? 'Creating…' : 'Create board'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
