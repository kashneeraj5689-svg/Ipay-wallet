import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  ShieldAlert,
  CheckCircle2,
  XCircle,
  Loader2,
  Eye,
  X,
  Video,
  Image as ImageIcon,
} from 'lucide-react';
import type { AppealRecord, AppealStatus } from '../../types/ipay';
import { fetchAppealProofMedia, resolveAppeal } from '../../lib/database';
import {
  formatDateTime,
  formatINR,
  isValidSafeImageUrl,
  isValidSafeVideoUrl,
} from '../../lib/utils';
import { useToast } from '../Toast';
import { AdminScreenshotLightbox } from './AdminScreenshotLightbox';

interface AdminAppealsProps {
  appeals: AppealRecord[];
  hasMoreAppeals?: boolean;
  loadingMoreAppeals?: boolean;
  onLoadMoreAppeals?: () => void;
  onUpdated: () => Promise<void>;
}

function AppealStatusPill({ status }: { status: AppealStatus }) {
  if (status === 'resolved_buyer') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-400/35 whitespace-nowrap">
        <CheckCircle2 className="w-3 h-3" />
        Released to Buyer
      </span>
    );
  }
  if (status === 'resolved_seller') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-sky-500/15 text-sky-300 border border-sky-400/35 whitespace-nowrap">
        <XCircle className="w-3 h-3" />
        Returned to Seller
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/15 text-rose-300 border border-rose-400/40 whitespace-nowrap">
      <ShieldAlert className="w-3 h-3 text-rose-400" />
      Open (Held)
    </span>
  );
}

