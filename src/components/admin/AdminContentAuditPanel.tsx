import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  CheckSquare,
  Edit3,
  Film,
  Filter,
  Image as ImageIcon,
  Layers,
  RefreshCw,
  Search,
  ServerCrash,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Tv,
  Wrench,
} from 'lucide-react';
import {
  applyMediaSectionFix,
  classifyMediaItemSection,
  SectionClassificationResult,
  SectionMismatchType,
} from '../../lib/catalogClassifier';
import {
  AuditIssueCategory,
  AuditSeverity,
  findDuplicateGroups,
  runCatalogContentAudit,
  scoreMediaCompleteness,
} from '../../lib/contentAudit';
import { getPosterUrl } from '../../lib/mediaImages';
import { MediaItem, MediaKind } from '../../types/media';
import { ConfirmDialog } from './AdminSharedUi';

interface AdminContentAuditPanelProps {
  catalog: MediaItem[];
  busyAction?: boolean;
  onEditMedia: (item: MediaItem) => void;
  onDeleteMediaIds?: (ids: string[]) => Promise<void> | void;
  onUpdateMediaItems?: (items: MediaItem[]) => Promise<void> | void;
  onNavigateImages: () => void;
}

const CATEGORY_LABELS: Record<AuditIssueCategory, string> = {
  wrong_section: 'أخطاء الأقسام (أفلام / مسلسلات)',
  duplicate: 'تكرارات محتملة',
  zero_servers: 'بدون سيرفرات تشغيل',
  suspicious_server_url: 'روابط سيرفرات مشبوهة',
  incomplete_episodes: 'حلقات ومواسم ناقصة',
  missing_media_assets: 'صور / خلفيات مفقودة',
  missing_metadata: 'بيانات وصفية ناقصة',
};

const KIND_LABELS: Record<MediaKind, string> = {
  movie: 'فيلم',
  series: 'مسلسل',
  tv: 'برنامج / مسرحية',
  wrestling: 'مصارعة حرة',
};

const MISMATCH_LABELS: Record<SectionMismatchType, string> = {
  movie_in_series: 'فيلم داخل قسم المسلسلات',
  series_in_movie: 'مسلسل داخل قسم الأفلام',
  tv_mismatch: 'برنامج / مسرحية في قسم خاطئ',
  wrestling_mismatch: 'مصارعة في قسم خاطئ',
  mixed_categories: 'تداخل تصنيفات بين الأقسام',
};

const SEVERITY_BADGE: Record<AuditSeverity, { label: string; cls: string }> = {
  critical: {
    label: 'حرج',
    cls: 'bg-[#D92321]/20 border-[#D92321]/50 text-[#ff9f9d]',
  },
  warning: {
    label: 'تحذير',
    cls: 'bg-[#f9c400]/15 border-[#f9c400]/45 text-[#f9c400]',
  },
  info: {
    label: 'ملاحظة',
    cls: 'bg-sky-500/15 border-sky-400/40 text-sky-300',
  },
};

type SectionReviewFilterMode =
  | 'detected'
  | 'movie_in_series'
  | 'series_in_movie'
  | 'mixed_categories'
  | 'all_catalog';

