import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, ShieldAlert, ShieldCheck, X, XCircle } from 'lucide-react';
import type { OrderRecord } from '../types/ipay';
import { fetchMarketOrderProofMedia, fetchOrderProofMedia } from '../lib/database';
import { formatDateTime, formatINR, isValidSafeImageUrl } from '../lib/utils';
import { LateSubmissionBadge, StatusBadge } from './StatusBadge';

interface OrderDetailModalProps {
  order: OrderRecord;
  releasing?: boolean;
  cancelling?: boolean;
  canCancelActiveSell?: boolean;
  onClose: () => void;
  onSubmitLateProof?: (order: OrderRecord) => void;
  onOpenExpiredAppeal?: (order: OrderRecord) => void;
  onOpenVerifyRelease?: (order: OrderRecord) => void;
  onReleaseEscrow?: (order: OrderRecord) => void;
  onOpenAppeal?: (order: OrderRecord) => void;
  onCancelSellOrder?: (order: OrderRecord) => void;
}

export function OrderDetailModal({
  order,
  releasing,
  cancelling,
  canCancelActiveSell,
  onClose,
  onSubmitLateProof,
  onOpenExpiredAppeal,
  onOpenVerifyRelease,
  onReleaseEscrow,
  onOpenAppeal,
  onCancelSellOrder,
}: OrderDetailModalProps) {
  const inlineScreenshot = order.paymentScreenshot || order.proofImageBase64 || '';
  const [lazyScreenshot, setLazyScreenshot] = useState('');
  const [loadingProof, setLoadingProof] = useState(false);

  useEffect(() => {
    setLazyScreenshot('');
    if (inlineScreenshot) {
      setLoadingProof(false);
      return;
    }
    const mightHaveProof = Boolean(
      order.hasProof ||
        order.status === 'payment_submitted' ||
        order.isLateSubmission ||
        order.appealStatus === 'pending'
    );
    if (!mightHaveProof) {
      setLoadingProof(false);
      return;
    }
    let active = true;
    setLoadingProof(true);
    fetchOrderProofMedia(order.orderId)
      .then(async (media) => {
        let resolved = media.paymentScreenshot || media.proofImageBase64 || media.appealProof || '';
        if (!resolved && order.marketOrderId) {
          const marketMedia = await fetchMarketOrderProofMedia(order.marketOrderId).catch(() => null);
          resolved = marketMedia?.paymentScreenshot || marketMedia?.proofImageBase64 || '';
        }
        if (active && resolved) {
          setLazyScreenshot(resolved);
        }
      })
      .catch(() => {
        // Ignore non-fatal proof fetch error
      })
      .finally(() => {
        if (active) setLoadingProof(false);
      });
    return () => {
      active = false;
    };
  }, [
    order.orderId,
    order.marketOrderId,
    order.hasProof,
    order.status,
    order.isLateSubmission,
    order.appealStatus,
    inlineScreenshot,
  ]);

  const screenshot = inlineScreenshot || lazyScreenshot;
  const isSellType = order.type === 'SELL' || order.type === 'sell_inr';
  const canSellerRelease =
    isSellType &&
    order.status === 'payment_submitted' &&
    Boolean(order.marketOrderId) &&
    Boolean(onOpenVerifyRelease || onReleaseEscrow);
  const canFileAppeal =
    order.status === 'payment_submitted' &&
    Boolean(order.marketOrderId) &&
    Boolean(onOpenAppeal);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center">
      <div className="w-full max-w-md glass-modal rounded-t-3xl sm:rounded-2xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-white">
              {order.type === 'BUY' ? 'Verified Buy Order' : 'Direct Payout Order'}
            </h3>
            <p className="text-xs font-mono text-slate-400 mt-0.5">{order.orderId}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
            aria-label="Close order details"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-5 space-y-4">
          <div className="flex items-center justify-between glass-card rounded-2xl p-4 gap-3">
            <div>
              <p className="text-xs text-slate-400">Order Amount</p>
              <p className="text-2xl font-extrabold text-white font-mono tabular-nums mt-0.5">
                {formatINR(order.amount)}
              </p>
            </div>
            <div className="flex flex-col items-end gap-1.5">
              <StatusBadge status={order.status} appealStatus={order.appealStatus} />
              {order.isLateSubmission && <LateSubmissionBadge />}
            </div>
          </div>

          {(order.appealStatus === 'pending' || order.status === 'under_appeal') && (
            <div className="rounded-xl bg-amber-500/12 border border-amber-400/40 p-3.5 flex items-start gap-2.5 text-xs text-amber-200">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <div>
                <p className="font-bold text-amber-300">Appeal Under Review</p>
                <p className="mt-0.5 text-slate-300">
                  {order.appealReason ||
                    'This order appeal is currently under review by our support team. Funds remain held safely until resolution.'}
                </p>
                {order.appealedAt && (
                  <p className="text-[11px] text-slate-400 mt-1">
                    Appealed: {formatDateTime(order.appealedAt)}
                  </p>
                )}
              </div>
            </div>
          )}

          {(order.status === 'expired' || order.status === 'expired_locked') && order.appealStatus !== 'pending' && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-400/40 p-3.5 space-y-3">
              <div className="flex items-start gap-2 text-xs text-rose-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                <p>
                  This order expired because proof was not submitted within the 10-minute window.
                  If you already transferred funds, submit your 12-digit UTR and payment screenshot for admin review.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  onOpenExpiredAppeal
                    ? onOpenExpiredAppeal(order)
                    : onSubmitLateProof?.(order)
                }
                className="w-full min-h-[42px] rounded-full gold-btn text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-md"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                Appeal / Dispute
              </button>
            </div>
          )}

          <div className="divide-y divide-white/10 text-sm glass-card rounded-2xl px-4">
            <div className="py-3 flex items-center justify-between">
              <span className="text-slate-400">Order Type</span>
              <span className="font-semibold text-white">{order.type}</span>
            </div>
            {order.type === 'BUY' ? (
              <>
                <div className="py-3 flex items-center justify-between">
                  <span className="text-slate-400">Income ({order.commissionRate}%)</span>
                  <span className="font-semibold text-emerald-400 font-mono tabular-nums">
                    +{formatINR(order.commissionAmount)}
                  </span>
                </div>
                <div className="py-3 flex items-center justify-between">
                  <span className="text-slate-400">Total Credit</span>
                  <span className="font-bold text-[#F3E5AB] font-mono tabular-nums">
                    {formatINR(order.totalPayout)}
                  </span>
                </div>
                {order.sellerName && (
                  <div className="py-3 flex items-center justify-between">
                    <span className="text-slate-400">Seller</span>
                    <span className="font-semibold text-white">{order.sellerName}</span>
                  </div>
                )}
                {order.payerUpiId && (
                  <div className="py-3 flex items-center justify-between">
                    <span className="text-slate-400">Paid From UPI</span>
                    <span className="font-mono font-semibold text-emerald-400">
                      {order.payerUpiId}
                    </span>
                  </div>
                )}
                <div className="py-3 flex items-center justify-between">
                  <span className="text-slate-400">UTR / Ref Number</span>
                  <span className="font-mono font-semibold text-white">
                    {order.utrNumber || '—'}
                  </span>
                </div>
              </>
            ) : (
              <>
                {order.marketOrderId && (
                  <div className="py-3 flex items-center justify-between">
                    <span className="text-slate-400">Market Order ID</span>
                    <span className="font-mono font-semibold text-white">
                      {order.marketOrderId}
                    </span>
                  </div>
                )}
                {order.buyerName && (
                  <div className="py-3 flex items-center justify-between">
                    <span className="text-slate-400">Matched Buyer</span>
                    <span className="font-semibold text-white">{order.buyerName}</span>
                  </div>
                )}
                {order.payoutDetails && (
                  <div className="py-3 flex items-center justify-between gap-3">
                    <span className="text-slate-400 shrink-0">Payout Account</span>
                    <span className="font-mono text-xs font-semibold text-white text-right truncate">
                      {order.payoutDetails}
                    </span>
                  </div>
                )}
                {order.utrNumber && (
                  <div className="py-3 flex items-center justify-between">
                    <span className="text-slate-400">Buyer UTR Received</span>
                    <span className="font-mono font-semibold text-[#F3E5AB]">
                      {order.utrNumber}
                    </span>
                  </div>
                )}
              </>
            )}
            <div className="py-3 flex items-center justify-between">
              <span className="text-slate-400">Created At</span>
              <span className="font-medium text-white tabular-nums">
                {formatDateTime(order.createdAt)}
              </span>
            </div>
            {order.paymentSubmittedAt && (
              <div className="py-3 flex items-center justify-between">
                <span className="text-slate-400">Payment Submitted</span>
                <span className="font-medium text-emerald-400 tabular-nums">
                  {formatDateTime(order.paymentSubmittedAt)}
                </span>
              </div>
            )}
            {order.lateSubmittedAt && (
              <div className="py-3 flex items-center justify-between">
                <span className="text-slate-400">Late Proof Submitted</span>
                <span className="font-medium text-[#F3E5AB] tabular-nums">
                  {formatDateTime(order.lateSubmittedAt)}
                </span>
              </div>
            )}
          </div>

          {loadingProof ? (
            <div className="rounded-xl glass-card p-5 flex items-center justify-center gap-2 text-xs text-slate-300">
              <Loader2 className="w-4 h-4 animate-spin text-[#F3E5AB]" />
              Loading payment screenshot...
            </div>
          ) : (
            screenshot &&
            isValidSafeImageUrl(screenshot) && (
              <div>
                <p className="text-xs font-semibold text-slate-300 mb-2">Payment Screenshot Proof</p>
                <div className="rounded-xl glass-card p-2">
                  <img
                    src={screenshot}
                    alt="Payment screenshot"
                    referrerPolicy="no-referrer"
                    className="w-full max-h-64 object-contain rounded-lg bg-white"
                  />
                </div>
              </div>
            )
          )}

          {(canSellerRelease || canFileAppeal || (canCancelActiveSell && onCancelSellOrder)) && (
            <div className="space-y-2 pt-1">
              {canCancelActiveSell && onCancelSellOrder && (
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={() => onCancelSellOrder(order)}
                  className="w-full min-h-[44px] rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 disabled:opacity-60 text-rose-400 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <XCircle className="w-4 h-4" />
                  {cancelling ? 'Cancelling & Refunding...' : 'Cancel Order & Refund Balance'}
                </button>
              )}
              {canSellerRelease && (
                <button
                  type="button"
                  disabled={releasing}
                  onClick={() =>
                    onOpenVerifyRelease ? onOpenVerifyRelease(order) : onReleaseEscrow?.(order)
                  }
                  className="w-full min-h-[46px] rounded-full gold-btn disabled:opacity-60 text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4" />
                  {releasing ? 'Releasing Balance...' : 'Verify & Release'}
                </button>
              )}
              {canFileAppeal && (
                <button
                  type="button"
                  disabled={releasing}
                  onClick={() => onOpenAppeal?.(order)}
                  className="w-full min-h-[44px] rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-400 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ShieldAlert className="w-4 h-4" />
                  Raise Dispute
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
