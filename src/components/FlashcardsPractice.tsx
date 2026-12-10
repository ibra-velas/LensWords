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
  Trophy,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { COCO_DICTIONARY } from '../data/cocoDictionary';
import { OIV7_EXTRA_DICTIONARY } from '../data/oiv7ExtraDict';
import { recordFlashcardReview } from '../db/database';
import { recordDailyLearningActivity, useDailyStreak } from '../hooks/useDailyStreak';
import type { ReviewRating, VocabularyItem } from '../types/vocab';
import { getCategoryLabelEs } from '../utils/labelsEs';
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
  const { currentStreak: dailyStreak } = useDailyStreak();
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
  const [streakSecuredToast, setStreakSecuredToast] = useState<string | null>(null);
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

  useEffect(() => {
    if (items.length === 0) {
      setQueueIds([]);
      return;
    }
    buildQueue(deckScope, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIds, deckScope, items.length === 0]);

  const currentItem = queueIds[currentIndex] ? itemMap.get(queueIds[currentIndex]) ?? null : null;

  const quizChoices = useMemo(() => {
    if (!currentItem || practiceMode !== 'quiz') return [];
    return buildQuizChoices(currentItem, items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentItem?.id, currentIndex, practiceMode]);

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
        const streakRes = recordDailyLearningActivity();
        if (streakRes.streakJustSecuredToday) {
          setStreakSecuredToast(
            `¡Racha diaria asegurada! ${streakRes.currentStreak} ${
              streakRes.currentStreak === 1 ? 'día' : 'días'
            } seguidos 🔥`
          );
          window.setTimeout(() => setStreakSecuredToast(null), 4000);
        }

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
      <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] p-8 sm:p-10 text-center flex flex-col items-center shadow-sm">
        <div className="w-20 h-20 rounded-3xl bg-gradient-to-br from-emerald-500 to-cyan-500 text-white flex items-center justify-center shadow-lg shadow-emerald-500/20 mb-4">
          <GraduationCap className="w-10 h-10" />
        </div>
        <h3 className="text-2xl font-black font-display text-slate-900 dark:text-white mb-2">
          Aún no tienes tarjetas para practicar
        </h3>
        <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 max-w-md mb-6 leading-relaxed">
          Primero escanea y guarda al menos un objeto en Mis Palabras, y luego regresa aquí para practicar con tarjetas 3D, quiz y dictado.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 w-full sm:w-auto justify-center">
          <button
            type="button"
            onClick={onGoToCamera}
            className="min-h-14 inline-flex items-center justify-center gap-2.5 px-6 rounded-2xl btn-3d btn-3d-coral font-display font-extrabold text-base"
          >
            <Camera className="w-5 h-5" />
            Escanear un objeto
          </button>
          <button
            type="button"
            onClick={onGoToTable}
            className="min-h-14 inline-flex items-center justify-center gap-2 px-5 rounded-2xl btn-3d btn-3d-surface font-display font-extrabold text-sm"
          >
            Ir a Mis Palabras
          </button>
        </div>
      </div>
    );
  }

  const dueCount = items.filter((item) => item.nextReviewAt <= Date.now()).length;
  const totalCount = Math.max(1, items.length);

  return (
    <div className="max-w-2xl mx-auto flex flex-col gap-4">
      {/* Daily Streak Secured Banner */}
      {streakSecuredToast && (
        <div className="rounded-2xl bg-gradient-to-r from-amber-400 to-orange-400 text-amber-950 px-4 py-3 font-display font-black text-sm flex items-center justify-center gap-2 shadow-lg animate-pop-in">
          <Flame className="w-5 h-5 fill-amber-950 shrink-0" />
          <span>{streakSecuredToast}</span>
        </div>
      )}

      {/* Mode Switcher + Mastery Strip */}
      <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] p-3.5 sm:p-4 space-y-3.5 shadow-sm">
        {/* 3 Big Playful Mode Tabs (>= 48px) */}
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => {
              setPracticeMode('flashcards');
              resetCardInteraction();
            }}
            className={`min-h-12 px-2.5 rounded-2xl font-display font-extrabold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 border-2 transition active:scale-95 ${
              practiceMode === 'flashcards'
                ? 'bg-blue-600 border-blue-700 text-white shadow-sm'
                : 'bg-slate-50 dark:bg-[#0B1220] border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-300'
            }`}
          >
            <Layers className="w-4 h-4 shrink-0" />
            <span>Tarjetas</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setPracticeMode('quiz');
              resetCardInteraction();
            }}
            className={`min-h-12 px-2.5 rounded-2xl font-display font-extrabold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 border-2 transition active:scale-95 ${
              practiceMode === 'quiz'
                ? 'bg-cyan-600 border-cyan-700 text-white shadow-sm'
                : 'bg-slate-50 dark:bg-[#0B1220] border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-300'
            }`}
          >
            <ListChecks className="w-4 h-4 shrink-0" />
            <span>Quiz</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setPracticeMode('dictation');
              resetCardInteraction();
            }}
            className={`min-h-12 px-2.5 rounded-2xl font-display font-extrabold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 border-2 transition active:scale-95 ${
              practiceMode === 'dictation'
                ? 'bg-amber-400 border-amber-500 text-amber-950 shadow-sm'
                : 'bg-slate-50 dark:bg-[#0B1220] border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-300'
            }`}
          >
            <Headphones className="w-4 h-4 shrink-0" />
            <span>Dictado</span>
          </button>
        </div>

        {/* Mastery Multi-Color Progress Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400 flex-wrap gap-1">
            <span>
              Dominio:{' '}
              <strong className="text-emerald-600 dark:text-emerald-400 font-extrabold">
                {masteryCounts.mastered}/{items.length}
              </strong>{' '}
              dominadas
            </span>
            <span className="inline-flex items-center gap-2 text-[11px]">
              <span className="text-blue-600 dark:text-blue-400 font-bold">
                {masteryCounts.review} repaso
              </span>
              <span>·</span>
              <span className="text-amber-600 dark:text-amber-400 font-bold">
                {masteryCounts.learning} aprendiendo
              </span>
              <span>·</span>
              <span className="text-cyan-600 dark:text-cyan-400 font-bold">
                {masteryCounts.fresh} nuevas
              </span>
            </span>
          </div>
          <div className="h-2.5 rounded-full bg-slate-100 dark:bg-[#0B1220] overflow-hidden flex border border-slate-200 dark:border-[#22314D]">
            <div
              className="bg-emerald-500 transition-all duration-300"
              style={{ width: `${(masteryCounts.mastered / totalCount) * 100}%` }}
            />
            <div
              className="bg-blue-500 transition-all duration-300"
              style={{ width: `${(masteryCounts.review / totalCount) * 100}%` }}
            />
            <div
              className="bg-amber-400 transition-all duration-300"
              style={{ width: `${(masteryCounts.learning / totalCount) * 100}%` }}
            />
          </div>
        </div>

        {/* Session Controls (All >= 44px height for thumb) */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t-2 border-slate-100 dark:border-[#1E2C47]">
          <div className="flex flex-wrap items-center gap-2">
            {selectedIds && selectedIds.length > 0 ? (
              <span className="min-h-11 inline-flex items-center gap-2 px-3.5 rounded-2xl bg-emerald-100 dark:bg-emerald-500/15 border-2 border-emerald-300 dark:border-emerald-500/35 text-emerald-800 dark:text-emerald-300 text-xs font-extrabold">
                Practicando {selectedIds.length} elegidas
                <button
                  type="button"
                  onClick={onClearSelection}
                  className="w-8 h-8 rounded-xl bg-emerald-200/80 dark:bg-emerald-500/20 flex items-center justify-center"
                  aria-label="Quitar filtro de selección"
                >
                  <X className="w-4 h-4" />
                </button>
              </span>
            ) : (
              <div className="inline-flex rounded-2xl bg-slate-100 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] p-1">
                <button
                  type="button"
                  onClick={() => setDeckScope('due')}
                  className={`min-h-11 px-3.5 rounded-xl text-xs font-extrabold transition ${
                    deckScope === 'due'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Hoy ({dueCount || items.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDeckScope('all')}
                  className={`min-h-11 px-3.5 rounded-xl text-xs font-extrabold transition ${
                    deckScope === 'all'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Todas ({items.length})
                </button>
              </div>
            )}

            {practiceMode === 'flashcards' && (
              <button
                type="button"
                onClick={() =>
                  setDirection((d) => (d === 'es-to-en' ? 'en-to-es' : 'es-to-en'))
                }
                className="min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-2xl bg-slate-50 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] text-xs font-extrabold text-slate-700 dark:text-slate-200 hover:border-blue-400 transition active:scale-95"
                title="Cambiar dirección de la tarjeta"
              >
                <ArrowLeftRight className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                {direction === 'es-to-en' ? 'Foto/ES → EN' : 'EN → ES'}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-2xl bg-slate-100 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] p-1">
              <button
                type="button"
                onClick={() => setAccent('en-US')}
                className={`min-h-11 min-w-11 px-2.5 rounded-xl text-xs font-extrabold transition ${
                  accent === 'en-US'
                    ? 'bg-white dark:bg-[#1E2C47] text-blue-600 dark:text-blue-300 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                US
              </button>
              <button
                type="button"
                onClick={() => setAccent('en-GB')}
                className={`min-h-11 min-w-11 px-2.5 rounded-xl text-xs font-extrabold transition ${
                  accent === 'en-GB'
                    ? 'bg-white dark:bg-[#1E2C47] text-blue-600 dark:text-blue-300 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                UK
              </button>
            </div>

            <button
              type="button"
              onClick={() => buildQueue(deckScope, true)}
              className="min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-2xl bg-slate-50 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] text-xs font-extrabold text-slate-700 dark:text-slate-200 hover:border-blue-400 transition active:scale-95"
              title="Mezclar mazo"
            >
              <Shuffle className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
              Mezclar
            </button>
          </div>
        </div>
      </div>

      {/* Session Completed Celebration Screen */}
      {sessionDone ? (
        <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-emerald-300 dark:border-emerald-500/40 p-7 sm:p-9 text-center shadow-xl animate-pop-in">
          <div className="inline-flex items-center justify-center w-22 h-22 rounded-3xl bg-gradient-to-br from-amber-400 via-yellow-400 to-emerald-500 text-white shadow-xl shadow-amber-500/25 mb-4">
            <Trophy className="w-12 h-12" />
          </div>

          <h2 className="text-3xl font-black font-display text-slate-900 dark:text-white mb-2">
            ¡Sesión completada!
          </h2>
          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 mb-5 max-w-md mx-auto">
            Repasaste <strong className="text-slate-900 dark:text-white">{stats.total}</strong>{' '}
            {stats.total === 1 ? 'palabra' : 'palabras'}
            {bestStreak > 0 ? ` con una racha de ${bestStreak} aciertos` : ''} y actualizaste tu repaso espaciado.
          </p>

          {/* Daily Streak Badge */}
          <div className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-amber-100 dark:bg-amber-500/20 border-2 border-amber-300 dark:border-amber-500/40 text-amber-900 dark:text-amber-300 font-display font-black text-sm mb-6">
            <Flame className="w-5 h-5 text-amber-500 fill-amber-400" />
            Racha diaria: {dailyStreak} {dailyStreak === 1 ? 'día' : 'días'}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 max-w-md mx-auto mb-6">
            <div className="rounded-2xl bg-red-50 dark:bg-red-500/15 border-2 border-red-200 dark:border-red-500/30 p-3">
              <p className="text-xs font-extrabold text-red-600 dark:text-red-300">Otra vez</p>
              <p className="text-2xl font-black font-display text-red-600 dark:text-red-400">
                {stats.again}
              </p>
            </div>
            <div className="rounded-2xl bg-amber-50 dark:bg-amber-500/15 border-2 border-amber-200 dark:border-amber-500/30 p-3">
              <p className="text-xs font-extrabold text-amber-700 dark:text-amber-300">Difícil</p>
              <p className="text-2xl font-black font-display text-amber-600 dark:text-amber-400">
                {stats.hard}
              </p>
            </div>
            <div className="rounded-2xl bg-blue-50 dark:bg-blue-500/15 border-2 border-blue-200 dark:border-blue-500/30 p-3">
              <p className="text-xs font-extrabold text-blue-700 dark:text-blue-300">Bien</p>
              <p className="text-2xl font-black font-display text-blue-600 dark:text-blue-400">
                {stats.good}
              </p>
            </div>
            <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-500/15 border-2 border-emerald-200 dark:border-emerald-500/30 p-3">
              <p className="text-xs font-extrabold text-emerald-700 dark:text-emerald-300">Fácil</p>
              <p className="text-2xl font-black font-display text-emerald-600 dark:text-emerald-400">
                {stats.easy}
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => buildQueue('all', true)}
              className="min-h-14 inline-flex items-center justify-center gap-2 px-6 rounded-2xl btn-3d btn-3d-jungle font-display font-extrabold text-base"
            >
              <RotateCcw className="w-5 h-5" />
              Practicar otra vez
            </button>
            <button
              type="button"
              onClick={onGoToTable}
              className="min-h-14 inline-flex items-center justify-center gap-2 px-5 rounded-2xl btn-3d btn-3d-surface font-display font-extrabold text-sm"
            >
              Volver a Mis Palabras
            </button>
          </div>
        </div>
      ) : currentItem ? (
        <>
          {/* Thick Duolingo-Style Session Progress Bar + Session Streak */}
          <div className="space-y-2 px-1">
            <div className="flex items-center justify-between text-xs font-bold text-slate-600 dark:text-slate-300">
              <span>
                Tarjeta{' '}
                <strong className="text-slate-900 dark:text-white font-black">
                  {currentIndex + 1}
                </strong>{' '}
                de {queueIds.length}
              </span>

              <div className="flex items-center gap-2">
                {streak > 0 && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 font-black">
                    <Flame className="w-3.5 h-3.5 text-amber-500 fill-amber-400" />
                    {streak} seguidos
                  </span>
                )}
                <span className="px-2.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold">
                  {getCategoryLabelEs(currentItem.category)}
                </span>
              </div>
            </div>

            <div className="h-4 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden p-0.5">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 via-cyan-500 to-blue-500 transition-all duration-300"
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
                  className={`relative w-full min-h-[450px] sm:min-h-[460px] transition-transform duration-500 transform-style-3d ${
                    isFlipped ? 'rotate-y-180' : ''
                  }`}
                >
                  {/* FRONT FACE */}
                  <div className="absolute inset-0 backface-hidden rounded-3xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] shadow-xl p-5 sm:p-6 flex flex-col items-center justify-between text-center">
                    <span className="inline-flex items-center px-3.5 py-1 rounded-full bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 text-xs font-black uppercase tracking-wider">
                      {direction === 'es-to-en'
                        ? '¿Cómo se dice en inglés?'
                        : '¿Qué significa en español?'}
                    </span>

                    <div className="flex flex-col items-center gap-4 my-auto py-3 w-full">
                      {currentItem.imageDataUrl && (
                        <img
                          src={currentItem.imageDataUrl}
                          alt="Objeto a recordar"
                          className="w-44 h-44 sm:w-52 sm:h-52 rounded-3xl object-cover border-4 border-slate-100 dark:border-[#22314D] shadow-md bg-slate-100 dark:bg-slate-950"
                        />
                      )}

                      {direction === 'es-to-en' ? (
                        <div className="space-y-1">
                          {currentItem.spanish && (
                            <p className="text-3xl sm:text-4xl font-black font-display text-slate-900 dark:text-white">
                              {currentItem.spanish}
                            </p>
                          )}
                          {!currentItem.imageDataUrl && !currentItem.spanish && (
                            <p className="text-base font-medium text-slate-600 dark:text-slate-300 max-w-md">
                              {currentItem.definition}
                            </p>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          <p className="text-3xl sm:text-4xl font-black font-display text-slate-900 dark:text-white">
                            {currentItem.word}
                          </p>
                          {currentItem.phoneticIpa && (
                            <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
                              {currentItem.phoneticIpa}
                            </p>
                          )}
                          <button
                            type="button"
                            onClick={() => speakEnglish(currentItem.word, { accent })}
                            className="min-h-12 inline-flex items-center gap-2 px-5 rounded-2xl bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-500/30 text-sm font-extrabold transition active:scale-95"
                          >
                            <Volume2 className="w-5 h-5" />
                            Escuchar
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="w-full flex items-center justify-center gap-2.5">
                      {direction === 'es-to-en' && (
                        <button
                          type="button"
                          onClick={() =>
                            speakEnglish(currentItem.word, { accent, rate: 0.85 })
                          }
                          className="min-h-14 inline-flex items-center justify-center gap-2 px-4 rounded-2xl btn-3d btn-3d-surface font-display font-extrabold text-sm shrink-0"
                          title="Escuchar pista de audio"
                        >
                          <Volume2 className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                          Pista
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setIsFlipped(true)}
                        className="flex-1 min-h-14 inline-flex items-center justify-center gap-2.5 px-6 rounded-2xl btn-3d btn-3d-cobalt font-display font-black text-base shadow-md"
                      >
                        <Eye className="w-5 h-5" />
                        Mostrar respuesta
                      </button>
                    </div>
                  </div>

                  {/* BACK FACE */}
                  <div className="absolute inset-0 backface-hidden rotate-y-180 rounded-3xl bg-white dark:bg-[#131D31] border-2 border-blue-400 dark:border-blue-500/50 shadow-xl p-5 sm:p-6 flex flex-col justify-between overflow-y-auto">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <span className="text-xs font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                          Respuesta
                        </span>
                        <div className="flex items-center gap-2.5 mt-1 flex-wrap">
                          <h3 className="text-2xl sm:text-3xl font-black font-display text-slate-900 dark:text-white">
                            {currentItem.word}
                          </h3>
                          <button
                            type="button"
                            onClick={() => speakEnglish(currentItem.word, { accent })}
                            className="min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-2xl bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300 text-xs font-extrabold transition active:scale-95"
                          >
                            <Volume2 className="w-4 h-4" />
                            Pronunciar
                          </button>
                        </div>
                        {currentItem.phoneticIpa && (
                          <p className="text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                            {currentItem.phoneticIpa} ·{' '}
                            <span className="italic">{currentItem.partOfSpeech}</span>
                          </p>
                        )}
                      </div>

                      {currentItem.imageDataUrl && (
                        <img
                          src={currentItem.imageDataUrl}
                          alt={currentItem.word}
                          className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl object-cover border-2 border-slate-200 dark:border-slate-700 shrink-0"
                        />
                      )}
                    </div>

                    <div className="space-y-2.5 my-3">
                      <div className="rounded-2xl bg-blue-50 dark:bg-blue-500/15 border-2 border-blue-200 dark:border-blue-500/30 px-4 py-2.5">
                        <p className="text-[11px] uppercase tracking-wider text-blue-700 dark:text-blue-300 font-black">
                          Español
                        </p>
                        <p className="text-lg font-extrabold text-slate-900 dark:text-white">
                          {currentItem.spanish || '—'}
                        </p>
                      </div>

                      {currentItem.exampleSentence && (
                        <div className="rounded-2xl bg-slate-50 dark:bg-[#0B1220]/80 border-2 border-slate-200 dark:border-[#22314D] px-3.5 py-2.5 flex items-center justify-between gap-2.5">
                          <div className="min-w-0">
                            <p className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-black">
                              Ejemplo
                            </p>
                            <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 italic mt-0.5 line-clamp-2">
                              &ldquo;{currentItem.exampleSentence}&rdquo;
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              speakEnglish(currentItem.exampleSentence, { accent, rate: 0.92 })
                            }
                            className="w-11 h-11 rounded-xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] text-blue-600 dark:text-blue-400 shrink-0 flex items-center justify-center transition active:scale-95"
                            title="Escuchar oración de ejemplo"
                            aria-label="Escuchar oración de ejemplo"
                          >
                            <Volume2 className="w-5 h-5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* SM-2 Rating Buttons: 2x2 Big Thumb Grid on Mobile, 4x1 on Desktop */}
                    <div className="space-y-2">
                      <p className="text-xs font-bold text-center text-slate-500 dark:text-slate-400">
                        ¿Qué tan bien la recordaste?
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <button
                          type="button"
                          disabled={ratingBusy}
                          onClick={() => handleRate('again')}
                          className="min-h-14 flex flex-col items-center justify-center py-2 px-2 rounded-2xl btn-3d btn-3d-coral disabled:opacity-50"
                        >
                          <span className="text-sm font-black font-display">Otra vez</span>
                          <span className="text-[11px] opacity-90">Repetir hoy</span>
                        </button>
                        <button
                          type="button"
                          disabled={ratingBusy}
                          onClick={() => handleRate('hard')}
                          className="min-h-14 flex flex-col items-center justify-center py-2 px-2 rounded-2xl btn-3d btn-3d-gold disabled:opacity-50"
                        >
                          <span className="text-sm font-black font-display">Difícil</span>
                          <span className="text-[11px] opacity-85">1–3 días</span>
                        </button>
                        <button
                          type="button"
                          disabled={ratingBusy}
                          onClick={() => handleRate('good')}
                          className="min-h-14 flex flex-col items-center justify-center py-2 px-2 rounded-2xl btn-3d btn-3d-cobalt disabled:opacity-50"
                        >
                          <span className="text-sm font-black font-display">Bien</span>
                          <span className="text-[11px] opacity-90">Normal</span>
                        </button>
                        <button
                          type="button"
                          disabled={ratingBusy}
                          onClick={() => handleRate('easy')}
                          className="min-h-14 flex flex-col items-center justify-center py-2 px-2 rounded-2xl btn-3d btn-3d-jungle disabled:opacity-50"
                        >
                          <span className="text-sm font-black font-display">Fácil</span>
                          <span className="text-[11px] opacity-90">Más días</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <p className="text-center text-xs font-medium text-slate-400 hidden sm:block">
                Atajos: <kbd className="px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold">Espacio</kbd> para voltear ·{' '}
                <kbd className="px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold">1</kbd>–
                <kbd className="px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold">4</kbd> para calificar
              </p>
            </>
          )}

          {/* MODE 2: PHOTO -> WORD 4-CHOICE QUIZ */}
          {practiceMode === 'quiz' && (
            <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] shadow-xl p-5 sm:p-6 space-y-5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center px-3 py-1 rounded-full bg-cyan-50 dark:bg-cyan-500/15 text-cyan-800 dark:text-cyan-300 text-xs font-black uppercase tracking-wider">
                  Elige la palabra en inglés
                </span>
                {selectedChoice === null && (
                  <button
                    type="button"
                    onClick={() => setShowQuizHint((h) => !h)}
                    className="min-h-11 inline-flex items-center gap-1.5 px-3 rounded-xl bg-slate-100 dark:bg-[#0B1220] text-xs font-extrabold text-slate-700 dark:text-slate-300 hover:text-cyan-600 transition"
                  >
                    <HelpCircle className="w-4 h-4" />
                    {showQuizHint ? 'Ocultar pista' : 'Pista español'}
                  </button>
                )}
              </div>

              <div className="flex flex-col items-center text-center gap-3">
                {currentItem.imageDataUrl ? (
                  <img
                    src={currentItem.imageDataUrl}
                    alt="Identifica este objeto"
                    className="w-44 h-44 sm:w-52 sm:h-52 rounded-3xl object-cover border-4 border-slate-100 dark:border-[#22314D] shadow-md bg-slate-100 dark:bg-slate-950"
                  />
                ) : (
                  <div className="rounded-3xl bg-slate-50 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] px-6 py-7 max-w-md w-full">
                    <p className="text-2xl font-black font-display text-slate-900 dark:text-white">
                      {currentItem.spanish || currentItem.definition}
                    </p>
                  </div>
                )}

                {(showQuizHint || selectedChoice !== null) && currentItem.spanish && (
                  <p className="text-base font-extrabold text-blue-700 dark:text-blue-300">
                    {currentItem.spanish}
                    {selectedChoice !== null && currentItem.phoneticIpa
                      ? ` · ${currentItem.phoneticIpa}`
                      : ''}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {quizChoices.map((choice, idx) => {
                  const isPicked = selectedChoice === choice.word;
                  const revealed = selectedChoice !== null;
                  let btnStyle = 'btn-3d-surface text-slate-900 dark:text-white';
                  if (revealed) {
                    if (choice.isCorrect) {
                      btnStyle =
                        'bg-emerald-100 dark:bg-emerald-500/25 border-2 border-emerald-500 border-b-4 text-emerald-900 dark:text-emerald-200';
                    } else if (isPicked) {
                      btnStyle =
                        'bg-red-100 dark:bg-red-500/25 border-2 border-red-500 border-b-4 text-red-900 dark:text-red-200';
                    } else {
                      btnStyle =
                        'bg-slate-100/70 dark:bg-[#0B1220]/50 border-2 border-slate-200 dark:border-slate-800 text-slate-400';
                    }
                  }

                  return (
                    <button
                      key={choice.word}
                      type="button"
                      disabled={revealed || ratingBusy}
                      onClick={() => void handleSelectQuizChoice(choice)}
                      className={`min-h-15 flex items-center justify-between gap-2.5 px-4 py-3 rounded-2xl text-left font-display font-extrabold text-base btn-3d ${btnStyle}`}
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <span className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-black flex items-center justify-center shrink-0">
                          {idx + 1}
                        </span>
                        <span className="truncate">{choice.word}</span>
                      </span>
                      {revealed && choice.isCorrect && (
                        <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      )}
                      {revealed && isPicked && !choice.isCorrect && (
                        <XCircle className="w-6 h-6 text-red-600 dark:text-red-400 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>

              {selectedChoice !== null && (
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-3 border-t-2 border-slate-100 dark:border-[#1E2C47] animate-pop-in">
                  {currentItem.exampleSentence && (
                    <p className="text-xs sm:text-sm italic text-slate-600 dark:text-slate-300">
                      &ldquo;{currentItem.exampleSentence}&rdquo;
                    </p>
                  )}
                  <div className="flex items-center gap-2.5 sm:ml-auto">
                    <button
                      type="button"
                      onClick={() => speakEnglish(currentItem.word, { accent })}
                      className="min-h-13 inline-flex items-center justify-center gap-2 px-4 rounded-2xl btn-3d btn-3d-surface text-blue-600 dark:text-blue-400 font-display font-extrabold text-sm"
                    >
                      <Volume2 className="w-5 h-5" />
                      Escuchar
                    </button>
                    <button
                      type="button"
                      onClick={handleAdvanceStep}
                      className="flex-1 sm:flex-none min-h-13 inline-flex items-center justify-center gap-2 px-6 rounded-2xl btn-3d btn-3d-jungle font-display font-black text-base"
                    >
                      Siguiente
                      <ArrowRight className="w-5 h-5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* MODE 3: LISTEN & TYPE DICTATION */}
          {practiceMode === 'dictation' && (
            <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] shadow-xl p-5 sm:p-6 space-y-5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center px-3 py-1 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-xs font-black uppercase tracking-wider">
                  Escucha y escribe en inglés
                </span>
                {dictationResult === null && (
                  <button
                    type="button"
                    onClick={() => setShowDictationHint((h) => !h)}
                    className="min-h-11 inline-flex items-center gap-1.5 px-3 rounded-xl bg-slate-100 dark:bg-[#0B1220] text-xs font-extrabold text-slate-700 dark:text-slate-300 transition"
                  >
                    <HelpCircle className="w-4 h-4" />
                    {showDictationHint ? 'Ocultar pista' : 'Ver pista'}
                  </button>
                )}
              </div>

              <div className="flex flex-col items-center text-center gap-3 py-2">
                <div className="flex flex-wrap items-center justify-center gap-3 w-full">
                  <button
                    type="button"
                    onClick={() => speakEnglish(currentItem.word, { accent, rate: 0.95 })}
                    className="flex-1 sm:flex-none min-h-15 inline-flex items-center justify-center gap-2.5 px-6 rounded-2xl btn-3d btn-3d-cobalt font-display font-black text-base shadow-md"
                  >
                    <Volume2 className="w-6 h-6" />
                    Escuchar audio
                  </button>
                  <button
                    type="button"
                    onClick={() => speakEnglish(currentItem.word, { accent, rate: 0.72 })}
                    className="min-h-15 inline-flex items-center justify-center gap-2 px-5 rounded-2xl btn-3d btn-3d-surface font-display font-extrabold text-sm"
                  >
                    Lento (0.75×)
                  </button>
                </div>

                {(showDictationHint || dictationResult !== null) && (
                  <div className="flex flex-col items-center gap-2 mt-2 animate-pop-in">
                    {currentItem.imageDataUrl && (
                      <img
                        src={currentItem.imageDataUrl}
                        alt="Pista visual"
                        className="w-32 h-32 rounded-3xl object-cover border-4 border-slate-100 dark:border-[#22314D] bg-slate-100 dark:bg-slate-950"
                      />
                    )}
                    {currentItem.spanish && (
                      <p className="text-lg font-extrabold text-blue-700 dark:text-blue-300">
                        {currentItem.spanish}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <form onSubmit={handleCheckDictation} className="space-y-3">
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    ref={dictationInputRef}
                    type="text"
                    value={typedAnswer}
                    disabled={dictationResult !== null}
                    onChange={(e) => setTypedAnswer(e.target.value)}
                    placeholder="Escribe lo que escuchaste en inglés…"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="flex-1 min-h-14 rounded-2xl bg-slate-50 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] px-4 py-3 text-lg font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500 disabled:opacity-75"
                  />
                  {dictationResult === null ? (
                    <button
                      type="submit"
                      disabled={!typedAnswer.trim() || ratingBusy}
                      className="min-h-14 px-6 rounded-2xl btn-3d btn-3d-jungle font-display font-black text-base disabled:opacity-40"
                    >
                      Comprobar
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleAdvanceStep}
                      className="min-h-14 inline-flex items-center justify-center gap-2 px-6 rounded-2xl btn-3d btn-3d-cobalt font-display font-black text-base"
                    >
                      Siguiente
                      <ArrowRight className="w-5 h-5" />
                    </button>
                  )}
                </div>

                {dictationResult !== null && (
                  <div
                    className={`rounded-2xl p-4 border-2 space-y-1.5 animate-pop-in ${
                      dictationResult === 'correct'
                        ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-300 dark:border-emerald-500/40'
                        : 'bg-red-50 dark:bg-red-500/15 border-red-300 dark:border-red-500/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        {dictationResult === 'correct' ? (
                          <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : (
                          <XCircle className="w-6 h-6 text-red-600 dark:text-red-400 shrink-0" />
                        )}
                        <span className="font-black font-display text-slate-900 dark:text-white text-xl">
                          {currentItem.word}
                        </span>
                        {currentItem.phoneticIpa && (
                          <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            {currentItem.phoneticIpa}
                          </span>
                        )}
                      </div>
                      <span
                        className={`text-xs font-black uppercase tracking-wide ${
                          dictationResult === 'correct'
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : 'text-red-700 dark:text-red-300'
                        }`}
                      >
                        {dictationResult === 'correct' ? '¡Exacto!' : 'Revisa la ortografía'}
                      </span>
                    </div>
                    {currentItem.exampleSentence && (
                      <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 italic">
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
