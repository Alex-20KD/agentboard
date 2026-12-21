import type { Activity, Priority } from './types';

export const PRIORITY_LABELS: Record<Priority, string> = {
  LOW: 'Low',
  MEDIUM: 'Medium',
  HIGH: 'High',
  URGENT: 'Urgent',
};

export const PRIORITY_ORDER: Priority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

export function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(then).toLocaleDateString('en', { month: 'short', day: 'numeric' });
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function describeActivity(activity: Activity): string {
  const actor = activity.actor.name;
  const meta = activity.metadata ?? {};
  const title = text(meta.title) ?? activity.task?.title ?? 'a task';

  switch (activity.action) {
    case 'board.created':
      return `${actor} created the board`;
    case 'board.updated':
      return `${actor} updated the board`;
    case 'column.created':
      return `${actor} added column "${text(meta.name) ?? 'Untitled'}"`;
    case 'column.updated':
      return `${actor} renamed column "${text(meta.from) ?? '?'}" to "${text(meta.to) ?? '?'}"`;
    case 'column.deleted':
      return `${actor} deleted column "${text(meta.name) ?? 'Untitled'}"`;
    case 'task.created':
      return `${actor} created "${title}" in ${text(meta.column) ?? 'the board'}`;
    case 'task.updated': {
      const fields = Array.isArray(meta.fields) ? meta.fields.join(', ') : null;
      return `${actor} updated "${title}"${fields ? ` (${fields})` : ''}`;
    }
    case 'task.moved': {
      const from = text(meta.fromColumn);
      const to = text(meta.toColumn);
      return `${actor} moved "${title}"${from && to ? ` from ${from} to ${to}` : to ? ` to ${to}` : ''}`;
    }
    case 'task.deleted':
      return `${actor} deleted "${title}"`;
    case 'task.claimed':
      return `${actor} claimed "${title}"`;
    case 'task.lease_renewed':
      return `${actor} renewed their lease on "${title}"`;
    case 'task.released':
      return `${actor} released "${title}"`;
    case 'comment.created':
      return `${actor} commented on "${title}"`;
    case 'agent.created':
      return `${actor} connected AI agent "${text(meta.name) ?? 'Agent'}"`;
    case 'agent.token_rotated':
      return `${actor} rotated the token for "${text(meta.name) ?? 'an AI agent'}"`;
    case 'agent.removed':
      return `${actor} removed AI agent "${text(meta.name) ?? 'Agent'}"`;
    default:
      return `${actor} ${activity.action.replaceAll('.', ' ')}`;
  }
}

export function isLockActive(lockExpiresAt: string | null): boolean {
  if (!lockExpiresAt) return false;
  return new Date(lockExpiresAt).getTime() > Date.now();
}
