import { useState } from 'react';
import {
  Search,
  Image as ImageIcon,
  CheckCircle2,
  XCircle,
  Loader2,
  X,
  QrCode,
} from 'lucide-react';
import type { BankAccount, OrderRecord, OrderStatus, OrderType } from '../../types/ipay';
import { approveOrder, rejectOrder } from '../../lib/database';
import { formatDateTime, formatINR } from '../../lib/utils';
import { LateSubmissionBadge, StatusBadge } from '../StatusBadge';
import { useToast } from '../Toast';

interface AdminOrdersProps {
  orders: OrderRecord[];
  bankAccounts: Record<string, BankAccount>;
  onUpdated: () => Promise<void>;
}

export function AdminOrders({ orders = [], bankAccounts = {}, onUpdated }: AdminOrdersProps) {
  const { showToast } = useToast();
  const safeOrders = Array.isArray(orders) ? orders : [];
  const safeBankAccounts = bankAccounts && typeof bankAccounts === 'object' ? bankAccounts : {};
  const [statusFilter, setStatusFilter] = useState<'all' | OrderStatus>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | OrderType>('all');
  const [search, setSearch] = useState('');
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [proofOrder, setProofOrder] = useState<OrderRecord | null>(null);
  const [userQrOrder, setUserQrOrder] = useState<{
    order: OrderRecord;
    bank: BankAccount;
  } | null>(null);

  const q = search.trim().toLowerCase();
  const filtered = safeOrders.filter((order) => {
    if (statusFilter !== 'all' && order.status !== statusFilter) return false;
    if (typeFilter !== 'all' && order.type !== typeFilter) return false;
    if (!q) return true;
    return (
      (order.orderId || '').toLowerCase().includes(q) ||
      (order.userName || '').toLowerCase().includes(q) ||
      (order.userMobile || '').includes(q) ||
      (order.utrNumber || '').toLowerCase().includes(q)
    );
  });

  const isActionableStatus = (status: OrderStatus) =>
    status === 'pending' || status === 'payment_submitted';

  const handleApprove = async (order: OrderRecord) => {
    if (processingId !== null || !isActionableStatus(order.status)) return;
    setProcessingId(order.orderId);
    try {
      await approveOrder(order.orderId);
      showToast(
        order.type === 'BUY'
          ? order.sellerOrderId
            ? `Approved P2P order! Credited ${formatINR(order.totalPayout)} to ${order.userName} & marked Seller order completed.`
            : `Approved BUY order. Credited ${formatINR(order.totalPayout)} to ${order.userName}.`
          : `Approved SELL withdrawal of ${formatINR(order.amount)} for ${order.userName}.`,
        'success'
      );
      await onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Approval failed.', 'error');
    } finally {
      setProcessingId(null);
    }
  };

  const handleReject = async (order: OrderRecord) => {
    if (processingId !== null || !isActionableStatus(order.status)) return;
    setProcessingId(order.orderId);
    try {
      await rejectOrder(order.orderId);
      const refundedSeller =
        (order.type === 'SELL' && order.isEscrowHeld) ||
        (order.type === 'BUY' && Boolean(order.sellerOrderId));
      showToast(
        refundedSeller
          ? `Order ${order.orderId} rejected and held amount refunded to Seller.`
          : `Order ${order.orderId} marked as rejected.`,
        'info'
      );
      await onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Rejection failed.', 'error');
    } finally {
      setProcessingId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-[#0F172A]">Live Orders Management</h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Verify UTR payment screenshots, approve deposits, and settle withdrawal requests
        </p>
      </div>

      {/* Filters & Search */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap p-1 bg-slate-100 rounded-xl">
            {(
              [
                'all',
                'pending',
                'payment_submitted',
                'under_appeal',
                'approved',
                'completed',
                'rejected',
                'expired',
              ] as const
            ).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold capitalize transition-colors cursor-pointer whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-slate-600 hover:text-[#0F172A]'
                }`}
              >
                {st.replace('_', ' ')}
              </button>
            ))}
          </div>

          <div className="inline-flex p-1 bg-slate-100 rounded-xl">
            {(['all', 'BUY', 'SELL'] as const).map((tp) => (
              <button
                key={tp}
                type="button"
                onClick={() => setTypeFilter(tp)}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  typeFilter === tp
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-slate-600 hover:text-[#0F172A]'
                }`}
              >
                {tp === 'all' ? 'All Types' : tp}
              </button>
            ))}
          </div>
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, mobile, UTR, ID..."
            className="w-full min-h-[40px] pl-9 pr-4 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
          />
        </div>
      </div>

      {/* Orders Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {filtered.length === 0 ? (
          <div className="px-5 py-12 text-center text-sm text-slate-500">
            No matching orders found.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3.5 px-4">Order &amp; Time</th>
                  <th className="py-3.5 px-4">User</th>
                  <th className="py-3.5 px-4">Type</th>
                  <th className="py-3.5 px-4 text-right">Amount</th>
                  <th className="py-3.5 px-4 text-right">Commission</th>
                  <th className="py-3.5 px-4 text-right">Payout</th>
                  <th className="py-3.5 px-4">UTR &amp; Proof</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((order) => {
                  const busy = processingId === order.orderId;
                  return (
                    <tr key={order.orderId} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <p className="font-mono text-xs font-semibold text-[#0F172A]">
                          {order.orderId}
                        </p>
                        <p className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                          {formatDateTime(order.createdAt)}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <p className="font-semibold text-[#0F172A]">{order.userName}</p>
                        <p className="text-xs font-mono text-slate-500">{order.userMobile}</p>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-md text-xs font-bold ${
                            order.type === 'BUY'
                              ? 'bg-blue-50 text-[#1E40AF]'
                              : 'bg-slate-100 text-[#0F172A]'
                          }`}
                        >
                          {order.type}
                        </span>
                        {order.sellerOrderId && (
                          <p className="text-[10px] font-semibold text-[#1E40AF] mt-1">
                            P2P Match
                          </p>
                        )}
                        {order.type === 'SELL' && order.isEscrowHeld && (
                          <p className="text-[10px] font-semibold text-slate-500 mt-1">
                            Direct Payout
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
                        {formatINR(order.amount)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-semibold font-mono tabular-nums whitespace-nowrap">
                        {order.type === 'BUY' ? (
                          <span className="text-[#10B981]">
                            +{formatINR(order.commissionAmount)} ({order.commissionRate}%)
                          </span>
                        ) : (
                          <span className="text-slate-500 text-xs font-sans">0% (1:1 Payout)</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
                        {formatINR(order.totalPayout)}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {order.type === 'BUY' ? (
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs text-slate-700">
                              {order.utrNumber || '—'}
                            </span>
                            {order.proofImageBase64 && (
                              <button
                                type="button"
                                onClick={() => setProofOrder(order)}
                                className="min-h-[32px] px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#0F172A] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <ImageIcon className="w-3.5 h-3.5 text-[#1E40AF]" />
                                Proof
                              </button>
                            )}
                          </div>
                        ) : (
                          (() => {
                            const userBank = safeBankAccounts[order.uid];
                            if (!userBank) {
                              return <span className="text-xs text-slate-400">No bank linked</span>;
                            }
                            return (
                              <div className="flex items-center gap-2">
                                <div className="text-xs">
                                  <p className="font-mono text-[#0F172A]">
                                    {userBank.upiId || userBank.accountNumber}
                                  </p>
                                  <p className="text-[11px] text-slate-500">
                                    {userBank.bankName} · {userBank.ifsc}
                                  </p>
                                </div>
                                {userBank.userQrBase64 && (
                                  <button
                                    type="button"
                                    onClick={() => setUserQrOrder({ order, bank: userBank })}
                                    className="min-h-[32px] px-2.5 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                                  >
                                    <QrCode className="w-3.5 h-3.5" />
                                    View QR
                                  </button>
                                )}
                              </div>
                            );
                          })()
                        )}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <StatusBadge status={order.status} />
                          {order.isLateSubmission && <LateSubmissionBadge />}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        {isActionableStatus(order.status) ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy || processingId !== null}
                              onClick={() => handleApprove(order)}
                              className="min-h-[34px] px-3 rounded-lg bg-[#10B981] hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              {busy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              )}
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={busy || processingId !== null}
                              onClick={() => handleReject(order)}
                              className="min-h-[34px] px-3 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-50 disabled:cursor-not-allowed text-red-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              Reject
                            </button>
                          </div>
                        ) : order.status === 'under_appeal' ? (
                          <span className="text-xs text-rose-600 font-semibold">
                            Resolve in Appeals
                          </span>
                        ) : order.status === 'expired' ? (
                          <span className="text-xs text-rose-600 font-medium">Awaiting Proof</span>
                        ) : order.status === 'approved' || order.status === 'completed' ? (
                          <span className="text-xs font-semibold text-emerald-700">Approved</span>
                        ) : order.status === 'rejected' ? (
                          <span className="text-xs font-semibold text-red-600">Rejected</span>
                        ) : (
                          <span className="text-xs text-slate-400">Processed</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Payment Screenshot Modal */}
      {proofOrder && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-[#0F172A]">Payment Screenshot Proof</h3>
                  {proofOrder.isLateSubmission && <LateSubmissionBadge />}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  {proofOrder.userName} · UTR{' '}
                  <span className="font-mono font-semibold text-[#0F172A]">
                    {proofOrder.utrNumber}
                  </span>{' '}
                  · {formatINR(proofOrder.amount)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProofOrder(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer"
                aria-label="Close proof modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 bg-[#F8FAFC] flex items-center justify-center">
              <img
                src={proofOrder.proofImageBase64}
                alt={`Payment proof for ${proofOrder.orderId}`}
                className="max-h-[65vh] w-auto object-contain rounded-xl border border-slate-200 bg-white"
              />
            </div>

            {isActionableStatus(proofOrder.status) && (
              <div className="px-5 py-3.5 border-t border-slate-200 flex items-center justify-end gap-2 bg-white">
                <button
                  type="button"
                  disabled={processingId !== null}
                  onClick={async () => {
                    await handleReject(proofOrder);
                    setProofOrder(null);
                  }}
                  className="min-h-[40px] px-4 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-50 disabled:cursor-not-allowed text-red-700 text-xs font-semibold cursor-pointer"
                >
                  Reject Order
                </button>
                <button
                  type="button"
                  disabled={processingId !== null}
                  onClick={async () => {
                    await handleApprove(proofOrder);
                    setProofOrder(null);
                  }}
                  className="min-h-[40px] px-4 rounded-xl bg-[#10B981] hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold cursor-pointer"
                >
                  Approve &amp; Credit {formatINR(proofOrder.totalPayout)}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* User Payout QR Modal for SELL / Withdraw Orders */}
      {userQrOrder && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">Verify User Payout QR</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {userQrOrder.order.userName} ·{' '}
                  <span className="font-mono font-semibold text-[#1E40AF]">
                    {userQrOrder.bank.upiId || 'No UPI ID'}
                  </span>{' '}
                  · {formatINR(userQrOrder.order.amount)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUserQrOrder(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer"
                aria-label="Close user QR modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 bg-[#F8FAFC] space-y-3">
              <div className="rounded-xl bg-white border border-slate-200 p-3 text-xs space-y-1">
                <p className="font-semibold text-[#0F172A]">
                  Bank Holder: {userQrOrder.bank.accountHolder}
                </p>
                <p className="text-slate-600">
                  {userQrOrder.bank.bankName} · A/C{' '}
                  <span className="font-mono">{userQrOrder.bank.accountNumber}</span> ·{' '}
                  <span className="font-mono">{userQrOrder.bank.ifsc}</span>
                </p>
              </div>

              <div className="flex items-center justify-center">
                <img
                  src={userQrOrder.bank.userQrBase64}
                  alt={`Payout QR for ${userQrOrder.order.userName}`}
                  className="max-h-[55vh] w-auto object-contain rounded-xl border border-slate-200 bg-white p-2"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
