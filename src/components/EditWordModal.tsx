import { useEffect, useState } from 'react';
import { Check, Volume2, X } from 'lucide-react';
import { CATEGORIES } from '../data/cocoDictionary';
import { updateVocabularyItem } from '../db/database';
import type { MasteryStatus, VocabularyItem } from '../types/vocab';
import { getCategoryLabelEs, MASTERY_LABELS_ES } from '../utils/labelsEs';
import { speakEnglish } from '../utils/speech';

interface EditWordModalProps {
  item: VocabularyItem | null;
  onClose: () => void;
}

export function EditWordModal({ item, onClose }: EditWordModalProps) {
  const [word, setWord] = useState('');
  const [spanish, setSpanish] = useState('');
  const [phoneticIpa, setPhoneticIpa] = useState('');
  const [definition, setDefinition] = useState('');
  const [exampleSentence, setExampleSentence] = useState('');
  const [category, setCategory] = useState('Custom');
  const [masteryStatus, setMasteryStatus] = useState<MasteryStatus>('new');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!item) return;
    setWord(item.word);
    setSpanish(item.spanish);
    setPhoneticIpa(item.phoneticIpa);
    setDefinition(item.definition);
    setExampleSentence(item.exampleSentence);
    setCategory(item.category);
    setMasteryStatus(item.masteryStatus);
  }, [item]);

  useEffect(() => {
    if (!item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, onClose]);

  if (!item) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!word.trim() || saving) return;
    setSaving(true);
    try {
      await updateVocabularyItem(item.id, {
        word,
        spanish,
        phoneticIpa,
        definition,
        exampleSentence,
        category,
        masteryStatus,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const inputClass =
    'w-full min-h-12 rounded-2xl bg-slate-50 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] px-4 py-2.5 text-base text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500 transition';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/75 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Editar palabra"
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
            <h2 className="text-lg sm:text-xl font-black font-display text-slate-900 dark:text-white">
              Editar palabra
            </h2>
            {word.trim() && (
              <button
                type="button"
                onClick={() => speakEnglish(word)}
                className="w-11 h-11 rounded-2xl bg-blue-100 dark:bg-blue-500/20 text-blue-600 dark:text-blue-400 hover:bg-blue-200 dark:hover:bg-blue-500/30 inline-flex items-center justify-center transition active:scale-95"
                title="Escuchar pronunciación"
                aria-label="Escuchar pronunciación"
              >
                <Volume2 className="w-5 h-5" />
              </button>
            )}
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

        {/* Scrollable Form */}
        <form id="edit-word-form" onSubmit={handleSubmit} className="overflow-y-auto flex-1 p-5 space-y-4">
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
                className={inputClass}
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                Español
              </label>
              <input
                type="text"
                value={spanish}
                onChange={(e) => setSpanish(e.target.value)}
                className={inputClass}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                IPA
              </label>
              <input
                type="text"
                value={phoneticIpa}
                onChange={(e) => setPhoneticIpa(e.target.value)}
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

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                Dominio
              </label>
              <select
                value={masteryStatus}
                onChange={(e) => setMasteryStatus(e.target.value as MasteryStatus)}
                className={inputClass}
              >
                <option value="new">{MASTERY_LABELS_ES.new}</option>
                <option value="learning">{MASTERY_LABELS_ES.learning}</option>
                <option value="review">{MASTERY_LABELS_ES.review}</option>
                <option value="mastered">{MASTERY_LABELS_ES.mastered}</option>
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
              className="w-full rounded-2xl bg-slate-50 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] px-4 py-3 text-base text-slate-900 dark:text-white focus:outline-none focus:border-blue-500 resize-none transition"
            />
          </div>
        </form>

        {/* Sticky Footer */}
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
            form="edit-word-form"
            disabled={saving || !word.trim()}
            className="flex-1 min-h-13 inline-flex items-center justify-center gap-2 px-5 rounded-2xl btn-3d btn-3d-cobalt font-display font-extrabold text-base shadow-md shadow-blue-600/20 disabled:opacity-50"
          >
            <Check className="w-5 h-5 stroke-[3]" />
            Guardar cambios
          </button>
        </div>
      </div>
    </div>
  );
}
