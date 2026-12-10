import { useEffect, useState } from 'react';
import { Volume2, X, Check, RefreshCw, AlertCircle, Sparkles } from 'lucide-react';
import { CATEGORIES, lookupDictionaryEntry } from '../data/cocoDictionary';
import {
  addVocabularyItem,
  findDuplicateWord,
  updateVocabularyItem,
} from '../db/database';
import { recordDailyLearningActivity } from '../hooks/useDailyStreak';
import type { DetectionSource, LabelSuggestion, VocabularyItem } from '../types/vocab';
import { getCategoryLabelEs } from '../utils/labelsEs';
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
      recordDailyLearningActivity();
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
      recordDailyLearningActivity();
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
  const inputClass =
    'w-full min-h-12 rounded-2xl bg-slate-50 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] px-4 py-2.5 text-base text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500 transition';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/75 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Guardar palabra detectada"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#131D31] border-t-2 sm:border-2 border-slate-200 dark:border-[#22314D] shadow-2xl max-h-[92vh] flex flex-col overflow-hidden animate-sheet-up">
        {/* Mobile Drag Handle */}
        <div className="sm:hidden flex justify-center pt-3 pb-1 shrink-0">
          <span className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-600" />
        </div>

        {/* Sticky Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b-2 border-slate-100 dark:border-[#1E2C47] shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-100 dark:bg-blue-500/20 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Sparkles className="w-5 h-5" />
            </div>
            <h2 className="text-lg sm:text-xl font-black font-display text-slate-900 dark:text-white">
              Guardar en Mis Palabras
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

        {/* Scrollable Body */}
        <form id="quick-save-form" onSubmit={handleSaveNew} className="overflow-y-auto flex-1 p-5 space-y-4">
          {/* Preview Header */}
          <div className="flex items-center gap-4 p-3.5 rounded-2xl bg-slate-50 dark:bg-[#0B1220]/80 border-2 border-slate-200 dark:border-[#22314D]">
            {draft.imageDataUrl ? (
              <img
                src={draft.imageDataUrl}
                alt={word}
                className="w-20 h-20 rounded-2xl object-cover border-2 border-slate-200 dark:border-slate-700 shrink-0 shadow-sm"
              />
            ) : (
              <div className="w-20 h-20 rounded-2xl bg-gradient-to-br from-blue-100 to-cyan-100 dark:from-blue-500/20 dark:to-cyan-500/20 border-2 border-blue-200 dark:border-blue-500/30 flex items-center justify-center text-xs font-bold text-blue-700 dark:text-blue-300 shrink-0">
                Sin foto
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xl font-black font-display text-slate-900 dark:text-white truncate">
                  {word || 'Nueva palabra'}
                </span>
                {word.trim() && (
                  <button
                    type="button"
                    onClick={() => speakEnglish(word)}
                    className="min-h-11 px-3.5 rounded-2xl bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-500/30 inline-flex items-center gap-1.5 text-xs font-extrabold transition active:scale-95"
                    title="Escuchar pronunciación"
                  >
                    <Volume2 className="w-4 h-4" />
                    Escuchar
                  </button>
                )}
              </div>
              {phoneticIpa && (
                <p className="text-sm font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                  {phoneticIpa}
                </p>
              )}
              <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                {selectedConfidence !== null && (
                  <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30">
                    {Math.round(selectedConfidence * 100)}% confianza
                  </span>
                )}
                {draft.crossCheck?.status === 'verified' && (
                  <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30">
                    ✓ Verificado por CLIP
                  </span>
                )}
                {draft.crossCheck?.status === 'corrected' && (
                  <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-cyan-100 dark:bg-cyan-500/20 text-cyan-800 dark:text-cyan-300 border border-cyan-300 dark:border-cyan-500/40">
                    ✦ Ajustado por CLIP (caja: &ldquo;{draft.crossCheck.detectorLabel}&rdquo;)
                  </span>
                )}
                <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                  {getCategoryLabelEs(category)}
                </span>
              </div>
            </div>
          </div>

          {/* Alternative AI Suggestions */}
          {suggestions.length > 1 && (
            <div className="rounded-2xl bg-cyan-50/70 dark:bg-cyan-500/10 border-2 border-cyan-200/80 dark:border-cyan-500/30 p-3.5 space-y-2.5">
              <p className="text-xs font-extrabold uppercase tracking-wider text-cyan-800 dark:text-cyan-300">
                Otras coincidencias — toca si otra encaja mejor:
              </p>
              <div className="flex flex-wrap gap-2">
                {suggestions.map((sug) => {
                  const dict = lookupDictionaryEntry(sug.label);
                  const isActive = dict.word.toLowerCase() === word.trim().toLowerCase();
                  return (
                    <button
                      key={`${sug.source}-${sug.label}`}
                      type="button"
                      onClick={() => applyLabel(sug.label, sug.score)}
                      className={`min-h-11 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-2xl text-sm font-bold border-2 transition active:scale-95 ${
                        isActive
                          ? 'bg-blue-600 border-blue-700 text-white shadow-sm'
                          : 'bg-white dark:bg-[#131D31] border-slate-200 dark:border-[#22314D] text-slate-800 dark:text-slate-200 hover:border-blue-400'
                      }`}
                    >
                      <span>{dict.word}</span>
                      <span className="opacity-75 text-xs">{Math.round(sug.score * 100)}%</span>
                      <span className="text-[10px] uppercase tracking-wide opacity-65">
                        {sug.source === 'classifier' ? 'CLIP' : 'CAJA'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Duplicate Alert */}
          {duplicate && (
            <div className="rounded-2xl bg-amber-50 dark:bg-amber-500/15 border-2 border-amber-300 dark:border-amber-500/40 p-4 text-sm text-amber-950 dark:text-amber-200 space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <p className="leading-snug">
                  <strong>&ldquo;{duplicate.word}&rdquo;</strong> ya está guardada (vista{' '}
                  {duplicate.timesSeen} {duplicate.timesSeen === 1 ? 'vez' : 'veces'}). Puedes
                  actualizarla con esta nueva foto o cambiar el nombre abajo.
                </p>
              </div>
              <button
                type="button"
                onClick={handleUpdateExisting}
                disabled={saving}
                className="w-full min-h-12 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-2xl btn-3d btn-3d-gold font-display font-extrabold text-sm disabled:opacity-50"
              >
                <RefreshCw className="w-4 h-4" />
                Actualizar palabra y foto existente
              </button>
            </div>
          )}

          {/* Editable Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                Palabra en inglés *
              </label>
              <input
                type="text"
                required
                value={word}
                onChange={(e) => setWord(e.target.value)}
                placeholder="ej., coffee mug"
                className={inputClass}
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                Traducción al español
              </label>
              <input
                type="text"
                value={spanish}
                onChange={(e) => setSpanish(e.target.value)}
                placeholder="ej., taza de café"
                className={inputClass}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                Pronunciación IPA
              </label>
              <input
                type="text"
                value={phoneticIpa}
                onChange={(e) => setPhoneticIpa(e.target.value)}
                placeholder="/kʌp/"
                className={inputClass}
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                Categoría
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className={inputClass}
              >
                {CATEGORIES.filter((c) => c !== 'All').map((cat) => (
                  <option key={cat} value={cat}>
                    {getCategoryLabelEs(cat)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
              Definición en inglés
            </label>
            <input
              type="text"
              value={definition}
              onChange={(e) => setDefinition(e.target.value)}
              placeholder="Explicación corta en inglés"
              className={inputClass}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
              Oración de ejemplo
            </label>
            <textarea
              rows={2}
              value={exampleSentence}
              onChange={(e) => setExampleSentence(e.target.value)}
              placeholder="Escribe una frase usando esta palabra..."
              className="w-full rounded-2xl bg-slate-50 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] px-4 py-3 text-base text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500 resize-none transition"
            />
          </div>
        </form>

        {/* Sticky Thumb-Friendly Action Footer */}
        <div className="px-5 py-3.5 pb-safe border-t-2 border-slate-100 dark:border-[#1E2C47] bg-white dark:bg-[#131D31] flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-13 px-5 rounded-2xl btn-3d btn-3d-surface font-display font-extrabold text-sm sm:text-base"
          >
            Cancelar
          </button>
          <button
            type="submit"
            form="quick-save-form"
            disabled={saving || !word.trim()}
            className="flex-1 min-h-13 inline-flex items-center justify-center gap-2 px-5 rounded-2xl btn-3d btn-3d-jungle font-display font-extrabold text-base shadow-md shadow-emerald-600/20 disabled:opacity-50"
          >
            <Check className="w-5 h-5 stroke-[3]" />
            {duplicate ? 'Guardar como nueva' : 'Guardar palabra'}
          </button>
        </div>
      </div>
    </div>
  );
}
