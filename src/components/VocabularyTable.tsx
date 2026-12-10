import { useMemo, useState } from 'react';
import {
  BookOpen,
  Camera,
  Check,
  Download,
  GraduationCap,
  LayoutGrid,
  List,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { CATEGORIES, lookupDictionaryEntry } from '../data/cocoDictionary';
import {
  addVocabularyItem,
  deleteVocabularyItems,
  exportVocabularyToCsv,
} from '../db/database';
import type { MasteryStatus, VocabularyItem } from '../types/vocab';
import { getCategoryLabelEs, MASTERY_LABELS_ES } from '../utils/labelsEs';
import { speakEnglish } from '../utils/speech';
import { EditWordModal } from './EditWordModal';
import { QuickSaveModal, type QuickSaveDraft } from './QuickSaveModal';

interface VocabularyTableProps {
  items: VocabularyItem[];
  onStartPractice: (selectedIds?: string[]) => void;
  onGoToCamera: () => void;
}

type StatusFilter = 'all' | 'due' | MasteryStatus;
type SortOption = 'newest' | 'word-asc' | 'spanish-asc' | 'due-soon' | 'mastery';
type ViewMode = 'cards' | 'list';

const STATUS_BADGE: Record<MasteryStatus, { label: string; className: string }> = {
  new: {
    label: MASTERY_LABELS_ES.new,
    className:
      'bg-cyan-100 dark:bg-cyan-500/15 text-cyan-800 dark:text-cyan-300 border-cyan-300 dark:border-cyan-500/35',
  },
  learning: {
    label: MASTERY_LABELS_ES.learning,
    className:
      'bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-500/35',
  },
  review: {
    label: MASTERY_LABELS_ES.review,
    className:
      'bg-blue-100 dark:bg-blue-500/15 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-500/35',
  },
  mastered: {
    label: MASTERY_LABELS_ES.mastered,
    className:
      'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-500/35',
  },
};

const AVATAR_GRADIENTS = [
  'from-blue-500 to-cyan-500',
  'from-emerald-500 to-teal-500',
  'from-amber-400 to-orange-500',
  'from-red-500 to-rose-500',
  'from-cyan-500 to-blue-600',
];

function getAvatarGradient(word: string): string {
  let hash = 0;
  for (let i = 0; i < word.length; i++) {
    hash = (hash * 31 + word.charCodeAt(i)) >>> 0;
  }
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length];
}

function formatNextReview(nextReviewAt: number): { text: string; isDue: boolean } {
  const diffMs = nextReviewAt - Date.now();
  if (diffMs <= 0) {
    return { text: 'Para hoy', isDue: true };
  }
  const diffHours = Math.round(diffMs / (1000 * 60 * 60));
  if (diffHours < 1) {
    return { text: 'En < 1h', isDue: false };
  }
  if (diffHours < 24) {
    return { text: `En ${diffHours}h`, isDue: false };
  }
  const diffDays = Math.round(diffHours / 24);
  return { text: `En ${diffDays}d`, isDue: false };
}

