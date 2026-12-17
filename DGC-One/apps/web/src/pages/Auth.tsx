import { useQuery } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { get, post } from '../lib/api';
import { useAuth, useSignOut } from '../lib/auth';
import { Spinner, errMsg } from '../components/ui';

function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="auth-wrap">
      <div className="auth-side">
        <div>
          <img src="/brand/logo-light.svg" alt="D'Agostino General Contractors" />
          <h1>DGC One</h1>
          <p>Projects, drawings, field operations and reality capture for D’Agostino General Contractors, Inc.</p>
        </div>
        <p className="small">Authorized users only. Activity is logged.</p>
      </div>
      <div className="auth-form">{children}</div>
    </div>
  );
}

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { refresh } = useAuth();
  const nav = useNavigate();
  const cfg = useQuery({ queryKey: ['auth-config'], queryFn: () => get<{ entraEnabled: boolean; environment: string }>('/api/auth/config') });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/api/auth/login', { email, password });
      await refresh();
      nav('/', { replace: true });
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame>
      <div className="row" style={{ marginBottom: 8 }}>
        <img src="/brand/logo-dark.svg" alt="" style={{ height: 40 }} className="logo-mobile" />
      </div>
      <h2>Sign in</h2>
      <form onSubmit={submit} className="stack" style={{ gap: 12 }}>
        {error && <div className="alert alert-danger">{error}</div>}
        <label className="field">
          <span>Email</span>
          <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </label>
        <label className="field">
          <span>Password</span>
          <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <button className="btn btn-primary btn-lg" disabled={busy}>
          {busy ? <Spinner /> : 'Sign in'}
        </button>
      </form>
      {cfg.data?.entraEnabled && (
        <p className="small muted">Microsoft sign-in is configured but not yet enabled in this build. See docs/SECURITY.md.</p>
      )}
      <p className="small muted">Forgot your password? Contact your DGC administrator to reset it.</p>
      {cfg.data?.environment === 'development' && (
        <div className="alert alert-warn small">
          <div>
            <strong>Demonstration environment.</strong> All projects, people and companies are fictional. Demo accounts such as{' '}
            <code>owner@demo.dgc.local</code>, <code>pm@demo.dgc.local</code>, <code>foreman@demo.dgc.local</code> and{' '}
            <code>sub@demo.dgc.local</code> use the password shown in the README.
          </div>
        </div>
      )}
    </AuthFrame>
  );
}

export function MfaVerifyPage() {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { refresh } = useAuth();
  const nav = useNavigate();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await post('/api/auth/mfa/verify', { code });
      await refresh();
      nav('/', { replace: true });
    } catch (err) {
      setError(errMsg(err));
    }
  }
  return (
    <AuthFrame>
      <h2>Two-step verification</h2>
      <p className="muted">Enter the 6-digit code from your authenticator app.</p>
      <form onSubmit={submit} className="stack" style={{ gap: 12 }}>
        {error && <div className="alert alert-danger">{error}</div>}
        <input
          className="input"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          autoFocus
          style={{ fontSize: 22, letterSpacing: 6, height: 48, textAlign: 'center' }}
          aria-label="Verification code"
        />
        <button className="btn btn-primary btn-lg" disabled={code.length !== 6}>
          Verify
        </button>
      </form>
      <SignOutLink />
    </AuthFrame>
  );
}

function SignOutLink() {
  const signOut = useSignOut();
  return (
    <button className="btn btn-ghost" onClick={signOut}>
      Sign out
    </button>
  );
}

/** Enrollment UI, used both for forced enrollment and from the account page. */
export function MfaEnroll({ onDone }: { onDone: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    post<{ secret: string; uri: string }>('/api/auth/mfa/setup')
      .then(async (s) => {
        setSetup(s);
        setQr(await QRCode.toDataURL(s.uri, { margin: 1, width: 200 }));
      })
      .catch((e) => setError(errMsg(e)));
  }, []);
  async function enable(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await post('/api/auth/mfa/enable', { code });
      onDone();
    } catch (err) {
      setError(errMsg(err));
    }
  }
  return (
    <div className="stack" style={{ gap: 12 }}>
      {error && <div className="alert alert-danger">{error}</div>}
      <ol style={{ margin: 0, paddingLeft: 18 }} className="small">
        <li>Install Microsoft Authenticator, Google Authenticator or a similar app on your phone.</li>
        <li>Scan this QR code, or enter the setup key manually.</li>
        <li>Enter the 6-digit code shown in the app.</li>
      </ol>
      {!setup && !error && <Spinner />}
      {setup && (
        <>
          {qr && <img src={qr} alt="QR code for authenticator app" width={200} height={200} style={{ border: '1px solid var(--border)' }} />}
          <div className="small">
            Setup key: <code style={{ userSelect: 'all', wordBreak: 'break-all' }}>{setup.secret}</code>
          </div>
          <form onSubmit={enable} className="row">
            <input
              className="input"
              style={{ maxWidth: 160, letterSpacing: 4, textAlign: 'center' }}
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              aria-label="Verification code"
              placeholder="123456"
            />
            <button className="btn btn-primary" disabled={code.length !== 6}>
              Turn on
            </button>
          </form>
        </>
      )}
    </div>
  );
}

export function MfaEnrollRequiredPage() {
  const { refresh } = useAuth();
  return (
    <AuthFrame>
      <h2>Set up two-step verification</h2>
      <p className="muted">Your role requires two-step verification before you can use DGC One.</p>
      <MfaEnroll onDone={() => refresh()} />
      <SignOutLink />
    </AuthFrame>
  );
}

export function ChangePasswordForm({ onDone, forced }: { onDone: () => void; forced?: boolean }) {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (next !== confirm) return setError('The new passwords do not match.');
    try {
      await post('/api/auth/password', { currentPassword: cur, newPassword: next });
      setOk(true);
      setCur('');
      setNext('');
      setConfirm('');
      onDone();
    } catch (err) {
      setError(errMsg(err));
    }
  }
  return (
    <form onSubmit={submit} className="stack" style={{ gap: 12, maxWidth: 420 }}>
      {error && <div className="alert alert-danger">{error}</div>}
      {ok && !forced && <div className="alert alert-ok">Password changed. Your other sessions were signed out.</div>}
      <label className="field">
        <span>{forced ? 'Temporary password' : 'Current password'}</span>
        <input className="input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required />
      </label>
      <label className="field">
        <span>New password</span>
        <input className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required />
        <span className="hint">At least 12 characters, using three of: lowercase, uppercase, numbers, symbols.</span>
      </label>
      <label className="field">
        <span>Confirm new password</span>
        <input className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
      </label>
      <div>
        <button className="btn btn-primary">Change password</button>
      </div>
    </form>
  );
}

export function ForcedPasswordPage() {
  const { refresh } = useAuth();
  return (
    <AuthFrame>
      <h2>Choose a new password</h2>
      <p className="muted">Your account was created or reset with a temporary password. Choose a new one to continue.</p>
      <ChangePasswordForm forced onDone={() => refresh()} />
      <SignOutLink />
    </AuthFrame>
  );
}
