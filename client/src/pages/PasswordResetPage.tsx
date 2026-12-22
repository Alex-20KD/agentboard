import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { AlertIcon, CheckIcon } from '../components/Icons';
import { BrandMark } from '../components/TopBar';
import { api, errorMessage } from '../lib/api';

function RecoveryShell({
  eyebrow,
  title,
  lede,
  children,
}: {
  eyebrow: string;
  title: ReactNode;
  lede: string;
  children: ReactNode;
}) {
  return (
    <div className="auth-page">
      <section className="auth-showcase">
        <Link to="/" className="brand brand-large">
          <BrandMark />
          <span>AgentBoard</span>
        </Link>

        <div className="auth-pitch">
          <p className="eyebrow">{eyebrow}</p>
          <h1>{title}</h1>
          <p className="auth-lede">{lede}</p>
        </div>

        <p className="auth-footnote">AgentBoard · Secure account recovery</p>
      </section>

      <section className="auth-panel">
        <div className="auth-card">{children}</div>
      </section>
    </div>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ message?: string }>('/api/auth/forgot-password', {
        method: 'POST',
        json: { email },
      });
      setSent(
        res.message ??
          'If an account with that email exists, a password reset link has been sent.',
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <RecoveryShell
      eyebrow="Account recovery"
      title={
        <>
          Forgot your
          <br />
          password?
        </>
      }
      lede="Enter the email you use on AgentBoard and we will send you a single-use link to choose a new password."
    >
      <h2>Reset your password</h2>
      <p className="muted">
        The link is valid for 30 minutes and signs out every existing session once used.
      </p>

      {sent ? (
        <>
          <div className="form-success" role="status">
            <CheckIcon size={15} />
            {sent}
          </div>
          <p className="auth-switch">
            <Link to="/login">Back to sign in</Link>
          </p>
        </>
      ) : (
        <>
          <form className="form" onSubmit={handleSubmit}>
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

            {error && (
              <div className="form-error" role="alert">
                <AlertIcon size={15} />
                {error}
              </div>
            )}

            <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
              {busy ? 'Sending…' : 'Send reset link'}
            </button>
          </form>

          <p className="auth-switch">
            Remembered it? <Link to="/login">Sign in</Link>
          </p>
        </>
      )}
    </RecoveryShell>
  );
}

export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api('/api/auth/reset-password', {
        method: 'POST',
        json: { token, password },
      });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <RecoveryShell
      eyebrow="Account recovery"
      title={
        <>
          Choose a new
          <br />
          password.
        </>
      }
      lede="Use at least 8 characters. Once your password changes, every previous session is revoked."
    >
      <h2>New password</h2>
      <p className="muted">Your new password can be used right away with your email address.</p>

      {done ? (
        <>
          <div className="form-success" role="status">
            <CheckIcon size={15} />
            Your password has been updated. You can sign in with your new password now.
          </div>
          <a href="/login" className="btn btn-primary btn-block auth-action-link">
            Go to sign in
          </a>
        </>
      ) : !token ? (
        <>
          <div className="form-error" role="alert">
            <AlertIcon size={15} />
            This reset link is missing its token. Request a new one.
          </div>
          <p className="auth-switch">
            <Link to="/forgot-password">Request a new reset link</Link>
          </p>
        </>
      ) : (
        <>
          <form className="form" onSubmit={handleSubmit}>
            <label>
              New password
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password"
                placeholder="At least 8 characters"
                minLength={8}
                required
              />
            </label>

            <label>
              Confirm new password
              <input
                type="password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                autoComplete="new-password"
                placeholder="Repeat your password"
                minLength={8}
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
              {busy ? 'Updating…' : 'Update password'}
            </button>
          </form>

          <p className="auth-switch">
            <Link to="/forgot-password">Request a new link</Link> ·{' '}
            <Link to="/login">Back to sign in</Link>
          </p>
        </>
      )}
    </RecoveryShell>
  );
}

export function VerifyEmailPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [status, setStatus] = useState<'working' | 'ok' | 'error'>(token ? 'working' : 'error');
  const [message, setMessage] = useState(
    token ? 'Verifying your email address…' : 'This verification link is missing its token.',
  );

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    api<{ message?: string }>('/api/auth/verify-email', {
      method: 'POST',
      json: { token },
    })
      .then((res) => {
        if (cancelled) return;
        setStatus('ok');
        setMessage(res.message ?? 'Your email address has been verified.');
      })
      .catch((err) => {
        if (cancelled) return;
        setStatus('error');
        setMessage(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <RecoveryShell
      eyebrow="Email verification"
      title={
        <>
          Confirm your
          <br />
          email.
        </>
      }
      lede="Verifying your email lets you recover your password and safely link Google or GitHub sign-in to your account."
    >
      <h2>Email verification</h2>
      <p className="muted">This link can only be used once.</p>

      {status === 'working' && (
        <div className="form-success" role="status">
          <span className="spinner" />
          {message}
        </div>
      )}
      {status === 'ok' && (
        <div className="form-success" role="status">
          <CheckIcon size={15} />
          {message}
        </div>
      )}
      {status === 'error' && (
        <div className="form-error" role="alert">
          <AlertIcon size={15} />
          {message}
        </div>
      )}

      {status !== 'working' && (
        <a href="/login" className="btn btn-primary btn-block auth-action-link">
          Go to sign in
        </a>
      )}
    </RecoveryShell>
  );
}
