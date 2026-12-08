export type MasteryStatus = 'new' | 'learning' | 'review' | 'mastered';

export type DetectionSource = 'camera' | 'upload' | 'manual';

export type ReviewRating = 'again' | 'hard' | 'good' | 'easy';

export type AppTab = 'scan' | 'words' | 'practice';

export interface LabelSuggestion {
  label: string;
  score: number;
  source: 'detector' | 'classifier';
}

export interface VocabularyItem {
  id: string;
  word: string;
  normalizedWord: string;
  spanish: string;
  phoneticIpa: string;
  partOfSpeech: string;
  definition: string;
  exampleSentence: string;
  category: string;
  imageDataUrl: string | null;
  detectionConfidence: number | null;
  detectionSource: DetectionSource;
  timesSeen: number;
  masteryStatus: MasteryStatus;
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  correctCount: number;
  reviewCount: number;
  nextReviewAt: number; // epoch ms
  createdAt: number; // epoch ms
  updatedAt: number; // epoch ms
}

export interface DetectedObject {
  id: string;
  label: string;
  score: number;
  bbox: [number, number, number, number]; // [x, y, width, height] in source media pixels
}

export interface RawMatchHint {
  label: string;
  score: number;
  reason: 'below-threshold' | 'filtered-broad' | 'stabilizing';
  bbox: [number, number, number, number];
}

export interface DetectionRunResult {
  objects: DetectedObject[];
  topRawHint: RawMatchHint | null;
}

export interface DictionaryEntry {
  word: string;
  spanish: string;
  ipa: string;
  partOfSpeech: string;
  definition: string;
  exampleSentence: string;
  category: string;
}
