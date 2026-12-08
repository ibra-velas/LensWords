import Dexie, { type Table } from 'dexie';
import type {
  DetectionSource,
  MasteryStatus,
  ReviewRating,
  VocabularyItem,
} from '../types/vocab';

export class LensWordsDB extends Dexie {
  vocabulary!: Table<VocabularyItem, string>;

  constructor() {
    super('LensWordsDB');
    this.version(1).stores({
      vocabulary:
        'id, normalizedWord, word, spanish, category, masteryStatus, nextReviewAt, createdAt',
    });
  }
}

export const db = new LensWordsDB();

export function normalizeWord(word: string): string {
  return word.trim().toLowerCase().replace(/\s+/g, ' ');
}

export interface NewVocabularyInput {
  word: string;
  spanish: string;
  phoneticIpa: string;
  partOfSpeech: string;
  definition: string;
  exampleSentence: string;
  category: string;
  imageDataUrl: string | null;
  detectionConfidence: number | null;
  detectionSource: DetectionSource;
}

export async function findDuplicateWord(word: string): Promise<VocabularyItem | undefined> {
  return db.vocabulary.where('normalizedWord').equals(normalizeWord(word)).first();
}

export async function addVocabularyItem(input: NewVocabularyInput): Promise<VocabularyItem> {
  const now = Date.now();
  const item: VocabularyItem = {
    id: crypto.randomUUID(),
    word: input.word.trim(),
    normalizedWord: normalizeWord(input.word),
    spanish: input.spanish.trim(),
    phoneticIpa: input.phoneticIpa.trim(),
    partOfSpeech: input.partOfSpeech.trim() || 'noun',
    definition: input.definition.trim(),
    exampleSentence: input.exampleSentence.trim(),
    category: input.category.trim() || 'Custom',
    imageDataUrl: input.imageDataUrl,
    detectionConfidence: input.detectionConfidence,
    detectionSource: input.detectionSource,
    timesSeen: 1,
    masteryStatus: 'new',
    easeFactor: 2.5,
    intervalDays: 0,
    repetitions: 0,
    correctCount: 0,
    reviewCount: 0,
    nextReviewAt: now,
    createdAt: now,
    updatedAt: now,
  };

  await db.vocabulary.add(item);
  return item;
}

export async function updateVocabularyItem(
  id: string,
  changes: Partial<VocabularyItem>
): Promise<void> {
  const patch: Partial<VocabularyItem> = {
    ...changes,
    updatedAt: Date.now(),
  };
  if (typeof changes.word === 'string') {
    patch.word = changes.word.trim();
    patch.normalizedWord = normalizeWord(changes.word);
  }
  await db.vocabulary.update(id, patch);
}

export async function deleteVocabularyItems(ids: string[]): Promise<void> {
  await db.vocabulary.bulkDelete(ids);
}

/**
 * Applies SM-2 Spaced Repetition rating to a vocabulary item and persists it to IndexedDB.
 */
export async function recordFlashcardReview(
  item: VocabularyItem,
  rating: ReviewRating
): Promise<VocabularyItem> {
  const now = Date.now();
  const DAY_MS = 24 * 60 * 60 * 1000;

  let { easeFactor, intervalDays, repetitions, correctCount, reviewCount } = item;
  let masteryStatus: MasteryStatus = item.masteryStatus;

  reviewCount += 1;

  if (rating === 'again') {
    repetitions = 0;
    intervalDays = 0;
    easeFactor = Math.max(1.3, easeFactor - 0.2);
    masteryStatus = 'learning';
  } else {
    correctCount += 1;
    const quality = rating === 'hard' ? 3 : rating === 'good' ? 4 : 5;

    if (repetitions === 0) {
      intervalDays = rating === 'hard' ? 1 : rating === 'good' ? 1 : 3;
    } else if (repetitions === 1) {
      intervalDays = rating === 'hard' ? 3 : rating === 'good' ? 6 : 8;
    } else {
      const multiplier = rating === 'hard' ? 1.2 : rating === 'easy' ? easeFactor * 1.3 : easeFactor;
      intervalDays = Math.max(1, Math.round(intervalDays * multiplier));
    }

    repetitions += 1;
    easeFactor = Math.max(
      1.3,
      Number((easeFactor + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02))).toFixed(2))
    );

    if (intervalDays >= 21 && repetitions >= 4) {
      masteryStatus = 'mastered';
    } else if (repetitions >= 2) {
      masteryStatus = 'review';
    } else {
      masteryStatus = 'learning';
    }
  }

  // "Again" makes it due again in 10 minutes; otherwise intervalDays from now
  const nextReviewAt = rating === 'again' ? now + 10 * 60 * 1000 : now + intervalDays * DAY_MS;

  const updated: VocabularyItem = {
    ...item,
    easeFactor,
    intervalDays,
    repetitions,
    correctCount,
    reviewCount,
    masteryStatus,
    nextReviewAt,
    updatedAt: now,
  };

  await db.vocabulary.put(updated);
  return updated;
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value == null ? '' : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportVocabularyToCsv(items: VocabularyItem[]): void {
  const headers = [
    'English Word',
    'Spanish Translation',
    'IPA',
    'Part of Speech',
    'Definition',
    'Example Sentence',
    'Category',
    'Mastery Status',
    'Times Seen',
    'Reviews',
    'Correct',
    'Next Review',
    'Captured At',
  ];

  const rows = items.map((item) => [
    item.word,
    item.spanish,
    item.phoneticIpa,
    item.partOfSpeech,
    item.definition,
    item.exampleSentence,
    item.category,
    item.masteryStatus,
    item.timesSeen,
    item.reviewCount,
    item.correctCount,
    new Date(item.nextReviewAt).toISOString(),
    new Date(item.createdAt).toISOString(),
  ]);

  // Prepend UTF-8 BOM so Excel opens Spanish accents (á, é, í, ó, ú, ñ) cleanly
  const csvContent =
    '\uFEFF' +
    [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const dateStamp = new Date().toISOString().slice(0, 10);
  link.href = url;
  link.download = `lenswords-vocabulary-${dateStamp}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
