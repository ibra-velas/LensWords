import { useCallback, useEffect, useMemo, useState } from 'react';

const STORAGE_KEY = 'lenswords-daily-streak-v1';
const STREAK_EVENT = 'lenswords-streak-updated';

interface StoredStreakData {
  bestStreak: number;
  history: Record<string, number>;
}

export interface WeekDayStatus {
  dateKey: string;
  label: string;
  isToday: boolean;
  count: number;
  active: boolean;
}

export interface RecordActivityResult {
  streakJustSecuredToday: boolean;
  currentStreak: number;
  todayCount: number;
}

const SPANISH_DAY_INITIALS = ['D', 'L', 'M', 'X', 'J', 'V', 'S'];

export function getLocalDateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addDays(date: Date, deltaDays: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + deltaDays);
  return next;
}

function readStoredData(): StoredStreakData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { bestStreak: 0, history: {} };
    const parsed = JSON.parse(raw) as Partial<StoredStreakData>;
    return {
      bestStreak: typeof parsed.bestStreak === 'number' ? parsed.bestStreak : 0,
      history:
        parsed.history && typeof parsed.history === 'object' ? parsed.history : {},
    };
  } catch {
    return { bestStreak: 0, history: {} };
  }
}

function computeCurrentStreak(history: Record<string, number>, now = new Date()): number {
  const todayKey = getLocalDateKey(now);
  const yesterdayKey = getLocalDateKey(addDays(now, -1));

  // If user acted today, count backward from today.
  // Otherwise, if they acted yesterday, streak is still alive (at risk until midnight).
  let offset = 0;
  if ((history[todayKey] ?? 0) > 0) {
    offset = 0;
  } else if ((history[yesterdayKey] ?? 0) > 0) {
    offset = -1;
  } else {
    return 0;
  }

  let streak = 0;
  for (let i = 0; i < 365; i++) {
    const key = getLocalDateKey(addDays(now, offset - i));
    if ((history[key] ?? 0) > 0) {
      streak += 1;
    } else {
      break;
    }
  }
  return streak;
}

function pruneOldHistory(history: Record<string, number>, now = new Date()): Record<string, number> {
  const cutoff = getLocalDateKey(addDays(now, -90));
  const pruned: Record<string, number> = {};
  for (const [k, v] of Object.entries(history)) {
    if (k >= cutoff && v > 0) {
      pruned[k] = v;
    }
  }
  return pruned;
}

export function recordDailyLearningActivity(): RecordActivityResult {
  const now = new Date();
  const todayKey = getLocalDateKey(now);
  const data = readStoredData();
  const prevTodayCount = data.history[todayKey] ?? 0;
  const nextTodayCount = prevTodayCount + 1;

  const nextHistory = pruneOldHistory(
    {
      ...data.history,
      [todayKey]: nextTodayCount,
    },
    now
  );

  const currentStreak = computeCurrentStreak(nextHistory, now);
  const bestStreak = Math.max(data.bestStreak, currentStreak);

  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        bestStreak,
        history: nextHistory,
      })
    );
  } catch {
    // ignore quota errors
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(STREAK_EVENT));
  }

  return {
    streakJustSecuredToday: prevTodayCount === 0,
    currentStreak,
    todayCount: nextTodayCount,
  };
}

export function useDailyStreak() {
  const [data, setData] = useState<StoredStreakData>(readStoredData);

  const refresh = useCallback(() => {
    setData(readStoredData());
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUpdate = () => refresh();
    window.addEventListener(STREAK_EVENT, onUpdate);
    window.addEventListener('storage', onUpdate);
    window.addEventListener('focus', onUpdate);
    return () => {
      window.removeEventListener(STREAK_EVENT, onUpdate);
      window.removeEventListener('storage', onUpdate);
      window.removeEventListener('focus', onUpdate);
    };
  }, [refresh]);

  const computed = useMemo(() => {
    const now = new Date();
    const todayKey = getLocalDateKey(now);
    const todayCount = data.history[todayKey] ?? 0;
    const completedToday = todayCount > 0;
    const currentStreak = computeCurrentStreak(data.history, now);
    const bestStreak = Math.max(data.bestStreak, currentStreak);

    const weekDays: WeekDayStatus[] = [];
    for (let i = -6; i <= 0; i++) {
      const d = addDays(now, i);
      const dateKey = getLocalDateKey(d);
      const count = data.history[dateKey] ?? 0;
      weekDays.push({
        dateKey,
        label: SPANISH_DAY_INITIALS[d.getDay()],
        isToday: i === 0,
        count,
        active: count > 0,
      });
    }

    return {
      todayKey,
      todayCount,
      completedToday,
      currentStreak,
      bestStreak,
      weekDays,
    };
  }, [data]);

  const recordActivity = useCallback(() => {
    const res = recordDailyLearningActivity();
    refresh();
    return res;
  }, [refresh]);

  return {
    ...computed,
    recordActivity,
  };
}
