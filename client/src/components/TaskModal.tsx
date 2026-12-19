import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

import { useAuth } from '../context/auth-context';
import { api, ApiError, errorMessage } from '../lib/api';
import { formatDateTime, isLockActive, PRIORITY_LABELS, PRIORITY_ORDER, timeAgo } from '../lib/format';
import type {
  BoardDetail,
  Comment,
  PresenceViewer,
  Priority,
  Task,
  TaskDetail,
} from '../lib/types';
import { Avatar } from './Avatar';
import { AlertIcon, LockIcon, SendIcon, TrashIcon } from './Icons';
import { Modal } from './Modal';

interface TaskModalProps {
  taskId: string;
  board: BoardDetail;
  viewers: PresenceViewer[];
  syncVersion: number;
  onClose: () => void;
  onTaskUpdated: (task: Task) => void;
  onTaskDeleted: (taskId: string) => void;
  onCommentAdded: (taskId: string, commentCount: number) => void;
}

interface FormState {
  title: string;
  description: string;
  priority: Priority;
  assigneeId: string;
}

function formFromTask(task: Task): FormState {
  return {
    title: task.title,
    description: task.description ?? '',
    priority: task.priority,
    assigneeId: task.assigneeId ?? '',
  };
}

function isFormDirty(form: FormState, detail: TaskDetail): boolean {
  return (
    form.title.trim() !== detail.title ||
    form.description.trim() !== (detail.description ?? '') ||
    form.priority !== detail.priority ||
    form.assigneeId !== (detail.assigneeId ?? '')
  );
}

