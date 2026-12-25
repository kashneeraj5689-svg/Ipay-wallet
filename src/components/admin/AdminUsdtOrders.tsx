import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Eye,
  Loader2,
  Search,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type { UsdtOrder, UsdtOrderStatus, UserRole } from '../../types/ipay';
import {
  approveUsdtOrder,
  fetchUsdtOrderProofMedia,
  rejectUsdtOrder,
} from '../../lib/database';
import {
  copyText,
  formatDateTime,
  formatINR,
  getUserDisplayId,
  isValidSafeImageUrl,
} from '../../lib/utils';
import { StatusBadge } from '../StatusBadge';
import { useToast } from '../Toast';
import { AdminScreenshotLightbox } from './AdminScreenshotLightbox';

interface AdminUsdtOrdersProps {
  usdtOrders: UsdtOrder[];
  actorRole?: UserRole;
  hasMoreUsdtOrders?: boolean;
  loadingMoreUsdtOrders?: boolean;
  onLoadMoreUsdtOrders?: () => void;
  onUpdated: () => Promise<void>;
}

const AdminUsdtOrderCard = memo(function AdminUsdtOrderCard({
  order,
  busy,
  hasAnyProcessing,
  isRejecting,
  rejectionNote,
  onCopyTxid,
  onViewProof,
  onApprove,
  onStartReject,
  onChangeRejectionNote,
  onConfirmReject,
  onCancelReject,
}: {
  order: UsdtOrder;
  busy: boolean;
  hasAnyProcessing: boolean;
  isRejecting: boolean;
  rejectionNote: string;
  onCopyTxid: (txid: string) => void;
  onViewProof: (order: UsdtOrder) => void;
  onApprove: (order: UsdtOrder) => void;
  onStartReject: (id: string) => void;
  onChangeRejectionNote: (val: string) => void;
  onConfirmReject: (order: UsdtOrder) => void;
  onCancelReject: () => void;
}) {
  const hasProof = Boolean(order.hasProof || isValidSafeImageUrl(order.screenshotUrl));
  return (
    <article className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/20 p-4 space-y-3.5 shadow-[0_6px_24px_-12px_rgba(0,0,0,0.75)]">
      {/* Header */}
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm font-bold text-white truncate">{order.userName}</h3>
            <span
              className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold border shrink-0 ${
                order.network === 'TRC20'
                  ? 'bg-amber-500/15 text-amber-300 border-amber-400/35'
                  : 'bg-sky-500/12 text-sky-300 border-sky-400/30'
              }`}
            >
              {order.network}
            </span>
          </div>
          <p className="text-xs font-mono text-slate-300 mt-0.5">+91 {order.userMobile}</p>
          <p className="text-[11px] font-mono text-[#E5C158]/80 mt-0.5">
            ID {getUserDisplayId(order.userId)} · {formatDateTime(order.createdAt)}
          </p>
        </div>

        <div className="shrink-0">
          <StatusBadge status={order.status} />
        </div>
      </div>

      {/* Amounts */}
      <div className="grid grid-cols-2 gap-2.5 rounded-xl bg-[#0B0D12]/80 border border-white/6 p-3">
        <div>
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            USDT Deposit
          </p>
          <p className="text-sm font-extrabold font-mono text-white tabular-nums mt-0.5">
            {order.amountUsdt} USDT
          </p>
          <p className="text-[10px] font-mono text-slate-400">@ ₹{order.rateInr}</p>
        </div>
        <div className="text-right">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            INR Credit
          </p>
          <p className="text-sm font-extrabold font-mono text-emerald-400 tabular-nums mt-0.5">
            +{formatINR(order.calculatedInr)}
          </p>
        </div>
      </div>

      {/* TXID */}
      <div className="flex items-center justify-between gap-2 rounded-xl bg-[#0B0D12]/60 border border-white/6 px-3 py-2">
        <div className="min-w-0">
          <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
            TXID Hash
          </span>
          <span className="text-xs font-mono text-slate-200 break-all">{order.txid}</span>
        </div>
        <button
          type="button"
          onClick={() => onCopyTxid(order.txid)}
          className="min-h-[32px] px-2.5 rounded-lg bg-[#D4AF37]/15 hover:bg-[#D4AF37]/25 border border-[#D4AF37]/30 text-[#F3E5AB] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
          aria-label="Copy TXID"
        >
          <Copy className="w-3 h-3" />
          Copy
        </button>
      </div>

      {order.status === 'rejected' && order.rejectionReason && (
        <p className="text-xs text-rose-300 bg-rose-500/10 border border-rose-400/25 rounded-xl px-3 py-2 break-words">
          Reason: {order.rejectionReason}
        </p>
      )}

      {/* Actions */}
      <div className="pt-2 border-t border-white/8 space-y-2">
        {hasProof && (
          <button
            type="button"
            onClick={() => onViewProof(order)}
            className="w-full min-h-[40px] px-3 rounded-xl bg-[#D4AF37]/14 hover:bg-[#D4AF37]/24 border border-[#D4AF37]/35 text-[#F3E5AB] text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5 text-[#E5C158]" />
            View Payment Screenshot
          </button>
        )}

        {order.status === 'pending' ? (
          isRejecting ? (
            <div className="space-y-2">
              <input
                type="text"
                value={rejectionNote}
                onChange={(e) => onChangeRejectionNote(e.target.value)}
                placeholder="Rejection reason (optional)"
                className="w-full min-h-[40px] px-3 rounded-xl border border-rose-400/35 bg-[#0B0D12] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-rose-400"
              />
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy || hasAnyProcessing}
                  onClick={() => onConfirmReject(order)}
                  className="min-h-[40px] px-3 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Confirm Reject
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={onCancelReject}
                  className="min-h-[40px] px-3 rounded-xl bg-white/8 hover:bg-white/14 border border-white/12 text-slate-200 text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={busy || hasAnyProcessing}
                onClick={() => onApprove(order)}
                className="col-span-2 min-h-[42px] px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 disabled:cursor-not-allowed text-[#062216] text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {busy ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-4 h-4" />
                )}
                Approve &amp; Credit
              </button>
              <button
                type="button"
                disabled={busy || hasAnyProcessing}
                onClick={() => onStartReject(order.id)}
                className="min-h-[42px] px-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 disabled:opacity-50 disabled:cursor-not-allowed text-rose-300 text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5" />
                Reject
              </button>
            </div>
          )
        ) : (
          <p
            className={`text-center text-[11px] font-semibold py-1 ${
              order.status === 'approved' ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {order.status === 'approved' ? 'Approved' : 'Rejected'}
            {order.processedAt ? ` · ${formatDateTime(order.processedAt)}` : ''}
          </p>
        )}
      </div>
    </article>
  );
});

