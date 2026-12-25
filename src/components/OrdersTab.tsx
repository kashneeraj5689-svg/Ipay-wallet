import { memo, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Loader2,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type { OrderRecord } from '../types/ipay';
import { formatDateTime, formatINR } from '../lib/utils';
import { LateSubmissionBadge, StatusBadge } from './StatusBadge';

export type OrderFilterOption =
  | 'all'
  | 'payment_submitted'
  | 'pending'
  | 'under_appeal'
  | 'approved'
  | 'rejected'
  | 'expired';

interface OrdersTabProps {
  orders: OrderRecord[];
  activeMarketOrderIds: Set<string>;
  refreshing: boolean;
  releasingOrderId: string | null;
  cancellingOrderId: string | null;
  hasMoreOrders?: boolean;
  loadingMoreOrders?: boolean;
  initialFilterRequest?: { filter: OrderFilterOption; nonce: number } | null;
  onRefresh: () => void;
  onLoadMoreOrders?: () => void;
  onSelectOrder: (order: OrderRecord) => void;
  onSubmitLateProof: (order: OrderRecord) => void;
  onOpenExpiredAppeal?: (order: OrderRecord) => void;
  onOpenVerifyReleaseForOrder?: (order: OrderRecord) => void;
  onReleaseEscrowForOrder: (order: OrderRecord) => void;
  onOpenAppealForOrder: (order: OrderRecord) => void;
  onCancelSellOrder: (order: OrderRecord) => void;
}

const FILTERS: { id: OrderFilterOption; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'payment_submitted', label: 'Action / Verify' },
  { id: 'pending', label: 'Pending' },
  { id: 'under_appeal', label: 'Under Review' },
  { id: 'approved', label: 'Completed' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'expired', label: 'Failed / Expired' },
];

interface OrderHistoryCardProps {
  order: OrderRecord;
  isSellerCancellable: boolean;
  isCancelling: boolean;
  isReleasing: boolean;
  onSelectOrder: (order: OrderRecord) => void;
  onSubmitLateProof: (order: OrderRecord) => void;
  onOpenExpiredAppeal?: (order: OrderRecord) => void;
  onOpenVerifyReleaseForOrder?: (order: OrderRecord) => void;
  onReleaseEscrowForOrder: (order: OrderRecord) => void;
  onOpenAppealForOrder: (order: OrderRecord) => void;
  onCancelSellOrder: (order: OrderRecord) => void;
}

