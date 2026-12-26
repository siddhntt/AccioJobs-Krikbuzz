import { Mic, MicOff, Send } from 'lucide-react';
import { useId, useState } from 'react';
import { useSpeechRecognition } from '../hooks/useSpeechRecognition';

const QUICK_QUESTIONS = [
  'Who is the top scorer?',
  'Who has the most wickets?',
  'What is the current score and run rate?',
  'What is the stadium weather?',
];

export function AskTab({ history, loading, error, onAskQuestion }) {
  const inputId = useId();
  const [question, setQuestion] = useState('');

  const submitQuestion = async (qText) => {
    const trimmed = qText.trim();
    if (!trimmed) return;
    await onAskQuestion(trimmed);
    setQuestion('');
  };

  const voice = useSpeechRecognition((transcript) => {
    setQuestion(transcript);
    void submitQuestion(transcript);
  });

  return (
    <section aria-label="Ask the match" className="section-rule">
      <div className="section-head">
        <h2>Ask the match</h2>
        <span>Answers come only from recorded balls</span>
      </div>

      <div className="flex flex-wrap gap-x-5 gap-y-1">
        {QUICK_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={loading}
            onClick={() => submitQuestion(q)}
            className="link-btn"
          >
            {q}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitQuestion(question);
        }}
        className="flex gap-2"
      >
        <label htmlFor={inputId} className="sr-only">
          Ask a question about the match
        </label>
        <input
          id={inputId}
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about top scorer, wickets, run rate"
          className="field min-w-0 flex-1"
        />
        {voice.supported && (
          <button
            type="button"
            onClick={voice.listen}
            aria-label={voice.listening ? 'Listening' : 'Voice ask the match'}
            className={`btn btn--s ${voice.listening ? 'btn--primary' : 'btn--secondary'}`}
          >
            {voice.listening ? (
              <MicOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Mic className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        )}
        <button
          type="submit"
          disabled={loading}
          className="btn btn--s btn--primary shrink-0"
        >
          <Send className="h-3.5 w-3.5" aria-hidden="true" />
          {loading ? 'Asking' : 'Ask'}
        </button>
      </form>

      {error && (
        <p role="alert" className="notice-error">
          {error}
        </p>
      )}

      {history.length > 0 && (
        <div className="space-y-3">
          {history.map((item, i) => (
            <div key={i} className="qa">
              <div className="qa__q">{item.q}</div>
              <p className="qa__a">{item.a}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