export const AdminUsdtOrders = memo(function AdminUsdtOrders({
  usdtOrders = [],
  actorRole,
  hasMoreUsdtOrders = false,
  loadingMoreUsdtOrders = false,
  onLoadMoreUsdtOrders,
  onUpdated,
}: AdminUsdtOrdersProps) {
  const { showToast } = useToast();
  const safeUsdtOrders = useMemo(
    () => (Array.isArray(usdtOrders) ? usdtOrders : []),
    [usdtOrders]
  );
  const [filter, setFilter] = useState<UsdtOrderStatus | 'all'>('pending');
  const [search, setSearch] = useState('');
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectionNote, setRejectionNote] = useState('');
  const [proofModal, setProofModal] = useState<UsdtOrder | null>(null);
  const [lazyProofUrl, setLazyProofUrl] = useState('');
  const [loadingProof, setLoadingProof] = useState(false);

  useEffect(() => {
    setLazyProofUrl('');
    if (!proofModal) {
      setLoadingProof(false);
      return;
    }
    if (isValidSafeImageUrl(proofModal.screenshotUrl)) {
      setLoadingProof(false);
      return;
    }
    let active = true;
    setLoadingProof(true);
    fetchUsdtOrderProofMedia(proofModal.id)
      .then((media) => {
        if (active && media.screenshotUrl) {
          setLazyProofUrl(media.screenshotUrl);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingProof(false);
      });
    return () => {
      active = false;
    };
  }, [proofModal?.id, proofModal?.screenshotUrl]);

  const { pendingCount, filtered } = useMemo(() => {
    const q = search.trim().toLowerCase();
    return {
      pendingCount: safeUsdtOrders.filter((o) => o.status === 'pending').length,
      filtered: safeUsdtOrders.filter((o) => {
        if (filter !== 'all' && o.status !== filter) return false;
        if (!q) return true;
        return (
          (o.userId || '').toLowerCase().includes(q) ||
          getUserDisplayId(o.userId || '').includes(q) ||
          (o.userName || '').toLowerCase().includes(q) ||
          (o.userMobile || '').includes(q) ||
          (o.txid || '').toLowerCase().includes(q) ||
          (o.network || '').toLowerCase().includes(q)
        );
      }),
    };
  }, [safeUsdtOrders, filter, search]);

  const handleCopyTxid = useCallback(
    async (txid: string) => {
      const ok = await copyText(txid);
      if (ok) showToast('TXID copied to clipboard!', 'success');
    },
    [showToast]
  );

  const handleStartReject = useCallback((id: string) => {
    setRejectingId(id);
    setRejectionNote('');
  }, []);

  const handleCancelReject = useCallback(() => {
    setRejectingId(null);
    setRejectionNote('');
  }, []);

  const handleApprove = useCallback(
    async (order: UsdtOrder) => {
      if (processingId !== null || order.status !== 'pending') return;
      setProcessingId(order.id);
      try {
        await approveUsdtOrder(order.id, actorRole);
        showToast(
          `Approved ${order.amountUsdt} USDT order! Credited ${formatINR(order.calculatedInr)} to ${order.userName}.`,
          'success'
        );
        await onUpdated();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Approval failed.', 'error');
      } finally {
        setProcessingId(null);
      }
    },
    [processingId, actorRole, onUpdated, showToast]
  );

  const handleConfirmReject = useCallback(
    async (order: UsdtOrder) => {
      if (processingId !== null || order.status !== 'pending') return;
      setProcessingId(order.id);
      try {
        await rejectUsdtOrder(order.id, rejectionNote, actorRole);
        showToast(`USDT order ${order.id} rejected.`, 'info');
        setRejectingId(null);
        setRejectionNote('');
        await onUpdated();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Rejection failed.', 'error');
      } finally {
        setProcessingId(null);
      }
    },
    [processingId, rejectionNote, actorRole, onUpdated, showToast]
  );

  if (actorRole !== 'admin') {
    return (
      <div className="bg-[#12151E] rounded-2xl border border-rose-400/35 p-8 text-center space-y-2 max-w-xl">
        <ShieldAlert className="w-8 h-8 text-rose-400 mx-auto" />
        <h2 className="text-base font-bold text-white">Admin Access Required</h2>
        <p className="text-xs text-slate-400">
          Incoming USDT deposit orders can only be reviewed and approved by an administrator.
        </p>
      </div>
    );
  }

  const resolvedProofUrl = proofModal?.screenshotUrl || lazyProofUrl;

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">USDT Deposits</h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
            Verify TXID hashes &amp; proof screenshots
          </p>
        </div>
        <span className="text-xs font-mono font-bold text-[#F3E5AB] bg-[#12151E] border border-[#D4AF37]/25 px-2.5 py-1 rounded-lg tabular-nums shrink-0">
          {filtered.length}
        </span>
      </div>

      {/* Search & Status Filters */}
      <div className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/20 p-3 space-y-2.5">
        <div className="relative w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search User ID, name, mobile, TXID..."
            className="w-full min-h-[42px] pl-9 pr-3.5 rounded-xl border border-[#D4AF37]/20 bg-[#0B0D12] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {(
            [
              { id: 'pending', label: 'Pending' },
              { id: 'approved', label: 'Approved' },
              { id: 'rejected', label: 'Rejected' },
              { id: 'all', label: 'All' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`min-h-[36px] px-3.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 border ${
                filter === tab.id
                  ? 'bg-[#D4AF37]/20 border-[#D4AF37]/60 text-[#F3E5AB]'
                  : 'bg-[#0B0D12] border-white/8 text-slate-400 hover:text-white'
              }`}
            >
              {tab.label}
              {tab.id === 'pending' && pendingCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-[#E5C158] text-[#0B0D12] text-[10px] font-extrabold tabular-nums leading-none">
                  {pendingCount}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Cards List */}
      {filtered.length === 0 ? (
        <div className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/15 px-5 py-12 text-center text-xs sm:text-sm text-slate-400">
          No {filter === 'all' ? '' : filter} USDT orders found.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filtered.map((order) => (
            <AdminUsdtOrderCard
              key={order.id}
              order={order}
              busy={processingId === order.id}
              hasAnyProcessing={processingId !== null}
              isRejecting={rejectingId === order.id}
              rejectionNote={rejectingId === order.id ? rejectionNote : ''}
              onCopyTxid={handleCopyTxid}
              onViewProof={setProofModal}
              onApprove={handleApprove}
              onStartReject={handleStartReject}
              onChangeRejectionNote={setRejectionNote}
              onConfirmReject={handleConfirmReject}
              onCancelReject={handleCancelReject}
            />
          ))}
        </div>
      )}

      {hasMoreUsdtOrders && onLoadMoreUsdtOrders && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={onLoadMoreUsdtOrders}
            disabled={loadingMoreUsdtOrders}
            className="min-h-[42px] px-5 rounded-xl bg-[#12151E] hover:bg-[#191D29] border border-[#D4AF37]/30 disabled:opacity-60 text-xs font-bold text-[#F3E5AB] inline-flex items-center gap-2 cursor-pointer"
          >
            {loadingMoreUsdtOrders ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E5C158]" />
                Loading older USDT orders...
              </>
            ) : (
              'Load More USDT Orders'
            )}
          </button>
        </div>
      )}

      {/* Full-Screen Screenshot Lightbox */}
      <AdminScreenshotLightbox
        open={Boolean(proofModal)}
        src={resolvedProofUrl}
        loading={loadingProof}
        title={proofModal ? `USDT Transfer Screenshot (${proofModal.network})` : undefined}
        subtitle={proofModal?.userName}
        metaChips={
          proofModal
            ? [
                {
                  label: 'Amount',
                  value: `${proofModal.amountUsdt} USDT (+${formatINR(proofModal.calculatedInr)})`,
                  mono: true,
                },
                { label: 'TXID', value: proofModal.txid || '—', mono: true },
                { label: 'Time', value: formatDateTime(proofModal.createdAt), mono: true },
              ]
            : []
        }
        onClose={() => setProofModal(null)}
        footerActions={
          proofModal ? (
            <>
              <button
                type="button"
                onClick={() => handleCopyTxid(proofModal.txid)}
                className="min-h-[40px] px-3.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy TXID
              </button>
              {proofModal.status === 'pending' && (
                <>
                  <button
                    type="button"
                    disabled={processingId !== null}
                    onClick={async () => {
                      await handleConfirmReject(proofModal);
                      setProofModal(null);
                    }}
                    className="min-h-[40px] px-4 rounded-xl bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/40 disabled:opacity-50 text-rose-200 text-xs font-bold cursor-pointer"
                  >
                    Reject Order
                  </button>
                  <button
                    type="button"
                    disabled={processingId !== null}
                    onClick={async () => {
                      await handleApprove(proofModal);
                      setProofModal(null);
                    }}
                    className="min-h-[40px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-[#062216] text-xs font-extrabold cursor-pointer"
                  >
                    Approve &amp; Credit {formatINR(proofModal.calculatedInr)}
                  </button>
                </>
              )}
            </>
          ) : undefined
        }
      />
    </div>
  );
});
