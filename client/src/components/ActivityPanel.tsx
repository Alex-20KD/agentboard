import { useEffect, useState } from 'react';

import { api, errorMessage } from '../lib/api';
import { describeActivity, timeAgo } from '../lib/format';
import type { Activity } from '../lib/types';
import { Avatar } from './Avatar';
import { ActivityIcon, XIcon } from './Icons';

interface ActivityPanelProps {
  boardId: string;
  open: boolean;
  version: number;
  onClose: () => void;
}

export function ActivityPanel({ boardId, open, version, onClose }: ActivityPanelProps) {
  const [activities, setActivities] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    api<{ activities: Activity[] }>(`/api/boards/${boardId}/activity?limit=50`)
      .then((res) => {
        if (!cancelled) setActivities(res.activities);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [boardId, open, version]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="drawer-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside className="drawer" aria-label="Board activity">
        <header className="drawer-header">
          <div className="drawer-title">
            <ActivityIcon size={17} />
            <h2>Activity</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close activity">
            <XIcon size={18} />
          </button>
        </header>

        <div className="drawer-body">
          {loading && activities.length === 0 && (
            <div className="modal-state">
              <span className="spinner" />
              Loading activity…
            </div>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          {!loading && !error && activities.length === 0 && (
            <p className="muted small">Nothing has happened on this board yet.</p>
          )}
          <ol className="activity-list">
            {activities.map((activity) => (
              <li key={activity.id} className="activity-item">
                <Avatar name={activity.actor.name} kind={activity.actor.kind} size="sm" />
                <div className="activity-text">
                  <p>{describeActivity(activity)}</p>
                  <span className="activity-time">{timeAgo(activity.createdAt)}</span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </aside>
    </div>
  );
}
