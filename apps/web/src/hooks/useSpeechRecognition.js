import { useEffect, useState } from 'react';

export function useSpeechRecognition(onText) {
  const [ctor, setCtor] = useState(null);
  const [listening, setListening] = useState(false);

  useEffect(() => {
    const found =
      window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
    setCtor(() => found);
  }, []);

  const listen = () => {
    if (!ctor) return;
    const recognition = new ctor();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    setListening(true);
    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      if (transcript) onText(transcript);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognition.start();
  };

  return { supported: ctor !== null, listening, listen };
}
