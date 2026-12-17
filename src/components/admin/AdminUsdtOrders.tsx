import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Eye,
  Loader2,
  Search,
  ShieldAlert,
  X,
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

interface AdminUsdtOrdersProps {
  usdtOrders: UsdtOrder[];
  actorRole?: UserRole;
  hasMoreUsdtOrders?: boolean;
  loadingMoreUsdtOrders?: boolean;
  onLoadMoreUsdtOrders?: () => void;
  onUpdated: () => Promise<void>;
}

const AdminUsdtOrderRow = memo(function AdminUsdtOrderRow({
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
    <tr className="hover:bg-slate-50/70 align-top">
      <td className="py-3.5 px-4 whitespace-nowrap">
        <p className="font-bold text-[#0F172A]">{order.userName}</p>
        <p className="text-[11px] font-mono text-[#1E40AF] font-semibold">
          ID {getUserDisplayId(order.userId)} ({order.userId.slice(0, 8)})
        </p>
        <p className="text-xs font-mono text-slate-500">+91 {order.userMobile}</p>
      </td>

      <td className="py-3.5 px-4 whitespace-nowrap">
        <span
          className={`inline-flex px-2.5 py-0.5 rounded-md text-xs font-bold border ${
            order.network === 'TRC20'
              ? 'bg-amber-50 text-amber-800 border-amber-200'
              : 'bg-blue-50 text-[#1E40AF] border-blue-200'
          }`}
        >
          {order.network}
        </span>
      </td>

      <td className="py-3.5 px-4 text-right font-mono font-bold text-[#0F172A] tabular-nums whitespace-nowrap">
        {order.amountUsdt} USDT
        <p className="text-[10px] text-slate-400 font-normal">
          @ ₹{order.rateInr}
        </p>
      </td>

      <td className="py-3.5 px-4 text-right font-mono font-extrabold text-[#10B981] tabular-nums whitespace-nowrap">
        +{formatINR(order.calculatedInr)}
      </td>

      <td className="py-3.5 px-4 min-w-[200px] max-w-[260px]">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-mono text-slate-700 break-all">
            {order.txid}
          </span>
          <button
            type="button"
            onClick={() => onCopyTxid(order.txid)}
            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 shrink-0 cursor-pointer"
            aria-label="Copy TXID"
            title="Copy TXID"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
        </div>
      </td>

      <td className="py-3.5 px-4 whitespace-nowrap">
        {hasProof ? (
          <button
            type="button"
            onClick={() => onViewProof(order)}
            className="min-h-[34px] px-3 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            View Proof
          </button>
        ) : (
          <span className="text-xs text-slate-400">No image</span>
        )}
      </td>

      <td className="py-3.5 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">
        {formatDateTime(order.createdAt)}
      </td>

      <td className="py-3.5 px-4 whitespace-nowrap">
        <StatusBadge status={order.status} />
        {order.status === 'rejected' && order.rejectionReason && (
          <p className="text-[11px] text-red-600 mt-1 max-w-[160px] whitespace-normal">
            {order.rejectionReason}
          </p>
        )}
      </td>

      <td className="py-3.5 px-4 text-right whitespace-nowrap">
        {order.status === 'pending' ? (
          isRejecting ? (
            <div className="flex flex-col items-end gap-2 min-w-[210px]">
              <input
                type="text"
                value={rejectionNote}
                onChange={(e) => onChangeRejectionNote(e.target.value)}
                placeholder="Reason (optional)"
                className="w-full min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-[#0F172A] focus:outline-none focus:border-red-400"
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy || hasAnyProcessing}
                  onClick={() => onConfirmReject(order)}
                  className="min-h-[32px] px-3 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold cursor-pointer inline-flex items-center gap-1"
                >
                  {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                  Confirm Reject
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={onCancelReject}
                  className="min-h-[32px] px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="inline-flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy || hasAnyProcessing}
                onClick={() => onApprove(order)}
                className="min-h-[36px] px-3 rounded-lg bg-[#10B981] hover:bg-[#059669] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                Approve &amp; Credit INR
              </button>
              <button
                type="button"
                disabled={busy || hasAnyProcessing}
                onClick={() => onStartReject(order.id)}
                className="min-h-[36px] px-3 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-50 disabled:cursor-not-allowed text-red-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5" />
                Reject Order
              </button>
            </div>
          )
        ) : (
          <span
            className={`text-xs font-semibold ${
              order.status === 'approved' ? 'text-emerald-700' : 'text-red-600'
            }`}
          >
            {order.status === 'approved' ? 'Approved' : 'Rejected'}
            {order.processedAt ? ` · ${formatDateTime(order.processedAt)}` : ''}
          </span>
        )}
      </td>
    </tr>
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
      <div className="bg-white rounded-2xl border border-red-200 p-8 text-center space-y-2 max-w-xl">
        <ShieldAlert className="w-8 h-8 text-red-600 mx-auto" />
        <h2 className="text-base font-bold text-[#0F172A]">Admin Access Required</h2>
        <p className="text-xs text-slate-500">
          Incoming USDT deposit orders can only be reviewed and approved by an administrator.
        </p>
      </div>
    );
  }

  const resolvedProofUrl = proofModal?.screenshotUrl || lazyProofUrl;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#0F172A]">USDT Orders</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Verify unique TXID hashes and payment screenshots before crediting user INR balance
          </p>
        </div>

        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search User ID, name, mobile, TXID..."
            className="w-full min-h-[42px] pl-9 pr-4 rounded-xl border border-slate-200 bg-white text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF]"
          />
        </div>
      </div>

      {/* Status Filter Pills */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: 'pending', label: 'Pending Review' },
            { id: 'approved', label: 'Approved' },
            { id: 'rejected', label: 'Rejected' },
            { id: 'all', label: 'All Orders' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setFilter(tab.id)}
            className={`min-h-[38px] px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer ${
              filter === tab.id
                ? 'bg-[#0F172A] text-white'
                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {tab.label}
            {tab.id === 'pending' && pendingCount > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-amber-400 text-[#0F172A] text-[10px] font-bold tabular-nums">
                {pendingCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Orders Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {filtered.length === 0 ? (
          <div className="px-5 py-12 text-center text-sm text-slate-500">
            No {filter === 'all' ? '' : filter} USDT orders found.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3.5 px-4">User ID &amp; Details</th>
                  <th className="py-3.5 px-4">Network</th>
                  <th className="py-3.5 px-4 text-right">USDT Amount</th>
                  <th className="py-3.5 px-4 text-right">INR Credit</th>
                  <th className="py-3.5 px-4">TXID Hash</th>
                  <th className="py-3.5 px-4">Screenshot</th>
                  <th className="py-3.5 px-4">Date &amp; Time</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((order) => (
                  <AdminUsdtOrderRow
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
              </tbody>
            </table>
          </div>
        )}
        {hasMoreUsdtOrders && onLoadMoreUsdtOrders && (
          <div className="p-3.5 border-t border-slate-200 bg-[#F8FAFC] flex justify-center">
            <button
              type="button"
              onClick={onLoadMoreUsdtOrders}
              disabled={loadingMoreUsdtOrders}
              className="min-h-[38px] px-5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 disabled:opacity-60 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-2 cursor-pointer"
            >
              {loadingMoreUsdtOrders ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1E40AF]" />
                  Loading older USDT orders...
                </>
              ) : (
                'Load More USDT Orders'
              )}
            </button>
          </div>
        )}
      </div>

      {/* Screenshot Proof Modal */}
      {proofModal && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/80 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[#0F172A]">
                  USDT Transfer Screenshot ({proofModal.network})
                </h3>
                <p className="text-xs font-mono text-slate-500 truncate mt-0.5">
                  {proofModal.userName} · {proofModal.amountUsdt} USDT (+
                  {formatINR(proofModal.calculatedInr)})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProofModal(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center cursor-pointer"
                aria-label="Close proof modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-[#F8FAFC] space-y-3">
              <div className="rounded-xl bg-white border border-slate-200 p-3 flex items-center justify-between gap-2">
                <span className="text-xs font-mono text-slate-700 break-all">
                  TXID: {proofModal.txid}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopyTxid(proofModal.txid)}
                  className="min-h-[30px] px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  Copy
                </button>
              </div>
              <div className="flex items-center justify-center">
                {loadingProof ? (
                  <div className="py-12 flex items-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin text-[#1E40AF]" />
                    Loading USDT screenshot...
                  </div>
                ) : isValidSafeImageUrl(resolvedProofUrl) ? (
                  <img
                    src={resolvedProofUrl}
                    alt="USDT deposit proof"
                    referrerPolicy="no-referrer"
                    className="max-h-[60vh] w-auto object-contain rounded-xl border border-slate-200 bg-white"
                  />
                ) : (
                  <div className="py-12 text-xs text-slate-400">
                    No screenshot available for this order.
                  </div>
                )}
              </div>
            </div>
            {proofModal.status === 'pending' && (
              <div className="px-5 py-3.5 border-t border-slate-200 flex items-center justify-end gap-2 bg-white">
                <button
                  type="button"
                  disabled={processingId !== null}
                  onClick={async () => {
                    await handleConfirmReject(proofModal);
                    setProofModal(null);
                  }}
                  className="min-h-[40px] px-4 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-50 disabled:cursor-not-allowed text-red-700 text-xs font-semibold cursor-pointer"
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
                  className="min-h-[40px] px-4 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold cursor-pointer"
                >
                  Approve &amp; Credit {formatINR(proofModal.calculatedInr)}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
