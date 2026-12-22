import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';

import { BrandMark } from '../components/TopBar';
import { AlertIcon, CheckIcon, GitHubIcon, GoogleIcon } from '../components/Icons';
import { useAuth } from '../context/auth-context';
import { api, API_BASE, errorMessage } from '../lib/api';

interface AuthPageProps {
  mode: 'login' | 'register';
}

interface Provider {
  id: 'github' | 'google';
  label: string;
}

const OAUTH_ERRORS: Record<string, string> = {
  OAUTH_NOT_CONFIGURED: 'That sign-in provider is not configured yet.',
  OAUTH_DENIED: 'Sign-in was cancelled.',
  OAUTH_INVALID_REQUEST: 'The provider sent an invalid response. Please try again.',
  OAUTH_INVALID_STATE: 'Your sign-in session expired. Please try again.',
  OAUTH_EMAIL_UNVERIFIED:
    'Your provider account has no verified email address, so it cannot be used to sign in.',
  OAUTH_EMAIL_CONFLICT:
    'That email belongs to an agent account. Sign in with a different provider account.',
  OAUTH_ACCOUNT_LINK_REQUIRED:
    'An account with this email already exists. Sign in with your email and password instead.',
  OAUTH_PROVIDER_UNAVAILABLE: 'Could not reach the sign-in provider. Please try again.',
  OAUTH_PROVIDER_ERROR: 'The sign-in provider rejected the request. Please try again.',
  OAUTH_TOKEN_EXCHANGE_FAILED: 'The sign-in provider rejected the request. Please try again.',
  OAUTH_FAILED: 'We could not complete sign-in. Please try again.',
};

const PROVIDER_ICONS = {
  github: GitHubIcon,
  google: GoogleIcon,
} as const;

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
  const [providers, setProviders] = useState<Provider[]>([]);
  const [canResetPassword, setCanResetPassword] = useState(false);

  useEffect(() => {
    setError(null);
  }, [mode]);

  useEffect(() => {
    let cancelled = false;
    api<{
      providers: Provider[];
      features?: { passwordReset?: boolean; emailVerification?: boolean };
    }>('/api/auth/providers')
      .then((res) => {
        if (cancelled) return;
        setProviders(res.providers ?? []);
        setCanResetPassword(Boolean(res.features?.passwordReset));
      })
      .catch(() => {
        if (cancelled) return;
        setProviders([]);
        setCanResetPassword(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Surface OAuth callback failures and drop the code from the address bar so
  // refreshing the page does not show a stale error.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const code = params.get('error');
    if (!code) return;

    setError(OAUTH_ERRORS[code] ?? OAUTH_ERRORS.OAUTH_FAILED);
    params.delete('error');
    const search = params.toString();
    navigate(`${location.pathname}${search ? `?${search}` : ''}`, {
      replace: true,
      state: location.state,
    });
  }, [location.search, location.pathname, location.state, navigate]);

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

          {providers.length > 0 && (
            <>
              <div className="auth-providers">
                {providers.map((provider) => {
                  const ProviderIcon = PROVIDER_ICONS[provider.id] ?? GitHubIcon;
                  return (
                    <a
                      key={provider.id}
                      className="btn btn-secondary btn-provider"
                      href={`${API_BASE}/api/auth/${provider.id}`}
                    >
                      <ProviderIcon size={17} />
                      Continue with {provider.label}
                    </a>
                  );
                })}
              </div>
              <div className="auth-divider">
                <span>or continue with email</span>
              </div>
            </>
          )}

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

            {mode === 'login' && canResetPassword && (
              <div className="auth-forgot-row">
                <Link to="/forgot-password">Forgot your password?</Link>
              </div>
            )}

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
