import { isLockActive, PRIORITY_LABELS } from '../lib/format';
import type { Task } from '../lib/types';
import { Avatar } from './Avatar';
import { LockIcon, MessageIcon, UserIcon } from './Icons';

interface TaskCardProps {
  task: Task;
  onClick?: () => void;
  dragging?: boolean;
}

export function TaskCard({ task, onClick, dragging = false }: TaskCardProps) {
  const locked = task.lockedBy && isLockActive(task.lockExpiresAt);

  return (
    <article
      className={`task-card${dragging ? ' is-dragging' : ''}`}
      onClick={onClick}
      data-priority={task.priority}
    >
      <div className="task-card-top">
        <span className={`priority priority-${task.priority.toLowerCase()}`}>
          {PRIORITY_LABELS[task.priority]}
        </span>
        {locked && task.lockedBy && (
          <span className="lock-pill" title={`Claimed by ${task.lockedBy.name}`}>
            <LockIcon size={11} />
            {task.lockedBy.name}
          </span>
        )}
      </div>

      <h3 className="task-card-title">{task.title}</h3>
      {task.description && <p className="task-card-desc">{task.description}</p>}

      <div className="task-card-footer">
        <div className="task-card-meta">
          {task._count.comments > 0 && (
            <span className="meta-item" title={`${task._count.comments} comments`}>
              <MessageIcon size={13} />
              {task._count.comments}
            </span>
          )}
        </div>
        {task.assignee ? (
          <Avatar name={task.assignee.name} kind={task.assignee.kind} size="xs" />
        ) : (
          <span className="unassigned" title="Unassigned">
            <UserIcon size={13} />
          </span>
        )}
      </div>
    </article>
  );
}
