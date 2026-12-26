import { Send } from 'lucide-react';
import { useId, useState } from 'react';

export function ChatTab({ messages, user, onSendChat, onOpenAuth }) {
  const inputId = useId();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!user) {
      onOpenAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;

    setSending(true);
    setError('');
    try {
      await onSendChat(trimmed);
      setText('');
    } catch (err) {
      setError(err.message || 'Message failed');
    } finally {
      setSending(false);
    }
  };

  return (
    <section aria-label="Live fan chat" className="section-rule">
      <div className="section-head">
        <h2>Fan chat</h2>
        <span>Up to 5 messages every 10 seconds</span>
      </div>

      <div className="h-[240px] space-y-2 overflow-y-auto pr-1">
        {messages.length === 0 ? (
          <p className="py-10 text-sm muted">
            No messages yet. Post the first reaction below.
          </p>
        ) : (
          messages.map((m) => (
            <p key={m.id} className="msg">
              <b>{m.userName}</b>
              {m.text}
              <time dateTime={m.createdAt}>
                {new Date(m.createdAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </time>
            </p>
          ))
        )}
      </div>

      <div className="grid gap-3">
        {error && (
          <p role="alert" className="notice-error">
            {error}
          </p>
        )}

        <form onSubmit={handleSubmit} className="flex gap-2">
          <label htmlFor={inputId} className="sr-only">
            Chat message
          </label>
          <input
            id={inputId}
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={user ? 'Write a message' : 'Sign in to chat'}
            maxLength={300}
            className="field min-w-0 flex-1"
          />
          <button
            type="submit"
            disabled={sending}
            className="btn btn--s btn--primary shrink-0"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            Send
          </button>
        </form>
      </div>
    </section>
  );
}