const OrderHistoryCard = memo(function OrderHistoryCard({
  order,
  isSellerCancellable,
  isCancelling,
  isReleasing,
  onSelectOrder,
  onSubmitLateProof,
  onOpenExpiredAppeal,
  onOpenVerifyReleaseForOrder,
  onReleaseEscrowForOrder,
  onOpenAppealForOrder,
  onCancelSellOrder,
}: OrderHistoryCardProps) {
  const isSellType = order.type === 'SELL' || order.type === 'sell_inr';
  const isSellerVerifying =
    isSellType && order.status === 'payment_submitted' && Boolean(order.marketOrderId);
  const isBuyerWaitingRelease =
    order.type === 'BUY' && order.status === 'payment_submitted' && Boolean(order.marketOrderId);

  return (
    <div className="w-full glass-card hover:border-[#D4AF37]/40 rounded-2xl overflow-hidden transition-colors">
      <button
        type="button"
        onClick={() => onSelectOrder(order)}
        className="w-full p-4 text-left cursor-pointer"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                order.type === 'BUY'
                  ? 'bg-emerald-500/15 text-emerald-400'
                  : 'bg-[#D4AF37]/15 text-[#F3E5AB]'
              }`}
            >
              {order.type === 'BUY' ? (
                <ArrowDownLeft className="w-5 h-5" />
              ) : (
                <ArrowUpRight className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-sm font-bold text-white">
                  {order.type === 'BUY' ? 'Buy INR' : 'Sell / Payout'}
                </span>
                <StatusBadge status={order.status} appealStatus={order.appealStatus} />
                {order.isLateSubmission && <LateSubmissionBadge />}
              </div>
              <p className="text-[11px] font-mono text-slate-400 mt-0.5 truncate">
                ID: {order.orderId}
              </p>
            </div>
          </div>

          <div className="text-right shrink-0">
            <p className="text-base font-extrabold font-mono text-white tabular-nums">
              {formatINR(order.amount)}
            </p>
            {order.type === 'BUY' && (
              <p className="text-xs font-semibold text-emerald-400 font-mono tabular-nums">
                +{formatINR(order.commissionAmount)} ({order.commissionRate}%)
              </p>
            )}
          </div>
        </div>

        <div className="mt-3 pt-2.5 border-t border-[#D4AF37]/15 flex items-center justify-between text-[11px] text-slate-400 gap-2">
          <span className="tabular-nums">{formatDateTime(order.createdAt)}</span>
          {order.appealStatus === 'pending' || order.status === 'under_appeal' ? (
            <span className="text-amber-300 font-semibold flex items-center gap-1">
              <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
              Appeal Under Review
            </span>
          ) : order.utrNumber ? (
            <span className="font-mono text-slate-200 truncate">UTR: {order.utrNumber}</span>
          ) : order.status === 'expired' || order.status === 'expired_locked' ? (
            <span className="text-rose-400 font-semibold">10-min timer expired</span>
          ) : isSellType && order.status === 'pending' && order.isEscrowHeld ? (
            <span className="text-[#F3E5AB] font-semibold">Live in Market Pool</span>
          ) : isSellType &&
            (order.status === 'rejected' || order.status === 'cancelled') &&
            order.isEscrowHeld ? (
            <span className="text-emerald-400 font-semibold">Refunded to Wallet</span>
          ) : (
            <span>Tap to view details</span>
          )}
        </div>
      </button>

      {isSellerCancellable && (
        <div className="px-4 pb-3.5 pt-0">
          <button
            type="button"
            disabled={isCancelling}
            onClick={() => onCancelSellOrder(order)}
            className="w-full min-h-[40px] px-3 rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 disabled:opacity-60 text-rose-400 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <XCircle className="w-3.5 h-3.5" />
            {isCancelling ? 'Cancelling & Refunding...' : 'Cancel Order & Refund Balance'}
          </button>
        </div>
      )}

      {isSellerVerifying && (
        <div className="px-4 pb-3.5 pt-0 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={isReleasing}
            onClick={() =>
              onOpenVerifyReleaseForOrder
                ? onOpenVerifyReleaseForOrder(order)
                : onReleaseEscrowForOrder(order)
            }
            className="flex-1 min-h-[40px] px-3 rounded-full gold-btn disabled:opacity-60 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {isReleasing ? 'Releasing...' : 'Verify & Release'}
          </button>
          <button
            type="button"
            disabled={isReleasing}
            onClick={() => onOpenAppealForOrder(order)}
            className="min-h-[40px] px-3 rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-400 text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            Dispute
          </button>
        </div>
      )}

      {isBuyerWaitingRelease && (
        <div className="px-4 pb-3.5 pt-0">
          <button
            type="button"
            onClick={() => onOpenAppealForOrder(order)}
            className="w-full min-h-[40px] px-3 rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-400 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            Raise Dispute
          </button>
        </div>
      )}

      {(order.status === 'expired' || order.status === 'expired_locked') && order.appealStatus !== 'pending' && (
        <div className="px-4 pb-3.5 pt-0">
          <button
            type="button"
            onClick={() =>
              onOpenExpiredAppeal ? onOpenExpiredAppeal(order) : onSubmitLateProof(order)
            }
            className="w-full min-h-[42px] px-3.5 rounded-full gold-btn text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-md"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            Appeal / Dispute
          </button>
        </div>
      )}

      {(order.appealStatus === 'pending' ||
        (order.status === 'under_appeal' && !isSellerVerifying && !isBuyerWaitingRelease)) && (
        <div className="px-4 pb-3.5 pt-0">
          <div className="w-full py-2.5 px-3 rounded-xl bg-amber-500/10 border border-amber-400/30 text-amber-300 text-xs font-bold inline-flex items-center justify-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
            Appeal Under Review (Held &amp; Investigating)
          </div>
        </div>
      )}
    </div>
  );
});

export const OrdersTab = memo(function OrdersTab({
  orders = [],
  activeMarketOrderIds,
  refreshing,
  releasingOrderId,
  cancellingOrderId,
  hasMoreOrders = false,
  loadingMoreOrders = false,
  initialFilterRequest,
  onRefresh,
  onLoadMoreOrders,
  onSelectOrder,
  onSubmitLateProof,
  onOpenExpiredAppeal,
  onOpenVerifyReleaseForOrder,
  onReleaseEscrowForOrder,
  onOpenAppealForOrder,
  onCancelSellOrder,
}: OrdersTabProps) {
  const [filter, setFilter] = useState<OrderFilterOption>(
    initialFilterRequest?.filter || 'all'
  );

  useEffect(() => {
    if (initialFilterRequest) {
      setFilter(initialFilterRequest.filter);
    }
  }, [initialFilterRequest]);

  const safeOrders = useMemo(() => (Array.isArray(orders) ? orders : []), [orders]);

  const { filtered, expiredCount, actionCount, appealCount } = useMemo(() => {
    const filteredList =
      filter === 'all'
        ? safeOrders
        : filter === 'approved'
          ? safeOrders.filter((order) => order.status === 'approved' || order.status === 'completed')
          : filter === 'under_appeal'
            ? safeOrders.filter(
                (order) => order.status === 'under_appeal' || order.appealStatus === 'pending'
              )
            : filter === 'expired'
              ? safeOrders.filter(
                  (order) => order.status === 'expired' || order.status === 'expired_locked'
                )
              : safeOrders.filter((order) => order.status === filter);

    return {
      filtered: filteredList,
      expiredCount: safeOrders.filter(
        (o) => o.status === 'expired' || o.status === 'expired_locked'
      ).length,
      actionCount: safeOrders.filter((o) => o.status === 'payment_submitted').length,
      appealCount: safeOrders.filter(
        (o) => o.status === 'under_appeal' || o.appealStatus === 'pending'
      ).length,
    };
  }, [safeOrders, filter]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold text-white">Order History</h2>
          <p className="text-xs text-slate-400">
            {safeOrders.length} {safeOrders.length === 1 ? 'order' : 'orders'} recorded
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="min-h-[38px] px-3 rounded-xl glass-card text-xs font-semibold text-slate-300 hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[#F3E5AB]' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Interactive Scrollable Filter Bar */}
      <div className="flex items-center gap-1.5 p-1 glass-card rounded-xl overflow-x-auto">
        {FILTERS.map((item) => {
          const active = filter === item.id;
          const badgeCount =
            item.id === 'expired'
              ? expiredCount
              : item.id === 'payment_submitted'
                ? actionCount
                : item.id === 'under_appeal'
                  ? appealCount
                  : 0;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                active ? 'gold-pill-active' : 'text-slate-400 hover:text-white'
              }`}
            >
              <span>{item.label}</span>
              {badgeCount > 0 && (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold tabular-nums ${
                    active
                      ? 'bg-[#D4AF37]/25 text-[#F3E5AB]'
                      : item.id === 'payment_submitted'
                        ? 'bg-emerald-500/20 text-emerald-400'
                        : 'bg-rose-500/20 text-rose-400'
                  }`}
                >
                  {badgeCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Orders List */}
      {filtered.length === 0 ? (
        <div className="glass-card rounded-2xl px-5 py-12 text-center">
          <div className="w-11 h-11 rounded-2xl glass-inset text-slate-500 flex items-center justify-center mx-auto mb-3">
            <ReceiptText className="w-5 h-5" />
          </div>
          <p className="text-sm font-semibold text-white">No matching orders found</p>
          <p className="text-xs text-slate-400 mt-1">
            {filter === 'expired'
              ? 'Timed-out orders will appear here so you can submit late payment proof.'
              : 'Orders you place or sell will appear here with real-time status updates.'}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((order) => {
            const isSellType = order.type === 'SELL' || order.type === 'sell_inr';
            const isSellerCancellable =
              isSellType &&
              order.status === 'pending' &&
              Boolean(order.marketOrderId && activeMarketOrderIds.has(order.marketOrderId));
            return (
              <OrderHistoryCard
                key={order.orderId}
                order={order}
                isSellerCancellable={isSellerCancellable}
                isCancelling={Boolean(
                  order.marketOrderId && cancellingOrderId === order.marketOrderId
                )}
                isReleasing={Boolean(
                  order.marketOrderId && releasingOrderId === order.marketOrderId
                )}
                onSelectOrder={onSelectOrder}
                onSubmitLateProof={onSubmitLateProof}
                onOpenExpiredAppeal={onOpenExpiredAppeal}
                onOpenVerifyReleaseForOrder={onOpenVerifyReleaseForOrder}
                onReleaseEscrowForOrder={onReleaseEscrowForOrder}
                onOpenAppealForOrder={onOpenAppealForOrder}
                onCancelSellOrder={onCancelSellOrder}
              />
            );
          })}
        </div>
      )}

      {hasMoreOrders && onLoadMoreOrders && (
        <button
          type="button"
          onClick={onLoadMoreOrders}
          disabled={loadingMoreOrders}
          className="w-full min-h-[42px] rounded-xl glass-card hover:border-[#D4AF37]/45 disabled:opacity-60 text-xs font-bold text-[#F3E5AB] inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
        >
          {loadingMoreOrders ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Loading older orders...
            </>
          ) : (
            'Load More Orders'
          )}
        </button>
      )}
    </div>
  );
});
