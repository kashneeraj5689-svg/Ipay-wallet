import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  Image as ImageIcon,
  CheckCircle2,
  XCircle,
  Loader2,
  X,
  QrCode,
  Copy,
  Eye,
  CreditCard,
  Building2,
} from 'lucide-react';
import type {
  BankAccount,
  OrderRecord,
  OrderStatus,
  OrderType,
  PaymentMethodBank,
  PaymentMethodUpi,
  UserPaymentMethods,
} from '../../types/ipay';
import {
  adminCancelOrder,
  adminCompleteOrder,
  approveOrder,
  fetchMarketOrderProofMedia,
  fetchOrderProofMedia,
  rejectOrder,
} from '../../lib/database';
import { copyText, formatDateTime, formatINR, isValidSafeImageUrl } from '../../lib/utils';
import { LateSubmissionBadge, StatusBadge } from '../StatusBadge';
import { useToast } from '../Toast';
import { AdminScreenshotLightbox } from './AdminScreenshotLightbox';

interface AdminOrdersProps {
  orders: OrderRecord[];
  bankAccounts: Record<string, BankAccount>;
  paymentMethodsMap?: Record<string, UserPaymentMethods>;
  hasMoreOrders?: boolean;
  loadingMoreOrders?: boolean;
  onLoadMoreOrders?: () => void;
  onUpdated: () => Promise<void>;
}

function resolveUserMethods(
  uid: string,
  paymentMethodsMap: Record<string, UserPaymentMethods>,
  bankAccounts: Record<string, BankAccount>
): UserPaymentMethods {
  const cached = paymentMethodsMap[uid];
  const legacy = bankAccounts[uid];

  const upiMap = new Map<string, PaymentMethodUpi>();
  const pushUpi = (item: PaymentMethodUpi) => {
    const key = (item.upiId || '').trim().toLowerCase();
    if (!key) return;
    const prev = upiMap.get(key);
    if (!prev) {
      upiMap.set(key, item);
    } else if (!prev.qrBase64 && item.qrBase64) {
      upiMap.set(key, { ...prev, qrBase64: item.qrBase64 });
    }
  };

  if (cached?.upi) cached.upi.forEach(pushUpi);
  if (legacy) {
    if (Array.isArray(legacy.upiAccounts) && legacy.upiAccounts.length > 0) {
      legacy.upiAccounts.forEach((item) => {
        if (!item?.upiId) return;
        pushUpi({
          id: item.id || item.upiId,
          type: 'upi',
          upiApp: item.upiProvider || 'upi',
          holderName: item.holderName || legacy.accountHolder || '',
          upiId: item.upiId,
          qrBase64: item.userQrBase64 || '',
          isAvailable: item.enabled !== false,
          createdAt: Number(item.createdAt || 0),
        });
      });
    } else if (legacy.upiId) {
      pushUpi({
        id: legacy.upiId,
        type: 'upi',
        upiApp: legacy.upiProvider || 'upi',
        holderName: legacy.accountHolder || '',
        upiId: legacy.upiId,
        qrBase64: legacy.userQrBase64 || '',
        isAvailable: true,
        createdAt: 0,
      });
    }
  }

  const bankMap = new Map<string, PaymentMethodBank>();
  const pushBank = (item: PaymentMethodBank) => {
    const key = (item.accountNumber || '').trim();
    if (!key) return;
    if (!bankMap.has(key)) bankMap.set(key, item);
  };

  if (cached?.bank) cached.bank.forEach(pushBank);
  if (legacy && legacy.accountNumber) {
    pushBank({
      id: legacy.accountNumber,
      type: 'bank',
      accountHolder: legacy.accountHolder || '',
      bankName: legacy.bankName || '',
      accountNumber: legacy.accountNumber,
      ifsc: legacy.ifsc || '',
      isAvailable: true,
      createdAt: 0,
    });
  }

  return {
    upi: Array.from(upiMap.values()),
    bank: Array.from(bankMap.values()),
  };
}

const isActionableStatus = (status: OrderStatus) =>
  status === 'pending' || status === 'payment_submitted';

interface QrModalPayload {
  order: OrderRecord;
  upiId: string;
  holderName?: string;
  qrUrl: string;
  bankSummary?: string;
}

interface AdminOrderCardProps {
  order: OrderRecord;
  methods: UserPaymentMethods;
  busy: boolean;
  hasAnyProcessing: boolean;
  onCopy: (value: string, label: string) => void;
  onOpenProof: (order: OrderRecord) => void;
  onInspect: (order: OrderRecord) => void;
  onOpenQr: (payload: QrModalPayload) => void;
  onApprove: (order: OrderRecord) => void;
  onReject: (order: OrderRecord) => void;
  onComplete: (order: OrderRecord) => void;
  onCancel: (order: OrderRecord) => void;
}

