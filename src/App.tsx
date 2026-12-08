import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Camera, GraduationCap, ScanEye, Table2 } from 'lucide-react';
import { db } from './db/database';
import type { AppTab } from './types/vocab';
import { CameraScanner } from './components/CameraScanner';
import { VocabularyTable } from './components/VocabularyTable';
import { FlashcardsPractice } from './components/FlashcardsPractice';

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('scan');
  const [practiceSelectedIds, setPracticeSelectedIds] = useState<string[] | null>(null);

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

  return (
    <div className="min-h-screen flex flex-col bg-slate-950 text-slate-100">
      {/* Top App Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-sky-400 flex items-center justify-center shadow-lg shadow-indigo-500/20">
              <ScanEye className="w-5 h-5 text-slate-950" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-white leading-tight">
                LensWords
              </h1>
              <p className="text-[11px] text-slate-400 leading-tight">
                Camera Detection · EN–ES Practice
              </p>
            </div>
          </div>

          {/* Desktop / Tablet Navigation */}
          <nav className="hidden sm:flex items-center gap-1 rounded-2xl bg-slate-900 border border-slate-800 p-1">
            <button
              type="button"
              onClick={() => setActiveTab('scan')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition ${
                activeTab === 'scan'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Camera className="w-4 h-4" />
              Scan Camera
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('words')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition ${
                activeTab === 'words'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Table2 className="w-4 h-4" />
              My Words
              <span className="px-1.5 py-0.5 rounded-full text-[11px] bg-slate-800 text-slate-200">
                {items.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setPracticeSelectedIds(null);
                setActiveTab('practice');
              }}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition ${
                activeTab === 'practice'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <GraduationCap className="w-4 h-4" />
              Practice
              {dueCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[11px] bg-amber-500 text-slate-950 font-bold">
                  {dueCount}
                </span>
              )}
            </button>
          </nav>

          {/* Local-Only Privacy Badge */}
          <div className="hidden md:flex items-center gap-1.5 text-xs text-slate-400 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-full">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            100% On-Device
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 pt-5 pb-24 sm:pb-10">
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

      {/* Mobile Bottom Tab Bar */}
      <nav className="sm:hidden fixed bottom-0 inset-x-0 z-30 border-t border-slate-800 bg-slate-950/95 backdrop-blur-md">
        <div className="grid grid-cols-3 h-16">
          <button
            type="button"
            onClick={() => setActiveTab('scan')}
            className={`flex flex-col items-center justify-center gap-1 text-xs font-medium transition ${
              activeTab === 'scan' ? 'text-indigo-400' : 'text-slate-400'
            }`}
          >
            <Camera className="w-5 h-5" />
            Scan
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('words')}
            className={`relative flex flex-col items-center justify-center gap-1 text-xs font-medium transition ${
              activeTab === 'words' ? 'text-indigo-400' : 'text-slate-400'
            }`}
          >
            <Table2 className="w-5 h-5" />
            Words ({items.length})
          </button>

          <button
            type="button"
            onClick={() => {
              setPracticeSelectedIds(null);
              setActiveTab('practice');
            }}
            className={`relative flex flex-col items-center justify-center gap-1 text-xs font-medium transition ${
              activeTab === 'practice' ? 'text-indigo-400' : 'text-slate-400'
            }`}
          >
            <div className="relative">
              <GraduationCap className="w-5 h-5" />
              {dueCount > 0 && (
                <span className="absolute -top-1 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold flex items-center justify-center">
                  {dueCount}
                </span>
              )}
            </div>
            Practice
          </button>
        </div>
      </nav>
    </div>
  );
}

export default App;
