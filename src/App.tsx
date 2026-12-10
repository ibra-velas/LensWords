import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  BookMarked,
  Camera,
  Flame,
  GraduationCap,
  Monitor,
  Moon,
  ScanEye,
  Sun,
} from 'lucide-react';
import { db } from './db/database';
import type { AppTab } from './types/vocab';
import { CameraScanner } from './components/CameraScanner';
import { VocabularyTable } from './components/VocabularyTable';
import { FlashcardsPractice } from './components/FlashcardsPractice';
import { StreakModal } from './components/StreakModal';
import { useTheme } from './hooks/useTheme';
import { useDailyStreak } from './hooks/useDailyStreak';

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('scan');
  const [practiceSelectedIds, setPracticeSelectedIds] = useState<string[] | null>(null);
  const [streakOpen, setStreakOpen] = useState(false);

  const { themeMode, cycleTheme } = useTheme();
  const {
    currentStreak,
    bestStreak,
    todayCount,
    completedToday,
    weekDays,
  } = useDailyStreak();

  const items = useLiveQuery(
    () => db.vocabulary.orderBy('createdAt').reverse().toArray(),
    [],
    []
  );

  const dueCount = items.filter((item) => item.nextReviewAt <= Date.now()).length;

  const handleStartPractice = (selectedIds?: string[]) => {
    setPracticeSelectedIds(selectedIds && selectedIds.length > 0 ? selectedIds : null);
    setActiveTab('practice');
  };

  const themeLabel =
    themeMode === 'system' ? 'Auto' : themeMode === 'light' ? 'Claro' : 'Oscuro';

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F6] text-slate-900 dark:bg-[#0B1220] dark:text-slate-100 transition-colors duration-200">
      {/* Top App Bar */}
      <header className="sticky top-0 z-30 border-b-2 border-slate-200/80 dark:border-[#1E2C47] bg-[#FAF9F6]/92 dark:bg-[#0B1220]/92 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-3.5 sm:px-5 h-16 sm:h-[72px] flex items-center justify-between gap-2.5">
          {/* Brand Identity (Guacamaya Roja multi-color emblem) */}
          <button
            type="button"
            onClick={() => setActiveTab('scan')}
            className="flex items-center gap-2.5 min-h-12 text-left group focus:outline-none"
          >
            <div className="relative w-11 h-11 rounded-2xl bg-gradient-to-br from-blue-600 via-cyan-500 to-emerald-500 flex items-center justify-center shadow-md shadow-blue-600/20 border-b-[3px] border-blue-800 group-active:translate-y-[1px] transition">
              <ScanEye className="w-6 h-6 text-white drop-shadow-sm" />
              <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-amber-400 border-2 border-[#FAF9F6] dark:border-[#0B1220]" />
              <span className="absolute -bottom-0.5 -left-0.5 w-3 h-3 rounded-full bg-red-500 border-2 border-[#FAF9F6] dark:border-[#0B1220]" />
            </div>
            <div>
              <h1 className="text-lg sm:text-xl font-black font-display tracking-tight text-slate-900 dark:text-white leading-none">
                Lens<span className="text-blue-600 dark:text-blue-400">Words</span>
              </h1>
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 leading-tight mt-0.5">
                Cámara IA · Inglés–Español
              </p>
            </div>
          </button>

          {/* Desktop / Tablet Navigation */}
          <nav
            aria-label="Navegación principal"
            className="hidden md:flex items-center gap-1.5 rounded-2xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] p-1.5 shadow-sm"
          >
            <button
              type="button"
              onClick={() => setActiveTab('scan')}
              className={`min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-extrabold font-display transition ${
                activeTab === 'scan'
                  ? 'bg-red-500 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80'
              }`}
            >
              <Camera className="w-4 h-4" />
              Escanear
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('words')}
              className={`min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-extrabold font-display transition ${
                activeTab === 'words'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80'
              }`}
            >
              <BookMarked className="w-4 h-4" />
              Mis Palabras
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-extrabold ${
                  activeTab === 'words'
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                }`}
              >
                {items.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setPracticeSelectedIds(null);
                setActiveTab('practice');
              }}
              className={`min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-extrabold font-display transition ${
                activeTab === 'practice'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80'
              }`}
            >
              <GraduationCap className="w-4 h-4" />
              Practicar
              {dueCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-xs font-black bg-amber-400 text-amber-950">
                  {dueCount}
                </span>
              )}
            </button>
          </nav>

          {/* Right Controls: Daily Streak Pill + Theme Toggle */}
          <div className="flex items-center gap-2">
            {/* Real Daily Streak Button (>= 48px height) */}
            <button
              type="button"
              onClick={() => setStreakOpen(true)}
              className={`min-h-12 px-3.5 rounded-2xl border-2 inline-flex items-center gap-1.5 font-display font-black text-base transition active:scale-95 ${
                completedToday
                  ? 'bg-amber-100 dark:bg-amber-500/20 border-amber-400 dark:border-amber-500/50 text-amber-800 dark:text-amber-300 shadow-sm'
                  : 'bg-white dark:bg-[#131D31] border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-200 hover:border-amber-400'
              }`}
              title={
                completedToday
                  ? `Racha diaria: ${currentStreak} ${currentStreak === 1 ? 'día' : 'días'} (asegurada hoy)`
                  : 'Toca para ver tu racha diaria'
              }
              aria-label={`Racha diaria de ${currentStreak} ${currentStreak === 1 ? 'día' : 'días'}`}
            >
              <Flame
                className={`w-5 h-5 ${
                  completedToday
                    ? 'text-amber-500 fill-amber-400 animate-flame'
                    : currentStreak > 0
                      ? 'text-amber-500'
                      : 'text-slate-400 dark:text-slate-500'
                }`}
              />
              <span>{currentStreak}</span>
              {!completedToday && (
                <span
                  className="w-2 h-2 rounded-full bg-red-500 animate-pulse"
                  aria-hidden="true"
                />
              )}
            </button>

            {/* Theme Switcher Button (System / Light / Dark, >= 48px) */}
            <button
              type="button"
              onClick={cycleTheme}
              className="min-h-12 min-w-12 px-3 rounded-2xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-200 hover:border-blue-400 dark:hover:border-blue-500 inline-flex items-center justify-center gap-1.5 font-semibold text-xs transition active:scale-95"
              title={`Tema: ${themeLabel} (toca para cambiar)`}
              aria-label={`Cambiar tema, actual: ${themeLabel}`}
            >
              {themeMode === 'system' ? (
                <Monitor className="w-5 h-5 text-cyan-600 dark:text-cyan-400" />
              ) : themeMode === 'light' ? (
                <Sun className="w-5 h-5 text-amber-500" />
              ) : (
                <Moon className="w-5 h-5 text-blue-400" />
              )}
              <span className="hidden sm:inline font-bold">{themeLabel}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-3.5 sm:px-5 pt-4 sm:pt-6 pb-28 md:pb-10">
        {activeTab === 'scan' && (
          <CameraScanner onWordSaved={() => {}} />
        )}

        {activeTab === 'words' && (
          <VocabularyTable
            items={items}
            onStartPractice={handleStartPractice}
            onGoToCamera={() => setActiveTab('scan')}
          />
        )}

        {activeTab === 'practice' && (
          <FlashcardsPractice
            items={items}
            selectedIds={practiceSelectedIds}
            onClearSelection={() => setPracticeSelectedIds(null)}
            onGoToCamera={() => setActiveTab('scan')}
            onGoToTable={() => setActiveTab('words')}
          />
        )}
      </main>

      {/* Mobile & Tablet Thumb-Friendly Bottom Tab Bar */}
      <nav
        aria-label="Navegación móvil"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t-2 border-slate-200/90 dark:border-[#1E2C47] bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-md pb-safe shadow-[0_-6px_24px_rgba(0,0,0,0.06)] dark:shadow-[0_-8px_28px_rgba(0,0,0,0.4)]"
      >
        <div className="grid grid-cols-3 gap-1.5 px-2.5 pt-2 pb-1.5">
          <button
            type="button"
            onClick={() => setActiveTab('scan')}
            className={`min-h-[60px] rounded-2xl flex flex-col items-center justify-center gap-1 transition active:scale-95 ${
              activeTab === 'scan'
                ? 'bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-400 border-2 border-red-200 dark:border-red-500/40'
                : 'text-slate-500 dark:text-slate-400 border-2 border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/60'
            }`}
          >
            <Camera className="w-6 h-6" />
            <span className="text-xs font-extrabold font-display leading-none">
              Escanear
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('words')}
            className={`min-h-[60px] rounded-2xl flex flex-col items-center justify-center gap-1 transition active:scale-95 ${
              activeTab === 'words'
                ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400 border-2 border-blue-200 dark:border-blue-500/40'
                : 'text-slate-500 dark:text-slate-400 border-2 border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/60'
            }`}
          >
            <div className="relative">
              <BookMarked className="w-6 h-6" />
              {items.length > 0 && (
                <span className="absolute -top-1.5 -right-3.5 min-w-[20px] h-5 px-1.5 rounded-full bg-blue-600 text-white text-[10px] font-black flex items-center justify-center shadow-sm">
                  {items.length}
                </span>
              )}
            </div>
            <span className="text-xs font-extrabold font-display leading-none">
              Mis Palabras
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setPracticeSelectedIds(null);
              setActiveTab('practice');
            }}
            className={`min-h-[60px] rounded-2xl flex flex-col items-center justify-center gap-1 transition active:scale-95 ${
              activeTab === 'practice'
                ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-2 border-emerald-200 dark:border-emerald-500/40'
                : 'text-slate-500 dark:text-slate-400 border-2 border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/60'
            }`}
          >
            <div className="relative">
              <GraduationCap className="w-6 h-6" />
              {dueCount > 0 && (
                <span className="absolute -top-1.5 -right-3.5 min-w-[20px] h-5 px-1.5 rounded-full bg-amber-400 text-amber-950 text-[10px] font-black flex items-center justify-center shadow-sm">
                  {dueCount}
                </span>
              )}
            </div>
            <span className="text-xs font-extrabold font-display leading-none">
              Practicar
            </span>
          </button>
        </div>
      </nav>

      {/* Daily Streak Modal */}
      <StreakModal
        open={streakOpen}
        onClose={() => setStreakOpen(false)}
        currentStreak={currentStreak}
        bestStreak={bestStreak}
        todayCount={todayCount}
        completedToday={completedToday}
        weekDays={weekDays}
        onGoToPractice={() => {
          setPracticeSelectedIds(null);
          setActiveTab('practice');
        }}
      />
    </div>
  );
}

export default App;