export function VocabularyTable({
  items,
  onStartPractice,
  onGoToCamera,
}: VocabularyTableProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [viewMode, setViewMode] = useState<ViewMode>('cards');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [editingItem, setEditingItem] = useState<VocabularyItem | null>(null);
  const [manualDraft, setManualDraft] = useState<QuickSaveDraft | null>(null);
  const [seeding, setSeeding] = useState(false);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const now = Date.now();

    const filtered = items.filter((item) => {
      if (statusFilter === 'due' && item.nextReviewAt > now) return false;
      if (
        statusFilter !== 'all' &&
        statusFilter !== 'due' &&
        item.masteryStatus !== statusFilter
      ) {
        return false;
      }
      if (categoryFilter !== 'All' && item.category !== categoryFilter) {
        return false;
      }
      if (q) {
        const hay = `${item.word} ${item.spanish} ${item.definition} ${item.category} ${item.exampleSentence}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const masteryOrder: Record<MasteryStatus, number> = {
      new: 0,
      learning: 1,
      review: 2,
      mastered: 3,
    };

    return [...filtered].sort((a, b) => {
      switch (sortBy) {
        case 'word-asc':
          return a.word.localeCompare(b.word);
        case 'spanish-asc':
          return a.spanish.localeCompare(b.spanish);
        case 'due-soon':
          return a.nextReviewAt - b.nextReviewAt;
        case 'mastery':
          return masteryOrder[b.masteryStatus] - masteryOrder[a.masteryStatus];
        case 'newest':
        default:
          return b.createdAt - a.createdAt;
      }
    });
  }, [items, search, statusFilter, categoryFilter, sortBy]);

  const allVisibleSelected =
    filteredItems.length > 0 && filteredItems.every((item) => selectedIds.has(item.id));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredItems.map((i) => i.id)));
    }
  };

  const toggleRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    const confirmed = window.confirm(
      `¿Eliminar ${selectedIds.size} ${selectedIds.size === 1 ? 'palabra' : 'palabras'} de tu lista?`
    );
    if (!confirmed) return;
    await deleteVocabularyItems(Array.from(selectedIds));
    setSelectedIds(new Set());
  };

  const handleDeleteSingle = async (item: VocabularyItem) => {
    const confirmed = window.confirm(`¿Eliminar "${item.word}" de tu lista?`);
    if (!confirmed) return;
    await deleteVocabularyItems([item.id]);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(item.id);
      return next;
    });
  };

  const handleExportCsv = () => {
    const rowsToExport =
      selectedIds.size > 0
        ? items.filter((item) => selectedIds.has(item.id))
        : filteredItems;
    if (rowsToExport.length === 0) return;
    exportVocabularyToCsv(rowsToExport);
  };

  const handleLoadStarterWords = async () => {
    if (seeding) return;
    setSeeding(true);
    try {
      const starterKeys = ['cup', 'laptop', 'book', 'chair', 'bottle'];
      for (const key of starterKeys) {
        const entry = lookupDictionaryEntry(key);
        await addVocabularyItem({
          word: entry.word,
          spanish: entry.spanish,
          phoneticIpa: entry.ipa,
          partOfSpeech: entry.partOfSpeech,
          definition: entry.definition,
          exampleSentence: entry.exampleSentence,
          category: entry.category,
          imageDataUrl: null,
          detectionConfidence: null,
          detectionSource: 'manual',
        });
      }
    } finally {
      setSeeding(false);
    }
  };

  const dueCount = items.filter((i) => i.nextReviewAt <= Date.now()).length;
  const masteredCount = items.filter((i) => i.masteryStatus === 'mastered').length;

  const statusChips: { value: StatusFilter; label: string; count?: number }[] = [
    { value: 'all', label: 'Todas', count: items.length },
    { value: 'due', label: 'Para hoy', count: dueCount },
    { value: 'new', label: 'Nuevas' },
    { value: 'learning', label: 'Aprendiendo' },
    { value: 'review', label: 'Repaso' },
    { value: 'mastered', label: 'Dominadas', count: masteredCount },
  ];

  return (
    <div className="flex flex-col gap-4">
      {/* Guacamaya Roja Colorful Summary Strip */}
      <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5">
        <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-blue-200 dark:border-blue-500/30 p-3.5 sm:p-4 shadow-sm">
          <p className="text-xs font-extrabold uppercase tracking-wide text-blue-600 dark:text-blue-400">
            Guardadas
          </p>
          <p className="text-2xl sm:text-3xl font-black font-display text-slate-900 dark:text-white mt-0.5">
            {items.length}
          </p>
        </div>

        <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-amber-200 dark:border-amber-500/30 p-3.5 sm:p-4 shadow-sm">
          <p className="text-xs font-extrabold uppercase tracking-wide text-amber-600 dark:text-amber-400">
            Para hoy
          </p>
          <p className="text-2xl sm:text-3xl font-black font-display text-amber-600 dark:text-amber-400 mt-0.5">
            {dueCount}
          </p>
        </div>

        <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-emerald-200 dark:border-emerald-500/30 p-3.5 sm:p-4 shadow-sm">
          <p className="text-xs font-extrabold uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
            Dominadas
          </p>
          <p className="text-2xl sm:text-3xl font-black font-display text-emerald-600 dark:text-emerald-400 mt-0.5">
            {masteredCount}
          </p>
        </div>
      </div>

      {/* Primary Practice CTA + Quick Actions */}
      {items.length > 0 && (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <button
            type="button"
            onClick={() =>
              onStartPractice(selectedIds.size > 0 ? Array.from(selectedIds) : undefined)
            }
            className="flex-1 min-h-14 px-5 rounded-2xl btn-3d btn-3d-jungle font-display font-black text-base inline-flex items-center justify-center gap-2.5 shadow-md shadow-emerald-600/20"
          >
            <GraduationCap className="w-6 h-6" />
            {selectedIds.size > 0
              ? `Practicar seleccionadas (${selectedIds.size})`
              : dueCount > 0
                ? `Practicar pendientes (${dueCount})`
                : `Practicar todas (${items.length})`}
          </button>

          <div className="grid grid-cols-2 sm:flex items-center gap-2.5">
            <button
              type="button"
              onClick={() =>
                setManualDraft({
                  label: '',
                  confidence: null,
                  imageDataUrl: null,
                  source: 'manual',
                })
              }
              className="min-h-14 px-4 rounded-2xl btn-3d btn-3d-cobalt font-display font-extrabold text-sm inline-flex items-center justify-center gap-2"
            >
              <Plus className="w-5 h-5" />
              Añadir
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredItems.length === 0}
              className="min-h-14 px-4 rounded-2xl btn-3d btn-3d-surface font-display font-extrabold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-40"
            >
              <Download className="w-5 h-5" />
              CSV
            </button>
          </div>
        </div>
      )}

      {/* Search, Horizontal Status Chips, Category/Sort & View Toggle */}
      {items.length > 0 && (
        <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] p-3.5 sm:p-4 space-y-3 shadow-sm">
          {/* Search Input (>= 48px height) */}
          <div className="relative">
            <Search className="w-5 h-5 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar palabra en inglés o español…"
              className="w-full min-h-12 pl-11 pr-12 rounded-2xl bg-slate-50 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] text-base text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-500 transition"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="w-10 h-10 rounded-xl flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-white absolute right-1.5 top-1/2 -translate-y-1/2"
                aria-label="Limpiar búsqueda"
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </div>

          {/* Scrollable Status Chips (Thumb-Friendly >= 44px) */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
            {statusChips.map((chip) => {
              const active = statusFilter === chip.value;
              return (
                <button
                  key={chip.value}
                  type="button"
                  onClick={() => setStatusFilter(chip.value)}
                  className={`min-h-11 shrink-0 px-4 rounded-2xl text-sm font-extrabold font-display border-2 inline-flex items-center gap-1.5 transition active:scale-95 ${
                    active
                      ? 'bg-blue-600 border-blue-700 text-white shadow-sm'
                      : 'bg-slate-50 dark:bg-[#0B1220] border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-300 hover:border-blue-400'
                  }`}
                >
                  <span>{chip.label}</span>
                  {chip.count !== undefined && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[11px] font-black ${
                        active
                          ? 'bg-white/20 text-white'
                          : 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {chip.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Secondary Row: Category + Sort + Cards/List Switch */}
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filtrar por categoría"
              className="flex-1 min-w-[140px] min-h-12 px-3.5 rounded-2xl bg-slate-50 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] text-sm font-semibold text-slate-800 dark:text-slate-200 focus:outline-none focus:border-blue-500"
            >
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {getCategoryLabelEs(cat)}
                </option>
              ))}
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              aria-label="Ordenar palabras"
              className="flex-1 min-w-[140px] min-h-12 px-3.5 rounded-2xl bg-slate-50 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] text-sm font-semibold text-slate-800 dark:text-slate-200 focus:outline-none focus:border-blue-500"
            >
              <option value="newest">Más recientes</option>
              <option value="due-soon">Pendientes primero</option>
              <option value="word-asc">Inglés A–Z</option>
              <option value="spanish-asc">Español A–Z</option>
              <option value="mastery">Nivel de dominio</option>
            </select>

            {/* Cards vs Compact List Toggle (>= 48px height) */}
            <div className="inline-flex rounded-2xl bg-slate-100 dark:bg-[#0B1220] border-2 border-slate-200 dark:border-[#22314D] p-1">
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                className={`min-h-11 min-w-11 px-3 rounded-xl inline-flex items-center justify-center gap-1.5 text-xs font-extrabold transition ${
                  viewMode === 'cards'
                    ? 'bg-white dark:bg-[#1E2C47] text-blue-600 dark:text-blue-400 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
                aria-label="Vista en tarjetas"
                title="Vista en tarjetas"
              >
                <LayoutGrid className="w-5 h-5" />
                <span className="hidden sm:inline">Tarjetas</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`min-h-11 min-w-11 px-3 rounded-xl inline-flex items-center justify-center gap-1.5 text-xs font-extrabold transition ${
                  viewMode === 'list'
                    ? 'bg-white dark:bg-[#1E2C47] text-blue-600 dark:text-blue-400 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
                aria-label="Vista en lista compacta"
                title="Vista en lista compacta"
              >
                <List className="w-5 h-5" />
                <span className="hidden sm:inline">Lista</span>
              </button>
            </div>
          </div>

          {/* Selection Helper Bar */}
          {selectedIds.size > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2.5 border-t-2 border-slate-100 dark:border-[#1E2C47]">
              <button
                type="button"
                onClick={toggleSelectAllVisible}
                className="min-h-11 px-3.5 rounded-xl bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 text-xs font-extrabold"
              >
                {allVisibleSelected
                  ? 'Deseleccionar todo'
                  : `Seleccionar visibles (${filteredItems.length})`}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleBulkDelete}
                  className="min-h-11 px-4 rounded-xl bg-red-50 dark:bg-red-500/15 border-2 border-red-200 dark:border-red-500/35 text-red-600 dark:text-red-300 text-xs font-extrabold inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-4 h-4" />
                  Eliminar ({selectedIds.size})
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Empty State */}
      {items.length === 0 ? (
        <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] p-8 sm:p-10 text-center flex flex-col items-center shadow-sm">
          <div className="w-20 h-20 rounded-3xl bg-gradient-to-br from-blue-500 to-cyan-500 text-white flex items-center justify-center shadow-lg shadow-blue-500/20 mb-4">
            <BookOpen className="w-10 h-10" />
          </div>
          <h3 className="text-2xl font-black font-display text-slate-900 dark:text-white mb-2">
            Tu colección está vacía
          </h3>
          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 max-w-md mb-6 leading-relaxed">
            Escanea objetos a tu alrededor con la cámara para guardar automáticamente su foto, palabra en inglés, pronunciación IPA y traducción al español.
          </p>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 w-full sm:w-auto">
            <button
              type="button"
              onClick={onGoToCamera}
              className="min-h-14 inline-flex items-center justify-center gap-2.5 px-6 rounded-2xl btn-3d btn-3d-coral font-display font-extrabold text-base shadow-md"
            >
              <Camera className="w-5 h-5" />
              Abrir Escáner
            </button>
            <button
              type="button"
              onClick={handleLoadStarterWords}
              disabled={seeding}
              className="min-h-14 inline-flex items-center justify-center gap-2 px-5 rounded-2xl btn-3d btn-3d-surface font-display font-extrabold text-sm disabled:opacity-50"
            >
              <Sparkles className="w-5 h-5 text-amber-500" />
              Cargar 5 palabras de ejemplo
            </button>
          </div>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] p-8 text-center text-slate-500 dark:text-slate-400 text-base font-medium">
          Ninguna palabra coincide con tu búsqueda o filtros actuales.
        </div>
      ) : viewMode === 'cards' ? (
        /* VISUAL CARDS VIEW (Thumb-Friendly Default) */
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {filteredItems.map((item) => {
            const isSelected = selectedIds.has(item.id);
            const badge = STATUS_BADGE[item.masteryStatus];
            const due = formatNextReview(item.nextReviewAt);

            return (
              <article
                key={item.id}
                className={`rounded-3xl bg-white dark:bg-[#131D31] border-2 p-4 flex flex-col justify-between gap-3.5 shadow-sm transition ${
                  isSelected
                    ? 'border-blue-500 ring-2 ring-blue-500/20'
                    : 'border-slate-200 dark:border-[#22314D]'
                }`}
              >
                {/* Top: Photo + Word Info + Select Button */}
                <div className="flex items-start gap-3.5">
                  {item.imageDataUrl ? (
                    <img
                      src={item.imageDataUrl}
                      alt={item.word}
                      className="w-20 h-20 rounded-2xl object-cover border-2 border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 shrink-0 shadow-sm"
                    />
                  ) : (
                    <div
                      className={`w-20 h-20 rounded-2xl bg-gradient-to-br ${getAvatarGradient(item.word)} flex items-center justify-center text-xl font-black font-display uppercase text-white shrink-0 shadow-sm`}
                    >
                      {item.word.slice(0, 2)}
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-xl font-black font-display text-slate-900 dark:text-white leading-tight truncate">
                          {item.word}
                        </h3>
                        {item.phoneticIpa && (
                          <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                            {item.phoneticIpa}
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => toggleRow(item.id)}
                        aria-label={isSelected ? `Deseleccionar ${item.word}` : `Seleccionar ${item.word}`}
                        className={`w-11 h-11 rounded-2xl border-2 flex items-center justify-center shrink-0 transition active:scale-95 ${
                          isSelected
                            ? 'bg-blue-600 border-blue-700 text-white'
                            : 'bg-slate-50 dark:bg-[#0B1220] border-slate-200 dark:border-[#22314D] text-transparent hover:border-blue-400'
                        }`}
                      >
                        <Check className="w-5 h-5 stroke-[3]" />
                      </button>
                    </div>

                    <p className="text-base font-bold text-blue-700 dark:text-blue-300 mt-1 truncate">
                      {item.spanish || <span className="text-slate-400 italic font-normal">Sin traducción</span>}
                    </p>

                    <div className="flex items-center gap-1.5 flex-wrap mt-2">
                      <span
                        className={`text-[11px] font-extrabold px-2.5 py-0.5 rounded-full border ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                          due.isDue
                            ? 'bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {due.text}
                      </span>
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300">
                        {getCategoryLabelEs(item.category)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Example or Definition */}
                {(item.exampleSentence || item.definition) && (
                  <p className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-[#0B1220]/70 rounded-2xl px-3.5 py-2.5 line-clamp-2 italic">
                    {item.exampleSentence
                      ? `“${item.exampleSentence}”`
                      : item.definition}
                  </p>
                )}

                {/* Bottom Thumb-Friendly Action Row (>= 48px buttons) */}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => speakEnglish(item.word)}
                    className="flex-1 min-h-12 px-3.5 rounded-2xl bg-blue-50 dark:bg-blue-500/15 hover:bg-blue-100 dark:hover:bg-blue-500/25 border-2 border-blue-200 dark:border-blue-500/35 text-blue-700 dark:text-blue-300 font-display font-extrabold text-sm inline-flex items-center justify-center gap-2 transition active:scale-95"
                    aria-label={`Pronunciar ${item.word}`}
                  >
                    <Volume2 className="w-5 h-5" />
                    Escuchar
                  </button>

                  <button
                    type="button"
                    onClick={() => setEditingItem(item)}
                    className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-[#0B1220] hover:bg-slate-200 dark:hover:bg-slate-800 border-2 border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-200 inline-flex items-center justify-center transition active:scale-95"
                    title="Editar palabra"
                    aria-label={`Editar ${item.word}`}
                  >
                    <Pencil className="w-5 h-5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDeleteSingle(item)}
                    className="w-12 h-12 rounded-2xl bg-red-50 dark:bg-red-500/10 hover:bg-red-100 dark:hover:bg-red-500/20 border-2 border-red-200 dark:border-red-500/30 text-red-600 dark:text-red-400 inline-flex items-center justify-center transition active:scale-95"
                    title="Eliminar palabra"
                    aria-label={`Eliminar ${item.word}`}
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        /* COMPACT LIST VIEW (Ergonomic 48px Controls) */
        <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] overflow-hidden shadow-sm divide-y-2 divide-slate-100 dark:divide-[#1E2C47]">
          {filteredItems.map((item) => {
            const isSelected = selectedIds.has(item.id);
            const badge = STATUS_BADGE[item.masteryStatus];
            const due = formatNextReview(item.nextReviewAt);

            return (
              <div
                key={item.id}
                className={`p-3.5 sm:px-4 flex items-center gap-3 transition ${
                  isSelected ? 'bg-blue-50/70 dark:bg-blue-500/10' : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleRow(item.id)}
                  aria-label={isSelected ? `Deseleccionar ${item.word}` : `Seleccionar ${item.word}`}
                  className={`w-11 h-11 rounded-xl border-2 flex items-center justify-center shrink-0 transition ${
                    isSelected
                      ? 'bg-blue-600 border-blue-700 text-white'
                      : 'bg-slate-50 dark:bg-[#0B1220] border-slate-200 dark:border-[#22314D] text-transparent hover:border-blue-400'
                  }`}
                >
                  <Check className="w-5 h-5 stroke-[3]" />
                </button>

                {item.imageDataUrl ? (
                  <img
                    src={item.imageDataUrl}
                    alt={item.word}
                    className="w-13 h-13 rounded-2xl object-cover border-2 border-slate-200 dark:border-slate-700 shrink-0"
                  />
                ) : (
                  <div
                    className={`w-13 h-13 rounded-2xl bg-gradient-to-br ${getAvatarGradient(item.word)} flex items-center justify-center text-sm font-black font-display uppercase text-white shrink-0`}
                  >
                    {item.word.slice(0, 2)}
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-black font-display text-base text-slate-900 dark:text-white truncate">
                      {item.word}
                    </span>
                    <span
                      className={`text-[11px] font-extrabold px-2 py-0.5 rounded-full border ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-sm mt-0.5 flex-wrap">
                    <span className="font-semibold text-blue-700 dark:text-blue-300 truncate">
                      {item.spanish || '—'}
                    </span>
                    <span
                      className={`text-xs font-bold ${
                        due.isDue
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-slate-400'
                      }`}
                    >
                      · {due.text}
                    </span>
                  </div>
                </div>

                {/* Big 48x48 Action Buttons */}
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => speakEnglish(item.word)}
                    className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-500/25 inline-flex items-center justify-center transition active:scale-95"
                    aria-label={`Pronunciar ${item.word}`}
                  >
                    <Volume2 className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingItem(item)}
                    className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-[#0B1220] text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800 inline-flex items-center justify-center transition active:scale-95"
                    aria-label={`Editar ${item.word}`}
                  >
                    <Pencil className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteSingle(item)}
                    className="hidden sm:inline-flex w-12 h-12 rounded-2xl bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-500/20 items-center justify-center transition active:scale-95"
                    aria-label={`Eliminar ${item.word}`}
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modals */}
      <EditWordModal item={editingItem} onClose={() => setEditingItem(null)} />
      <QuickSaveModal
        draft={manualDraft}
        onClose={() => setManualDraft(null)}
        onSaved={() => {}}
      />
    </div>
  );
}
