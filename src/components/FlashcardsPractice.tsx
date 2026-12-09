import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  Camera,
  CheckCircle2,
  Eye,
  Flame,
  GraduationCap,
  Headphones,
  HelpCircle,
  Layers,
  ListChecks,
  RotateCcw,
  Shuffle,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { COCO_DICTIONARY } from '../data/cocoDictionary';
import { OIV7_EXTRA_DICTIONARY } from '../data/oiv7ExtraDict';
import { recordFlashcardReview } from '../db/database';
import type { ReviewRating, VocabularyItem } from '../types/vocab';
import { speakEnglish, type SpeechAccent } from '../utils/speech';

interface FlashcardsPracticeProps {
  items: VocabularyItem[];
  selectedIds: string[] | null;
  onClearSelection: () => void;
  onGoToCamera: () => void;
  onGoToTable: () => void;
}

type PracticeMode = 'flashcards' | 'quiz' | 'dictation';
type DeckScope = 'due' | 'all';
type CardDirection = 'es-to-en' | 'en-to-es';

interface SessionStats {
  total: number;
  again: number;
  hard: number;
  good: number;
  easy: number;
}

interface QuizChoice {
  word: string;
  spanish: string;
  isCorrect: boolean;
}

const ALL_DICT_ENTRIES = [
  ...Object.values(COCO_DICTIONARY),
  ...Object.values(OIV7_EXTRA_DICTIONARY),
];

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function normalizeAnswer(text: string): string {
  return text.trim().toLowerCase().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, ' ');
}

function buildQuizChoices(target: VocabularyItem, allItems: VocabularyItem[]): QuizChoice[] {
  const targetKey = target.word.trim().toLowerCase();
  const distractors: QuizChoice[] = [];
  const used = new Set<string>([targetKey]);

  // 1. Prefer distractors from user's own vocabulary (same category first, then others)
  const sameCatSaved = shuffleArray(
    allItems.filter(
      (i) => i.word.trim().toLowerCase() !== targetKey && i.category === target.category
    )
  );
  const otherSaved = shuffleArray(
    allItems.filter(
      (i) => i.word.trim().toLowerCase() !== targetKey && i.category !== target.category
    )
  );

  for (const cand of [...sameCatSaved, ...otherSaved]) {
    const key = cand.word.trim().toLowerCase();
    if (used.has(key)) continue;
    used.add(key);
    distractors.push({ word: cand.word, spanish: cand.spanish, isCorrect: false });
    if (distractors.length >= 3) break;
  }

  // 2. Top up from offline dictionary (same category first) so 4 choices always exist
  if (distractors.length < 3) {
    const sameCatDict = shuffleArray(
      ALL_DICT_ENTRIES.filter((d) => d.category === target.category)
    );
    const otherDict = shuffleArray(
      ALL_DICT_ENTRIES.filter((d) => d.category !== target.category)
    );
    for (const d of [...sameCatDict, ...otherDict]) {
      const key = d.word.trim().toLowerCase();
      if (used.has(key)) continue;
      used.add(key);
      distractors.push({ word: d.word, spanish: d.spanish, isCorrect: false });
      if (distractors.length >= 3) break;
    }
  }

  return shuffleArray([
    { word: target.word, spanish: target.spanish, isCorrect: true },
    ...distractors.slice(0, 3),
  ]);
}

