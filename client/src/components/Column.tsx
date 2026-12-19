import { useDroppable } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

import { useAuth } from '../context/auth-context';
import { isLockActive } from '../lib/format';
import type { Column as ColumnType, PresenceViewer, Task } from '../lib/types';
import { CheckIcon, PencilIcon, PlusIcon, TrashIcon, XIcon } from './Icons';
import { TaskCard } from './TaskCard';

const NO_VIEWERS: PresenceViewer[] = [];

function SortableTaskCard({
  task,
  viewers,
  onOpen,
  currentUserId,
}: {
  task: Task;
  viewers: PresenceViewer[];
  onOpen: (taskId: string) => void;
  currentUserId: string | undefined;
}) {
  const lockedByOther = Boolean(
    task.lockedById && task.lockedById !== currentUserId && isLockActive(task.lockExpiresAt),
  );
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    data: { type: 'task', columnId: task.columnId },
    disabled: lockedByOther,
  });

  // A task claimed by someone else stays clickable (to read and comment) but
  // must not advertise itself as a draggable control.
  const dragProps = lockedByOther ? {} : { ...attributes, ...listeners };

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`sortable-task${isDragging ? ' is-dragging' : ''}${lockedByOther ? ' is-locked' : ''}`}
      title={lockedByOther ? 'Claimed by someone else — open the task for details' : undefined}
      {...dragProps}
    >
      <TaskCard task={task} viewers={viewers} onClick={() => onOpen(task.id)} />
    </div>
  );
}

interface ColumnProps {
  column: ColumnType;
  viewersByTask: Map<string, PresenceViewer[]>;
  onAddTask: (columnId: string, title: string) => Promise<void>;
  onOpenTask: (taskId: string) => void;
  onRenameColumn: (columnId: string, name: string) => Promise<void>;
  onDeleteColumn: (columnId: string) => void;
}

export function KanbanColumn({
  column,
  viewersByTask,
  onAddTask,
  onOpenTask,
  onRenameColumn,
  onDeleteColumn,
}: ColumnProps) {
  const { user } = useAuth();
  const { setNodeRef, isOver } = useDroppable({
    id: `col:${column.id}`,
    data: { type: 'column', columnId: column.id },
  });

  const [composerOpen, setComposerOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [adding, setAdding] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState(column.name);

  useEffect(() => {
    if (composerOpen) textareaRef.current?.focus();
  }, [composerOpen]);

  useEffect(() => {
    if (!editing) setNameDraft(column.name);
  }, [column.name, editing]);

  const submitTask = async () => {
    const trimmed = title.trim();
    if (!trimmed || adding) return;
    setAdding(true);
    setComposerError(null);
    try {
      await onAddTask(column.id, trimmed);
      setTitle('');
      textareaRef.current?.focus();
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : 'Could not add task');
    } finally {
      setAdding(false);
    }
  };

  const handleComposerSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitTask();
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submitTask();
    }
    if (event.key === 'Escape') {
      setComposerOpen(false);
      setTitle('');
      setComposerError(null);
    }
  };

  const submitRename = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setNameDraft(column.name);
      setEditing(false);
      return;
    }
    if (trimmed === column.name) {
      setEditing(false);
      return;
    }
    try {
      await onRenameColumn(column.id, trimmed);
      setEditing(false);
    } catch {
      setNameDraft(column.name);
      setEditing(false);
    }
  };

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submitRename();
    }
    if (event.key === 'Escape') {
      setNameDraft(column.name);
      setEditing(false);
    }
  };

  return (
    <section ref={setNodeRef} className={`kanban-column${isOver ? ' is-over' : ''}`}>
      <header className="column-header">
        {editing ? (
          <form
            className="column-rename"
            onSubmit={(event) => {
              event.preventDefault();
              void submitRename();
            }}
          >
            <input
              value={nameDraft}
              onChange={(event) => setNameDraft(event.target.value)}
              onKeyDown={handleRenameKeyDown}
              maxLength={60}
              autoFocus
              aria-label="Column name"
            />
            <button type="submit" className="icon-btn icon-btn-xs" aria-label="Save column name">
              <CheckIcon size={14} />
            </button>
            <button
              type="button"
              className="icon-btn icon-btn-xs"
              aria-label="Cancel rename"
              onClick={() => {
                setNameDraft(column.name);
                setEditing(false);
              }}
            >
              <XIcon size={14} />
            </button>
          </form>
        ) : (
          <>
            <div className="column-title">
              <h2>{column.name}</h2>
              <span className="column-count">{column.tasks.length}</span>
            </div>
            <div className="column-actions">
              <button
                type="button"
                className="icon-btn icon-btn-xs"
                onClick={() => setEditing(true)}
                aria-label={`Rename column ${column.name}`}
                title="Rename column"
              >
                <PencilIcon size={13} />
              </button>
              <button
                type="button"
                className="icon-btn icon-btn-xs"
                onClick={() => {
                  const message =
                    column.tasks.length > 0
                      ? `Delete "${column.name}" and its ${column.tasks.length} task(s)?`
                      : `Delete "${column.name}"?`;
                  if (window.confirm(message)) onDeleteColumn(column.id);
                }}
                aria-label={`Delete column ${column.name}`}
                title="Delete column"
              >
                <TrashIcon size={13} />
              </button>
            </div>
          </>
        )}
      </header>

      <div className="column-tasks">
        <SortableContext items={column.tasks.map((task) => task.id)} strategy={verticalListSortingStrategy}>
          {column.tasks.map((task) => (
            <SortableTaskCard
              key={task.id}
              task={task}
              viewers={viewersByTask.get(task.id) ?? NO_VIEWERS}
              onOpen={onOpenTask}
              currentUserId={user?.id}
            />
          ))}
        </SortableContext>

        {column.tasks.length === 0 && !composerOpen && (
          <p className="column-empty">No tasks yet. Drop one here or add the first.</p>
        )}

        {composerOpen && (
          <form className="task-composer" onSubmit={handleComposerSubmit}>
            <textarea
              ref={textareaRef}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder="Task title…"
              rows={2}
              maxLength={200}
              aria-label="New task title"
            />
            {composerError && <p className="inline-error">{composerError}</p>}
            <div className="composer-actions">
              <button type="submit" className="btn btn-primary btn-sm" disabled={!title.trim() || adding}>
                <PlusIcon size={14} />
                {adding ? 'Adding…' : 'Add task'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setComposerOpen(false);
                  setTitle('');
                  setComposerError(null);
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>

      {!composerOpen && (
        <button type="button" className="add-task-btn" onClick={() => setComposerOpen(true)}>
          <PlusIcon size={15} />
          Add task
        </button>
      )}
    </section>
  );
}
