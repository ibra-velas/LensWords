import { useEffect } from 'react';
import { Award, Check, Flame, GraduationCap, Sparkles, X } from 'lucide-react';
import type { WeekDayStatus } from '../hooks/useDailyStreak';

interface StreakModalProps {
  open: boolean;
  onClose: () => void;
  currentStreak: number;
  bestStreak: number;
  todayCount: number;
  completedToday: boolean;
  weekDays: WeekDayStatus[];
  onGoToPractice: () => void;
}

export function StreakModal({
  open,
  onClose,
  currentStreak,
  bestStreak,
  todayCount,
  completedToday,
  weekDays,
  onGoToPractice,
}: StreakModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/70 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Racha diaria"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#131D31] border-t-2 sm:border-2 border-slate-200 dark:border-[#22314D] shadow-2xl overflow-hidden animate-sheet-up">
        {/* Mobile drag handle */}
        <div className="sm:hidden flex justify-center pt-3 pb-1">
          <span className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-600" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-3 pb-2">
          <div className="flex items-center gap-2">
            <Flame className="w-6 h-6 text-amber-500 fill-amber-400" />
            <h2 className="text-xl font-extrabold font-display text-slate-900 dark:text-white">
              Tu Racha Diaria
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-12 h-12 rounded-2xl flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
            aria-label="Cerrar"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        <div className="px-5 pb-6 space-y-5">
          {/* Hero Flame Card */}
          <div
            className={`rounded-3xl p-5 text-center border-2 ${
              completedToday
                ? 'bg-gradient-to-br from-amber-50 via-yellow-50 to-orange-50 dark:from-amber-500/15 dark:via-yellow-500/10 dark:to-red-500/10 border-amber-300 dark:border-amber-500/40'
                : 'bg-slate-50 dark:bg-[#0B1220]/80 border-slate-200 dark:border-[#22314D]'
            }`}
          >
            <div className="inline-flex items-center justify-center w-20 h-20 rounded-3xl bg-gradient-to-br from-amber-400 to-red-500 shadow-lg shadow-amber-500/25 mb-3">
              <Flame
                className={`w-11 h-11 text-white fill-yellow-200 ${
                  completedToday ? 'animate-flame' : ''
                }`}
              />
            </div>

            <div className="text-4xl font-black font-display text-slate-900 dark:text-white leading-none">
              {currentStreak}{' '}
              <span className="text-xl font-extrabold text-amber-600 dark:text-amber-400">
                {currentStreak === 1 ? 'día' : 'días'}
              </span>
            </div>

            <p className="text-sm font-medium text-slate-600 dark:text-slate-300 mt-2">
              {completedToday
                ? '¡Racha asegurada hoy! Sigue sumando palabras y repasos.'
                : currentStreak > 0
                  ? '¡No la pierdas! Guarda 1 palabra o repasa hoy para mantener tu racha.'
                  : 'Escanea una palabra o repasa una tarjeta hoy para iniciar tu racha.'}
            </p>
          </div>

          {/* 7-Day Visual Calendar */}
          <div className="rounded-2xl bg-slate-50 dark:bg-[#0B1220]/70 border-2 border-slate-200 dark:border-[#22314D] p-4">
            <p className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">
              Últimos 7 días
            </p>
            <div className="grid grid-cols-7 gap-2">
              {weekDays.map((day) => (
                <div key={day.dateKey} className="flex flex-col items-center gap-1.5">
                  <span
                    className={`text-xs font-bold ${
                      day.isToday
                        ? 'text-blue-600 dark:text-blue-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {day.label}
                  </span>
                  <div
                    className={`w-9 h-9 rounded-full flex items-center justify-center border-2 transition ${
                      day.active
                        ? 'bg-amber-400 border-amber-500 text-amber-950 shadow-sm'
                        : day.isToday
                          ? 'bg-white dark:bg-[#131D31] border-dashed border-amber-500 text-amber-500'
                          : 'bg-slate-200/70 dark:bg-slate-800/80 border-transparent text-slate-400'
                    }`}
                    title={`${day.dateKey}: ${day.count} actividades`}
                  >
                    {day.active ? (
                      <Check className="w-5 h-5 stroke-[3]" />
                    ) : day.isToday ? (
                      <Flame className="w-4 h-4 opacity-70" />
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Mini Stats */}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 border-2 border-emerald-200 dark:border-emerald-500/30 p-3.5 flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500 text-white flex items-center justify-center shrink-0">
                <Sparkles className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  Hoy
                </p>
                <p className="text-xl font-black font-display text-slate-900 dark:text-white leading-tight">
                  {todayCount}
                </p>
              </div>
            </div>

            <div className="rounded-2xl bg-blue-50 dark:bg-blue-500/10 border-2 border-blue-200 dark:border-blue-500/30 p-3.5 flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
                <Award className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-semibold text-blue-700 dark:text-blue-300">
                  Mejor racha
                </p>
                <p className="text-xl font-black font-display text-slate-900 dark:text-white leading-tight">
                  {bestStreak} {bestStreak === 1 ? 'día' : 'días'}
                </p>
              </div>
            </div>
          </div>

          {/* Primary Action */}
          <button
            type="button"
            onClick={() => {
              onClose();
              onGoToPractice();
            }}
            className="w-full min-h-14 rounded-2xl btn-3d btn-3d-jungle font-display font-extrabold text-base inline-flex items-center justify-center gap-2.5 shadow-lg shadow-emerald-600/20"
          >
            <GraduationCap className="w-5 h-5" />
            {completedToday ? 'Seguir practicando' : 'Practicar para asegurar hoy'}
          </button>
        </div>
      </div>
    </div>
  );
}
