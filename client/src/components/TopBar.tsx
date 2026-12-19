import { Link } from 'react-router-dom';

import { useAuth } from '../context/auth-context';
import { Avatar } from './Avatar';
import { LogOutIcon } from './Icons';

export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

export function TopBar() {
  const { user, logout } = useAuth();

  return (
    <header className="topbar">
      <Link to="/" className="brand">
        <BrandMark />
        <span>AgentBoard</span>
      </Link>

      {user && (
        <div className="topbar-user">
          <div className="user-chip">
            <Avatar name={user.name} kind={user.kind} size="sm" />
            <span className="user-chip-name">{user.name}</span>
            {user.kind === 'AGENT' && <span className="tag tag-agent">AI agent</span>}
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              void logout();
            }}
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOutIcon size={17} />
          </button>
        </div>
      )}
    </header>
  );
}
