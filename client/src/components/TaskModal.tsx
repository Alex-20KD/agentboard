import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';

import { api, errorMessage } from '../lib/api';
import { formatDateTime, isLockActive, PRIORITY_LABELS, PRIORITY_ORDER, timeAgo } from '../lib/format';
import type { BoardDetail, Comment, Priority, Task, TaskDetail } from '../lib/types';
import { Avatar } from './Avatar';
import { AlertIcon, LockIcon, SendIcon, TrashIcon } from './Icons';
import { Modal } from './Modal';

interface TaskModalProps {
  taskId: string;
  board: BoardDetail;
  onClose: () => void;
  onTaskUpdated: (task: Task) => void;
  onTaskDeleted: (taskId: string) => void;
  onCommentAdded: (taskId: string) => void;
}

interface FormState {
  title: string;
  description: string;
  priority: Priority;
  assigneeId: string;
}

export function TaskModal({
  taskId,
  board,
  onClose,
  onTaskUpdated,
  onTaskDeleted,
  onCommentAdded,
}: TaskModalProps) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setDetail(null);
    setForm(null);
    setConfirmDelete(false);
    setSaved(false);
    setFormError(null);
    setCommentError(null);
    setCommentText('');

    api<{ task: TaskDetail }>(`/api/tasks/${taskId}`)
      .then((res) => {
        if (cancelled) return;
        const task = res.task;
        setDetail(task);
        setForm({
          title: task.title,
          description: task.description ?? '',
          priority: task.priority,
          assigneeId: task.assigneeId ?? '',
        });
      })
      .catch((err) => {
        if (!cancelled) setLoadError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [taskId]);

  const dirty =
    detail !== null &&
    form !== null &&
    (form.title !== detail.title ||
      form.description !== (detail.description ?? '') ||
      form.priority !== detail.priority ||
      form.assigneeId !== (detail.assigneeId ?? ''));

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (!form || !detail || saving) return;
    const title = form.title.trim();
    if (!title) {
      setFormError('Title cannot be empty');
      return;
    }

    setSaving(true);
    setFormError(null);
    setSaved(false);
    try {
      const res = await api<{ task: Task }>(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        json: {
          title,
          description: form.description.trim() ? form.description.trim() : null,
          priority: form.priority,
          assigneeId: form.assigneeId || null,
        },
      });
      const updated = res.task;
      setDetail((prev) => (prev ? { ...prev, ...updated, comments: prev.comments } : prev));
      setForm({
        title: updated.title,
        description: updated.description ?? '',
        priority: updated.priority,
        assigneeId: updated.assigneeId ?? '',
      });
      onTaskUpdated(updated);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    setFormError(null);
    try {
      await api(`/api/tasks/${taskId}`, { method: 'DELETE' });
      onTaskDeleted(taskId);
    } catch (err) {
      setFormError(errorMessage(err));
      setDeleting(false);
    }
  };

  const handleComment = async (event?: FormEvent) => {
    event?.preventDefault();
    const body = commentText.trim();
    if (!body || postingComment) return;
    setPostingComment(true);
    setCommentError(null);
    try {
      const res = await api<{ comment: Comment }>(`/api/tasks/${taskId}/comments`, {
        method: 'POST',
        json: { body },
      });
      setDetail((prev) =>
        prev ? { ...prev, comments: [...prev.comments, res.comment] } : prev,
      );
      setCommentText('');
      onCommentAdded(taskId);
    } catch (err) {
      setCommentError(errorMessage(err));
    } finally {
      setPostingComment(false);
    }
  };

  const handleCommentKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void handleComment();
    }
  };

  const locked = detail && detail.lockedBy && isLockActive(detail.lockExpiresAt) ? detail.lockedBy : null;

  return (
    <Modal
      title="Task details"
      onClose={onClose}
      wide
      footer={
        detail && form ? (
          <div className="task-modal-footer">
            <div className="footer-left">
              {confirmDelete ? (
                <div className="confirm-delete">
                  <span>Delete permanently?</span>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => void handleDelete()}
                    disabled={deleting}
                  >
                    {deleting ? 'Deleting…' : 'Delete task'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setConfirmDelete(false)}
                    disabled={deleting}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn-danger-ghost btn-sm"
                  onClick={() => setConfirmDelete(true)}
                >
                  <TrashIcon size={14} />
                  Delete
                </button>
              )}
            </div>
            <div className="footer-right">
              {saved && <span className="saved-label">Saved</span>}
              <button
                type="submit"
                form="task-form"
                className="btn btn-primary"
                disabled={!dirty || saving || !form.title.trim()}
              >
                {saving ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </div>
        ) : undefined
      }
    >
      {loading && (
        <div className="modal-state">
          <span className="spinner" />
          Loading task…
        </div>
      )}

      {!loading && loadError && (
        <div className="form-error" role="alert">
          <AlertIcon size={15} />
          {loadError}
        </div>
      )}

      {!loading && detail && form && (
        <div className="task-modal-content">
          {locked && detail.lockExpiresAt && (
            <div className="lock-banner">
              <LockIcon size={15} />
              <span>
                Claimed by <strong>{locked.name}</strong>
                {locked.kind === 'AGENT' ? ' (AI agent)' : ''} · lease until{' '}
                {formatDateTime(detail.lockExpiresAt)}
              </span>
            </div>
          )}

          <form id="task-form" className="form" onSubmit={handleSave}>
            <label>
              Title
              <input
                value={form.title}
                onChange={(event) => setForm({ ...form, title: event.target.value })}
                maxLength={200}
                required
              />
            </label>

            <label>
              Description
              <textarea
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
                rows={4}
                maxLength={5000}
                placeholder="Add more context for whoever picks this up…"
              />
            </label>

            <div className="form-row">
              <label>
                Priority
                <select
                  value={form.priority}
                  onChange={(event) => setForm({ ...form, priority: event.target.value as Priority })}
                >
                  {PRIORITY_ORDER.map((priority) => (
                    <option key={priority} value={priority}>
                      {PRIORITY_LABELS[priority]}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Assignee
                <select
                  value={form.assigneeId}
                  onChange={(event) => setForm({ ...form, assigneeId: event.target.value })}
                >
                  <option value="">Unassigned</option>
                  {board.members.map((member) => (
                    <option key={member.userId} value={member.userId}>
                      {member.user.name}
                      {member.user.kind === 'AGENT' ? ' (AI agent)' : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {formError && (
              <div className="form-error" role="alert">
                <AlertIcon size={15} />
                {formError}
              </div>
            )}
          </form>

          <section className="comments">
            <h3>
              Comments <span className="count-pill">{detail.comments.length}</span>
            </h3>

            {detail.comments.length === 0 ? (
              <p className="muted small">No comments yet. Leave context for the next person or agent.</p>
            ) : (
              <ul className="comment-list">
                {detail.comments.map((comment) => (
                  <li key={comment.id} className="comment">
                    <Avatar name={comment.author.name} kind={comment.author.kind} size="sm" />
                    <div className="comment-body">
                      <div className="comment-meta">
                        <strong>{comment.author.name}</strong>
                        {comment.author.kind === 'AGENT' && <span className="tag tag-agent">AI</span>}
                        <span className="comment-time">{timeAgo(comment.createdAt)}</span>
                      </div>
                      <p>{comment.body}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <form className="comment-form" onSubmit={handleComment}>
              <textarea
                value={commentText}
                onChange={(event) => setCommentText(event.target.value)}
                onKeyDown={handleCommentKeyDown}
                placeholder="Write a comment… (Enter to send, Shift+Enter for a new line)"
                rows={2}
                maxLength={4000}
                aria-label="New comment"
              />
              {commentError && <p className="inline-error">{commentError}</p>}
              <div className="comment-form-actions">
                <button
                  type="submit"
                  className="btn btn-secondary btn-sm"
                  disabled={!commentText.trim() || postingComment}
                >
                  <SendIcon size={14} />
                  {postingComment ? 'Sending…' : 'Comment'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </Modal>
  );
}
