import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../lib/api';

export function AuthDialog({ open, onClose, onSuccess }) {
  const dialogRef = useRef(null);
  const titleId = useId();
  const nameId = useId();
  const emailId = useId();
  const passwordId = useId();

  const [mode, setMode] = useState('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback light-dismiss for browsers without the closedby attribute
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    let pressedOutside = false;
    const onDown = (e) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };

    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const switchMode = (next) => {
    setMode(next);
    setError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res =
        mode === 'signup'
          ? await api.signup({ name: name.trim(), email, password })
          : await api.login({ email, password });
      onSuccess(res);
      onClose();
    } catch (err) {
      setError(err.message || 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...{ closedby: 'any' }}
      aria-labelledby={titleId}
      onClose={onClose}
      className="sport-dialog"
    >
      <div className="flex items-center justify-between">
        <h2 id={titleId} className="text-xl">
          {mode === 'login' ? 'Sign in' : 'Create fan account'}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close sign in dialog"
          className="icon-btn"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="seg mt-4">
        <button
          type="button"
          onClick={() => switchMode('login')}
          className={`seg__btn ${mode === 'login' ? 'seg__btn--on' : ''}`}
        >
          Log in
        </button>
        <button
          type="button"
          onClick={() => switchMode('signup')}
          className={`seg__btn ${mode === 'signup' ? 'seg__btn--on' : ''}`}
        >
          Sign up
        </button>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-3">
        {mode === 'signup' && (
          <div>
            <label htmlFor={nameId} className="block text-sm font-medium">
              Name
            </label>
            <input
              id={nameId}
              type="text"
              required
              maxLength={60}
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="field mt-1"
            />
          </div>
        )}

        <div>
          <label htmlFor={emailId} className="block text-sm font-medium">
            Email
          </label>
          <input
            id={emailId}
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="field mt-1"
          />
        </div>

        <div>
          <label htmlFor={passwordId} className="block text-sm font-medium">
            Password
          </label>
          <input
            id={passwordId}
            type="password"
            required
            minLength={6}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="field mt-1"
          />
        </div>

        {error && (
          <p role="alert" className="notice-error">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="btn btn--primary w-full"
        >
          {loading
            ? 'Please wait'
            : mode === 'login'
              ? 'Log in'
              : 'Create account'}
        </button>
      </form>
    </dialog>
  );
}
