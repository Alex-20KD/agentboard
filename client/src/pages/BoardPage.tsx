import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';

import { ActivityPanel } from '../components/ActivityPanel';
import { Avatar } from '../components/Avatar';
import { KanbanColumn } from '../components/Column';
import { ActivityIcon, AlertIcon, ArrowLeftIcon, PlusIcon, XIcon } from '../components/Icons';
import { TaskCard } from '../components/TaskCard';
import { TaskModal } from '../components/TaskModal';
import { TopBar } from '../components/TopBar';
import { useAuth } from '../context/auth-context';
import { api, errorMessage } from '../lib/api';
import type { BoardDetail, Task } from '../lib/types';

function findTask(board: BoardDetail, taskId: string): Task | undefined {
  for (const column of board.columns) {
    const task = column.tasks.find((item) => item.id === taskId);
    if (task) return task;
  }
  return undefined;
}

function replaceTask(board: BoardDetail, updated: Task): BoardDetail {
  return {
    ...board,
    columns: board.columns.map((column) => ({
      ...column,
      tasks: column.tasks.map((task) =>
        task.id === updated.id ? { ...updated, columnId: task.columnId } : task,
      ),
    })),
  };
}

function moveTaskLocally(
  board: BoardDetail,
  taskId: string,
  targetColumnId: string,
  index: number,
): BoardDetail | null {
  let moving: Task | undefined;
  const columns = board.columns.map((column) => {
    const found = column.tasks.find((task) => task.id === taskId);
    if (found) moving = found;
    return { ...column, tasks: column.tasks.filter((task) => task.id !== taskId) };
  });

  if (!moving) return null;
  const targetIndex = columns.findIndex((column) => column.id === targetColumnId);
  if (targetIndex === -1) return null;

  const target = columns[targetIndex]!;
  const clamped = Math.min(Math.max(index, 0), target.tasks.length);
  const tasks = [...target.tasks];
  tasks.splice(clamped, 0, { ...moving, columnId: targetColumnId });
  columns[targetIndex] = { ...target, tasks };

  return { ...board, columns };
}

const collisionDetection: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args);
  const activeId = String(args.active.id);

  if (pointerCollisions.length > 0) {
    // Prefer the task directly under the pointer so we know where to insert.
    const taskCollision = pointerCollisions.find(
      (collision) =>
        String(collision.id) !== activeId && !String(collision.id).startsWith('col:'),
    );
    if (taskCollision) return [taskCollision];

    const columnCollision = pointerCollisions.find((collision) =>
      String(collision.id).startsWith('col:'),
    );
    if (columnCollision) return [columnCollision];
    return pointerCollisions;
  }

  return closestCorners(args);
};

