import { useMemo, useState } from 'react';
import {
  BookOpen,
  Camera,
  Download,
  GraduationCap,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Volume2,
} from 'lucide-react';
import { CATEGORIES, lookupDictionaryEntry } from '../data/cocoDictionary';
import {
  addVocabularyItem,
  deleteVocabularyItems,
  exportVocabularyToCsv,
} from '../db/database';
import type { MasteryStatus, VocabularyItem } from '../types/vocab';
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

const STATUS_BADGE: Record<MasteryStatus, { label: string; className: string }> = {
  new: {
    label: 'New',
    className: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  },
  learning: {
    label: 'Learning',
    className: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  review: {
    label: 'Review',
    className: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  },
  mastered: {
    label: 'Mastered',
    className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
};

function formatNextReview(nextReviewAt: number): { text: string; isDue: boolean } {
  const diffMs = nextReviewAt - Date.now();
  if (diffMs <= 0) {
    return { text: 'Due now', isDue: true };
  }
  const diffHours = Math.round(diffMs / (1000 * 60 * 60));
  if (diffHours < 1) {
    return { text: 'In < 1h', isDue: false };
  }
  if (diffHours < 24) {
    return { text: `In ${diffHours}h`, isDue: false };
  }
  const diffDays = Math.round(diffHours / 24);
  return { text: `In ${diffDays}d`, isDue: false };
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
          return masteryOrder[a.masteryStatus] - masteryOrder[b.masteryStatus];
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
      const next = new Set(selectedIds);
      filteredItems.forEach((item) => next.delete(item.id));
      setSelectedIds(next);
    } else {
      const next = new Set(selectedIds);
      filteredItems.forEach((item) => next.add(item.id));
      setSelectedIds(next);
    }
  };

  const toggleRow = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedIds(next);
  };

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    await deleteVocabularyItems(ids);
    setSelectedIds(new Set());
  };

  const handleDeleteSingle = async (id: string) => {
    await deleteVocabularyItems([id]);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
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

  return (
    <div className="flex flex-col gap-4">
      {/* Summary Strip */}
      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-2xl bg-slate-900 border border-slate-800 px-4 py-3">
          <p className="text-xs text-slate-400">Saved Words</p>
          <p className="text-2xl font-bold text-white mt-0.5">{items.length}</p>
        </div>
        <div className="rounded-2xl bg-slate-900 border border-slate-800 px-4 py-3">
          <p className="text-xs text-slate-400">Due for Review</p>
          <p className="text-2xl font-bold text-amber-400 mt-0.5">{dueCount}</p>
        </div>
        <div className="rounded-2xl bg-slate-900 border border-slate-800 px-4 py-3">
          <p className="text-xs text-slate-400">Mastered</p>
          <p className="text-2xl font-bold text-emerald-400 mt-0.5">{masteredCount}</p>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="rounded-2xl bg-slate-900 border border-slate-800 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search English or Spanish words…"
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            aria-label="Filter by mastery status"
            className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
          >
            <option value="all">All Status</option>
            <option value="due">Due Now ({dueCount})</option>
            <option value="new">New</option>
            <option value="learning">Learning</option>
            <option value="review">Review</option>
            <option value="mastered">Mastered</option>
          </select>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
          >
            {CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat === 'All' ? 'All Categories' : cat}
              </option>
            ))}
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
            aria-label="Sort vocabulary table"
            className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
          >
            <option value="newest">Sort: Newest</option>
            <option value="word-asc">Sort: English A–Z</option>
            <option value="spanish-asc">Sort: Spanish A–Z</option>
            <option value="due-soon">Sort: Due Soonest</option>
            <option value="mastery">Sort: Mastery</option>
          </select>
        </div>

        {/* Action Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center gap-2">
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Word Manually
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredItems.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium transition disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              {selectedIds.size > 0 ? `Export Selected CSV (${selectedIds.size})` : 'Export CSV'}
            </button>
          </div>

          {selectedIds.size > 0 ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onStartPractice(Array.from(selectedIds))}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold transition"
              >
                <GraduationCap className="w-4 h-4" />
                Practice Selected ({selectedIds.size})
              </button>
              <button
                type="button"
                onClick={handleBulkDelete}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-xs font-medium transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete ({selectedIds.size})
              </button>
            </div>
          ) : (
            items.length > 0 && (
              <button
                type="button"
                onClick={() => onStartPractice()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold transition"
              >
                <GraduationCap className="w-4 h-4" />
                Practice All Due ({dueCount || items.length})
              </button>
            )
          )}
        </div>
      </div>

      {/* Empty State */}
      {items.length === 0 ? (
        <div className="rounded-2xl bg-slate-900 border border-slate-800 p-10 text-center flex flex-col items-center">
          <BookOpen className="w-12 h-12 text-indigo-400 mb-3" />
          <h3 className="text-lg font-semibold text-white mb-1">
            Your Vocabulary Table is Empty
          </h3>
          <p className="text-sm text-slate-400 max-w-md mb-6">
            Scan objects around you with your camera to automatically capture their photo, English word, IPA pronunciation, and Spanish translation.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onGoToCamera}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold transition"
            >
              <Camera className="w-4 h-4" />
              Open Camera Scanner
            </button>
            <button
              type="button"
              onClick={handleLoadStarterWords}
              disabled={seeding}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium transition disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4 text-amber-400" />
              Load 5 Sample Words
            </button>
          </div>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl bg-slate-900 border border-slate-800 p-8 text-center text-slate-400 text-sm">
          No words match your current search or filters.
        </div>
      ) : (
        /* Structured Responsive Data Table */
        <div className="rounded-2xl bg-slate-900 border border-slate-800 overflow-hidden shadow-lg">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-xs uppercase tracking-wider text-slate-400">
                  <th className="py-3 pl-4 pr-2 w-10">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      aria-label="Select all visible rows"
                      className="rounded border-slate-600 bg-slate-900 accent-indigo-500"
                    />
                  </th>
                  <th className="py-3 px-2 w-16">Photo</th>
                  <th className="py-3 px-3">English Word</th>
                  <th className="py-3 px-3">Spanish (Español)</th>
                  <th className="py-3 px-3 hidden lg:table-cell">Meaning & Example</th>
                  <th className="py-3 px-3 hidden sm:table-cell">Category</th>
                  <th className="py-3 px-3">Mastery / Due</th>
                  <th className="py-3 pl-2 pr-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-sm">
                {filteredItems.map((item) => {
                  const isSelected = selectedIds.has(item.id);
                  const badge = STATUS_BADGE[item.masteryStatus];
                  const due = formatNextReview(item.nextReviewAt);

                  return (
                    <tr
                      key={item.id}
                      className={`transition hover:bg-slate-800/40 ${
                        isSelected ? 'bg-indigo-500/10' : ''
                      }`}
                    >
                      <td className="py-3 pl-4 pr-2 align-middle">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleRow(item.id)}
                          aria-label={`Select ${item.word}`}
                          className="rounded border-slate-600 bg-slate-900 accent-indigo-500"
                        />
                      </td>

                      <td className="py-3 px-2 align-middle">
                        {item.imageDataUrl ? (
                          <img
                            src={item.imageDataUrl}
                            alt={item.word}
                            className="w-12 h-12 rounded-lg object-cover border border-slate-700 bg-slate-950"
                          />
                        ) : (
                          <div className="w-12 h-12 rounded-lg bg-slate-800/80 border border-slate-700 flex items-center justify-center text-[10px] font-semibold uppercase text-slate-400">
                            {item.word.slice(0, 2)}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-3 align-middle">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-white">{item.word}</span>
                          <button
                            type="button"
                            onClick={() => speakEnglish(item.word)}
                            className="p-1 rounded-md text-indigo-400 hover:bg-indigo-500/20 transition"
                            title={`Pronounce "${item.word}"`}
                            aria-label={`Pronounce ${item.word}`}
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-400">
                          {item.phoneticIpa && <span>{item.phoneticIpa}</span>}
                          {item.timesSeen > 1 && (
                            <span className="text-[11px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">
                              seen {item.timesSeen}x
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-3 align-middle">
                        <span className="font-medium text-indigo-200">
                          {item.spanish || <span className="text-slate-500 italic">—</span>}
                        </span>
                      </td>

                      <td className="py-3 px-3 align-middle hidden lg:table-cell max-w-xs">
                        <p className="text-xs text-slate-300 line-clamp-1">{item.definition}</p>
                        {item.exampleSentence && (
                          <p className="text-xs text-slate-500 italic line-clamp-1 mt-0.5">
                            "{item.exampleSentence}"
                          </p>
                        )}
                      </td>

                      <td className="py-3 px-3 align-middle hidden sm:table-cell">
                        <span className="inline-block text-xs px-2.5 py-1 rounded-full bg-slate-800 text-slate-300 whitespace-nowrap">
                          {item.category}
                        </span>
                      </td>

                      <td className="py-3 px-3 align-middle">
                        <span
                          className={`inline-block text-xs font-medium px-2.5 py-0.5 rounded-full border ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                        <p
                          className={`text-[11px] mt-1 ${
                            due.isDue ? 'text-amber-400 font-medium' : 'text-slate-500'
                          }`}
                        >
                          {due.text}
                        </p>
                      </td>

                      <td className="py-3 pl-2 pr-4 align-middle text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setEditingItem(item)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                          title="Edit word"
                          aria-label={`Edit ${item.word}`}
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSingle(item.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition ml-1"
                          title="Delete word"
                          aria-label={`Delete ${item.word}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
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
