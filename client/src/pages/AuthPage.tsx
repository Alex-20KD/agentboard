import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';

import { BrandMark } from '../components/TopBar';
import { AlertIcon, CheckIcon } from '../components/Icons';
import { useAuth } from '../context/auth-context';
import { errorMessage } from '../lib/api';

interface AuthPageProps {
  mode: 'login' | 'register';
}

const HIGHLIGHTS = [
  'Claim tasks atomically so people and AI agents never collide',
  'See who is online and what they are working on, live',
  'Give agents a real board through a built-in MCP server',
];

export function AuthPage({ mode }: AuthPageProps) {
  const { user, loading, login, register } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/';

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setError(null);
  }, [mode]);

  if (!loading && user) {
    return <Navigate to={from} replace />;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') {
        await login(email, password);
      } else {
        await register(name, email, password);
      }
      navigate(from, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const fillDemo = () => {
    setEmail('demo@agentboard.dev');
    setPassword('demo12345');
    setError(null);
  };

  return (
    <div className="auth-page">
      <section className="auth-showcase">
        <Link to="/" className="brand brand-large">
          <BrandMark />
          <span>AgentBoard</span>
        </Link>

        <div className="auth-pitch">
          <p className="eyebrow">Human + agent coordination</p>
          <h1>
            Ship work together.
            <br />
            Without stepping on each other.
          </h1>
          <p className="auth-lede">
            A real-time Kanban board where people and AI agents claim tasks, see each
            other&apos;s presence, and leave a clear trail of who did what.
          </p>
          <ul className="auth-points">
            {HIGHLIGHTS.map((item) => (
              <li key={item}>
                <span className="point-check">
                  <CheckIcon size={13} />
                </span>
                {item}
              </li>
            ))}
          </ul>
        </div>

        <p className="auth-footnote">React · TypeScript · Node.js · PostgreSQL · WebSockets · MCP</p>
      </section>

      <section className="auth-panel">
        <div className="auth-card">
          <h2>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h2>
          <p className="muted">
            {mode === 'login'
              ? 'Sign in to open your boards.'
              : 'Start coordinating work in a few seconds.'}
          </p>

          <form className="form" onSubmit={handleSubmit}>
            {mode === 'register' && (
              <label>
                Name
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  autoComplete="name"
                  placeholder="Ada Lovelace"
                  maxLength={80}
                  required
                />
              </label>
            )}

            <label>
              Email
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
                placeholder="you@example.com"
                required
              />
            </label>

            <label>
              Password
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                placeholder={mode === 'register' ? 'At least 8 characters' : '••••••••'}
                minLength={mode === 'register' ? 8 : 1}
                required
              />
            </label>

            {error && (
              <div className="form-error" role="alert">
                <AlertIcon size={15} />
                {error}
              </div>
            )}

            <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          {mode === 'login' && (
            <div className="demo-hint">
              <p>
                <strong>Just browsing?</strong> Use the demo account:
                <br />
                <code>demo@agentboard.dev</code> / <code>demo12345</code>
              </p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={fillDemo}>
                Fill demo credentials
              </button>
            </div>
          )}

          <p className="auth-switch">
            {mode === 'login' ? (
              <>
                New to AgentBoard?{' '}
                <Link to="/register" state={location.state}>
                  Create an account
                </Link>
              </>
            ) : (
              <>
                Already have an account?{' '}
                <Link to="/login" state={location.state}>
                  Sign in
                </Link>
              </>
            )}
          </p>
        </div>
      </section>
    </div>
  );
}