const AdminOrderCard = memo(function AdminOrderCard({
  order,
  methods,
  busy,
  hasAnyProcessing,
  onCopy,
  onOpenProof,
  onInspect,
  onOpenQr,
  onApprove,
  onReject,
  onComplete,
  onCancel,
}: AdminOrderCardProps) {
  const primaryUpi = order.payerUpiId || methods.upi[0]?.upiId || '';
  const primaryBank = methods.bank[0];
  const primaryQrUpi = methods.upi.find((u) => u.qrBase64 && isValidSafeImageUrl(u.qrBase64));
  const hasOrderProof = Boolean(
    order.hasProof ||
      isValidSafeImageUrl(order.proofImageBase64) ||
      isValidSafeImageUrl(order.paymentScreenshot)
  );

  return (
    <article className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/20 p-4 space-y-3.5 shadow-[0_6px_24px_-12px_rgba(0,0,0,0.75)]">
      {/* Header: User, Type & Status */}
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm font-bold text-white truncate">{order.userName}</h3>
            <span
              className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase border shrink-0 ${
                order.type === 'BUY'
                  ? 'bg-[#D4AF37]/15 text-[#F3E5AB] border-[#D4AF37]/35'
                  : 'bg-sky-500/12 text-sky-300 border-sky-400/30'
              }`}
            >
              {order.type === 'sell_inr' ? 'SELL INR' : order.type}
            </span>
            {order.sellerOrderId && (
              <span className="text-[10px] font-bold text-[#E5C158] bg-[#D4AF37]/10 px-1.5 py-0.5 rounded">
                P2P
              </span>
            )}
          </div>
          <p className="text-xs font-mono text-slate-300 mt-0.5">{order.userMobile}</p>
          <p className="text-[11px] font-mono text-slate-500 mt-0.5 break-all">
            {order.orderId} · {formatDateTime(order.createdAt)}
          </p>
        </div>

        <div className="flex flex-col items-end gap-1 shrink-0">
          <StatusBadge status={order.status} appealStatus={order.appealStatus} />
          {order.isLateSubmission && <LateSubmissionBadge />}
        </div>
      </div>

      {/* Amounts Grid */}
      <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#0B0D12]/80 border border-white/6 p-3">
        <div className="min-w-0">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            Amount
          </p>
          <p className="text-sm font-extrabold font-mono text-white tabular-nums mt-0.5 truncate">
            {formatINR(order.amount)}
          </p>
        </div>
        <div className="min-w-0">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            Reward
          </p>
          <p className="text-xs sm:text-sm font-bold font-mono text-emerald-400 tabular-nums mt-0.5 truncate">
            {order.type === 'BUY' ? `+${formatINR(order.commissionAmount)}` : '0%'}
          </p>
        </div>
        <div className="min-w-0 text-right">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            Payout
          </p>
          <p className="text-sm font-extrabold font-mono text-[#F3E5AB] tabular-nums mt-0.5 truncate">
            {formatINR(order.totalPayout)}
          </p>
        </div>
      </div>

      {/* Key Payment Details: UTR, UPI, Bank, Proof */}
      <div className="space-y-2 text-xs">
        {order.utrNumber && (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-[#0B0D12]/60 border border-white/6 px-3 py-2">
            <div className="min-w-0">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
                12-Digit UTR / Ref
              </span>
              <span className="font-mono font-bold text-white break-all">{order.utrNumber}</span>
            </div>
            <button
              type="button"
              onClick={() => onCopy(order.utrNumber, 'UTR')}
              className="min-h-[32px] px-2.5 rounded-lg bg-[#D4AF37]/15 hover:bg-[#D4AF37]/25 border border-[#D4AF37]/30 text-[#F3E5AB] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Copy className="w-3 h-3" />
              Copy
            </button>
          </div>
        )}

        {primaryUpi ? (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-[#0B0D12]/60 border border-white/6 px-3 py-2">
            <div className="min-w-0">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
                {order.type === 'BUY' ? 'User UPI ID' : 'Payout UPI ID'}
                {methods.upi.length > 1 ? ` (+${methods.upi.length - 1} more)` : ''}
              </span>
              <span className="font-mono font-semibold text-[#E5C158] break-all">{primaryUpi}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onCopy(primaryUpi, 'UPI ID')}
                className="min-h-[32px] px-2.5 rounded-lg bg-[#D4AF37]/15 hover:bg-[#D4AF37]/25 border border-[#D4AF37]/30 text-[#F3E5AB] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
              {primaryQrUpi && order.type !== 'BUY' && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenQr({
                      order,
                      upiId: primaryQrUpi.upiId,
                      holderName: primaryQrUpi.holderName,
                      qrUrl: primaryQrUpi.qrBase64 || '',
                      bankSummary: primaryBank
                        ? `${primaryBank.bankName} · A/C ${primaryBank.accountNumber} · ${primaryBank.ifsc}`
                        : undefined,
                    })
                  }
                  className="min-h-[32px] px-2.5 rounded-lg bg-white/8 hover:bg-white/14 border border-white/12 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <QrCode className="w-3.5 h-3.5 text-[#E5C158]" />
                  QR
                </button>
              )}
            </div>
          </div>
        ) : (
          order.type !== 'BUY' && (
            <div className="rounded-xl bg-[#0B0D12]/60 border border-white/6 px-3 py-2 text-[11px] text-slate-400">
              No UPI Linked
            </div>
          )
        )}

        {order.type !== 'BUY' && (order.payoutDetails || primaryBank) && (
          <div className="rounded-xl bg-[#0B0D12]/50 border border-white/5 px-3 py-2 space-y-0.5 text-[11px]">
            {order.payoutDetails && (
              <p className="font-semibold text-slate-200 break-words">{order.payoutDetails}</p>
            )}
            {primaryBank && (
              <p className="font-mono text-slate-400 break-all">
                {primaryBank.bankName} · A/C {primaryBank.accountNumber} · {primaryBank.ifsc}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Bottom Action Bar */}
      <div className="pt-2 border-t border-white/8 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onInspect(order)}
          className="flex-1 min-w-[92px] min-h-[40px] px-3 rounded-xl bg-white/8 hover:bg-white/14 border border-white/12 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5 text-[#E5C158]" />
          Inspect
        </button>

        {hasOrderProof && (
          <button
            type="button"
            onClick={() => onOpenProof(order)}
            className="flex-1 min-w-[92px] min-h-[40px] px-3 rounded-xl bg-[#D4AF37]/14 hover:bg-[#D4AF37]/24 border border-[#D4AF37]/35 text-[#F3E5AB] text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <ImageIcon className="w-3.5 h-3.5 text-[#E5C158]" />
            Proof
          </button>
        )}

        {isActionableStatus(order.status) ? (
          <div className="w-full grid grid-cols-3 gap-2">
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
              {order.status === 'payment_submitted' ? 'Approve & Release' : 'Approve'}
            </button>
            <button
              type="button"
              disabled={busy || hasAnyProcessing}
              onClick={() => onReject(order)}
              className="min-h-[42px] px-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 disabled:opacity-50 disabled:cursor-not-allowed text-rose-300 text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" />
              Reject
            </button>
            <button
              type="button"
              disabled={busy || hasAnyProcessing}
              onClick={() => onCancel(order)}
              className="col-span-3 min-h-[38px] px-3 rounded-xl bg-amber-500/12 hover:bg-amber-500/22 border border-amber-400/30 disabled:opacity-50 disabled:cursor-not-allowed text-amber-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              Cancel Order (Refund Escrow)
            </button>
          </div>
        ) : order.status === 'approved' ? (
          <button
            type="button"
            disabled={busy || hasAnyProcessing}
            onClick={() => onComplete(order)}
            className="w-full min-h-[42px] px-3 rounded-xl bg-emerald-500/18 hover:bg-emerald-500/28 border border-emerald-400/35 disabled:opacity-50 text-emerald-300 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            Mark Complete
          </button>
        ) : order.status === 'under_appeal' ? (
          <span className="w-full text-center text-[11px] text-rose-300 font-semibold py-1">
            Resolve in Appeals Tab
          </span>
        ) : null}
      </div>
    </article>
  );
});

export const AdminOrders = memo(function AdminOrders({
  orders = [],
  bankAccounts = {},
  paymentMethodsMap = {},
  hasMoreOrders = false,
  loadingMoreOrders = false,
  onLoadMoreOrders,
  onUpdated,
}: AdminOrdersProps) {
  const { showToast } = useToast();
  const safeOrders = useMemo(() => (Array.isArray(orders) ? orders : []), [orders]);
  const safeBankAccounts = useMemo(
    () => (bankAccounts && typeof bankAccounts === 'object' ? bankAccounts : {}),
    [bankAccounts]
  );
  const safePaymentMethods = useMemo(
    () => (paymentMethodsMap && typeof paymentMethodsMap === 'object' ? paymentMethodsMap : {}),
    [paymentMethodsMap]
  );

  const [statusFilter, setStatusFilter] = useState<'all' | OrderStatus>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | OrderType>('all');
  const [search, setSearch] = useState('');
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [proofOrder, setProofOrder] = useState<OrderRecord | null>(null);
  const [inspectOrder, setInspectOrder] = useState<OrderRecord | null>(null);
  const [lazyProofUrl, setLazyProofUrl] = useState('');
  const [loadingProof, setLoadingProof] = useState(false);
  const [inspectLightboxOpen, setInspectLightboxOpen] = useState(false);
  const [userQrModal, setUserQrModal] = useState<QrModalPayload | null>(null);

  const activeMediaOrder = proofOrder || inspectOrder;

  useEffect(() => {
    setInspectLightboxOpen(false);
  }, [inspectOrder?.orderId]);

  useEffect(() => {
    setLazyProofUrl('');
    if (!activeMediaOrder) {
      setLoadingProof(false);
      return;
    }
    const inlineProof = isValidSafeImageUrl(activeMediaOrder.proofImageBase64)
      ? activeMediaOrder.proofImageBase64
      : isValidSafeImageUrl(activeMediaOrder.paymentScreenshot)
        ? activeMediaOrder.paymentScreenshot
        : '';
    if (inlineProof) {
      setLoadingProof(false);
      return;
    }
    if (!activeMediaOrder.hasProof && activeMediaOrder.type !== 'BUY') {
      setLoadingProof(false);
      return;
    }
    let active = true;
    setLoadingProof(true);
    fetchOrderProofMedia(activeMediaOrder.orderId)
      .then(async (media) => {
        let resolved =
          media.proofImageBase64 || media.paymentScreenshot || media.appealProof || '';
        if (!resolved && activeMediaOrder.marketOrderId) {
          const marketMedia = await fetchMarketOrderProofMedia(activeMediaOrder.marketOrderId);
          resolved = marketMedia.proofImageBase64 || marketMedia.paymentScreenshot || '';
        }
        if (active && resolved) {
          setLazyProofUrl(resolved);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingProof(false);
      });
    return () => {
      active = false;
    };
  }, [activeMediaOrder]);

  const handleCopy = useCallback(
    async (value: string, label: string) => {
      if (!value) return;
      const ok = await copyText(value);
      showToast(
        ok ? `Copied ${label}: ${value}` : `Could not copy ${label}`,
        ok ? 'success' : 'error'
      );
    },
    [showToast]
  );

  const filteredWithMethods = useMemo(() => {
    const q = search.trim().toLowerCase();
    const result: Array<{ order: OrderRecord; methods: UserPaymentMethods }> = [];
    for (const order of safeOrders) {
      if (statusFilter !== 'all' && order.status !== statusFilter) continue;
      if (typeFilter !== 'all' && order.type !== typeFilter) continue;
      const methods = resolveUserMethods(order.uid, safePaymentMethods, safeBankAccounts);
      if (q) {
        const linkedUpiMatch = methods.upi.some((u) => (u.upiId || '').toLowerCase().includes(q));
        const matches =
          (order.orderId || '').toLowerCase().includes(q) ||
          (order.userName || '').toLowerCase().includes(q) ||
          (order.userMobile || '').includes(q) ||
          (order.utrNumber || '').toLowerCase().includes(q) ||
          (order.payerUpiId || '').toLowerCase().includes(q) ||
          (order.payoutDetails || '').toLowerCase().includes(q) ||
          linkedUpiMatch;
        if (!matches) continue;
      }
      result.push({ order, methods });
    }
    return result;
  }, [safeOrders, statusFilter, typeFilter, search, safePaymentMethods, safeBankAccounts]);

  const handleApprove = useCallback(
    async (order: OrderRecord) => {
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
        console.error('Admin approveOrder failed:', err);
        showToast(err instanceof Error ? err.message : 'Approval failed.', 'error');
      } finally {
        setProcessingId(null);
      }
    },
    [processingId, onUpdated, showToast]
  );

  const handleReject = useCallback(
    async (order: OrderRecord) => {
      if (processingId !== null || !isActionableStatus(order.status)) return;
      setProcessingId(order.orderId);
      try {
        await rejectOrder(order.orderId);
        const refundedSeller =
          ((order.type === 'SELL' || order.type === 'sell_inr') && order.isEscrowHeld) ||
          (order.type === 'BUY' && Boolean(order.sellerOrderId));
        showToast(
          refundedSeller
            ? `Order ${order.orderId} rejected and held amount refunded to Seller.`
            : `Order ${order.orderId} marked as rejected.`,
          'info'
        );
        await onUpdated();
      } catch (err) {
        console.error('Admin rejectOrder failed:', err);
        showToast(err instanceof Error ? err.message : 'Rejection failed.', 'error');
      } finally {
        setProcessingId(null);
      }
    },
    [processingId, onUpdated, showToast]
  );

  const handleComplete = useCallback(
    async (order: OrderRecord) => {
      if (processingId !== null) return;
      setProcessingId(order.orderId);
      try {
        await adminCompleteOrder(order.orderId);
        showToast(`Order ${order.orderId} marked as completed.`, 'success');
        await onUpdated();
      } catch (err) {
        console.error('Admin adminCompleteOrder failed:', err);
        showToast(err instanceof Error ? err.message : 'Could not complete order.', 'error');
      } finally {
        setProcessingId(null);
      }
    },
    [processingId, onUpdated, showToast]
  );

  const handleCancel = useCallback(
    async (order: OrderRecord) => {
      if (processingId !== null || !isActionableStatus(order.status)) return;
      setProcessingId(order.orderId);
      try {
        await adminCancelOrder(order.orderId);
        const refundedSeller =
          ((order.type === 'SELL' || order.type === 'sell_inr') && order.isEscrowHeld) ||
          (order.type === 'BUY' && Boolean(order.sellerOrderId));
        showToast(
          refundedSeller
            ? `Order ${order.orderId} cancelled and held escrow refunded to Seller.`
            : `Order ${order.orderId} cancelled.`,
          'info'
        );
        await onUpdated();
      } catch (err) {
        console.error('Admin adminCancelOrder failed:', err);
        showToast(err instanceof Error ? err.message : 'Cancellation failed.', 'error');
      } finally {
        setProcessingId(null);
      }
    },
    [processingId, onUpdated, showToast]
  );

  const inspectMethods = useMemo(
    () =>
      inspectOrder
        ? resolveUserMethods(inspectOrder.uid, safePaymentMethods, safeBankAccounts)
        : { upi: [], bank: [] },
    [inspectOrder, safePaymentMethods, safeBankAccounts]
  );

  const resolvedProofUrl =
    (proofOrder &&
      (isValidSafeImageUrl(proofOrder.proofImageBase64)
        ? proofOrder.proofImageBase64
        : isValidSafeImageUrl(proofOrder.paymentScreenshot)
          ? proofOrder.paymentScreenshot
          : '')) ||
    (inspectOrder &&
      (isValidSafeImageUrl(inspectOrder.proofImageBase64)
        ? inspectOrder.proofImageBase64
        : isValidSafeImageUrl(inspectOrder.paymentScreenshot)
          ? inspectOrder.paymentScreenshot
          : '')) ||
    lazyProofUrl;

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
            Live Orders
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
            Verify UTR proofs, UPI IDs &amp; settle payouts
          </p>
        </div>
        <span className="text-xs font-mono font-bold text-[#F3E5AB] bg-[#12151E] border border-[#D4AF37]/25 px-2.5 py-1 rounded-lg tabular-nums shrink-0">
          {filteredWithMethods.length}
        </span>
      </div>

      {/* Filters & Search */}
      <div className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/20 p-3 space-y-2.5">
        <div className="relative w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, mobile, UTR, UPI, ID..."
            className="w-full min-h-[42px] pl-9 pr-3.5 rounded-xl border border-[#D4AF37]/20 bg-[#0B0D12] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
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
              className={`min-h-[34px] px-3 rounded-lg text-[11px] font-bold capitalize transition-colors cursor-pointer whitespace-nowrap shrink-0 border ${
                statusFilter === st
                  ? 'bg-[#D4AF37]/20 border-[#D4AF37]/60 text-[#F3E5AB]'
                  : 'bg-[#0B0D12] border-white/8 text-slate-400 hover:text-white'
              }`}
            >
              {st.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          {(['all', 'BUY', 'SELL', 'sell_inr'] as const).map((tp) => (
            <button
              key={tp}
              type="button"
              onClick={() => setTypeFilter(tp)}
              className={`min-h-[34px] px-2 rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap border ${
                typeFilter === tp
                  ? 'bg-[#E5C158] border-[#E5C158] text-[#0B0D12]'
                  : 'bg-[#0B0D12] border-white/8 text-slate-400 hover:text-white'
              }`}
            >
              {tp === 'all' ? 'All' : tp === 'sell_inr' ? 'Sell INR' : tp}
            </button>
          ))}
        </div>
      </div>

      {/* Orders Card List */}
      {filteredWithMethods.length === 0 ? (
        <div className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/15 px-5 py-12 text-center text-xs sm:text-sm text-slate-400">
          No matching orders found.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredWithMethods.map(({ order, methods }) => (
            <AdminOrderCard
              key={order.orderId}
              order={order}
              methods={methods}
              busy={processingId === order.orderId}
              hasAnyProcessing={processingId !== null}
              onCopy={handleCopy}
              onOpenProof={setProofOrder}
              onInspect={setInspectOrder}
              onOpenQr={setUserQrModal}
              onApprove={handleApprove}
              onReject={handleReject}
              onComplete={handleComplete}
              onCancel={handleCancel}
            />
          ))}
        </div>
      )}

      {hasMoreOrders && onLoadMoreOrders && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={onLoadMoreOrders}
            disabled={loadingMoreOrders}
            className="min-h-[42px] px-5 rounded-xl bg-[#12151E] hover:bg-[#191D29] border border-[#D4AF37]/30 disabled:opacity-60 text-xs font-bold text-[#F3E5AB] inline-flex items-center gap-2 cursor-pointer"
          >
            {loadingMoreOrders ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E5C158]" />
                Loading older orders...
              </>
            ) : (
              'Load More Orders'
            )}
          </button>
        </div>
      )}

      {/* Inspect Order + User Linked UPI & Bank Modal */}
      {inspectOrder && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-xl bg-[#12151E] rounded-2xl border border-[#D4AF37]/30 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col text-white">
            <div className="px-4 sm:px-5 py-3.5 border-b border-white/10 flex items-center justify-between gap-2 bg-[#0B0D12] shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold text-[#F3E5AB]">
                  Order &amp; Payout Details
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5 font-mono truncate">
                  {inspectOrder.orderId} · {inspectOrder.userName} ({inspectOrder.userMobile})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectOrder(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-white/8 hover:bg-white/15 flex items-center justify-center text-slate-200 cursor-pointer shrink-0"
                aria-label="Close inspect modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-3.5 text-xs">
              <div className="rounded-xl bg-[#0B0D12]/80 border border-white/8 p-3.5 grid grid-cols-3 gap-2.5">
                <div>
                  <p className="text-slate-400 text-[10px] uppercase">Type</p>
                  <p className="font-bold text-white mt-0.5">
                    {inspectOrder.type === 'sell_inr' ? 'SELL INR' : inspectOrder.type}
                  </p>
                </div>
                <div>
                  <p className="text-slate-400 text-[10px] uppercase">Amount</p>
                  <p className="font-bold font-mono text-white mt-0.5">
                    {formatINR(inspectOrder.amount)}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-slate-400 text-[10px] uppercase">Payout</p>
                  <p className="font-bold font-mono text-emerald-400 mt-0.5">
                    {formatINR(inspectOrder.totalPayout)}
                  </p>
                </div>
                {inspectOrder.utrNumber && (
                  <div className="col-span-3 flex items-center justify-between gap-2 pt-2.5 border-t border-white/8">
                    <span className="font-mono text-white break-all">
                      <strong className="text-slate-400">UTR:</strong> {inspectOrder.utrNumber}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(inspectOrder.utrNumber, 'UTR')}
                      className="min-h-[30px] px-2.5 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-[#F3E5AB] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Copy className="w-3 h-3" />
                      Copy
                    </button>
                  </div>
                )}
                {(inspectOrder.payerUpiId || inspectOrder.payoutDetails) && (
                  <div className="col-span-3 pt-2.5 border-t border-white/8 space-y-1">
                    <p className="text-slate-400 text-[10px] uppercase">Selected Payout</p>
                    {inspectOrder.payoutDetails && (
                      <p className="font-semibold text-slate-200">{inspectOrder.payoutDetails}</p>
                    )}
                    {inspectOrder.payerUpiId && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-[#E5C158] break-all">
                          {inspectOrder.payerUpiId}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopy(inspectOrder.payerUpiId || '', 'Selected UPI ID')
                          }
                          className="min-h-[30px] px-2.5 rounded-lg bg-[#E5C158] text-[#0B0D12] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                        >
                          <Copy className="w-3 h-3" />
                          Copy
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {(inspectOrder.appealReason || inspectOrder.appealStatus === 'pending') && (
                  <div className="col-span-3 border border-amber-400/35 bg-amber-500/10 rounded-lg p-2.5 space-y-1">
                    <p className="text-amber-300 font-bold text-[11px]">
                      Appeal Status: {inspectOrder.appealStatus || 'Under Review'}
                    </p>
                    {inspectOrder.appealReason && (
                      <p className="text-slate-200 text-xs">{inspectOrder.appealReason}</p>
                    )}
                    {inspectOrder.appealedAt && (
                      <p className="text-[11px] text-slate-400">
                        Appealed: {formatDateTime(inspectOrder.appealedAt)}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Linked UPIs */}
              <div className="rounded-xl bg-[#0B0D12]/60 border border-[#D4AF37]/20 p-3.5 space-y-2">
                <p className="font-bold text-[#F3E5AB] text-[11px] uppercase tracking-wider inline-flex items-center gap-1.5">
                  <CreditCard className="w-3.5 h-3.5 text-[#E5C158]" />
                  Linked UPI ({inspectMethods.upi.length})
                </p>
                {inspectMethods.upi.length === 0 ? (
                  <p className="text-slate-400">No UPI Linked</p>
                ) : (
                  <div className="space-y-2">
                    {inspectMethods.upi.map((upiItem) => (
                      <div
                        key={upiItem.id || upiItem.upiId}
                        className="rounded-xl bg-[#12151E] border border-white/8 p-3 flex flex-col gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-[#E5C158] break-all">
                              {upiItem.upiId}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/15 text-[#F3E5AB] text-[10px] font-bold uppercase">
                              {upiItem.upiApp || 'UPI'}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            Holder: {upiItem.holderName || inspectOrder.userName}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleCopy(upiItem.upiId, 'UPI ID')}
                            className="min-h-[34px] px-3 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-[#F3E5AB] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                            Copy UPI
                          </button>
                          {upiItem.qrBase64 && isValidSafeImageUrl(upiItem.qrBase64) && (
                            <button
                              type="button"
                              onClick={() =>
                                setUserQrModal({
                                  order: inspectOrder,
                                  upiId: upiItem.upiId,
                                  holderName: upiItem.holderName,
                                  qrUrl: upiItem.qrBase64 || '',
                                })
                              }
                              className="min-h-[34px] px-3 rounded-lg bg-white/8 border border-white/12 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <QrCode className="w-3 h-3 text-[#E5C158]" />
                              QR
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Saved Bank Accounts */}
              <div className="rounded-xl bg-[#0B0D12]/60 border border-white/8 p-3.5 space-y-2">
                <p className="font-bold text-slate-200 text-[11px] uppercase tracking-wider inline-flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  Saved Banks ({inspectMethods.bank.length})
                </p>
                {inspectMethods.bank.length === 0 ? (
                  <p className="text-slate-500 italic">No bank account linked.</p>
                ) : (
                  <div className="space-y-2">
                    {inspectMethods.bank.map((b) => (
                      <div
                        key={b.id || b.accountNumber}
                        className="rounded-xl bg-[#12151E] border border-white/8 p-3 space-y-1.5"
                      >
                        <p className="text-slate-200">
                          <strong className="text-slate-400">Holder:</strong> {b.accountHolder}
                        </p>
                        <p className="text-slate-200">
                          <strong className="text-slate-400">Bank:</strong> {b.bankName}
                        </p>
                        <div className="flex items-center justify-between gap-2 font-mono text-white">
                          <span className="break-all">A/C: {b.accountNumber}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopy(b.accountNumber, 'Account Number')}
                            className="px-2 py-1 rounded bg-white/8 text-slate-200 text-[10px] font-sans font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <Copy className="w-2.5 h-2.5" />
                            Copy
                          </button>
                        </div>
                        <div className="flex items-center justify-between gap-2 font-mono text-white">
                          <span>IFSC: {b.ifsc}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopy(b.ifsc, 'IFSC')}
                            className="px-2 py-1 rounded bg-white/8 text-slate-200 text-[10px] font-sans font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <Copy className="w-2.5 h-2.5" />
                            Copy
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {(inspectOrder.hasProof || isValidSafeImageUrl(resolvedProofUrl) || loadingProof) && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-bold text-slate-200 text-[11px] uppercase tracking-wider">
                      Payment Proof
                    </p>
                    {isValidSafeImageUrl(resolvedProofUrl) && (
                      <button
                        type="button"
                        onClick={() => setInspectLightboxOpen(true)}
                        className="text-[11px] font-semibold text-[#E5C158] hover:underline cursor-pointer"
                      >
                        Full Screen
                      </button>
                    )}
                  </div>
                  <div className="flex items-center justify-center rounded-xl border border-white/10 bg-[#0B0D12] p-3">
                    {loadingProof ? (
                      <div className="py-10 flex items-center gap-2 text-xs text-slate-400">
                        <Loader2 className="w-4 h-4 animate-spin text-[#E5C158]" />
                        Loading proof screenshot...
                      </div>
                    ) : isValidSafeImageUrl(resolvedProofUrl) ? (
                      <button
                        type="button"
                        onClick={() => setInspectLightboxOpen(true)}
                        className="group relative rounded-lg overflow-hidden cursor-zoom-in"
                      >
                        <img
                          src={resolvedProofUrl}
                          alt={`Proof for ${inspectOrder.orderId}`}
                          className="max-h-[45vh] w-auto object-contain rounded-lg"
                        />
                        <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 text-white text-[10px] font-semibold">
                          Tap to Zoom
                        </span>
                      </button>
                    ) : (
                      <p className="py-6 text-xs text-slate-500">No proof screenshot available.</p>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="p-3.5 border-t border-white/10 flex flex-wrap items-center justify-end gap-2 bg-[#0B0D12] shrink-0">
              {isActionableStatus(inspectOrder.status) && (
                <>
                  <button
                    type="button"
                    disabled={processingId !== null}
                    onClick={async () => {
                      await handleCancel(inspectOrder);
                      setInspectOrder(null);
                    }}
                    className="min-h-[40px] px-3 rounded-xl bg-amber-500/15 border border-amber-400/35 disabled:opacity-50 text-amber-300 text-xs font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={processingId !== null}
                    onClick={async () => {
                      await handleReject(inspectOrder);
                      setInspectOrder(null);
                    }}
                    className="min-h-[40px] px-3.5 rounded-xl bg-rose-500/15 border border-rose-400/35 disabled:opacity-50 text-rose-300 text-xs font-bold cursor-pointer"
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    disabled={processingId !== null}
                    onClick={async () => {
                      await handleApprove(inspectOrder);
                      setInspectOrder(null);
                    }}
                    className="min-h-[40px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-[#062216] text-xs font-extrabold cursor-pointer"
                  >
                    {inspectOrder.status === 'payment_submitted'
                      ? 'Approve & Release'
                      : 'Approve'}
                  </button>
                </>
              )}
              {inspectOrder.status === 'approved' && (
                <button
                  type="button"
                  disabled={processingId !== null}
                  onClick={async () => {
                    await handleComplete(inspectOrder);
                    setInspectOrder(null);
                  }}
                  className="min-h-[40px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-[#062216] text-xs font-extrabold cursor-pointer"
                >
                  Mark Complete
                </button>
              )}
              <button
                type="button"
                onClick={() => setInspectOrder(null)}
                className="min-h-[40px] px-4 rounded-xl border border-white/15 bg-white/6 hover:bg-white/12 text-xs font-semibold text-white cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-Screen Payment Screenshot Lightbox */}
      <AdminScreenshotLightbox
        open={Boolean(proofOrder || (inspectOrder && inspectLightboxOpen))}
        src={resolvedProofUrl}
        loading={loadingProof}
        title={
          (proofOrder || inspectOrder)?.isLateSubmission
            ? 'Payment Screenshot Proof (Late Submission)'
            : 'Payment Screenshot Proof'
        }
        subtitle={
          proofOrder || inspectOrder
            ? `${(proofOrder || inspectOrder)!.userName} · ${(proofOrder || inspectOrder)!.orderId}`
            : undefined
        }
        metaChips={
          proofOrder || inspectOrder
            ? [
                {
                  label: 'UTR',
                  value: (proofOrder || inspectOrder)!.utrNumber || '—',
                  mono: true,
                },
                {
                  label: 'Amount',
                  value: formatINR((proofOrder || inspectOrder)!.amount),
                  mono: true,
                },
                {
                  label: 'Time',
                  value: formatDateTime((proofOrder || inspectOrder)!.createdAt),
                  mono: true,
                },
              ]
            : []
        }
        onClose={() => {
          setInspectLightboxOpen(false);
          setProofOrder(null);
        }}
        footerActions={
          proofOrder && isActionableStatus(proofOrder.status) ? (
            <>
              <button
                type="button"
                disabled={processingId !== null}
                onClick={async () => {
                  await handleReject(proofOrder);
                  setProofOrder(null);
                }}
                className="min-h-[40px] px-4 rounded-xl bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/40 disabled:opacity-50 text-rose-200 text-xs font-bold cursor-pointer"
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
                className="min-h-[40px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-[#062216] text-xs font-extrabold cursor-pointer"
              >
                Approve &amp; Credit {formatINR(proofOrder.totalPayout)}
              </button>
            </>
          ) : undefined
        }
      />

      {/* User Payout QR Modal */}
      {userQrModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#12151E] rounded-2xl border border-[#D4AF37]/30 shadow-2xl overflow-hidden text-white">
            <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between gap-2 bg-[#0B0D12]">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-[#F3E5AB]">User Payout QR</h3>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap text-xs text-slate-400">
                  <span>{userQrModal.order.userName} ·</span>
                  <span className="font-mono font-semibold text-[#E5C158] break-all">
                    {userQrModal.upiId || 'No UPI ID'}
                  </span>
                  {userQrModal.upiId && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(userQrModal.upiId, 'UPI ID')}
                      className="px-2 py-0.5 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/35 text-[#F3E5AB] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-2.5 h-2.5" />
                      Copy
                    </button>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setUserQrModal(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-white/8 hover:bg-white/15 flex items-center justify-center text-slate-200 cursor-pointer shrink-0"
                aria-label="Close user QR modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              {(userQrModal.holderName || userQrModal.bankSummary) && (
                <div className="rounded-xl bg-[#0B0D12] border border-white/8 p-3 text-xs space-y-1">
                  {userQrModal.holderName && (
                    <p className="font-semibold text-white">Holder: {userQrModal.holderName}</p>
                  )}
                  {userQrModal.bankSummary && (
                    <p className="text-slate-400 font-mono text-[11px] break-all">
                      {userQrModal.bankSummary}
                    </p>
                  )}
                </div>
              )}

              <div className="flex items-center justify-center">
                <img
                  src={userQrModal.qrUrl}
                  alt={`Payout QR for ${userQrModal.order.userName}`}
                  className="max-h-[55vh] w-auto object-contain rounded-xl border border-[#D4AF37]/25 bg-white p-2"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