export function FlashcardsPractice({
  items,
  selectedIds,
  onClearSelection,
  onGoToCamera,
  onGoToTable,
}: FlashcardsPracticeProps) {
  const [practiceMode, setPracticeMode] = useState<PracticeMode>('flashcards');
  const [deckScope, setDeckScope] = useState<DeckScope>('due');
  const [direction, setDirection] = useState<CardDirection>('es-to-en');
  const [accent, setAccent] = useState<SpeechAccent>('en-US');
  const [queueIds, setQueueIds] = useState<string[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [sessionDone, setSessionDone] = useState(false);
  const [ratingBusy, setRatingBusy] = useState(false);
  const [streak, setStreak] = useState(0);
  const [bestStreak, setBestStreak] = useState(0);
  const [stats, setStats] = useState<SessionStats>({
    total: 0,
    again: 0,
    hard: 0,
    good: 0,
    easy: 0,
  });

  // Quiz & Dictation per-card state
  const [selectedChoice, setSelectedChoice] = useState<string | null>(null);
  const [showQuizHint, setShowQuizHint] = useState(false);
  const [typedAnswer, setTypedAnswer] = useState('');
  const [dictationResult, setDictationResult] = useState<'correct' | 'wrong' | null>(null);
  const [showDictationHint, setShowDictationHint] = useState(false);
  const dictationInputRef = useRef<HTMLInputElement | null>(null);

  const itemMap = useMemo(() => {
    const map = new Map<string, VocabularyItem>();
    for (const item of items) {
      map.set(item.id, item);
    }
    return map;
  }, [items]);

  const masteryCounts = useMemo(() => {
    let mastered = 0;
    let review = 0;
    let learning = 0;
    let fresh = 0;
    for (const item of items) {
      if (item.masteryStatus === 'mastered') mastered += 1;
      else if (item.masteryStatus === 'review') review += 1;
      else if (item.masteryStatus === 'learning') learning += 1;
      else fresh += 1;
    }
    return { mastered, review, learning, fresh };
  }, [items]);

  const resetCardInteraction = useCallback(() => {
    setIsFlipped(false);
    setSelectedChoice(null);
    setShowQuizHint(false);
    setTypedAnswer('');
    setDictationResult(null);
    setShowDictationHint(false);
  }, []);

  const buildQueue = useCallback(
    (scope: DeckScope, shuffle = false) => {
      let pool: VocabularyItem[];
      if (selectedIds && selectedIds.length > 0) {
        const set = new Set(selectedIds);
        pool = items.filter((item) => set.has(item.id));
      } else if (scope === 'due') {
        const now = Date.now();
        const due = items
          .filter((item) => item.nextReviewAt <= now)
          .sort((a, b) => a.nextReviewAt - b.nextReviewAt);
        pool = due.length > 0 ? due : [...items].sort((a, b) => a.nextReviewAt - b.nextReviewAt);
      } else {
        pool = [...items];
      }

      const ordered = shuffle ? shuffleArray(pool) : pool;
      setQueueIds(ordered.map((item) => item.id));
      setCurrentIndex(0);
      resetCardInteraction();
      setSessionDone(false);
      setStreak(0);
      setStats({ total: 0, again: 0, hard: 0, good: 0, easy: 0 });
    },
    [items, selectedIds, resetCardInteraction]
  );

  // Rebuild deck whenever selection, scope, or initial load changes
  useEffect(() => {
    if (items.length === 0) {
      setQueueIds([]);
      return;
    }
    buildQueue(deckScope, false);
    // Intentionally rebuild when selectedIds, deckScope, or item count transitions from 0
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIds, deckScope, items.length === 0]);

  const currentItem = queueIds[currentIndex] ? itemMap.get(queueIds[currentIndex]) ?? null : null;

  const quizChoices = useMemo(() => {
    if (!currentItem || practiceMode !== 'quiz') return [];
    return buildQuizChoices(currentItem, items);
    // Regenerate choices per card step
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentItem?.id, currentIndex, practiceMode]);

  // Auto-speak word when entering a Listen & Type card
  useEffect(() => {
    if (practiceMode === 'dictation' && currentItem && !sessionDone) {
      const timer = window.setTimeout(() => {
        speakEnglish(currentItem.word, { accent, rate: 0.92 });
        dictationInputRef.current?.focus();
      }, 180);
      return () => window.clearTimeout(timer);
    }
  }, [practiceMode, currentItem?.id, currentIndex, sessionDone, accent]);

  const recordOutcome = useCallback(
    async (item: VocabularyItem, rating: ReviewRating, advanceImmediately: boolean) => {
      if (ratingBusy) return;
      setRatingBusy(true);
      try {
        await recordFlashcardReview(item, rating);

        setStats((prev) => ({
          ...prev,
          total: prev.total + 1,
          [rating]: prev[rating] + 1,
        }));

        if (rating === 'again') {
          setStreak(0);
        } else {
          setStreak((prev) => {
            const next = prev + 1;
            setBestStreak((best) => Math.max(best, next));
            return next;
          });
        }

        let nextQueueLength = queueIds.length;
        if (rating === 'again' && queueIds.length > 1) {
          setQueueIds((prev) => [...prev, item.id]);
          nextQueueLength += 1;
        }

        if (advanceImmediately) {
          if (currentIndex + 1 >= nextQueueLength) {
            setSessionDone(true);
          } else {
            setCurrentIndex((prev) => prev + 1);
          }
          resetCardInteraction();
        }
      } finally {
        setRatingBusy(false);
      }
    },
    [currentIndex, queueIds.length, ratingBusy, resetCardInteraction]
  );

  const handleRate = useCallback(
    async (rating: ReviewRating) => {
      if (!currentItem) return;
      await recordOutcome(currentItem, rating, true);
    },
    [currentItem, recordOutcome]
  );

  const handleAdvanceStep = useCallback(() => {
    if (currentIndex + 1 >= queueIds.length) {
      setSessionDone(true);
    } else {
      setCurrentIndex((prev) => prev + 1);
    }
    resetCardInteraction();
  }, [currentIndex, queueIds.length, resetCardInteraction]);

  const handleSelectQuizChoice = async (choice: QuizChoice) => {
    if (!currentItem || selectedChoice !== null || ratingBusy) return;
    setSelectedChoice(choice.word);
    speakEnglish(currentItem.word, { accent });
    const rating: ReviewRating = choice.isCorrect ? (showQuizHint ? 'hard' : 'good') : 'again';
    await recordOutcome(currentItem, rating, false);
  };

  const handleCheckDictation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentItem || dictationResult !== null || ratingBusy || !typedAnswer.trim()) return;
    const expected = normalizeAnswer(currentItem.word);
    const actual = normalizeAnswer(typedAnswer);
    const isCorrect = actual === expected;
    setDictationResult(isCorrect ? 'correct' : 'wrong');
    speakEnglish(currentItem.word, { accent });
    const rating: ReviewRating = isCorrect ? (showDictationHint ? 'hard' : 'good') : 'again';
    await recordOutcome(currentItem, rating, false);
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (sessionDone || !currentItem) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        if (practiceMode === 'dictation' && dictationResult !== null && e.key === 'Enter') {
          e.preventDefault();
          handleAdvanceStep();
        }
        return;
      }

      if (practiceMode === 'flashcards') {
        if (e.code === 'Space') {
          e.preventDefault();
          setIsFlipped((prev) => !prev);
        } else if (isFlipped) {
          if (e.key === '1') handleRate('again');
          if (e.key === '2') handleRate('hard');
          if (e.key === '3') handleRate('good');
          if (e.key === '4') handleRate('easy');
        }
      } else if (practiceMode === 'quiz') {
        if (selectedChoice !== null && (e.key === 'Enter' || e.code === 'Space')) {
          e.preventDefault();
          handleAdvanceStep();
        } else if (selectedChoice === null && ['1', '2', '3', '4'].includes(e.key)) {
          const idx = Number(e.key) - 1;
          if (quizChoices[idx]) {
            void handleSelectQuizChoice(quizChoices[idx]);
          }
        }
      } else if (practiceMode === 'dictation' && dictationResult !== null && e.key === 'Enter') {
        e.preventDefault();
        handleAdvanceStep();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    sessionDone,
    currentItem,
    practiceMode,
    isFlipped,
    selectedChoice,
    dictationResult,
    quizChoices,
    handleRate,
    handleAdvanceStep,
  ]);

  if (items.length === 0) {
    return (
      <div className="rounded-2xl bg-slate-900 border border-slate-800 p-10 text-center flex flex-col items-center">
        <GraduationCap className="w-12 h-12 text-indigo-400 mb-3" />
        <h3 className="text-lg font-semibold text-white mb-1">
          No Flashcards Ready Yet
        </h3>
        <p className="text-sm text-slate-400 max-w-md mb-6">
          Detect and save at least one object to your vocabulary table first, then come back here to practice English with flashcards, quizzes, and audio dictation.
        </p>
        <div className="flex flex-wrap gap-3 justify-center">
          <button
            type="button"
            onClick={onGoToCamera}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold transition"
          >
            <Camera className="w-4 h-4" />
            Scan an Object
          </button>
          <button
            type="button"
            onClick={onGoToTable}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium transition"
          >
            Open Words Table
          </button>
        </div>
      </div>
    );
  }

  const dueCount = items.filter((item) => item.nextReviewAt <= Date.now()).length;
  const totalCount = Math.max(1, items.length);

  return (
    <div className="max-w-2xl mx-auto flex flex-col gap-4">
      {/* Mode Switcher + Mastery / Streak Strip */}
      <div className="rounded-2xl bg-slate-900 border border-slate-800 p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Practice Mode Tabs */}
          <div className="inline-flex rounded-xl bg-slate-950 border border-slate-800 p-1 text-xs">
            <button
              type="button"
              onClick={() => {
                setPracticeMode('flashcards');
                resetCardInteraction();
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition ${
                practiceMode === 'flashcards'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Flashcards
            </button>
            <button
              type="button"
              onClick={() => {
                setPracticeMode('quiz');
                resetCardInteraction();
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition ${
                practiceMode === 'quiz'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <ListChecks className="w-3.5 h-3.5" />
              Quiz (4-Choice)
            </button>
            <button
              type="button"
              onClick={() => {
                setPracticeMode('dictation');
                resetCardInteraction();
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition ${
                practiceMode === 'dictation'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Headphones className="w-3.5 h-3.5" />
              Listen &amp; Type
            </button>
          </div>

          {/* Streak Pill */}
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs">
            <Flame className={`w-4 h-4 ${streak > 0 ? 'text-amber-400' : 'text-slate-500'}`} />
            <span className="text-slate-300">
              Streak: <strong className="text-amber-300">{streak}</strong>
            </span>
            {bestStreak > 0 && (
              <span className="text-slate-500">· Best {bestStreak}</span>
            )}
          </div>
        </div>

        {/* Mastery Progress Bar */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>
              Mastery:{' '}
              <strong className="text-emerald-300">
                {masteryCounts.mastered}/{items.length}
              </strong>{' '}
              mastered
            </span>
            <span className="flex items-center gap-2">
              <span className="text-indigo-300">{masteryCounts.review} review</span>
              <span>·</span>
              <span className="text-amber-300">{masteryCounts.learning} learning</span>
              <span>·</span>
              <span className="text-slate-400">{masteryCounts.fresh} new</span>
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-slate-950 overflow-hidden flex">
            <div
              className="bg-emerald-400 transition-all duration-300"
              style={{ width: `${(masteryCounts.mastered / totalCount) * 100}%` }}
            />
            <div
              className="bg-indigo-400 transition-all duration-300"
              style={{ width: `${(masteryCounts.review / totalCount) * 100}%` }}
            />
            <div
              className="bg-amber-400 transition-all duration-300"
              style={{ width: `${(masteryCounts.learning / totalCount) * 100}%` }}
            />
          </div>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-900 border border-slate-800 p-3">
        <div className="flex flex-wrap items-center gap-2">
          {selectedIds && selectedIds.length > 0 ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">
              Practicing {selectedIds.length} selected
              <button
                type="button"
                onClick={onClearSelection}
                className="hover:text-white"
                aria-label="Clear selected practice filter"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          ) : (
            <div className="inline-flex rounded-xl bg-slate-950 border border-slate-800 p-1 text-xs">
              <button
                type="button"
                onClick={() => setDeckScope('due')}
                className={`px-3 py-1 rounded-lg font-medium transition ${
                  deckScope === 'due'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Due ({dueCount || items.length})
              </button>
              <button
                type="button"
                onClick={() => setDeckScope('all')}
                className={`px-3 py-1 rounded-lg font-medium transition ${
                  deckScope === 'all'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                All ({items.length})
              </button>
            </div>
          )}

          {practiceMode === 'flashcards' && (
            <button
              type="button"
              onClick={() =>
                setDirection((d) => (d === 'es-to-en' ? 'en-to-es' : 'es-to-en'))
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-medium text-slate-300 hover:text-white transition"
              title="Switch prompt direction"
            >
              <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-400" />
              {direction === 'es-to-en' ? 'Photo / ES → EN' : 'EN → ES'}
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl bg-slate-950 border border-slate-800 p-1 text-xs">
            <button
              type="button"
              onClick={() => setAccent('en-US')}
              className={`px-2 py-1 rounded-lg font-medium transition ${
                accent === 'en-US' ? 'bg-slate-800 text-white' : 'text-slate-400'
              }`}
            >
              US
            </button>
            <button
              type="button"
              onClick={() => setAccent('en-GB')}
              className={`px-2 py-1 rounded-lg font-medium transition ${
                accent === 'en-GB' ? 'bg-slate-800 text-white' : 'text-slate-400'
              }`}
            >
              UK
            </button>
          </div>

          <button
            type="button"
            onClick={() => buildQueue(deckScope, true)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-medium text-slate-300 hover:text-white transition"
            title="Shuffle deck"
          >
            <Shuffle className="w-3.5 h-3.5" />
            Shuffle
          </button>
        </div>
      </div>

      {/* Session Completed Screen */}
      {sessionDone ? (
        <div className="rounded-3xl bg-slate-900 border border-slate-800 p-8 text-center shadow-xl">
          <CheckCircle2 className="w-14 h-14 text-emerald-400 mx-auto mb-3" />
          <h2 className="text-2xl font-bold text-white mb-1">Session Complete!</h2>
          <p className="text-sm text-slate-400 mb-6">
            You reviewed <strong>{stats.total}</strong>{' '}
            {stats.total === 1 ? 'word' : 'words'}
            {bestStreak > 0 ? ` with a best streak of ${bestStreak}` : ''} and updated your spaced-repetition schedule.
          </p>

          <div className="grid grid-cols-4 gap-2 max-w-md mx-auto mb-6">
            <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3">
              <p className="text-xs text-rose-300">Again</p>
              <p className="text-xl font-bold text-rose-400">{stats.again}</p>
            </div>
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3">
              <p className="text-xs text-amber-300">Hard</p>
              <p className="text-xl font-bold text-amber-400">{stats.hard}</p>
            </div>
            <div className="rounded-xl bg-indigo-500/10 border border-indigo-500/30 p-3">
              <p className="text-xs text-indigo-300">Good</p>
              <p className="text-xl font-bold text-indigo-400">{stats.good}</p>
            </div>
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3">
              <p className="text-xs text-emerald-300">Easy</p>
              <p className="text-xl font-bold text-emerald-400">{stats.easy}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => buildQueue('all', true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold transition"
            >
              <RotateCcw className="w-4 h-4" />
              Practice Again (Shuffled)
            </button>
            <button
              type="button"
              onClick={onGoToTable}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium transition"
            >
              Back to Words Table
            </button>
          </div>
        </div>
      ) : currentItem ? (
        <>
          {/* Session Progress Bar */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400 px-1">
              <span>
                Card <strong className="text-white">{currentIndex + 1}</strong> of{' '}
                {queueIds.length}
              </span>
              <span>{currentItem.category}</span>
            </div>
            <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all duration-300"
                style={{
                  width: `${Math.min(100, ((currentIndex + 1) / Math.max(1, queueIds.length)) * 100)}%`,
                }}
              />
            </div>
          </div>

          {/* MODE 1: 3D FLIP FLASHCARD */}
          {practiceMode === 'flashcards' && (
            <>
              <div className="perspective-1000 w-full">
                <div
                  className={`relative w-full min-h-[380px] sm:min-h-[420px] transition-transform duration-500 transform-style-3d ${
                    isFlipped ? 'rotate-y-180' : ''
                  }`}
                >
                  {/* FRONT FACE */}
                  <div className="absolute inset-0 backface-hidden rounded-3xl bg-slate-900 border border-slate-800 shadow-2xl p-6 flex flex-col items-center justify-between text-center">
                    <span className="text-xs font-semibold uppercase tracking-wider text-indigo-400">
                      {direction === 'es-to-en'
                        ? 'What is this in English?'
                        : 'What does this mean in Spanish?'}
                    </span>

                    <div className="flex flex-col items-center gap-4 my-auto py-4 w-full">
                      {currentItem.imageDataUrl && (
                        <img
                          src={currentItem.imageDataUrl}
                          alt="Object to recall"
                          className="w-44 h-44 sm:w-52 sm:h-52 rounded-2xl object-cover border-2 border-slate-700 shadow-lg bg-slate-950"
                        />
                      )}

                      {direction === 'es-to-en' ? (
                        <div className="space-y-1">
                          {currentItem.spanish && (
                            <p className="text-2xl sm:text-3xl font-bold text-white">
                              {currentItem.spanish}
                            </p>
                          )}
                          {!currentItem.imageDataUrl && !currentItem.spanish && (
                            <p className="text-base text-slate-300 max-w-md">
                              {currentItem.definition}
                            </p>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <p className="text-3xl sm:text-4xl font-bold text-white">
                            {currentItem.word}
                          </p>
                          {currentItem.phoneticIpa && (
                            <p className="text-sm text-slate-400">{currentItem.phoneticIpa}</p>
                          )}
                          <button
                            type="button"
                            onClick={() => speakEnglish(currentItem.word, { accent })}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-indigo-500/20 text-indigo-300 hover:bg-indigo-500/30 text-xs font-semibold transition"
                          >
                            <Volume2 className="w-4 h-4" />
                            Listen
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="w-full flex items-center justify-center gap-3">
                      {direction === 'es-to-en' && (
                        <button
                          type="button"
                          onClick={() =>
                            speakEnglish(currentItem.word, { accent, rate: 0.85 })
                          }
                          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium transition"
                        >
                          <Volume2 className="w-4 h-4 text-indigo-400" />
                          Audio Hint
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setIsFlipped(true)}
                        className="flex-1 max-w-xs inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold shadow-lg transition"
                      >
                        <Eye className="w-4 h-4" />
                        Show Answer
                      </button>
                    </div>
                  </div>

                  {/* BACK FACE */}
                  <div className="absolute inset-0 backface-hidden rotate-y-180 rounded-3xl bg-slate-900 border border-indigo-500/40 shadow-2xl p-6 flex flex-col justify-between">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                          Answer
                        </span>
                        <div className="flex items-center gap-2.5 mt-1 flex-wrap">
                          <h3 className="text-3xl font-bold text-white">{currentItem.word}</h3>
                          <button
                            type="button"
                            onClick={() => speakEnglish(currentItem.word, { accent })}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-indigo-500/20 text-indigo-300 hover:bg-indigo-500/30 text-xs font-semibold transition"
                          >
                            <Volume2 className="w-4 h-4" />
                            Pronounce
                          </button>
                        </div>
                        {currentItem.phoneticIpa && (
                          <p className="text-sm text-slate-400 mt-0.5">
                            {currentItem.phoneticIpa} ·{' '}
                            <span className="italic">{currentItem.partOfSpeech}</span>
                          </p>
                        )}
                      </div>

                      {currentItem.imageDataUrl && (
                        <img
                          src={currentItem.imageDataUrl}
                          alt={currentItem.word}
                          className="w-20 h-20 rounded-xl object-cover border border-slate-700 shrink-0"
                        />
                      )}
                    </div>

                    <div className="space-y-3 my-4">
                      <div className="rounded-xl bg-indigo-500/10 border border-indigo-500/25 px-4 py-3">
                        <p className="text-[11px] uppercase tracking-wider text-indigo-300 font-semibold">
                          Spanish (Español)
                        </p>
                        <p className="text-lg font-semibold text-white mt-0.5">
                          {currentItem.spanish || '—'}
                        </p>
                      </div>

                      {currentItem.definition && (
                        <div className="rounded-xl bg-slate-950/70 border border-slate-800 px-4 py-3">
                          <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                            Definition
                          </p>
                          <p className="text-sm text-slate-200 mt-0.5">
                            {currentItem.definition}
                          </p>
                        </div>
                      )}

                      {currentItem.exampleSentence && (
                        <div className="rounded-xl bg-slate-950/70 border border-slate-800 px-4 py-3 flex items-start justify-between gap-3">
                          <div>
                            <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                              Example Sentence
                            </p>
                            <p className="text-sm text-slate-200 italic mt-0.5">
                              &ldquo;{currentItem.exampleSentence}&rdquo;
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              speakEnglish(currentItem.exampleSentence, { accent, rate: 0.92 })
                            }
                            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-indigo-300 shrink-0 transition"
                            title="Listen to example sentence"
                            aria-label="Listen to example sentence"
                          >
                            <Volume2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* SM-2 Rating Buttons */}
                    <div className="space-y-2">
                      <p className="text-xs text-center text-slate-400">
                        How well did you remember this word?
                      </p>
                      <div className="grid grid-cols-4 gap-2">
                        <button
                          type="button"
                          disabled={ratingBusy}
                          onClick={() => handleRate('again')}
                          className="flex flex-col items-center py-2.5 px-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 transition disabled:opacity-50"
                        >
                          <span className="text-sm font-bold">Again</span>
                          <span className="text-[10px] opacity-80">Retry soon</span>
                        </button>
                        <button
                          type="button"
                          disabled={ratingBusy}
                          onClick={() => handleRate('hard')}
                          className="flex flex-col items-center py-2.5 px-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 transition disabled:opacity-50"
                        >
                          <span className="text-sm font-bold">Hard</span>
                          <span className="text-[10px] opacity-80">1–3 days</span>
                        </button>
                        <button
                          type="button"
                          disabled={ratingBusy}
                          onClick={() => handleRate('good')}
                          className="flex flex-col items-center py-2.5 px-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/40 text-indigo-200 transition disabled:opacity-50"
                        >
                          <span className="text-sm font-bold">Good</span>
                          <span className="text-[10px] opacity-80">Standard</span>
                        </button>
                        <button
                          type="button"
                          disabled={ratingBusy}
                          onClick={() => handleRate('easy')}
                          className="flex flex-col items-center py-2.5 px-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 transition disabled:opacity-50"
                        >
                          <span className="text-sm font-bold">Easy</span>
                          <span className="text-[10px] opacity-80">Longer gap</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <p className="text-center text-xs text-slate-500 hidden sm:block">
                Shortcuts: Press <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">Space</kbd> to flip ·{' '}
                <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">1</kbd>–
                <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">4</kbd> to rate
              </p>
            </>
          )}

          {/* MODE 2: PHOTO -> WORD 4-CHOICE QUIZ */}
          {practiceMode === 'quiz' && (
            <div className="rounded-3xl bg-slate-900 border border-slate-800 shadow-2xl p-6 space-y-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-indigo-400">
                  Choose the right English word
                </span>
                {selectedChoice === null && (
                  <button
                    type="button"
                    onClick={() => setShowQuizHint((h) => !h)}
                    className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-indigo-300 transition"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                    {showQuizHint ? 'Hide Spanish hint' : 'Spanish hint'}
                  </button>
                )}
              </div>

              <div className="flex flex-col items-center text-center gap-3">
                {currentItem.imageDataUrl ? (
                  <img
                    src={currentItem.imageDataUrl}
                    alt="Identify this object"
                    className="w-44 h-44 sm:w-52 sm:h-52 rounded-2xl object-cover border-2 border-slate-700 shadow-lg bg-slate-950"
                  />
                ) : (
                  <div className="rounded-2xl bg-slate-950 border border-slate-800 px-5 py-6 max-w-md">
                    <p className="text-lg font-semibold text-white">
                      {currentItem.spanish || currentItem.definition}
                    </p>
                  </div>
                )}

                {(showQuizHint || selectedChoice !== null) && currentItem.spanish && (
                  <p className="text-base font-semibold text-indigo-300">
                    {currentItem.spanish}
                    {selectedChoice !== null && currentItem.phoneticIpa
                      ? ` · ${currentItem.phoneticIpa}`
                      : ''}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {quizChoices.map((choice, idx) => {
                  const isPicked = selectedChoice === choice.word;
                  const revealed = selectedChoice !== null;
                  let btnStyle =
                    'bg-slate-950 border-slate-700 text-slate-100 hover:border-indigo-400 hover:bg-slate-800';
                  if (revealed) {
                    if (choice.isCorrect) {
                      btnStyle =
                        'bg-emerald-500/20 border-emerald-400 text-emerald-200 ring-1 ring-emerald-400/50';
                    } else if (isPicked) {
                      btnStyle = 'bg-rose-500/20 border-rose-400 text-rose-200';
                    } else {
                      btnStyle = 'bg-slate-950/50 border-slate-800 text-slate-500';
                    }
                  }

                  return (
                    <button
                      key={choice.word}
                      type="button"
                      disabled={revealed || ratingBusy}
                      onClick={() => void handleSelectQuizChoice(choice)}
                      className={`flex items-center justify-between gap-2 px-4 py-3.5 rounded-xl border text-left font-semibold text-sm transition ${btnStyle}`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span className="w-6 h-6 rounded-lg bg-slate-800/80 text-slate-300 text-xs flex items-center justify-center shrink-0">
                          {idx + 1}
                        </span>
                        <span className="truncate">{choice.word}</span>
                      </span>
                      {revealed && choice.isCorrect && (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      )}
                      {revealed && isPicked && !choice.isCorrect && (
                        <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>

              {selectedChoice !== null && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
                  <div className="text-xs text-slate-300">
                    {currentItem.exampleSentence && (
                      <p className="italic text-slate-400">
                        &ldquo;{currentItem.exampleSentence}&rdquo;
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 ml-auto">
                    <button
                      type="button"
                      onClick={() => speakEnglish(currentItem.word, { accent })}
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-indigo-300 text-xs font-semibold transition"
                    >
                      <Volume2 className="w-4 h-4" />
                      Pronounce
                    </button>
                    <button
                      type="button"
                      onClick={handleAdvanceStep}
                      className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold transition"
                    >
                      Next
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* MODE 3: LISTEN & TYPE DICTATION */}
          {practiceMode === 'dictation' && (
            <div className="rounded-3xl bg-slate-900 border border-slate-800 shadow-2xl p-6 space-y-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-indigo-400">
                  Listen &amp; type the English word
                </span>
                {dictationResult === null && (
                  <button
                    type="button"
                    onClick={() => setShowDictationHint((h) => !h)}
                    className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-indigo-300 transition"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                    {showDictationHint ? 'Hide hint' : 'Photo & Spanish hint'}
                  </button>
                )}
              </div>

              <div className="flex flex-col items-center text-center gap-3 py-2">
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => speakEnglish(currentItem.word, { accent, rate: 0.95 })}
                    className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold shadow-lg transition"
                  >
                    <Volume2 className="w-5 h-5" />
                    Play Audio
                  </button>
                  <button
                    type="button"
                    onClick={() => speakEnglish(currentItem.word, { accent, rate: 0.72 })}
                    className="inline-flex items-center gap-1.5 px-4 py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition"
                  >
                    Slow (0.75×)
                  </button>
                </div>

                {(showDictationHint || dictationResult !== null) && (
                  <div className="flex flex-col items-center gap-2 mt-2">
                    {currentItem.imageDataUrl && (
                      <img
                        src={currentItem.imageDataUrl}
                        alt="Visual hint"
                        className="w-32 h-32 rounded-2xl object-cover border border-slate-700 bg-slate-950"
                      />
                    )}
                    {currentItem.spanish && (
                      <p className="text-base font-semibold text-indigo-300">
                        {currentItem.spanish}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <form onSubmit={handleCheckDictation} className="space-y-3">
                <div className="flex gap-2">
                  <input
                    ref={dictationInputRef}
                    type="text"
                    value={typedAnswer}
                    disabled={dictationResult !== null}
                    onChange={(e) => setTypedAnswer(e.target.value)}
                    placeholder="Type what you heard in English…"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="flex-1 rounded-xl bg-slate-950 border border-slate-700 px-4 py-3 text-base text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500 disabled:opacity-75"
                  />
                  {dictationResult === null ? (
                    <button
                      type="submit"
                      disabled={!typedAnswer.trim() || ratingBusy}
                      className="px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-bold transition disabled:opacity-40"
                    >
                      Check
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleAdvanceStep}
                      className="inline-flex items-center gap-1.5 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold transition"
                    >
                      Next
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  )}
                </div>

                {dictationResult !== null && (
                  <div
                    className={`rounded-2xl p-4 border space-y-1.5 ${
                      dictationResult === 'correct'
                        ? 'bg-emerald-500/10 border-emerald-500/35'
                        : 'bg-rose-500/10 border-rose-500/35'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {dictationResult === 'correct' ? (
                          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                        ) : (
                          <XCircle className="w-5 h-5 text-rose-400 shrink-0" />
                        )}
                        <span className="font-bold text-white text-lg">
                          {currentItem.word}
                        </span>
                        {currentItem.phoneticIpa && (
                          <span className="text-xs text-slate-400">
                            {currentItem.phoneticIpa}
                          </span>
                        )}
                      </div>
                      <span
                        className={`text-xs font-semibold ${
                          dictationResult === 'correct' ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {dictationResult === 'correct' ? 'Exact match!' : 'Check spelling'}
                      </span>
                    </div>
                    {currentItem.exampleSentence && (
                      <p className="text-xs text-slate-300 italic">
                        &ldquo;{currentItem.exampleSentence}&rdquo;
                      </p>
                    )}
                  </div>
                )}
              </form>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
