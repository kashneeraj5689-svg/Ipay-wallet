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
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap">
        <CheckCircle2 className="w-3 h-3 text-[#10B981]" />
        Released to Buyer
      </span>
    );
  }
  if (status === 'resolved_seller') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-[#1E40AF] border border-blue-200 whitespace-nowrap">
        <XCircle className="w-3 h-3 text-[#1E40AF]" />
        Returned to Seller
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 whitespace-nowrap">
      <ShieldAlert className="w-3 h-3 text-rose-600" />
      Open (Held)
    </span>
  );
}

const AdminAppealRow = memo(function AdminAppealRow({
  appeal,
  onReview,
}: {
  appeal: AppealRecord;
  onReview: (appeal: AppealRecord) => void;
}) {
  return (
    <tr className="hover:bg-slate-50/70">
      <td className="py-3.5 px-4 whitespace-nowrap">
        <p className="font-mono text-xs font-bold text-[#0F172A]">{appeal.id}</p>
        <p className="text-[11px] font-mono text-slate-500 mt-0.5">
          Ord: {appeal.orderId}
        </p>
        <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-semibold text-slate-600 uppercase">
          Filed by {appeal.filedByRole}
        </span>
      </td>
      <td className="py-3.5 px-4 whitespace-nowrap text-xs">
        <p className="font-semibold text-[#0F172A]">
          Buyer: {appeal.buyerName}{' '}
          {appeal.buyerMobile && (
            <span className="font-mono text-slate-500">({appeal.buyerMobile})</span>
          )}
        </p>
        <p className="font-semibold text-[#1E40AF] mt-0.5">
          Seller: {appeal.sellerName}{' '}
          {appeal.sellerMobile && (
            <span className="font-mono text-slate-500">({appeal.sellerMobile})</span>
          )}
        </p>
      </td>
      <td className="py-3.5 px-4 text-right font-bold font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
        {formatINR(appeal.amount)}
        <p className="text-[11px] font-semibold text-[#10B981]">
          Return: {formatINR(appeal.totalReturn)}
        </p>
      </td>
      <td className="py-3.5 px-4 whitespace-nowrap text-xs">
        <p className="font-semibold text-[#0F172A]">{appeal.bankName}</p>
        <p className="font-mono text-slate-600 mt-0.5">UTR: {appeal.utrNumber}</p>
      </td>
      <td className="py-3.5 px-4 whitespace-nowrap text-[11px] text-slate-500 tabular-nums space-y-0.5">
        <p>Filed: {formatDateTime(appeal.appealCreatedAt)}</p>
        <p>Paid: {formatDateTime(appeal.paymentSubmittedAt)}</p>
      </td>
      <td className="py-3.5 px-4 whitespace-nowrap">
        <AppealStatusPill status={appeal.status} />
      </td>
      <td className="py-3.5 px-4 text-right whitespace-nowrap">
        <button
          type="button"
          onClick={() => onReview(appeal)}
          className="min-h-[36px] px-3 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
          Review Proof
        </button>
      </td>
    </tr>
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
    <div className="space-y-5">
      <div className="flex flex-row items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#0F172A]">Appeals &amp; Disputes Center</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Admin-only dispute inspection with bank statement video review and disputed balance release
          </p>
        </div>

        <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-800 whitespace-nowrap shrink-0">
          <ShieldAlert className="w-4 h-4 text-rose-600" />
          <span>{openCount} Open Disputes Held</span>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-row items-center justify-between gap-3">
        <div className="inline-flex flex-wrap p-1 bg-slate-100 rounded-xl">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'open', label: 'Open (Held)' },
              { id: 'resolved_buyer', label: 'Released to Buyer' },
              { id: 'resolved_seller', label: 'Returned to Seller' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                statusFilter === tab.id
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-slate-600 hover:text-[#0F172A]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-72 shrink-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search order ID, buyer, seller, UTR..."
            className="w-full min-h-[40px] pl-9 pr-4 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
          />
        </div>
      </div>

      {/* Appeals Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {filtered.length === 0 ? (
          <div className="px-5 py-12 text-center text-sm text-slate-500">
            No appeal records match this filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3.5 px-4">Appeal &amp; Order ID</th>
                  <th className="py-3.5 px-4">Buyer &amp; Seller</th>
                  <th className="py-3.5 px-4 text-right">Held Amount</th>
                  <th className="py-3.5 px-4">Bank &amp; UTR</th>
                  <th className="py-3.5 px-4">Timeline</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((appeal) => (
                  <AdminAppealRow
                    key={appeal.id}
                    appeal={appeal}
                    onReview={handleReviewAppeal}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {hasMoreAppeals && onLoadMoreAppeals && (
          <div className="p-3.5 border-t border-slate-200 bg-[#F8FAFC] flex justify-center">
            <button
              type="button"
              onClick={onLoadMoreAppeals}
              disabled={loadingMoreAppeals}
              className="min-h-[38px] px-5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 disabled:opacity-60 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-2 cursor-pointer"
            >
              {loadingMoreAppeals ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1E40AF]" />
                  Loading older appeals...
                </>
              ) : (
                'Load More Appeals'
              )}
            </button>
          </div>
        )}
      </div>

      {/* Full Appeal Inspection & Resolution Modal */}
      {selectedAppeal && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/80 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl bg-white rounded-2xl border border-slate-200 shadow-2xl max-h-[92vh] flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base font-bold text-[#0F172A]">
                    Dispute Inspection · {selectedAppeal.id}
                  </h3>
                  <AppealStatusPill status={selectedAppeal.status} />
                </div>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">
                  Order {selectedAppeal.orderId} · Pool {selectedAppeal.marketOrderId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAppeal(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer"
                aria-label="Close appeal inspection modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Scroll Body */}
            <div className="overflow-y-auto p-5 space-y-5 bg-[#F8FAFC]">
              {/* Parties & Key Dates */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2 text-xs">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Parties &amp; Held Balance
                  </p>
                  <div className="flex items-center justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Disputed Held Amount</span>
                    <span className="text-base font-extrabold font-mono tabular-nums text-rose-700">
                      {formatINR(selectedAppeal.amount)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Buyer Payout (if released)</span>
                    <span className="font-bold font-mono tabular-nums text-[#10B981]">
                      {formatINR(selectedAppeal.totalReturn)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Buyer</span>
                    <span className="font-semibold text-[#0F172A]">
                      {selectedAppeal.buyerName}{' '}
                      {selectedAppeal.buyerMobile ? `(${selectedAppeal.buyerMobile})` : ''}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1">
                    <span className="text-slate-500">Seller</span>
                    <span className="font-semibold text-[#0F172A]">
                      {selectedAppeal.sellerName}{' '}
                      {selectedAppeal.sellerMobile ? `(${selectedAppeal.sellerMobile})` : ''}
                    </span>
                  </div>
                </div>

                <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2 text-xs">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Exact Timestamps &amp; Bank Reference
                  </p>
                  <div className="flex items-center justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Order Created</span>
                    <span className="font-mono font-semibold text-[#0F172A] tabular-nums">
                      {formatDateTime(selectedAppeal.orderCreatedAt)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Payment Submitted</span>
                    <span className="font-mono font-semibold text-[#1E40AF] tabular-nums">
                      {formatDateTime(selectedAppeal.paymentSubmittedAt)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Appeal Filed</span>
                    <span className="font-mono font-semibold text-rose-700 tabular-nums">
                      {formatDateTime(selectedAppeal.appealCreatedAt)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Bank Name</span>
                    <span className="font-semibold text-[#0F172A]">{selectedAppeal.bankName}</span>
                  </div>
                  <div className="flex items-center justify-between py-1">
                    <span className="text-slate-500">UTR Number</span>
                    <span className="font-mono font-bold text-[#0F172A]">
                      {selectedAppeal.utrNumber}
                    </span>
                  </div>
                </div>
              </div>

              {/* Appeal Reason */}
              <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-1.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Appeal Reason (Filed by {selectedAppeal.filedByRole})
                </p>
                <p className="text-sm text-[#0F172A] whitespace-pre-wrap leading-relaxed">
                  {selectedAppeal.reason}
                </p>
              </div>

              {/* Evidence Media Grid: Screenshot + Video Player */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#0F172A]">
                    <span className="inline-flex items-center gap-1.5">
                      <ImageIcon className="w-4 h-4 text-[#1E40AF]" />
                      <span>Payment Screenshot Proof</span>
                    </span>
                    {isValidSafeImageUrl(modalScreenshotUrl) && (
                      <button
                        type="button"
                        onClick={() => setLightboxOpen(true)}
                        className="text-[11px] font-semibold text-[#1E40AF] hover:underline cursor-pointer"
                      >
                        Full Screen / Zoom
                      </button>
                    )}
                  </div>
                  {loadingMedia && !modalScreenshotUrl ? (
                    <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                      <Loader2 className="w-4 h-4 animate-spin text-[#1E40AF]" />
                      Loading screenshot...
                    </div>
                  ) : isValidSafeImageUrl(modalScreenshotUrl) ? (
                    <button
                      type="button"
                      onClick={() => setLightboxOpen(true)}
                      className="group relative w-full flex items-center justify-center rounded-lg overflow-hidden cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-[#1E40AF]"
                      title="Click to open full-screen zoom viewer"
                    >
                      <img
                        src={modalScreenshotUrl}
                        alt="Disputed payment proof"
                        referrerPolicy="no-referrer"
                        className="w-full max-h-72 object-contain rounded-lg border border-slate-200 bg-[#F8FAFC] transition-opacity group-hover:opacity-90"
                      />
                      <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 text-white text-[10px] font-semibold opacity-90 group-hover:opacity-100">
                        Click to Zoom
                      </span>
                    </button>
                  ) : (
                    <div className="py-10 text-center text-xs text-slate-400">
                      No valid screenshot URL attached
                    </div>
                  )}
                </div>

                <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#0F172A]">
                    <Video className="w-4 h-4 text-rose-600" />
                    <span>Screen Recording / Video Proof</span>
                  </div>
                  {loadingMedia && !modalVideoUrl ? (
                    <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                      <Loader2 className="w-4 h-4 animate-spin text-rose-600" />
                      Loading video proof...
                    </div>
                  ) : isValidSafeVideoUrl(modalVideoUrl) ? (
                    <video
                      controls
                      playsInline
                      src={modalVideoUrl}
                      className="w-full max-h-72 rounded-lg bg-black border border-slate-200"
                    />
                  ) : (
                    <div className="py-10 text-center text-xs text-slate-400">
                      No valid video proof attached
                    </div>
                  )}
                </div>
              </div>

              {/* Resolution Controls */}
              {selectedAppeal.status === 'open' ? (
                <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Admin Resolution Note (Optional)
                    </label>
                    <input
                      type="text"
                      value={resolutionNote}
                      onChange={(e) => setResolutionNote(e.target.value)}
                      placeholder="e.g. Verified UTR credit in buyer bank statement screen recording"
                      className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs text-[#0F172A]"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      disabled={resolvingId === selectedAppeal.id}
                      onClick={() => handleResolve(selectedAppeal, 'resolved_buyer')}
                      className="min-h-[46px] px-4 rounded-xl bg-[#10B981] hover:bg-emerald-600 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {resolvingId === selectedAppeal.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4" />
                      )}
                      Force Release to Buyer ({formatINR(selectedAppeal.totalReturn)})
                    </button>

                    <button
                      type="button"
                      disabled={resolvingId === selectedAppeal.id}
                      onClick={() => handleResolve(selectedAppeal, 'resolved_seller')}
                      className="min-h-[46px] px-4 rounded-xl bg-[#0F172A] hover:bg-[#1E293B] disabled:opacity-60 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {resolvingId === selectedAppeal.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-400" />
                      )}
                      Cancel Appeal / Return to Seller ({formatINR(selectedAppeal.amount)})
                    </button>
                  </div>
                </div>
              ) : (
                <div className="bg-white rounded-xl border border-slate-200 p-4 text-xs space-y-1">
                  <p className="font-bold text-[#0F172A]">
                    Resolved on {formatDateTime(selectedAppeal.resolvedAt || 0)}
                  </p>
                  {selectedAppeal.resolutionNote && (
                    <p className="text-slate-600">Note: {selectedAppeal.resolutionNote}</p>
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
