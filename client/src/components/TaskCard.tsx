import { isLockActive, PRIORITY_LABELS } from '../lib/format';
import type { PresenceViewer, Task } from '../lib/types';
import { Avatar } from './Avatar';
import { LockIcon, MessageIcon, UserIcon } from './Icons';

interface TaskCardProps {
  task: Task;
  viewers?: PresenceViewer[];
  onClick?: () => void;
  dragging?: boolean;
}

export function TaskCard({ task, viewers = [], onClick, dragging = false }: TaskCardProps) {
  const locked = task.lockedBy && isLockActive(task.lockExpiresAt);
  const uniqueViewers = viewers.filter(
    (viewer, index) => viewers.findIndex((other) => other.user.id === viewer.user.id) === index,
  );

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
        <div className="task-card-signals">
          {uniqueViewers.length > 0 && (
            <span
              className="task-viewers"
              title={`Viewing now: ${uniqueViewers.map((viewer) => viewer.user.name).join(', ')}`}
              aria-label={`${uniqueViewers.length} viewing now`}
            >
              {uniqueViewers.slice(0, 3).map((viewer) => (
                <Avatar
                  key={viewer.connectionId}
                  name={viewer.user.name}
                  kind={viewer.user.kind}
                  size="xs"
                />
              ))}
              {uniqueViewers.length > 3 && (
                <span className="viewer-more">+{uniqueViewers.length - 3}</span>
              )}
            </span>
          )}
          {locked && task.lockedBy && (
            <span className="lock-pill" title={`Claimed by ${task.lockedBy.name}`}>
              <LockIcon size={11} />
              {task.lockedBy.name}
            </span>
          )}
        </div>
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
