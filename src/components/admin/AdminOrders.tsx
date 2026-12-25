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

interface AdminOrderRowProps {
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

const AdminOrderRow = memo(function AdminOrderRow({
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
}: AdminOrderRowProps) {
  const primaryUpi = order.payerUpiId || methods.upi[0]?.upiId || '';
  const primaryBank = methods.bank[0];
  const primaryQrUpi = methods.upi.find((u) => u.qrBase64 && isValidSafeImageUrl(u.qrBase64));
  const hasOrderProof = Boolean(
    order.hasProof ||
      isValidSafeImageUrl(order.proofImageBase64) ||
      isValidSafeImageUrl(order.paymentScreenshot)
  );

  return (
    <tr className="hover:bg-slate-50/70 align-top">
      <td className="py-3.5 px-4 whitespace-nowrap">
        <p className="font-mono text-xs font-semibold text-[#0F172A]">{order.orderId}</p>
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
            order.type === 'BUY' ? 'bg-blue-50 text-[#1E40AF]' : 'bg-slate-100 text-[#0F172A]'
          }`}
        >
          {order.type === 'sell_inr' ? 'SELL INR' : order.type}
        </span>
        {order.sellerOrderId && (
          <p className="text-[10px] font-semibold text-[#1E40AF] mt-1">P2P Match</p>
        )}
        {(order.type === 'SELL' || order.type === 'sell_inr') && order.isEscrowHeld && (
          <p className="text-[10px] font-semibold text-slate-500 mt-1">Direct Payout</p>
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
      <td className="py-3.5 px-4 min-w-[240px]">
        {order.type === 'BUY' ? (
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-xs text-slate-700">
                UTR: {order.utrNumber || '—'}
              </span>
              {order.utrNumber && (
                <button
                  type="button"
                  onClick={() => onCopy(order.utrNumber, 'UTR')}
                  className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="w-2.5 h-2.5" />
                  Copy
                </button>
              )}
              {hasOrderProof && (
                <button
                  type="button"
                  onClick={() => onOpenProof(order)}
                  className="min-h-[28px] px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#0F172A] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <ImageIcon className="w-3.5 h-3.5 text-[#1E40AF]" />
                  Proof
                </button>
              )}
            </div>
            {primaryUpi && (
              <div className="flex items-center gap-1.5 text-[11px] flex-wrap">
                <span className="text-slate-500">User UPI:</span>
                <span className="font-mono font-semibold text-[#1E40AF]">{primaryUpi}</span>
                <button
                  type="button"
                  onClick={() => onCopy(primaryUpi, 'UPI ID')}
                  className="px-1.5 py-0.5 rounded bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="w-2.5 h-2.5" />
                  Copy
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-1.5 text-xs">
            {order.payoutDetails && (
              <p className="text-[11px] font-semibold text-[#0F172A]">{order.payoutDetails}</p>
            )}
            {primaryUpi ? (
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-mono font-semibold text-[#1E40AF]">{primaryUpi}</span>
                <button
                  type="button"
                  onClick={() => onCopy(primaryUpi, 'UPI ID')}
                  className="px-1.5 py-0.5 rounded bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="w-2.5 h-2.5" />
                  Copy
                </button>
                {methods.upi.length > 1 && (
                  <span className="text-[10px] text-slate-500">+{methods.upi.length - 1} more</span>
                )}
              </div>
            ) : (
              <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-500 text-[11px]">
                No UPI Linked
              </span>
            )}
            {primaryBank && (
              <p className="text-[11px] text-slate-500 font-mono">
                {primaryBank.bankName} · A/C {primaryBank.accountNumber} · {primaryBank.ifsc}
              </p>
            )}
            {primaryQrUpi && (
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
                className="min-h-[28px] px-2 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <QrCode className="w-3 h-3" />
                View QR
              </button>
            )}
          </div>
        )}
      </td>
      <td className="py-3.5 px-4 whitespace-nowrap">
        <div className="inline-flex items-center gap-1.5">
          <StatusBadge status={order.status} appealStatus={order.appealStatus} />
          {order.isLateSubmission && <LateSubmissionBadge />}
        </div>
      </td>
      <td className="py-3.5 px-4 text-right whitespace-nowrap">
        <div className="inline-flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => onInspect(order)}
            className="min-h-[34px] px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#0F172A] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
            title="Inspect order & linked UPIs"
          >
            <Eye className="w-3.5 h-3.5" />
            Inspect
          </button>

          {isActionableStatus(order.status) ? (
            <>
              <button
                type="button"
                disabled={busy || hasAnyProcessing}
                onClick={() => onApprove(order)}
                className="min-h-[34px] px-3 rounded-lg bg-[#10B981] hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                {order.status === 'payment_submitted' ? 'Approve & Release' : 'Approve'}
              </button>
              <button
                type="button"
                disabled={busy || hasAnyProcessing}
                onClick={() => onReject(order)}
                className="min-h-[34px] px-3 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-50 disabled:cursor-not-allowed text-red-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5" />
                Reject
              </button>
              <button
                type="button"
                disabled={busy || hasAnyProcessing}
                onClick={() => onCancel(order)}
                className="min-h-[34px] px-2.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 disabled:opacity-50 disabled:cursor-not-allowed text-amber-800 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                title="Cancel order and refund held escrow if applicable"
              >
                Cancel
              </button>
            </>
          ) : order.status === 'approved' ? (
            <div className="inline-flex items-center gap-1.5">
              <span className="text-xs font-semibold text-emerald-700">Approved</span>
              <button
                type="button"
                disabled={busy || hasAnyProcessing}
                onClick={() => onComplete(order)}
                className="min-h-[30px] px-2.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 disabled:opacity-50 text-emerald-800 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                Mark Complete
              </button>
            </div>
          ) : order.status === 'under_appeal' ? (
            <span className="text-xs text-rose-600 font-semibold">Resolve in Appeals</span>
          ) : order.status === 'expired' || order.status === 'expired_locked' ? (
            <span className="text-xs text-rose-600 font-medium">Awaiting Proof</span>
          ) : order.status === 'completed' ? (
            <span className="text-xs font-semibold text-emerald-700">Completed</span>
          ) : order.status === 'rejected' ? (
            <span className="text-xs font-semibold text-red-600">Rejected</span>
          ) : order.status === 'cancelled' ? (
            <span className="text-xs font-semibold text-slate-500">Cancelled</span>
          ) : (
            <span className="text-xs text-slate-400">Processed</span>
          )}
        </div>
      </td>
    </tr>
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
      if (statusFilter !== 'all') {
        if (statusFilter === 'expired') {
          if (order.status !== 'expired' && order.status !== 'expired_locked') continue;
        } else if (order.status !== statusFilter) {
          continue;
        }
      }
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
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-[#0F172A]">Live Orders Management</h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Verify UTR payment screenshots, inspect user UPI/bank details, and settle withdrawal requests
        </p>
      </div>

      {/* Filters & Search */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-row items-center justify-between gap-3">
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
            {(['all', 'BUY', 'SELL', 'sell_inr'] as const).map((tp) => (
              <button
                key={tp}
                type="button"
                onClick={() => setTypeFilter(tp)}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  typeFilter === tp
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-slate-600 hover:text-[#0F172A]'
                }`}
              >
                {tp === 'all' ? 'All Types' : tp === 'sell_inr' ? 'SELL INR' : tp}
              </button>
            ))}
          </div>
        </div>

        <div className="relative w-72 shrink-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, mobile, UTR, UPI, ID..."
            className="w-full min-h-[40px] pl-9 pr-4 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
          />
        </div>
      </div>

      {/* Orders Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {filteredWithMethods.length === 0 ? (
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
                  <th className="py-3.5 px-4">UTR / Payout &amp; Linked UPI</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredWithMethods.map(({ order, methods }) => (
                  <AdminOrderRow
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
              </tbody>
            </table>
          </div>
        )}

        {hasMoreOrders && onLoadMoreOrders && (
          <div className="p-3.5 border-t border-slate-200 bg-[#F8FAFC] flex justify-center">
            <button
              type="button"
              onClick={onLoadMoreOrders}
              disabled={loadingMoreOrders}
              className="min-h-[38px] px-5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 disabled:opacity-60 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-2 cursor-pointer"
            >
              {loadingMoreOrders ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1E40AF]" />
                  Loading older orders...
                </>
              ) : (
                'Load More Orders'
              )}
            </button>
          </div>
        )}
      </div>

      {/* Inspect Order + User Linked UPI & Bank Modal */}
      {inspectOrder && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/80 flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-[#F8FAFC] shrink-0">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">
                  Order &amp; Payout Inspection
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">
                  {inspectOrder.orderId} · {inspectOrder.userName} ({inspectOrder.userMobile})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectOrder(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer"
                aria-label="Close inspect modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              {/* Summary */}
              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <p className="text-slate-500 text-[11px]">Type</p>
                  <p className="font-bold text-[#0F172A] mt-0.5">
                    {inspectOrder.type === 'sell_inr' ? 'SELL INR' : inspectOrder.type}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500 text-[11px]">Amount</p>
                  <p className="font-bold font-mono text-[#0F172A] mt-0.5">
                    {formatINR(inspectOrder.amount)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500 text-[11px]">Total Payout</p>
                  <p className="font-bold font-mono text-[#10B981] mt-0.5">
                    {formatINR(inspectOrder.totalPayout)}
                  </p>
                </div>
                {inspectOrder.utrNumber && (
                  <div className="col-span-2 sm:col-span-3 flex items-center justify-between gap-2 pt-2 border-t border-slate-200">
                    <span className="font-mono text-[#0F172A]">
                      <strong>UTR / Ref:</strong> {inspectOrder.utrNumber}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(inspectOrder.utrNumber, 'UTR')}
                      className="px-2 py-1 rounded bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      Copy UTR
                    </button>
                  </div>
                )}
                {(inspectOrder.payerUpiId || inspectOrder.payoutDetails) && (
                  <div className="col-span-2 sm:col-span-3 pt-2 border-t border-slate-200 space-y-1">
                    <p className="text-slate-500 text-[11px]">Order Selected Payout</p>
                    {inspectOrder.payoutDetails && (
                      <p className="font-semibold text-[#0F172A]">{inspectOrder.payoutDetails}</p>
                    )}
                    {inspectOrder.payerUpiId && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-[#1E40AF]">
                          {inspectOrder.payerUpiId}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopy(inspectOrder.payerUpiId || '', 'Selected UPI ID')
                          }
                          className="px-2 py-1 rounded bg-[#1E40AF] hover:bg-[#1E3A8A] text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                          Copy UPI
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {(inspectOrder.appealReason || inspectOrder.appealStatus === 'pending') && (
                  <div className="col-span-2 sm:col-span-3 pt-2 border-t border-amber-200 bg-amber-50/70 rounded-lg p-2.5 space-y-1">
                    <p className="text-amber-800 font-bold text-[11px]">
                      Appeal Status: {inspectOrder.appealStatus || 'Under Review'}
                    </p>
                    {inspectOrder.appealReason && (
                      <p className="text-slate-700 text-xs">{inspectOrder.appealReason}</p>
                    )}
                    {inspectOrder.appealedAt && (
                      <p className="text-[11px] text-slate-500">
                        Appealed at: {formatDateTime(inspectOrder.appealedAt)}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* User's Linked / Saved UPIs */}
              <div className="rounded-xl bg-blue-50/50 border border-blue-200 p-4 space-y-2.5">
                <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider inline-flex items-center gap-1.5">
                  <CreditCard className="w-4 h-4 text-[#1E40AF]" />
                  User Linked / Saved UPI ({inspectMethods.upi.length})
                </p>

                {inspectMethods.upi.length === 0 ? (
                  <p className="text-slate-500 bg-white border border-slate-200 rounded-lg px-3 py-2">
                    No UPI Linked
                  </p>
                ) : (
                  <div className="space-y-2">
                    {inspectMethods.upi.map((upiItem) => (
                      <div
                        key={upiItem.id || upiItem.upiId}
                        className="rounded-xl bg-white border border-blue-200/80 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-[#1E40AF] break-all">
                              {upiItem.upiId}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 text-[#1E40AF] text-[10px] font-bold uppercase">
                              {upiItem.upiApp || 'UPI'}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            Holder: {upiItem.holderName || inspectOrder.userName}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleCopy(upiItem.upiId, 'UPI ID')}
                            className="min-h-[32px] px-2.5 rounded-lg bg-[#1E40AF] hover:bg-[#1E3A8A] text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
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
                              className="min-h-[32px] px-2.5 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <QrCode className="w-3 h-3" />
                              QR
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* User's Saved Bank Accounts */}
              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 space-y-2">
                <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider inline-flex items-center gap-1.5">
                  <Building2 className="w-4 h-4 text-slate-600" />
                  Saved Bank Accounts ({inspectMethods.bank.length})
                </p>
                {inspectMethods.bank.length === 0 ? (
                  <p className="text-slate-400 italic">No bank account linked.</p>
                ) : (
                  <div className="space-y-2">
                    {inspectMethods.bank.map((b) => (
                      <div
                        key={b.id || b.accountNumber}
                        className="rounded-xl bg-white border border-slate-200 p-3 grid grid-cols-1 sm:grid-cols-2 gap-1.5"
                      >
                        <p className="text-slate-700">
                          <strong>Holder:</strong> {b.accountHolder}
                        </p>
                        <p className="text-slate-700">
                          <strong>Bank:</strong> {b.bankName}
                        </p>
                        <div className="flex items-center justify-between gap-2 font-mono text-slate-700">
                          <span>A/C: {b.accountNumber}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopy(b.accountNumber, 'Account Number')}
                            className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-sans font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-2.5 h-2.5" />
                            Copy
                          </button>
                        </div>
                        <div className="flex items-center justify-between gap-2 font-mono text-slate-700">
                          <span>IFSC: {b.ifsc}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopy(b.ifsc, 'IFSC')}
                            className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-sans font-semibold inline-flex items-center gap-1 cursor-pointer"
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
                    <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider">
                      Submitted Proof Screenshot
                    </p>
                    {isValidSafeImageUrl(resolvedProofUrl) && (
                      <button
                        type="button"
                        onClick={() => setInspectLightboxOpen(true)}
                        className="text-[11px] font-semibold text-[#1E40AF] hover:underline cursor-pointer"
                      >
                        Full Screen / Zoom
                      </button>
                    )}
                  </div>
                  <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-[#F8FAFC] p-3">
                    {loadingProof ? (
                      <div className="py-10 flex items-center gap-2 text-xs text-slate-500">
                        <Loader2 className="w-4 h-4 animate-spin text-[#1E40AF]" />
                        Loading proof screenshot...
                      </div>
                    ) : isValidSafeImageUrl(resolvedProofUrl) ? (
                      <button
                        type="button"
                        onClick={() => setInspectLightboxOpen(true)}
                        className="group relative rounded-lg overflow-hidden cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-[#1E40AF]"
                        title="Click to open full-screen zoom viewer"
                      >
                        <img
                          src={resolvedProofUrl}
                          alt={`Proof for ${inspectOrder.orderId}`}
                          className="max-h-[45vh] w-auto object-contain rounded-lg transition-opacity group-hover:opacity-90"
                        />
                        <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 text-white text-[10px] font-semibold opacity-90 group-hover:opacity-100">
                          Click to Zoom
                        </span>
                      </button>
                    ) : (
                      <p className="py-6 text-xs text-slate-400">
                        No proof screenshot available.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 flex items-center justify-end gap-2 bg-white shrink-0">
              {isActionableStatus(inspectOrder.status) && (
                <>
                  <button
                    type="button"
                    disabled={processingId !== null}
                    onClick={async () => {
                      await handleCancel(inspectOrder);
                      setInspectOrder(null);
                    }}
                    className="min-h-[38px] px-4 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 disabled:opacity-50 text-amber-800 text-xs font-semibold cursor-pointer"
                  >
                    Cancel Order
                  </button>
                  <button
                    type="button"
                    disabled={processingId !== null}
                    onClick={async () => {
                      await handleReject(inspectOrder);
                      setInspectOrder(null);
                    }}
                    className="min-h-[38px] px-4 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-50 text-red-700 text-xs font-semibold cursor-pointer"
                  >
                    Reject Order
                  </button>
                  <button
                    type="button"
                    disabled={processingId !== null}
                    onClick={async () => {
                      await handleApprove(inspectOrder);
                      setInspectOrder(null);
                    }}
                    className="min-h-[38px] px-4 rounded-xl bg-[#10B981] hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                  >
                    {inspectOrder.status === 'payment_submitted' ? 'Approve & Release' : 'Approve Order'}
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
                  className="min-h-[38px] px-4 rounded-xl bg-[#10B981] hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                >
                  Mark Complete
                </button>
              )}
              <button
                type="button"
                onClick={() => setInspectOrder(null)}
                className="min-h-[38px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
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
                className="min-h-[38px] px-4 rounded-xl bg-red-600/20 hover:bg-red-600/35 border border-red-400/40 disabled:opacity-50 text-red-200 text-xs font-semibold cursor-pointer"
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
                className="min-h-[38px] px-4 rounded-xl bg-[#10B981] hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                Approve &amp; Credit {formatINR(proofOrder.totalPayout)}
              </button>
            </>
          ) : undefined
        }
      />

      {/* User Payout QR Modal for SELL / Withdraw Orders */}
      {userQrModal && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[#0F172A]">Verify User Payout QR</h3>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap text-xs text-slate-500">
                  <span>{userQrModal.order.userName} ·</span>
                  <span className="font-mono font-semibold text-[#1E40AF]">
                    {userQrModal.upiId || 'No UPI ID'}
                  </span>
                  {userQrModal.upiId && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(userQrModal.upiId, 'UPI ID')}
                      className="px-1.5 py-0.5 rounded bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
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
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer shrink-0"
                aria-label="Close user QR modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 bg-[#F8FAFC] space-y-3">
              {(userQrModal.holderName || userQrModal.bankSummary) && (
                <div className="rounded-xl bg-white border border-slate-200 p-3 text-xs space-y-1">
                  {userQrModal.holderName && (
                    <p className="font-semibold text-[#0F172A]">
                      Holder: {userQrModal.holderName}
                    </p>
                  )}
                  {userQrModal.bankSummary && (
                    <p className="text-slate-600 font-mono text-[11px]">{userQrModal.bankSummary}</p>
                  )}
                </div>
              )}

              <div className="flex items-center justify-center">
                <img
                  src={userQrModal.qrUrl}
                  alt={`Payout QR for ${userQrModal.order.userName}`}
                  className="max-h-[55vh] w-auto object-contain rounded-xl border border-slate-200 bg-white p-2"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