export function TaskModal({
  taskId,
  board,
  viewers,
  syncVersion,
  onClose,
  onTaskUpdated,
  onTaskDeleted,
  onCommentAdded,
}: TaskModalProps) {
  const { user } = useAuth();

  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);

  const detailRef = useRef<TaskDetail | null>(null);
  const onTaskUpdatedRef = useRef(onTaskUpdated);
  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);
  useEffect(() => {
    onTaskUpdatedRef.current = onTaskUpdated;
  }, [onTaskUpdated]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setDetail(null);
    setForm(null);
    setConfirmDelete(false);
    setSaved(false);
    setFormError(null);
    setLockError(null);
    setCommentError(null);
    setCommentText('');

    api<{ task: TaskDetail }>(`/api/tasks/${taskId}`)
      .then((res) => {
        if (cancelled) return;
        const task = res.task;
        detailRef.current = task;
        setDetail(task);
        setForm(formFromTask(task));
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

  // Realtime events for the open task bump `syncVersion`. Re-fetch the
  // authoritative row (task fields, lease, comments) without discarding text
  // the user is in the middle of editing.
  useEffect(() => {
    if (syncVersion === 0) return;
    let cancelled = false;

    api<{ task: TaskDetail }>(`/api/tasks/${taskId}`)
      .then((res) => {
        if (cancelled) return;
        const fresh = res.task;
        const previous = detailRef.current;
        setForm((prevForm) => {
          if (!prevForm || !previous) return prevForm;
          return isFormDirty(prevForm, previous) ? prevForm : formFromTask(fresh);
        });
        detailRef.current = fresh;
        setDetail(fresh);
        onTaskUpdatedRef.current(fresh);
      })
      .catch(() => {
        // A 404 means the task was deleted; the board closes the modal.
      });

    return () => {
      cancelled = true;
    };
  }, [syncVersion, taskId]);

  const activeLock =
    detail && detail.lockedBy && isLockActive(detail.lockExpiresAt)
      ? { by: detail.lockedBy, mine: detail.lockedById === user?.id }
      : null;
  const lockedByOther = activeLock !== null && !activeLock.mine;

  const dirty = detail !== null && form !== null && isFormDirty(form, detail);

  const uniqueViewers = viewers.filter(
    (viewer, index) => viewers.findIndex((other) => other.user.id === viewer.user.id) === index,
  );

  const refreshTaskFromServer = async () => {
    try {
      const res = await api<{ task: TaskDetail }>(`/api/tasks/${taskId}`);
      const fresh = res.task;
      const previous = detailRef.current;
      setForm((prevForm) => {
        if (!prevForm || !previous) return prevForm;
        return isFormDirty(prevForm, previous) ? prevForm : formFromTask(fresh);
      });
      detailRef.current = fresh;
      setDetail(fresh);
      onTaskUpdatedRef.current(fresh);
    } catch {
      // The next user action will surface any persistent error.
    }
  };

  const handleClaim = async () => {
    if (lockBusy) return;
    setLockBusy(true);
    setLockError(null);
    try {
      const res = await api<{ task: Task }>(`/api/tasks/${taskId}/claim`, { method: 'POST' });
      setDetail((prev) => (prev ? { ...prev, ...res.task, comments: prev.comments } : prev));
      onTaskUpdated(res.task);
    } catch (err) {
      setLockError(errorMessage(err));
      if (err instanceof ApiError && err.code === 'TASK_LOCKED') {
        await refreshTaskFromServer();
      }
    } finally {
      setLockBusy(false);
    }
  };

  const handleRelease = async () => {
    if (lockBusy) return;
    setLockBusy(true);
    setLockError(null);
    try {
      const res = await api<{ task: Task }>(`/api/tasks/${taskId}/release`, { method: 'POST' });
      setDetail((prev) => (prev ? { ...prev, ...res.task, comments: prev.comments } : prev));
      onTaskUpdated(res.task);
    } catch (err) {
      setLockError(errorMessage(err));
      if (err instanceof ApiError && err.code === 'TASK_LOCKED') {
        await refreshTaskFromServer();
      }
    } finally {
      setLockBusy(false);
    }
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (!form || !detail || saving || lockedByOther) return;
    const title = form.title.trim();
    if (!title) {
      setFormError('Title cannot be empty');
      return;
    }

    setSaving(true);
    setFormError(null);
    setSaved(false);
    try {
      const description = form.description.trim() ? form.description.trim() : null;
      const assigneeId = form.assigneeId || null;
      const payload: Record<string, unknown> = {};
      if (title !== detail.title) payload.title = title;
      if (description !== detail.description) payload.description = description;
      if (form.priority !== detail.priority) payload.priority = form.priority;
      if (assigneeId !== detail.assigneeId) payload.assigneeId = assigneeId;

      const res = await api<{ task: Task }>(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        json: payload,
      });
      const updated = res.task;
      setDetail((prev) => (prev ? { ...prev, ...updated, comments: prev.comments } : prev));
      setForm(formFromTask(updated));
      onTaskUpdated(updated);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TASK_LOCKED') {
        setLockError(errorMessage(err));
        await refreshTaskFromServer();
      } else {
        setFormError(errorMessage(err));
      }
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
      if (err instanceof ApiError && err.code === 'TASK_LOCKED') {
        setLockError(errorMessage(err));
        setConfirmDelete(false);
        await refreshTaskFromServer();
      } else {
        setFormError(errorMessage(err));
      }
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
      const res = await api<{ comment: Comment; commentCount: number }>(
        `/api/tasks/${taskId}/comments`,
        {
          method: 'POST',
          json: { body },
        },
      );
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              comments: prev.comments.some((comment) => comment.id === res.comment.id)
                ? prev.comments
                : [...prev.comments, res.comment],
            }
          : prev,
      );
      setCommentText('');
      onCommentAdded(taskId, res.commentCount);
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

  return (
    <Modal
      title="Task details"
      onClose={onClose}
      wide
      footer={
        detail && form ? (
          <div className="task-modal-footer">
            <div className="footer-left">
              {lockedByOther && activeLock ? (
                <span className="locked-note">
                  <LockIcon size={13} />
                  Read-only while {activeLock.by.name} holds the lease
                </span>
              ) : confirmDelete ? (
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
                disabled={!dirty || saving || !form.title.trim() || lockedByOther}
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
          <div className={`lock-bar${activeLock ? (activeLock.mine ? ' is-mine' : ' is-other') : ''}`}>
            <div className="lock-bar-info">
              <LockIcon size={15} />
              {activeLock ? (
                activeLock.mine ? (
                  <span>
                    <strong>You hold the lease</strong> · expires{' '}
                    {detail.lockExpiresAt ? formatDateTime(detail.lockExpiresAt) : ''}
                  </span>
                ) : (
                  <span>
                    <strong>{activeLock.by.name}</strong>
                    {activeLock.by.kind === 'AGENT' ? ' (AI agent)' : ''} is working on this · lease
                    until {detail.lockExpiresAt ? formatDateTime(detail.lockExpiresAt) : ''}
                  </span>
                )
              ) : (
                <span>Unclaimed. Claim it to tell everyone you are working on it.</span>
              )}
            </div>

            {!lockedByOther &&
              (activeLock?.mine ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleRelease()}
                  disabled={lockBusy}
                >
                  <LockIcon size={13} />
                  {lockBusy ? 'Releasing…' : 'Release lease'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleClaim()}
                  disabled={lockBusy}
                >
                  <LockIcon size={13} />
                  {lockBusy ? 'Claiming…' : 'Claim task'}
                </button>
              ))}
          </div>

          {uniqueViewers.length > 0 && (
            <div className="viewing-strip" aria-label="Viewing this task now">
              <span className="viewing-dot" aria-hidden="true" />
              <div className="viewing-avatars">
                {uniqueViewers.slice(0, 4).map((viewer) => (
                  <Avatar
                    key={viewer.user.id}
                    name={viewer.user.name}
                    kind={viewer.user.kind}
                    size="xs"
                  />
                ))}
              </div>
              <span className="viewing-text">
                {uniqueViewers
                  .map(
                    (viewer) =>
                      `${viewer.user.name}${viewer.user.kind === 'AGENT' ? ' (AI)' : ''}`,
                  )
                  .join(', ')}{' '}
                {uniqueViewers.length === 1 ? 'is' : 'are'} viewing this task
              </span>
            </div>
          )}

          {lockError && (
            <p className="inline-error lock-error" role="alert">
              {lockError}
            </p>
          )}

          <form id="task-form" className="form" onSubmit={handleSave}>
            <label>
              Title
              <input
                value={form.title}
                onChange={(event) => setForm({ ...form, title: event.target.value })}
                maxLength={200}
                required
                disabled={lockedByOther}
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
                disabled={lockedByOther}
              />
            </label>

            <div className="form-row">
              <label>
                Priority
                <select
                  value={form.priority}
                  onChange={(event) => setForm({ ...form, priority: event.target.value as Priority })}
                  disabled={lockedByOther}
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
                  disabled={lockedByOther}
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
