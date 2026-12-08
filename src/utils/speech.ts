export type SpeechAccent = 'en-US' | 'en-GB';

export function isSpeechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function speakEnglish(
  text: string,
  options?: { accent?: SpeechAccent; rate?: number }
): void {
  if (!isSpeechSupported() || !text.trim()) return;

  const synth = window.speechSynthesis;
  synth.cancel();

  const utterance = new SpeechSynthesisUtterance(text);
  const accent = options?.accent ?? 'en-US';
  utterance.lang = accent;
  utterance.rate = options?.rate ?? 0.95;

  const voices = synth.getVoices();
  const exactVoice = voices.find((v) => v.lang.toLowerCase() === accent.toLowerCase());
  const langVoice = voices.find((v) => v.lang.toLowerCase().startsWith('en'));
  if (exactVoice) {
    utterance.voice = exactVoice;
  } else if (langVoice) {
    utterance.voice = langVoice;
  }

  synth.speak(utterance);
}