export function BoardPage() {
  const { boardId } = useParams<{ boardId: string }>();
  const { user } = useAuth();

  const [board, setBoard] = useState<BoardDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [activityOpen, setActivityOpen] = useState(false);
  const [activityVersion, setActivityVersion] = useState(0);

  const [addingColumn, setAddingColumn] = useState(false);
  const [newColumnName, setNewColumnName] = useState('');
  const [creatingColumn, setCreatingColumn] = useState(false);
  const [columnError, setColumnError] = useState<string | null>(null);

  const [activeTask, setActiveTask] = useState<Task | null>(null);
  const suppressClickRef = useRef(false);

  const bumpActivity = useCallback(() => setActivityVersion((version) => version + 1), []);

  const loadBoard = useCallback(async () => {
    if (!boardId) return;
    try {
      const res = await api<{ board: BoardDetail }>(`/api/boards/${boardId}`);
      setBoard(res.board);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [boardId]);

  useEffect(() => {
    setLoading(true);
    setBoard(null);
    setError(null);
    void loadBoard();
  }, [loadBoard]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const openTask = (taskId: string) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setSelectedTaskId(taskId);
  };

  const handleAddTask = async (columnId: string, title: string) => {
    if (!boardId) return;
    const res = await api<{ task: Task }>(`/api/boards/${boardId}/tasks`, {
      method: 'POST',
      json: { columnId, title },
    });
    setBoard((prev) =>
      prev
        ? {
            ...prev,
            columns: prev.columns.map((column) =>
              column.id === columnId
                ? { ...column, tasks: [...column.tasks, res.task] }
                : column,
            ),
          }
        : prev,
    );
    bumpActivity();
  };

  const handleRenameColumn = async (columnId: string, name: string) => {
    if (!boardId) return;
    try {
      await api(`/api/boards/${boardId}/columns/${columnId}`, {
        method: 'PATCH',
        json: { name },
      });
      setBoard((prev) =>
        prev
          ? {
              ...prev,
              columns: prev.columns.map((column) =>
                column.id === columnId ? { ...column, name } : column,
              ),
            }
          : prev,
      );
      bumpActivity();
    } catch (err) {
      setActionError(errorMessage(err));
      throw err;
    }
  };

  const handleDeleteColumn = async (columnId: string) => {
    if (!boardId) return;
    try {
      await api(`/api/boards/${boardId}/columns/${columnId}`, { method: 'DELETE' });
      setBoard((prev) =>
        prev ? { ...prev, columns: prev.columns.filter((column) => column.id !== columnId) } : prev,
      );
      bumpActivity();
    } catch (err) {
      setActionError(errorMessage(err));
    }
  };

  const handleCreateColumn = async (event: FormEvent) => {
    event.preventDefault();
    if (!boardId) return;
    const name = newColumnName.trim();
    if (!name || creatingColumn) return;
    setCreatingColumn(true);
    setColumnError(null);
    try {
      await api(`/api/boards/${boardId}/columns`, { method: 'POST', json: { name } });
      // Re-fetch to get the authoritative column shape and ordering.
      await loadBoard();
      setNewColumnName('');
      setAddingColumn(false);
      bumpActivity();
    } catch (err) {
      setColumnError(errorMessage(err));
    } finally {
      setCreatingColumn(false);
    }
  };

  const handleTaskUpdated = (updated: Task) => {
    setBoard((prev) => (prev ? replaceTask(prev, updated) : prev));
    bumpActivity();
  };

  const handleTaskDeleted = (taskId: string) => {
    setBoard((prev) =>
      prev
        ? {
            ...prev,
            columns: prev.columns.map((column) => ({
              ...column,
              tasks: column.tasks.filter((task) => task.id !== taskId),
            })),
          }
        : prev,
    );
    setSelectedTaskId(null);
    bumpActivity();
  };

  const handleCommentAdded = (taskId: string) => {
    setBoard((prev) =>
      prev
        ? {
            ...prev,
            columns: prev.columns.map((column) => ({
              ...column,
              tasks: column.tasks.map((task) =>
                task.id === taskId
                  ? { ...task, _count: { ...task._count, comments: task._count.comments + 1 } }
                  : task,
              ),
            })),
          }
        : prev,
    );
    bumpActivity();
  };

  const handleDragStart = (event: DragStartEvent) => {
    if (!board) return;
    const task = findTask(board, String(event.active.id));
    if (task) setActiveTask(task);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveTask(null);
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 150);

    if (!board) return;
    const { active, over } = event;
    if (!over) return;

    const taskId = String(active.id);
    const overId = String(over.id);
    if (overId === taskId) return;

    const task = findTask(board, taskId);
    if (!task) return;

    let targetColumnId: string;
    let overTaskId: string | null = null;

    if (overId.startsWith('col:')) {
      targetColumnId = overId.slice(4);
    } else {
      overTaskId = overId;
      const overColumn = board.columns.find((column) =>
        column.tasks.some((item) => item.id === overTaskId),
      );
      if (!overColumn) return;
      targetColumnId = overColumn.id;
    }

    const targetColumn = board.columns.find((column) => column.id === targetColumnId);
    if (!targetColumn) return;

    const sourceIndex = targetColumn.tasks.findIndex((item) => item.id === taskId);
    const withoutActive = targetColumn.tasks.filter((item) => item.id !== taskId);

    let index: number;
    if (overTaskId) {
      // Same column: mirror sortable's arrayMove so the task lands where it was hovered.
      index =
        task.columnId === targetColumnId
          ? targetColumn.tasks.findIndex((item) => item.id === overTaskId)
          : withoutActive.findIndex((item) => item.id === overTaskId);
      if (index === -1) index = withoutActive.length;
    } else {
      index = withoutActive.length;
    }

    if (task.columnId === targetColumnId && sourceIndex === index) return;

    const previousBoard = board;
    const nextBoard = moveTaskLocally(board, taskId, targetColumnId, index);
    if (!nextBoard) return;

    setBoard(nextBoard);
    setActionError(null);

    api<{ task: Task }>(`/api/tasks/${taskId}/move`, {
      method: 'POST',
      json: { columnId: targetColumnId, index },
    })
      .then((res) => {
        setBoard((prev) => (prev ? replaceTask(prev, res.task) : prev));
        bumpActivity();
      })
      .catch((err) => {
        setBoard(previousBoard);
        setActionError(errorMessage(err));
      });
  };

  const taskCount = board
    ? board.columns.reduce((total, column) => total + column.tasks.length, 0)
    : 0;

  return (
    <div className="board-page">
      <TopBar />

      <div className="board-subbar">
        <div className="board-subbar-left">
          <Link to="/" className="btn btn-ghost btn-sm back-link">
            <ArrowLeftIcon size={15} />
            Boards
          </Link>
          <span className="v-divider" aria-hidden="true" />
          {board ? (
            <>
              <h1 className="board-title">{board.name}</h1>
              <span className="board-meta">
                {taskCount} {taskCount === 1 ? 'task' : 'tasks'} · {board.members.length}{' '}
                {board.members.length === 1 ? 'member' : 'members'}
              </span>
            </>
          ) : (
            <span className="muted">Loading board…</span>
          )}
        </div>

        {board && (
          <div className="board-subbar-right">
            <div className="member-stack" aria-label="Board members">
              {board.members.slice(0, 5).map((member) => (
                <Avatar
                  key={member.userId}
                  name={member.user.name}
                  kind={member.user.kind}
                  size="sm"
                />
              ))}
              {board.members.length > 5 && (
                <span className="member-more">+{board.members.length - 5}</span>
              )}
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setActivityOpen(true)}
            >
              <ActivityIcon size={15} />
              Activity
            </button>
          </div>
        )}
      </div>

      {actionError && (
        <div className="board-alert" role="alert">
          <AlertIcon size={15} />
          <span>{actionError}</span>
          <button
            type="button"
            className="icon-btn icon-btn-xs"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
          >
            <XIcon size={14} />
          </button>
        </div>
      )}

      {loading && (
        <div className="board-state">
          <span className="spinner" />
          Loading board…
        </div>
      )}

      {!loading && error && (
        <div className="board-state">
          <AlertIcon size={24} />
          <p>{error}</p>
          <Link to="/" className="btn btn-secondary btn-sm">
            Back to boards
          </Link>
        </div>
      )}

      {!loading && !error && board && (
        <DndContext
          sensors={sensors}
          collisionDetection={collisionDetection}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={() => setActiveTask(null)}
        >
          <div className="board-canvas">
            {board.columns.map((column) => (
              <KanbanColumn
                key={column.id}
                column={column}
                onAddTask={handleAddTask}
                onOpenTask={openTask}
                onRenameColumn={handleRenameColumn}
                onDeleteColumn={handleDeleteColumn}
              />
            ))}

            <div className="add-column-slot">
              {addingColumn ? (
                <form className="add-column-form" onSubmit={handleCreateColumn}>
                  <input
                    value={newColumnName}
                    onChange={(event) => setNewColumnName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        setAddingColumn(false);
                        setNewColumnName('');
                        setColumnError(null);
                      }
                    }}
                    placeholder="Column name"
                    maxLength={60}
                    autoFocus
                    aria-label="New column name"
                  />
                  {columnError && <p className="inline-error">{columnError}</p>}
                  <div className="composer-actions">
                    <button
                      type="submit"
                      className="btn btn-primary btn-sm"
                      disabled={!newColumnName.trim() || creatingColumn}
                    >
                      {creatingColumn ? 'Adding…' : 'Add column'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setAddingColumn(false);
                        setNewColumnName('');
                        setColumnError(null);
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  className="add-column-btn"
                  onClick={() => setAddingColumn(true)}
                >
                  <PlusIcon size={16} />
                  Add column
                </button>
              )}
            </div>
          </div>

          <DragOverlay dropAnimation={null}>
            {activeTask ? <TaskCard task={activeTask} dragging /> : null}
          </DragOverlay>
        </DndContext>
      )}

      {selectedTaskId && board && user && (
        <TaskModal
          taskId={selectedTaskId}
          board={board}
          onClose={() => setSelectedTaskId(null)}
          onTaskUpdated={handleTaskUpdated}
          onTaskDeleted={handleTaskDeleted}
          onCommentAdded={handleCommentAdded}
        />
      )}

      {board && (
        <ActivityPanel
          boardId={board.id}
          open={activityOpen}
          version={activityVersion}
          onClose={() => setActivityOpen(false)}
        />
      )}
    </div>
  );
}
