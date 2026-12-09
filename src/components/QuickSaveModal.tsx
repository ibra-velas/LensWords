import { useEffect, useState } from 'react';
import { Volume2, X, Check, RefreshCw, AlertCircle, Sparkles } from 'lucide-react';
import { CATEGORIES, lookupDictionaryEntry } from '../data/cocoDictionary';
import {
  addVocabularyItem,
  findDuplicateWord,
  updateVocabularyItem,
} from '../db/database';
import type { DetectionSource, LabelSuggestion, VocabularyItem } from '../types/vocab';
import { speakEnglish } from '../utils/speech';

export interface CrossCheckInfo {
  status: 'verified' | 'corrected' | 'alternative';
  detectorLabel: string;
  detectorScore: number;
}

export interface QuickSaveDraft {
  label: string;
  confidence: number | null;
  imageDataUrl: string | null;
  source: DetectionSource;
  suggestions?: LabelSuggestion[];
  crossCheck?: CrossCheckInfo;
}

interface QuickSaveModalProps {
  draft: QuickSaveDraft | null;
  onClose: () => void;
  onSaved: (item: VocabularyItem, mode: 'added' | 'updated') => void;
}

export function QuickSaveModal({ draft, onClose, onSaved }: QuickSaveModalProps) {
  const [word, setWord] = useState('');
  const [spanish, setSpanish] = useState('');
  const [phoneticIpa, setPhoneticIpa] = useState('');
  const [partOfSpeech, setPartOfSpeech] = useState('noun');
  const [definition, setDefinition] = useState('');
  const [exampleSentence, setExampleSentence] = useState('');
  const [category, setCategory] = useState('Custom');
  const [selectedConfidence, setSelectedConfidence] = useState<number | null>(null);
  const [duplicate, setDuplicate] = useState<VocabularyItem | null>(null);
  const [saving, setSaving] = useState(false);

  const applyLabel = (label: string, confidence: number | null) => {
    const entry = lookupDictionaryEntry(label);
    setWord(entry.word);
    setSpanish(entry.spanish);
    setPhoneticIpa(entry.ipa);
    setPartOfSpeech(entry.partOfSpeech);
    setDefinition(entry.definition);
    setExampleSentence(entry.exampleSentence);
    setCategory(entry.category);
    setSelectedConfidence(confidence);
  };

  useEffect(() => {
    if (!draft) return;
    applyLabel(draft.label, draft.confidence);
  }, [draft]);

  useEffect(() => {
    if (!draft) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [draft, onClose]);

  useEffect(() => {
    if (!draft || !word.trim()) {
      setDuplicate(null);
      return;
    }
    let active = true;
    findDuplicateWord(word).then((existing) => {
      if (active) setDuplicate(existing ?? null);
    });
    return () => {
      active = false;
    };
  }, [draft, word]);

  if (!draft) return null;

  const handleSaveNew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!word.trim() || saving) return;
    setSaving(true);
    try {
      const saved = await addVocabularyItem({
        word,
        spanish,
        phoneticIpa,
        partOfSpeech,
        definition,
        exampleSentence,
        category,
        imageDataUrl: draft.imageDataUrl,
        detectionConfidence: selectedConfidence,
        detectionSource: draft.source,
      });
      onSaved(saved, 'added');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateExisting = async () => {
    if (!duplicate || saving) return;
    setSaving(true);
    try {
      const nextTimesSeen = duplicate.timesSeen + 1;
      await updateVocabularyItem(duplicate.id, {
        word,
        spanish,
        phoneticIpa,
        partOfSpeech,
        definition,
        exampleSentence,
        category,
        imageDataUrl: draft.imageDataUrl ?? duplicate.imageDataUrl,
        timesSeen: nextTimesSeen,
      });
      onSaved(
        {
          ...duplicate,
          word,
          spanish,
          phoneticIpa,
          partOfSpeech,
          definition,
          exampleSentence,
          category,
          imageDataUrl: draft.imageDataUrl ?? duplicate.imageDataUrl,
          timesSeen: nextTimesSeen,
        },
        'updated'
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const suggestions = draft.suggestions ?? [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Save detected word"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-t-3xl sm:rounded-2xl bg-slate-900 border border-slate-800 shadow-2xl max-h-[92vh] overflow-y-auto">
        <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 bg-slate-900/95 backdrop-blur border-b border-slate-800">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-indigo-400" />
            <h2 className="text-lg font-semibold text-white">Save to Vocabulary Table</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full text-slate-400 hover:text-white hover:bg-slate-800 transition"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSaveNew} className="p-5 space-y-4">
          {/* Preview Header */}
          <div className="flex items-center gap-4 p-3 rounded-xl bg-slate-950/70 border border-slate-800">
            {draft.imageDataUrl ? (
              <img
                src={draft.imageDataUrl}
                alt={word}
                className="w-20 h-20 rounded-lg object-cover border border-slate-700 shrink-0"
              />
            ) : (
              <div className="w-20 h-20 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center text-xs text-slate-400 shrink-0">
                No photo
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xl font-bold text-white truncate">
                  {word || 'New Word'}
                </span>
                {word.trim() && (
                  <button
                    type="button"
                    onClick={() => speakEnglish(word)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-500/20 text-indigo-300 hover:bg-indigo-500/30 text-xs font-medium transition"
                    title="Listen to pronunciation"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    Listen
                  </button>
                )}
              </div>
              {phoneticIpa && (
                <p className="text-sm text-slate-400 mt-0.5">{phoneticIpa}</p>
              )}
              <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                {selectedConfidence !== null && (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    {Math.round(selectedConfidence * 100)}% confidence
                  </span>
                )}
                {draft.crossCheck?.status === 'verified' && (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    ✓ Verified by CLIP
                  </span>
                )}
                {draft.crossCheck?.status === 'corrected' && (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/40">
                    ✦ Corrected by CLIP (box saw &ldquo;{draft.crossCheck.detectorLabel}&rdquo;)
                  </span>
                )}
                <span className="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
                  {category}
                </span>
              </div>
            </div>
          </div>

          {/* Alternative AI Suggestions (1,000-class refinement) */}
          {suggestions.length > 1 && (
            <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-3 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Closest Matches — Tap if another label fits better:
              </p>
              <div className="flex flex-wrap gap-1.5">
                {suggestions.map((sug) => {
                  const dict = lookupDictionaryEntry(sug.label);
                  const isActive = dict.word.toLowerCase() === word.trim().toLowerCase();
                  return (
                    <button
                      key={`${sug.source}-${sug.label}`}
                      type="button"
                      onClick={() => applyLabel(sug.label, sug.score)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition ${
                        isActive
                          ? 'bg-indigo-600 border-indigo-500 text-white'
                          : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-indigo-400 hover:text-white'
                      }`}
                    >
                      <span>{dict.word}</span>
                      <span className="opacity-70">{Math.round(sug.score * 100)}%</span>
                      <span className="text-[10px] uppercase tracking-wide opacity-55">
                        {sug.source === 'classifier' ? 'CLIP' : 'BOX'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Duplicate Alert */}
          {duplicate && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3.5 text-sm text-amber-200 space-y-2">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <p>
                  <strong>"{duplicate.word}"</strong> is already in your table (seen{' '}
                  {duplicate.timesSeen} {duplicate.timesSeen === 1 ? 'time' : 'times'}). You can
                  update it with this new photo or rename the word below to save a variant.
                </p>
              </div>
              <button
                type="button"
                onClick={handleUpdateExisting}
                disabled={saving}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400 transition disabled:opacity-50"
              >
                <RefreshCw className="w-4 h-4" />
                Update Existing Entry & Photo
              </button>
            </div>
          )}

          {/* Editable Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">
                English Word *
              </label>
              <input
                type="text"
                required
                value={word}
                onChange={(e) => setWord(e.target.value)}
                placeholder="e.g., coffee mug"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">
                Spanish Translation (Español)
              </label>
              <input
                type="text"
                value={spanish}
                onChange={(e) => setSpanish(e.target.value)}
                placeholder="e.g., taza de café"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">
                IPA Pronunciation
              </label>
              <input
                type="text"
                value={phoneticIpa}
                onChange={(e) => setPhoneticIpa(e.target.value)}
                placeholder="/kʌp/"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
              >
                {CATEGORIES.filter((c) => c !== 'All').map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">
              English Definition
            </label>
            <input
              type="text"
              value={definition}
              onChange={(e) => setDefinition(e.target.value)}
              placeholder="Short English explanation"
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">
              Example Sentence
            </label>
            <textarea
              rows={2}
              value={exampleSentence}
              onChange={(e) => setExampleSentence(e.target.value)}
              placeholder="Write a sentence using this word..."
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500 resize-none"
            />
          </div>

          <div className="flex items-center gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-4 py-2.5 rounded-xl border border-slate-700 text-slate-300 font-medium hover:bg-slate-800 transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !word.trim()}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 text-white font-semibold hover:bg-indigo-500 transition disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
              {duplicate ? 'Save as New Row' : 'Save to Table'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