const AdminAppealCard = memo(function AdminAppealCard({
  appeal,
  onReview,
}: {
  appeal: AppealRecord;
  onReview: (appeal: AppealRecord) => void;
}) {
  return (
    <article className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/20 p-4 space-y-3.5 shadow-[0_6px_24px_-12px_rgba(0,0,0,0.75)]">
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="font-mono text-xs font-bold text-white break-all">{appeal.id}</h3>
            <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/12 border border-[#D4AF37]/25 text-[10px] font-bold text-[#F3E5AB] uppercase shrink-0">
              {appeal.filedByRole}
            </span>
          </div>
          <p className="text-[11px] font-mono text-slate-400 mt-0.5 break-all">
            Ord: {appeal.orderId}
          </p>
        </div>
        <AppealStatusPill status={appeal.status} />
      </div>

      <div className="grid grid-cols-2 gap-2.5 rounded-xl bg-[#0B0D12]/80 border border-white/6 p-3">
        <div>
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            Held Amount
          </p>
          <p className="text-sm font-extrabold font-mono text-rose-300 tabular-nums mt-0.5">
            {formatINR(appeal.amount)}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            Total Return
          </p>
          <p className="text-sm font-extrabold font-mono text-emerald-400 tabular-nums mt-0.5">
            {formatINR(appeal.totalReturn)}
          </p>
        </div>
      </div>

      <div className="space-y-1.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-slate-400">Buyer</span>
          <span className="font-semibold text-white text-right truncate">
            {appeal.buyerName}{' '}
            {appeal.buyerMobile && (
              <span className="font-mono text-slate-400 text-[11px]">({appeal.buyerMobile})</span>
            )}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-slate-400">Seller</span>
          <span className="font-semibold text-[#E5C158] text-right truncate">
            {appeal.sellerName}{' '}
            {appeal.sellerMobile && (
              <span className="font-mono text-slate-400 text-[11px]">({appeal.sellerMobile})</span>
            )}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/6">
          <span className="text-slate-400">Bank / UTR</span>
          <span className="font-mono text-slate-200 text-[11px] text-right break-all">
            {appeal.bankName} · {appeal.utrNumber}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
          <span>Filed: {formatDateTime(appeal.appealCreatedAt)}</span>
          <span>Paid: {formatDateTime(appeal.paymentSubmittedAt)}</span>
        </div>
      </div>

      <button
        type="button"
        onClick={() => onReview(appeal)}
        className="w-full min-h-[42px] px-4 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#E5C158] hover:brightness-110 text-[#0B0D12] text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <Eye className="w-4 h-4" />
        Review Proof &amp; Resolve
      </button>
    </article>
  );
});

export const AdminAppeals = memo(function AdminAppeals({
  appeals = [],
  hasMoreAppeals = false,
  loadingMoreAppeals = false,
  onLoadMoreAppeals,
  onUpdated,
}: AdminAppealsProps) {
  const { showToast } = useToast();
  const safeAppeals = useMemo(() => (Array.isArray(appeals) ? appeals : []), [appeals]);
  const [statusFilter, setStatusFilter] = useState<'all' | AppealStatus>('all');
  const [search, setSearch] = useState('');
  const [selectedAppeal, setSelectedAppeal] = useState<AppealRecord | null>(null);
  const [lazyMedia, setLazyMedia] = useState<{ screenshotUrl: string; videoProofUrl: string }>({
    screenshotUrl: '',
    videoProofUrl: '',
  });
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [resolutionNote, setResolutionNote] = useState('');
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  useEffect(() => {
    setLightboxOpen(false);
  }, [selectedAppeal?.id]);

  useEffect(() => {
    setLazyMedia({ screenshotUrl: '', videoProofUrl: '' });
    if (!selectedAppeal) {
      setLoadingMedia(false);
      return;
    }
    const needsScreenshot = Boolean(selectedAppeal.hasProof && !selectedAppeal.screenshotUrl);
    const needsVideo = Boolean(selectedAppeal.hasVideoProof && !selectedAppeal.videoProofUrl);
    if (!needsScreenshot && !needsVideo) {
      setLoadingMedia(false);
      return;
    }
    let active = true;
    setLoadingMedia(true);
    fetchAppealProofMedia(selectedAppeal.id)
      .then((media) => {
        if (active) {
          setLazyMedia({
            screenshotUrl: media.screenshotUrl || '',
            videoProofUrl: media.videoProofUrl || '',
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingMedia(false);
      });
    return () => {
      active = false;
    };
  }, [
    selectedAppeal?.id,
    selectedAppeal?.hasProof,
    selectedAppeal?.hasVideoProof,
    selectedAppeal?.screenshotUrl,
    selectedAppeal?.videoProofUrl,
  ]);

  const handleReviewAppeal = useCallback((appeal: AppealRecord) => {
    setSelectedAppeal(appeal);
    setResolutionNote(appeal.resolutionNote || '');
  }, []);

  const { filtered, openCount } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filteredList = safeAppeals.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (!q) return true;
      return (
        (item.id || '').toLowerCase().includes(q) ||
        (item.orderId || '').toLowerCase().includes(q) ||
        (item.marketOrderId || '').toLowerCase().includes(q) ||
        (item.buyerName || '').toLowerCase().includes(q) ||
        (item.sellerName || '').toLowerCase().includes(q) ||
        (item.bankName || '').toLowerCase().includes(q) ||
        (item.utrNumber || '').toLowerCase().includes(q)
      );
    });
    return {
      filtered: filteredList,
      openCount: safeAppeals.filter((a) => a.status === 'open').length,
    };
  }, [safeAppeals, statusFilter, search]);

  const modalScreenshotUrl = selectedAppeal?.screenshotUrl || lazyMedia.screenshotUrl;
  const modalVideoUrl = selectedAppeal?.videoProofUrl || lazyMedia.videoProofUrl;

  const handleResolve = async (
    appeal: AppealRecord,
    resolution: 'resolved_buyer' | 'resolved_seller'
  ) => {
    setResolvingId(appeal.id);
    try {
      await resolveAppeal({
        appealId: appeal.id,
        resolution,
        resolutionNote,
      });
      showToast(
        resolution === 'resolved_buyer'
          ? `Appeal resolved! Held funds forced-released to Buyer (${appeal.buyerName}).`
          : `Appeal cancelled! Held funds returned to Seller (${appeal.sellerName}).`,
        'success'
      );
      setSelectedAppeal(null);
      setResolutionNote('');
      await onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to resolve appeal.', 'error');
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
            Appeals &amp; Disputes
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
            Inspect screenshots, videos &amp; release held funds
          </p>
        </div>

        <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-500/12 border border-rose-400/35 text-xs font-bold text-rose-300 shrink-0">
          <ShieldAlert className="w-4 h-4 text-rose-400" />
          <span>{openCount} Open</span>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/20 p-3 space-y-2.5">
        <div className="relative w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search order ID, buyer, seller, UTR..."
            className="w-full min-h-[42px] pl-9 pr-3.5 rounded-xl border border-[#D4AF37]/20 bg-[#0B0D12] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'open', label: 'Open (Held)' },
              { id: 'resolved_buyer', label: 'To Buyer' },
              { id: 'resolved_seller', label: 'To Seller' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`min-h-[36px] px-3.5 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 border ${
                statusFilter === tab.id
                  ? 'bg-[#D4AF37]/20 border-[#D4AF37]/60 text-[#F3E5AB]'
                  : 'bg-[#0B0D12] border-white/8 text-slate-400 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Cards List */}
      {filtered.length === 0 ? (
        <div className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/15 px-5 py-12 text-center text-xs sm:text-sm text-slate-400">
          No appeal records match this filter.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filtered.map((appeal) => (
            <AdminAppealCard key={appeal.id} appeal={appeal} onReview={handleReviewAppeal} />
          ))}
        </div>
      )}

      {hasMoreAppeals && onLoadMoreAppeals && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={onLoadMoreAppeals}
            disabled={loadingMoreAppeals}
            className="min-h-[42px] px-5 rounded-xl bg-[#12151E] hover:bg-[#191D29] border border-[#D4AF37]/30 disabled:opacity-60 text-xs font-bold text-[#F3E5AB] inline-flex items-center gap-2 cursor-pointer"
          >
            {loadingMoreAppeals ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E5C158]" />
                Loading older appeals...
              </>
            ) : (
              'Load More Appeals'
            )}
          </button>
        </div>
      )}

      {/* Full Appeal Inspection & Resolution Modal */}
      {selectedAppeal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-3xl bg-[#12151E] rounded-2xl border border-[#D4AF37]/30 shadow-2xl max-h-[92vh] flex flex-col overflow-hidden text-white">
            <div className="px-4 sm:px-5 py-3.5 border-b border-white/10 flex items-center justify-between gap-2 bg-[#0B0D12] shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm sm:text-base font-bold text-[#F3E5AB] break-all">
                    Dispute · {selectedAppeal.id}
                  </h3>
                  <AppealStatusPill status={selectedAppeal.status} />
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5 font-mono truncate">
                  Order {selectedAppeal.orderId} · Pool {selectedAppeal.marketOrderId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAppeal(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-white/8 hover:bg-white/15 flex items-center justify-center text-slate-200 cursor-pointer shrink-0"
                aria-label="Close appeal inspection modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto p-4 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="bg-[#0B0D12]/80 rounded-xl border border-white/8 p-3.5 space-y-2 text-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#F3E5AB]">
                    Parties &amp; Held Balance
                  </p>
                  <div className="flex items-center justify-between py-1 border-b border-white/6">
                    <span className="text-slate-400">Held Amount</span>
                    <span className="text-sm font-extrabold font-mono tabular-nums text-rose-300">
                      {formatINR(selectedAppeal.amount)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-white/6">
                    <span className="text-slate-400">Buyer Payout</span>
                    <span className="font-bold font-mono tabular-nums text-emerald-400">
                      {formatINR(selectedAppeal.totalReturn)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-white/6 gap-2">
                    <span className="text-slate-400">Buyer</span>
                    <span className="font-semibold text-white text-right truncate">
                      {selectedAppeal.buyerName}{' '}
                      {selectedAppeal.buyerMobile ? `(${selectedAppeal.buyerMobile})` : ''}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1 gap-2">
                    <span className="text-slate-400">Seller</span>
                    <span className="font-semibold text-[#E5C158] text-right truncate">
                      {selectedAppeal.sellerName}{' '}
                      {selectedAppeal.sellerMobile ? `(${selectedAppeal.sellerMobile})` : ''}
                    </span>
                  </div>
                </div>

                <div className="bg-[#0B0D12]/80 rounded-xl border border-white/8 p-3.5 space-y-2 text-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#F3E5AB]">
                    Timestamps &amp; Reference
                  </p>
                  <div className="flex items-center justify-between py-1 border-b border-white/6 gap-2">
                    <span className="text-slate-400">Created</span>
                    <span className="font-mono text-white tabular-nums text-right">
                      {formatDateTime(selectedAppeal.orderCreatedAt)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-white/6 gap-2">
                    <span className="text-slate-400">Paid</span>
                    <span className="font-mono text-[#E5C158] tabular-nums text-right">
                      {formatDateTime(selectedAppeal.paymentSubmittedAt)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-white/6 gap-2">
                    <span className="text-slate-400">Appealed</span>
                    <span className="font-mono text-rose-300 tabular-nums text-right">
                      {formatDateTime(selectedAppeal.appealCreatedAt)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-white/6 gap-2">
                    <span className="text-slate-400">Bank</span>
                    <span className="font-semibold text-white">{selectedAppeal.bankName}</span>
                  </div>
                  <div className="flex items-center justify-between py-1 gap-2">
                    <span className="text-slate-400">UTR</span>
                    <span className="font-mono font-bold text-white break-all text-right">
                      {selectedAppeal.utrNumber}
                    </span>
                  </div>
                </div>
              </div>

              <div className="bg-[#0B0D12]/80 rounded-xl border border-white/8 p-3.5 space-y-1">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[#F3E5AB]">
                  Appeal Reason (by {selectedAppeal.filedByRole})
                </p>
                <p className="text-xs sm:text-sm text-slate-200 whitespace-pre-wrap leading-relaxed">
                  {selectedAppeal.reason}
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="bg-[#0B0D12]/80 rounded-xl border border-white/8 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs font-bold text-white">
                    <span className="inline-flex items-center gap-1.5">
                      <ImageIcon className="w-4 h-4 text-[#E5C158]" />
                      <span>Screenshot Proof</span>
                    </span>
                    {isValidSafeImageUrl(modalScreenshotUrl) && (
                      <button
                        type="button"
                        onClick={() => setLightboxOpen(true)}
                        className="text-[11px] font-semibold text-[#E5C158] hover:underline cursor-pointer"
                      >
                        Full Screen
                      </button>
                    )}
                  </div>
                  {loadingMedia && !modalScreenshotUrl ? (
                    <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin text-[#E5C158]" />
                      Loading screenshot...
                    </div>
                  ) : isValidSafeImageUrl(modalScreenshotUrl) ? (
                    <button
                      type="button"
                      onClick={() => setLightboxOpen(true)}
                      className="group relative w-full flex items-center justify-center rounded-lg overflow-hidden cursor-zoom-in"
                    >
                      <img
                        src={modalScreenshotUrl}
                        alt="Disputed payment proof"
                        referrerPolicy="no-referrer"
                        className="w-full max-h-72 object-contain rounded-lg border border-white/10 bg-black"
                      />
                      <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 text-white text-[10px] font-semibold">
                        Tap to Zoom
                      </span>
                    </button>
                  ) : (
                    <div className="py-10 text-center text-xs text-slate-500">
                      No screenshot attached
                    </div>
                  )}
                </div>

                <div className="bg-[#0B0D12]/80 rounded-xl border border-white/8 p-3.5 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                    <Video className="w-4 h-4 text-rose-400" />
                    <span>Video Proof</span>
                  </div>
                  {loadingMedia && !modalVideoUrl ? (
                    <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin text-rose-400" />
                      Loading video proof...
                    </div>
                  ) : isValidSafeVideoUrl(modalVideoUrl) ? (
                    <video
                      controls
                      playsInline
                      src={modalVideoUrl}
                      className="w-full max-h-72 rounded-lg bg-black border border-white/10"
                    />
                  ) : (
                    <div className="py-10 text-center text-xs text-slate-500">
                      No video proof attached
                    </div>
                  )}
                </div>
              </div>

              {selectedAppeal.status === 'open' ? (
                <div className="bg-[#0B0D12]/80 rounded-xl border border-[#D4AF37]/25 p-3.5 space-y-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                      Admin Resolution Note (Optional)
                    </label>
                    <input
                      type="text"
                      value={resolutionNote}
                      onChange={(e) => setResolutionNote(e.target.value)}
                      placeholder="e.g. Verified UTR credit in bank statement video"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-[#D4AF37]/20 bg-[#12151E] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      disabled={resolvingId === selectedAppeal.id}
                      onClick={() => handleResolve(selectedAppeal, 'resolved_buyer')}
                      className="min-h-[46px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-[#062216] text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {resolvingId === selectedAppeal.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4" />
                      )}
                      Release to Buyer ({formatINR(selectedAppeal.totalReturn)})
                    </button>

                    <button
                      type="button"
                      disabled={resolvingId === selectedAppeal.id}
                      onClick={() => handleResolve(selectedAppeal, 'resolved_seller')}
                      className="min-h-[46px] px-4 rounded-xl bg-white/10 hover:bg-white/16 border border-white/15 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {resolvingId === selectedAppeal.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-400" />
                      )}
                      Return to Seller ({formatINR(selectedAppeal.amount)})
                    </button>
                  </div>
                </div>
              ) : (
                <div className="bg-[#0B0D12]/80 rounded-xl border border-white/8 p-3.5 text-xs space-y-1">
                  <p className="font-bold text-[#F3E5AB]">
                    Resolved on {formatDateTime(selectedAppeal.resolvedAt || 0)}
                  </p>
                  {selectedAppeal.resolutionNote && (
                    <p className="text-slate-300">Note: {selectedAppeal.resolutionNote}</p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <AdminScreenshotLightbox
        open={Boolean(selectedAppeal && lightboxOpen)}
        src={modalScreenshotUrl}
        loading={loadingMedia}
        title="Appeal Dispute Payment Screenshot"
        subtitle={
          selectedAppeal
            ? `${selectedAppeal.id} · Order ${selectedAppeal.orderId}`
            : undefined
        }
        metaChips={
          selectedAppeal
            ? [
                { label: 'UTR', value: selectedAppeal.utrNumber || '—', mono: true },
                { label: 'Amount', value: formatINR(selectedAppeal.amount), mono: true },
                {
                  label: 'Paid At',
                  value: formatDateTime(selectedAppeal.paymentSubmittedAt),
                  mono: true,
                },
              ]
            : []
        }
        onClose={() => setLightboxOpen(false)}
      />
    </div>
  );
});