export function AdminContentAuditPanel({
  catalog,
  busyAction = false,
  onEditMedia,
  onDeleteMediaIds,
  onUpdateMediaItems,
  onNavigateImages,
}: AdminContentAuditPanelProps) {
  const [categoryFilter, setCategoryFilter] = useState<'all' | AuditIssueCategory>('wrong_section');
  const [severityFilter, setSeverityFilter] = useState<'all' | AuditSeverity>('all');
  const [ignoreYearForDuplicates, setIgnoreYearForDuplicates] = useState(false);
  const [selectedDuplicateIds, setSelectedDuplicateIds] = useState<string[]>([]);
  const [confirmDeleteIds, setConfirmDeleteIds] = useState<string[] | null>(null);
  const [scanNonce, setScanNonce] = useState(0);

  // Section Review & Filter Tool State
  const [sectionFilterMode, setSectionFilterMode] = useState<SectionReviewFilterMode>('detected');
  const [sectionCurrentKindFilter, setSectionCurrentKindFilter] = useState<'all' | MediaKind>('all');
  const [sectionSearch, setSectionSearch] = useState('');
  const [selectedSectionIds, setSelectedSectionIds] = useState<string[]>([]);
  const [targetKindOverrides, setTargetKindOverrides] = useState<Record<string, MediaKind>>({});

  const report = useMemo(() => {
    void scanNonce;
    return runCatalogContentAudit(catalog);
  }, [catalog, scanNonce]);

  const sectionReviewRows = useMemo(() => {
    void scanNonce;
    return catalog.map((item) => ({
      item,
      classification: classifyMediaItemSection(item),
    }));
  }, [catalog, scanNonce]);

  const sectionStats = useMemo(() => {
    let totalMismatches = 0;
    let movieInSeries = 0;
    let seriesInMovie = 0;
    let mixedCategories = 0;
    for (const row of sectionReviewRows) {
      const mt = row.classification.mismatchType;
      if (!mt) continue;
      totalMismatches += 1;
      if (mt === 'movie_in_series') movieInSeries += 1;
      else if (mt === 'series_in_movie') seriesInMovie += 1;
      else if (mt === 'mixed_categories') mixedCategories += 1;
    }
    return { totalMismatches, movieInSeries, seriesInMovie, mixedCategories };
  }, [sectionReviewRows]);

  const filteredSectionRows = useMemo(() => {
    const q = sectionSearch.trim().toLowerCase();
    return sectionReviewRows.filter(({ item, classification }) => {
      if (sectionFilterMode === 'detected' && !classification.mismatchType) return false;
      if (sectionFilterMode === 'movie_in_series' && classification.mismatchType !== 'movie_in_series') {
        return false;
      }
      if (sectionFilterMode === 'series_in_movie' && classification.mismatchType !== 'series_in_movie') {
        return false;
      }
      if (
        sectionFilterMode === 'mixed_categories' &&
        classification.mismatchType !== 'mixed_categories' &&
        classification.mismatchType !== 'tv_mismatch' &&
        classification.mismatchType !== 'wrestling_mismatch'
      ) {
        return false;
      }
      if (sectionCurrentKindFilter !== 'all' && item.kind !== sectionCurrentKindFilter) {
        return false;
      }
      if (q) {
        const hay = `${item.title} ${item.englishTitle} ${(item.categories || []).join(' ')} ${item.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sectionReviewRows, sectionFilterMode, sectionCurrentKindFilter, sectionSearch]);

  const duplicateGroups = useMemo(() => {
    void scanNonce;
    return findDuplicateGroups(catalog, { ignoreYear: ignoreYearForDuplicates });
  }, [catalog, ignoreYearForDuplicates, scanNonce]);

  const allExtraDuplicateIds = useMemo(
    () => duplicateGroups.flatMap((g) => g.extraIds),
    [duplicateGroups]
  );

  const validSelectedDuplicateIds = useMemo(() => {
    const existingIds = new Set(catalog.map((m) => m.id));
    return selectedDuplicateIds.filter((id) => existingIds.has(id));
  }, [catalog, selectedDuplicateIds]);

  const validSelectedSectionIds = useMemo(() => {
    const existingIds = new Set(catalog.map((m) => m.id));
    return selectedSectionIds.filter((id) => existingIds.has(id));
  }, [catalog, selectedSectionIds]);

  const filteredFindings = useMemo(() => {
    return report.findings.filter((f) => {
      if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;
      if (severityFilter !== 'all' && f.severity !== severityFilter) return false;
      return true;
    });
  }, [report.findings, categoryFilter, severityFilter]);

  const mediaMap = useMemo(() => new Map(catalog.map((m) => [m.id, m])), [catalog]);
  const classificationMap = useMemo(() => {
    const m = new Map<string, SectionClassificationResult>();
    for (const row of sectionReviewRows) {
      m.set(row.item.id, row.classification);
    }
    return m;
  }, [sectionReviewRows]);

  const toggleDuplicateSelection = (id: string) => {
    setSelectedDuplicateIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const selectAllExtraDuplicates = () => {
    setSelectedDuplicateIds(Array.from(new Set(allExtraDuplicateIds)));
  };

  const toggleSectionSelection = (id: string) => {
    setSelectedSectionIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectAllFilteredSectionRows = () => {
    const ids = filteredSectionRows.map((r) => r.item.id);
    const allSelected = ids.length > 0 && ids.every((id) => validSelectedSectionIds.includes(id));
    if (allSelected) {
      const drop = new Set(ids);
      setSelectedSectionIds((prev) => prev.filter((id) => !drop.has(id)));
    } else {
      setSelectedSectionIds(Array.from(new Set([...validSelectedSectionIds, ...ids])));
    }
  };

  const handleApplySingleSectionFix = async (item: MediaItem, targetKind?: MediaKind) => {
    if (!onUpdateMediaItems) return;
    const fixed = applyMediaSectionFix(item, targetKind);
    await onUpdateMediaItems([fixed]);
    setSelectedSectionIds((prev) => prev.filter((id) => id !== item.id));
    setTargetKindOverrides((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
  };

  const handleApplyBulkSectionFix = async (forcedTargetKind?: MediaKind) => {
    if (!onUpdateMediaItems) return;
    const targetIds =
      validSelectedSectionIds.length > 0
        ? validSelectedSectionIds
        : filteredSectionRows
            .filter((r) => Boolean(r.classification.mismatchType))
            .map((r) => r.item.id);

    if (targetIds.length === 0) return;

    const fixedItems: MediaItem[] = [];
    for (const id of targetIds) {
      const item = mediaMap.get(id);
      if (!item) continue;
      const cls = classificationMap.get(id);
      const chosenKind =
        forcedTargetKind || targetKindOverrides[id] || cls?.suggestedKind || item.kind;
      fixedItems.push(applyMediaSectionFix(item, chosenKind));
    }

    if (fixedItems.length === 0) return;
    await onUpdateMediaItems(fixedItems);
    const fixedSet = new Set(fixedItems.map((i) => i.id));
    setSelectedSectionIds((prev) => prev.filter((id) => !fixedSet.has(id)));
    setTargetKindOverrides((prev) => {
      const next = { ...prev };
      for (const id of fixedSet) delete next[id];
      return next;
    });
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteIds || confirmDeleteIds.length === 0 || !onDeleteMediaIds) {
      setConfirmDeleteIds(null);
      return;
    }
    const targetIds = [...confirmDeleteIds];
    await onDeleteMediaIds(targetIds);
    const deletedSet = new Set(targetIds);
    setSelectedDuplicateIds((prev) => prev.filter((id) => !deletedSet.has(id)));
    setConfirmDeleteIds(null);
  };

  return (
    <div className="space-y-6">
      {/* Header & Rescan */}
      <div className="rounded-3xl bg-[#0c1821] border border-white/[0.08] p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-extrabold text-white flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-[#f9c400]" />
            <span>مركز فحص الجودة وفلترة تصنيف الأقسام (أفلام ⇄ مسلسلات)</span>
          </h2>
          <p className="text-xs text-[#b7c9ef] mt-1">
            تحليل شامل لـ {report.scannedCount} عمل لاكتشاف الأفلام الموضوعة في قسم المسلسلات والعكس وإرجاع كل عمل لقسمه الصحيح، بالإضافة لإدارة التكرارات والسيرفرات.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onNavigateImages}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1a242e] hover:bg-white/10 border border-white/10 px-3.5 py-2 text-xs font-bold text-white cursor-pointer"
          >
            <ImageIcon className="w-4 h-4 text-purple-400" />
            <span>معالج الصور HQ</span>
          </button>

          <button
            type="button"
            onClick={() => setScanNonce((n) => n + 1)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#D92321] hover:bg-[#dc0e30] px-4 py-2 text-xs font-extrabold text-white cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>إعادة الفحص الآن</span>
          </button>
        </div>
      </div>

      {/* Category Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
        {(Object.keys(CATEGORY_LABELS) as AuditIssueCategory[]).map((cat) => {
          const count =
            cat === 'duplicate'
              ? duplicateGroups.length
              : cat === 'wrong_section'
                ? sectionStats.totalMismatches
                : report.countsByCategory[cat];
          const active = categoryFilter === cat;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(active ? 'all' : cat)}
              className={`rounded-2xl border p-3.5 text-right transition-all cursor-pointer ${
                active
                  ? 'bg-[#D92321]/20 border-[#D92321]'
                  : 'bg-[#0c1821] border-white/[0.08] hover:border-white/25'
              }`}
            >
              <p className="text-[11px] font-bold text-[#b7c9ef]">{CATEGORY_LABELS[cat]}</p>
              <p className="text-2xl font-black text-white mt-1 tabular-nums">{count}</p>
              {cat === 'wrong_section' && sectionStats.movieInSeries > 0 && (
                <p className="text-[10px] font-bold text-[#ff9f9d] mt-0.5 tabular-nums">
                  {sectionStats.movieInSeries} فيلم في المسلسلات
                </p>
              )}
              {cat === 'duplicate' && allExtraDuplicateIds.length > 0 && (
                <p className="text-[10px] font-bold text-[#f9c400] mt-0.5 tabular-nums">
                  {allExtraDuplicateIds.length} نسخة زائدة
                </p>
              )}
            </button>
          );
        })}
      </div>

      {/* Interactive Section Filter & Reclassification Tool */}
      {(categoryFilter === 'wrong_section' || categoryFilter === 'all') && (
        <div className="rounded-3xl bg-[#0c1821] border border-sky-400/25 p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-white/10 pb-4">
            <div>
              <h3 className="font-display text-base font-extrabold text-white flex items-center gap-2">
                <ArrowRightLeft className="w-4 h-4 text-sky-400" />
                <span>أداة فلترة ومراجعة الأقسام (إرجاع الأفلام والمسلسلات لمكانها الصحيح)</span>
              </h3>
              <p className="text-xs text-[#b7c9ef] mt-1">
                تكتشف الأداة الأفلام التي جُلبت في قسم المسلسلات أو المسلسلات الموضوعة في قسم الأفلام أو التداخل في التصنيفات، وتعيد كل عمل لقسمه الصحيح مع تنظيف التصنيفات تلقائياً.
              </p>
            </div>

            {onUpdateMediaItems && (
              <div className="flex flex-wrap items-center gap-2">
                {sectionStats.totalMismatches > 0 && (
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => void handleApplyBulkSectionFix()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#4CAF50] hover:bg-[#43a047] disabled:opacity-40 px-4 py-2 text-xs font-black text-white cursor-pointer"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    <span>
                      {validSelectedSectionIds.length > 0
                        ? `إرجاع المحدد لأقسامه الصحيحة (${validSelectedSectionIds.length})`
                        : `إرجاع كل المكتشف تلقائياً (${sectionStats.totalMismatches})`}
                    </span>
                  </button>
                )}

                {validSelectedSectionIds.length > 0 && (
                  <>
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void handleApplyBulkSectionFix('movie')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/35 border border-sky-400/40 px-3 py-2 text-xs font-extrabold text-sky-200 cursor-pointer"
                    >
                      <Film className="w-3.5 h-3.5" />
                      <span>تحويل المحدد ← فيلم فقط</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void handleApplyBulkSectionFix('series')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/40 px-3 py-2 text-xs font-extrabold text-amber-200 cursor-pointer"
                    >
                      <Tv className="w-3.5 h-3.5" />
                      <span>تحويل المحدد ← مسلسل فقط</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Filter Bar */}
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  {
                    id: 'detected',
                    label: `المشاكل المكتشفة (${sectionStats.totalMismatches})`,
                  },
                  {
                    id: 'movie_in_series',
                    label: `أفلام في قسم المسلسلات (${sectionStats.movieInSeries})`,
                  },
                  {
                    id: 'series_in_movie',
                    label: `مسلسلات في قسم الأفلام (${sectionStats.seriesInMovie})`,
                  },
                  {
                    id: 'mixed_categories',
                    label: `تداخل أقسام (${sectionStats.mixedCategories})`,
                  },
                  {
                    id: 'all_catalog',
                    label: `كل المكتبة للمراجعة اليدوية (${catalog.length})`,
                  },
                ] as Array<{ id: SectionReviewFilterMode; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSectionFilterMode(tab.id)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-bold border transition-colors cursor-pointer ${
                    sectionFilterMode === tab.id
                      ? 'bg-[#f9c400] border-[#f9c400] text-[#06131c]'
                      : 'bg-[#1a242e] border-white/10 text-[#b7c9ef] hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#b7c9ef] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={sectionSearch}
                  onChange={(e) => setSectionSearch(e.target.value)}
                  placeholder="بحث بالعنوان أو التصنيف..."
                  className="rounded-xl bg-[#121f2b] border border-white/15 pr-8 pl-3 py-1.5 text-xs text-white placeholder:text-[#b7c9ef]/60 focus:outline-none focus:border-sky-400"
                />
              </div>

              <div className="inline-flex items-center gap-1.5 rounded-xl bg-[#121f2b] border border-white/15 px-2.5 py-1.5">
                <Filter className="w-3.5 h-3.5 text-[#b7c9ef]" />
                <select
                  value={sectionCurrentKindFilter}
                  onChange={(e) => setSectionCurrentKindFilter(e.target.value as 'all' | MediaKind)}
                  aria-label="فلترة حسب القسم الحالي"
                  className="bg-transparent text-xs font-bold text-white focus:outline-none cursor-pointer"
                >
                  <option value="all" className="bg-[#0c1821]">القسم الحالي: الكل</option>
                  <option value="movie" className="bg-[#0c1821]">القسم الحالي: أفلام</option>
                  <option value="series" className="bg-[#0c1821]">القسم الحالي: مسلسلات</option>
                  <option value="tv" className="bg-[#0c1821]">القسم الحالي: برامج / مسرحيات</option>
                  <option value="wrestling" className="bg-[#0c1821]">القسم الحالي: مصارعة</option>
                </select>
              </div>

              {filteredSectionRows.length > 0 && (
                <button
                  type="button"
                  onClick={handleSelectAllFilteredSectionRows}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#1a242e] hover:bg-white/10 border border-white/10 px-3 py-1.5 text-xs font-bold text-[#f9c400] cursor-pointer"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>
                    {filteredSectionRows.every((r) => validSelectedSectionIds.includes(r.item.id))
                      ? 'إلغاء تحديد الكل'
                      : `تحديد الكل (${filteredSectionRows.length})`}
                  </span>
                </button>
              )}
            </div>
          </div>

          {filteredSectionRows.length === 0 ? (
            <div className="rounded-2xl bg-[#1a242e]/45 border border-[#4CAF50]/25 p-6 text-center space-y-1.5">
              <CheckCircle2 className="w-7 h-7 text-[#4CAF50] mx-auto" />
              <p className="text-sm font-extrabold text-white">
                {sectionFilterMode === 'detected'
                  ? 'جميع الأعمال مصنفة في أقسامها الصحيحة!'
                  : 'لا توجد أعمال مطابقة لخيارات الفلترة الحالية'}
              </p>
              <p className="text-xs text-[#b7c9ef]">
                {sectionFilterMode === 'detected'
                  ? 'يمكنك اختيار "كل المكتبة للمراجعة اليدوية" أعلاه إذا أردت نقل أي عمل يدوياً بين الأفلام والمسلسلات.'
                  : 'جرّب تغيير كلمة البحث أو نوع الفلتر.'}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[560px] overflow-y-auto pr-1">
              {filteredSectionRows.slice(0, 120).map(({ item, classification }) => {
                const isSelected = validSelectedSectionIds.includes(item.id);
                const chosenTargetKind =
                  targetKindOverrides[item.id] || classification.suggestedKind;
                const previewFixed = applyMediaSectionFix(item, chosenTargetKind);
                const epCount = (item.seasons || []).reduce(
                  (sum, s) => sum + (s.episodes?.length || 0),
                  0
                );
                const hasPendingChange =
                  Boolean(classification.mismatchType) ||
                  chosenTargetKind !== item.kind;

                return (
                  <div
                    key={item.id}
                    className={`rounded-2xl border p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 transition-colors ${
                      isSelected
                        ? 'bg-sky-500/10 border-sky-400/50'
                        : classification.mismatchType
                          ? 'bg-[#121f2b] border-[#f9c400]/30'
                          : 'bg-[#121f2b]/70 border-white/10'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSectionSelection(item.id)}
                        aria-label={`تحديد ${item.title}`}
                        className="mt-1.5 h-4 w-4 accent-sky-400 cursor-pointer shrink-0"
                      />
                      <img
                        src={getPosterUrl(item, 'admin_thumb')}
                        alt={item.title}
                        loading="lazy"
                        decoding="async"
                        className="h-16 w-11 rounded-lg object-cover object-top shrink-0 border border-white/10"
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h4 className="text-xs sm:text-sm font-extrabold text-white truncate">
                            {item.title}
                          </h4>
                          <span className="rounded-md bg-white/10 px-2 py-0.5 text-[10px] font-bold text-[#b7c9ef]">
                            الحالي: {KIND_LABELS[item.kind]}
                          </span>
                          {classification.mismatchType && (
                            <span className="rounded-md bg-[#D92321]/20 border border-[#D92321]/45 px-2 py-0.5 text-[10px] font-black text-[#ff9f9d]">
                              {MISMATCH_LABELS[classification.mismatchType]}
                            </span>
                          )}
                        </div>

                        <p className="text-[11px] text-[#b7c9ef] truncate">
                          {item.year || '—'} • {item.servers?.length || 0} سيرفر • {epCount} حلقة •
                          التصنيفات الحالية: {(item.categories || []).join('، ') || '—'}
                        </p>

                        {classification.reason && (
                          <p className="text-[11px] font-bold text-[#f9c400]">
                            {classification.reason}
                          </p>
                        )}

                        <p className="text-[11px] text-emerald-300">
                          بعد الإصلاح ({KIND_LABELS[chosenTargetKind]}):{' '}
                          <span className="font-bold">
                            {previewFixed.categories.join(' • ')}
                          </span>
                          {chosenTargetKind === 'movie' && epCount > 0 && ' (سيتم تنظيف الحلقات الوهمية)'}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <select
                        value={chosenTargetKind}
                        onChange={(e) =>
                          setTargetKindOverrides((prev) => ({
                            ...prev,
                            [item.id]: e.target.value as MediaKind,
                          }))
                        }
                        aria-label={`القسم الصحيح لـ ${item.title}`}
                        className="rounded-xl bg-[#0c1821] border border-white/15 px-3 py-1.5 text-xs font-bold text-white focus:outline-none focus:border-[#f9c400] cursor-pointer"
                      >
                        <option value="movie">إرجاع إلى: فيلم فقط</option>
                        <option value="series">إرجاع إلى: مسلسل فقط</option>
                        <option value="tv">إرجاع إلى: برنامج / مسرحية</option>
                        <option value="wrestling">إرجاع إلى: مصارعة حرة</option>
                      </select>

                      {onUpdateMediaItems && (
                        <button
                          type="button"
                          disabled={busyAction || !hasPendingChange}
                          onClick={() => void handleApplySingleSectionFix(item, chosenTargetKind)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#4CAF50] hover:bg-[#43a047] disabled:opacity-40 px-3.5 py-1.5 text-xs font-extrabold text-white cursor-pointer"
                        >
                          <Wrench className="w-3.5 h-3.5" />
                          <span>إرجاع الآن</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onEditMedia(item)}
                        className="inline-flex items-center gap-1 rounded-xl bg-[#1a242e] hover:bg-sky-500/20 border border-white/10 px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>تعديل</span>
                      </button>
                    </div>
                  </div>
                );
              })}
              {filteredSectionRows.length > 120 && (
                <p className="text-center text-[11px] text-[#b7c9ef] pt-2">
                  يتم عرض أول 120 نتيجة — استخدم مربع البحث أو زر التحديد الجماعي لتضييق النطاق.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Interactive Duplicate Content Manager */}
      {(categoryFilter === 'duplicate' || categoryFilter === 'all') && (
        <div className="rounded-3xl bg-[#0c1821] border border-[#f9c400]/25 p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-white/10 pb-4">
            <div>
              <h3 className="font-display text-base font-extrabold text-white flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#f9c400]" />
                <span>تحديد وحذف المحتوى المكرر ({duplicateGroups.length} مجموعة)</span>
              </h3>
              <p className="text-xs text-[#b7c9ef] mt-1">
                يُميّز النظام تلقائياً النسخة الأكمل من حيث السيرفرات والحلقات والصور، ويمكنك تحديد النسخ المكررة تلقائياً أو يدوياً وحذفها دفعة واحدة.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-2 rounded-xl bg-[#1a242e] border border-white/10 px-3 py-2 text-xs font-bold text-[#b7c9ef] cursor-pointer">
                <input
                  type="checkbox"
                  checked={ignoreYearForDuplicates}
                  onChange={(e) => setIgnoreYearForDuplicates(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[#f9c400]"
                />
                <span>تجاهل اختلاف السنة</span>
              </label>

              {duplicateGroups.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={selectAllExtraDuplicates}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#f9c400] hover:bg-[#dfb20b] px-3.5 py-2 text-xs font-black text-[#06131c] cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>تحديد النسخ الزائدة تلقائياً ({allExtraDuplicateIds.length})</span>
                  </button>

                  {validSelectedDuplicateIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedDuplicateIds([])}
                      className="rounded-xl bg-[#1a242e] hover:bg-white/10 border border-white/10 px-3 py-2 text-xs font-bold text-[#b7c9ef] cursor-pointer"
                    >
                      إلغاء التحديد
                    </button>
                  )}

                  {onDeleteMediaIds && (
                    <button
                      type="button"
                      disabled={busyAction || validSelectedDuplicateIds.length === 0}
                      onClick={() => setConfirmDeleteIds(validSelectedDuplicateIds)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#D92321] hover:bg-[#dc0e30] disabled:opacity-40 px-4 py-2 text-xs font-extrabold text-white cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>حذف المحدد ({validSelectedDuplicateIds.length})</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {duplicateGroups.length === 0 ? (
            <div className="rounded-2xl bg-[#1a242e]/45 border border-[#4CAF50]/25 p-6 text-center space-y-1.5">
              <CheckCircle2 className="w-7 h-7 text-[#4CAF50] mx-auto" />
              <p className="text-sm font-extrabold text-white">لا يوجد محتوى مكرر حالياً</p>
              <p className="text-xs text-[#b7c9ef]">
                لم يتم العثور على أعمال متطابقة في الاسم والنوع{ignoreYearForDuplicates ? '' : ' والسنة'}. جرّب تفعيل "تجاهل اختلاف السنة" للفحص الأوسع.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {duplicateGroups.map((group) => {
                const groupExtraSelected = group.extraIds.every((id) =>
                  validSelectedDuplicateIds.includes(id)
                );
                return (
                  <div
                    key={group.key}
                    className="rounded-2xl bg-[#121f2b] border border-white/10 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-lg bg-[#f9c400]/15 border border-[#f9c400]/40 px-2.5 py-0.5 text-[11px] font-black text-[#f9c400]">
                          {group.items.length} نسخ متطابقة
                        </span>
                        <span className="rounded-lg bg-white/5 px-2.5 py-0.5 text-[11px] font-bold text-[#b7c9ef]">
                          {KIND_LABELS[group.kind]}
                        </span>
                        <h4 className="text-sm font-extrabold text-white">{group.title}</h4>
                        <span className="text-[11px] text-[#b7c9ef]">
                          (
                          {group.matchReason === 'title_cross_year'
                            ? 'تشابه اسم مع اختلاف السنة'
                            : group.matchReason === 'english_title_match'
                              ? 'تطابق بالاسم الإنجليزي/العربي'
                              : `سنة ${group.year}`}
                          )
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          if (groupExtraSelected) {
                            const extraSet = new Set(group.extraIds);
                            setSelectedDuplicateIds((prev) =>
                              prev.filter((id) => !extraSet.has(id))
                            );
                          } else {
                            setSelectedDuplicateIds((prev) =>
                              Array.from(new Set([...prev, ...group.extraIds]))
                            );
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#1a242e] hover:bg-white/10 border border-white/10 px-3 py-1.5 text-[11px] font-bold text-[#f9c400] cursor-pointer"
                      >
                        {groupExtraSelected ? (
                          <CheckSquare className="w-3.5 h-3.5" />
                        ) : (
                          <Square className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {groupExtraSelected
                            ? 'إلغاء تحديد الزائد بهذه المجموعة'
                            : `تحديد الزائد (${group.extraIds.length})`}
                        </span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {group.items.map((item) => {
                        const isKeep = item.id === group.keepId;
                        const isChecked = validSelectedDuplicateIds.includes(item.id);
                        const serversCount = item.servers?.length || 0;
                        const episodesCount = (item.seasons || []).reduce(
                          (sum, s) => sum + (s.episodes?.length || 0),
                          0
                        );
                        const completeness = scoreMediaCompleteness(item);

                        return (
                          <div
                            key={item.id}
                            className={`rounded-xl border p-3 flex items-start justify-between gap-3 transition-colors ${
                              isChecked
                                ? 'bg-[#D92321]/12 border-[#D92321]/60'
                                : isKeep
                                  ? 'bg-[#4CAF50]/[0.07] border-[#4CAF50]/35'
                                  : 'bg-[#0c1821] border-white/10'
                            }`}
                          >
                            <div className="flex items-start gap-3 min-w-0">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => toggleDuplicateSelection(item.id)}
                                aria-label={`تحديد النسخة ${item.title} (${item.id})`}
                                className="mt-1 h-4 w-4 accent-[#D92321] cursor-pointer shrink-0"
                              />
                              <img
                                src={getPosterUrl(item, 'admin_thumb')}
                                alt={item.title}
                                loading="lazy"
                                decoding="async"
                                className="h-16 w-11 rounded-lg object-cover object-top shrink-0 border border-white/10"
                              />
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {isKeep ? (
                                    <span className="rounded bg-[#4CAF50]/20 border border-[#4CAF50]/45 px-1.5 py-0.5 text-[10px] font-black text-[#4CAF50]">
                                      الأفضل (يُوصى بالإبقاء)
                                    </span>
                                  ) : (
                                    <span className="rounded bg-[#f9c400]/15 border border-[#f9c400]/40 px-1.5 py-0.5 text-[10px] font-black text-[#f9c400]">
                                      نسخة مكررة
                                    </span>
                                  )}
                                  <span className="font-latin text-[10px] text-[#b7c9ef]/70 truncate max-w-[140px]">
                                    ID: {item.id}
                                  </span>
                                </div>
                                <p className="text-xs font-extrabold text-white truncate">
                                  {item.title}
                                </p>
                                <p className="text-[11px] text-[#b7c9ef] truncate">
                                  {item.year || '—'} • {serversCount} سيرفر
                                  {episodesCount > 0 ? ` • ${episodesCount} حلقة` : ''} •{' '}
                                  {(item.views || 0).toLocaleString('en-US')} مشاهدة • نقاط الاكتمال:{' '}
                                  {completeness}
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-col gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => onEditMedia(item)}
                                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#1a242e] hover:bg-sky-500/20 border border-white/10 px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                                <span>تعديل</span>
                              </button>
                              {onDeleteMediaIds && (
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => setConfirmDeleteIds([item.id])}
                                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#D92321]/15 hover:bg-[#D92321] border border-[#D92321]/40 px-2.5 py-1.5 text-[11px] font-bold text-[#ff9f9d] hover:text-white cursor-pointer transition-colors"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>حذف</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Severity Filter + Healthy Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#0c1821] border border-white/[0.08] px-4 py-3">
        <div className="flex items-center gap-2 text-xs font-bold text-[#4CAF50]">
          <CheckCircle2 className="w-4 h-4" />
          <span>
            الأعمال السليمة تماماً: {report.healthyCount} من أصل {report.scannedCount}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'all', label: `الكل (${report.findings.length})` },
              { id: 'critical', label: `حرجة (${report.countsBySeverity.critical})` },
              { id: 'warning', label: `تحذيرات (${report.countsBySeverity.warning})` },
              { id: 'info', label: `ملاحظات (${report.countsBySeverity.info})` },
            ] as const
          ).map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSeverityFilter(s.id)}
              className={`rounded-lg px-3 py-1 text-xs font-bold cursor-pointer ${
                severityFilter === s.id
                  ? 'bg-[#f9c400] text-[#06131c]'
                  : 'bg-[#1a242e] text-[#b7c9ef] hover:text-white'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {/* Findings List (for non-duplicate / non-wrong_section audit items or combined view) */}
      {categoryFilter !== 'duplicate' &&
        categoryFilter !== 'wrong_section' &&
        (filteredFindings.length === 0 ? (
          <div className="rounded-3xl bg-[#0c1821] border border-[#4CAF50]/30 p-10 text-center space-y-2">
            <CheckCircle2 className="w-8 h-8 text-[#4CAF50] mx-auto" />
            <p className="text-sm font-extrabold text-white">لا توجد مشاكل مطابقة للفلتر الحالي</p>
            <p className="text-xs text-[#b7c9ef]">الكتالوج يبدو منظماً ومتكاملاً في هذا النطاق.</p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredFindings.map((finding) => {
              const mediaItem = mediaMap.get(finding.mediaId);
              const badge = SEVERITY_BADGE[finding.severity];
              return (
                <div
                  key={finding.id}
                  className="rounded-2xl bg-[#0c1821] border border-white/[0.08] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-black ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span className="rounded-md bg-white/5 px-2 py-0.5 text-[10px] font-bold text-[#b7c9ef]">
                        {CATEGORY_LABELS[finding.category]}
                      </span>
                      <h4 className="text-xs sm:text-sm font-extrabold text-white truncate">
                        {finding.title}
                      </h4>
                    </div>
                    <p className="text-xs font-bold text-[#f9c400] flex items-center gap-1.5">
                      {finding.category === 'zero_servers' ? (
                        <ServerCrash className="w-3.5 h-3.5 text-[#D92321]" />
                      ) : finding.category === 'duplicate' ? (
                        <Layers className="w-3.5 h-3.5 text-[#f9c400]" />
                      ) : finding.category === 'incomplete_episodes' ? (
                        <Film className="w-3.5 h-3.5 text-sky-400" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-[#f9c400]" />
                      )}
                      <span>{finding.summary}</span>
                    </p>
                    <p className="text-[11px] text-[#b7c9ef]">{finding.details}</p>
                  </div>

                  {mediaItem && (
                    <button
                      type="button"
                      onClick={() => onEditMedia(mediaItem)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#1a242e] hover:bg-[#D92321] border border-white/10 px-4 py-2 text-xs font-extrabold text-white shrink-0 cursor-pointer transition-colors"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>تعديل وإصلاح</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}

      <ConfirmDialog
        isOpen={Boolean(confirmDeleteIds && confirmDeleteIds.length > 0)}
        title={`تأكيد حذف ${confirmDeleteIds?.length || 0} نسخة مكررة نهائياً؟`}
        description="سيتم حذف النسخ المحددة نهائياً من قاعدة البيانات ولن تظهر في الموقع بعد الآن."
        confirmLabel={busyAction ? 'جاري الحذف...' : 'نعم، احذف المحدد'}
        busy={busyAction}
        danger
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setConfirmDeleteIds(null)}
      />
    </div>
  );
}
