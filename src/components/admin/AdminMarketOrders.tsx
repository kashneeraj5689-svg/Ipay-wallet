import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  PlusCircle,
  Loader2,
  Upload,
  QrCode,
  Trash2,
  Layers,
  CheckCircle2,
  Clock,
  Store,
  XCircle,
  Copy,
  Eye,
  X,
  CreditCard,
  Building2,
} from 'lucide-react';
import type {
  AppSettings,
  BankAccount,
  MarketOrder,
  MarketOrderStatus,
  PaymentMethodBank,
  PaymentMethodUpi,
  UserPaymentMethods,
} from '../../types/ipay';
import {
  adminCancelMarketOrder,
  adminDeleteMarketOrder,
  adminReleaseMarketOrder,
  createMarketOrder,
  fetchMarketOrderProofMedia,
  seedDemoMarketOrders,
} from '../../lib/database';
import {
  compressImageToBase64,
  copyText,
  formatDateTime,
  formatINR,
  isValidSafeImageUrl,
} from '../../lib/utils';
import { useToast } from '../Toast';
import { AdminScreenshotLightbox } from './AdminScreenshotLightbox';

interface AdminMarketOrdersProps {
  marketOrders: MarketOrder[];
  bankAccounts?: Record<string, BankAccount>;
  paymentMethodsMap?: Record<string, UserPaymentMethods>;
  settings: AppSettings;
  hasMoreMarketOrders?: boolean;
  loadingMoreMarketOrders?: boolean;
  onLoadMoreMarketOrders?: () => void;
  onUpdated: () => Promise<void>;
}

const PRESET_AMOUNTS = [2000, 5000, 10000, 25000, 50000];

function resolveSellerMethods(
  uid: string | undefined,
  paymentMethodsMap: Record<string, UserPaymentMethods>,
  bankAccounts: Record<string, BankAccount>
): UserPaymentMethods {
  if (!uid) return { upi: [], bank: [] };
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

interface AdminMarketOrderRowProps {
  item: MarketOrder;
  sellerMethods: UserPaymentMethods;
  isReleasing: boolean;
  isCancelling: boolean;
  isDeleting: boolean;
  isConfirmingDelete: boolean;
  onCopy: (value: string, label: string) => void;
  onInspect: (item: MarketOrder) => void;
  onRelease: (item: MarketOrder) => void;
  onCancel: (item: MarketOrder) => void;
  onStartDelete: (id: string) => void;
  onConfirmDelete: (item: MarketOrder) => void;
  onKeepDelete: () => void;
}

const AdminMarketOrderRow = memo(function AdminMarketOrderRow({
  item,
  sellerMethods,
  isReleasing,
  isCancelling,
  isDeleting,
  isConfirmingDelete,
  onCopy,
  onInspect,
  onRelease,
  onCancel,
  onStartDelete,
  onConfirmDelete,
  onKeepDelete,
}: AdminMarketOrderRowProps) {
  const canRelease =
    item.status === 'payment_submitted' ||
    item.status === 'locked' ||
    item.status === 'pending_payment' ||
    item.status === 'claimed' ||
    item.status === 'under_appeal';
  const canCancel =
    item.status !== 'completed' &&
    item.status !== 'cancelled' &&
    item.status !== 'cancelled_by_admin';
  const displayUpi = item.upiId || sellerMethods.upi[0]?.upiId || '';
  const extraUpiCount = sellerMethods.upi.filter(
    (u) => u.upiId.toLowerCase() !== displayUpi.toLowerCase()
  ).length;

  return (
    <tr className="hover:bg-slate-50/70 align-top">
      <td className="py-3 px-4 whitespace-nowrap">
        <p className="font-mono text-xs font-semibold text-[#0F172A]">{item.id}</p>
        <p className="text-[11px] text-slate-500 tabular-nums mt-0.5">
          {formatDateTime(item.createdAt)}
        </p>
      </td>
      <td className="py-3 px-4 text-right font-bold font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
        {formatINR(item.amount)}
      </td>
      <td className="py-3 px-4 text-right font-semibold font-mono tabular-nums text-[#10B981] whitespace-nowrap">
        +{formatINR(item.commissionAmount)} ({item.commissionRate}%)
      </td>
      <td className="py-3 px-4 text-right font-bold font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
        {formatINR(item.totalReturn)}
      </td>
      <td className="py-3 px-4 min-w-[230px]">
        <div className="space-y-1 text-xs">
          {displayUpi ? (
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-mono font-semibold text-[#1E40AF]">{displayUpi}</span>
              <button
                type="button"
                onClick={() => onCopy(displayUpi, 'UPI ID')}
                className="px-1.5 py-0.5 rounded bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                title={`Copy ${displayUpi}`}
              >
                <Copy className="w-2.5 h-2.5" />
                Copy
              </button>
              {item.upiApp && (
                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold uppercase">
                  {item.upiApp}
                </span>
              )}
            </div>
          ) : (
            <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-500 text-[11px]">
              No UPI Linked
            </span>
          )}

          {item.sellerName ? (
            <p className="text-[11px] font-medium text-[#0F172A]">
              Seller: {item.sellerName}
              {extraUpiCount > 0 && (
                <span className="text-[#1E40AF] ml-1">(+{extraUpiCount} linked UPI)</span>
              )}
            </p>
          ) : (
            <p className="text-[11px] text-slate-400">Admin / Demo Order</p>
          )}
        </div>
      </td>
      <td className="py-3 px-4 text-xs whitespace-nowrap">
        {item.claimedByName ? (
          <div>
            <p className="font-semibold text-[#0F172A]">{item.claimedByName}</p>
            {item.utrNumber && (
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="font-mono text-[11px] text-slate-500">UTR: {item.utrNumber}</span>
                <button
                  type="button"
                  onClick={() => onCopy(item.utrNumber, 'UTR')}
                  className="px-1 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 text-[10px] font-semibold inline-flex items-center gap-0.5 cursor-pointer"
                >
                  <Copy className="w-2.5 h-2.5" />
                </button>
              </div>
            )}
          </div>
        ) : (
          <span className="text-slate-400">Open in pool</span>
        )}
      </td>
      <td className="py-3 px-4 text-right whitespace-nowrap">
        {(item.status === 'active' || item.status === 'available') && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-[#1E40AF] border border-blue-200">
            <Store className="w-3 h-3" />
            Active
          </span>
        )}
        {(item.status === 'locked' ||
          item.status === 'pending_payment' ||
          item.status === 'claimed') && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
            <Clock className="w-3 h-3 text-amber-600" />
            Locked
          </span>
        )}
        {item.status === 'payment_submitted' && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-[#1E40AF] border border-indigo-200">
            <Clock className="w-3 h-3 text-[#1E40AF]" />
            Payment Submitted
          </span>
        )}
        {item.status === 'under_appeal' && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
            Under Appeal
          </span>
        )}
        {item.status === 'completed' && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <CheckCircle2 className="w-3 h-3 text-[#10B981]" />
            Completed
          </span>
        )}
        {item.status === 'cancelled' && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
            Cancelled
          </span>
        )}
        {item.status === 'cancelled_by_admin' && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
            Cancelled by Admin
          </span>
        )}
      </td>
      <td className="py-3 px-4 text-right whitespace-nowrap">
        <div className="inline-flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => onInspect(item)}
            className="min-h-[34px] px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#0F172A] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
            title="Inspect UPI, bank, and proof details"
          >
            <Eye className="w-3.5 h-3.5" />
            Inspect
          </button>

          {canRelease && (
            <button
              type="button"
              disabled={isReleasing || isCancelling || isDeleting}
              onClick={() => onRelease(item)}
              title="Approve payment, credit buyer balance, and mark order completed"
              className="min-h-[34px] px-2.5 rounded-lg bg-[#10B981] hover:bg-emerald-600 disabled:opacity-40 disabled:cursor-not-allowed text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
            >
              {isReleasing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Releasing...
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Release / Complete
                </>
              )}
            </button>
          )}

          <button
            type="button"
            disabled={!canCancel || isReleasing || isCancelling || isDeleting}
            onClick={() => onCancel(item)}
            title={
              canCancel
                ? item.sellerUid
                  ? 'Cancel order and refund held balance back to Seller'
                  : 'Cancel demo/admin order and remove from pool'
                : 'Only open, locked, paid, or appealed orders can be cancelled'
            }
            className="min-h-[34px] px-2.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-40 disabled:cursor-not-allowed text-amber-900 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
          >
            {isCancelling ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Cancelling...
              </>
            ) : (
              <>
                <XCircle className="w-3.5 h-3.5" />
                Cancel Order (Refund Balance)
              </>
            )}
          </button>

          {isConfirmingDelete ? (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => onConfirmDelete(item)}
                className="min-h-[34px] px-2.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                {isDeleting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Deleting...
                  </>
                ) : (
                  'Confirm Delete'
                )}
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={onKeepDelete}
                className="min-h-[34px] px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-semibold cursor-pointer whitespace-nowrap"
              >
                Keep
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={isCancelling || isDeleting}
              onClick={() => onStartDelete(item.id)}
              title="Permanently delete order record without modifying balances"
              className="min-h-[34px] px-2.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 disabled:opacity-40 text-red-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Order (Demo Cleanup)
            </button>
          )}
        </div>
      </td>
    </tr>
  );
});

export const AdminMarketOrders = memo(function AdminMarketOrders({
  marketOrders = [],
  bankAccounts = {},
  paymentMethodsMap = {},
  settings,
  hasMoreMarketOrders = false,
  loadingMoreMarketOrders = false,
  onLoadMoreMarketOrders,
  onUpdated,
}: AdminMarketOrdersProps) {
  const { showToast } = useToast();
  const safeMarketOrders = useMemo(
    () => (Array.isArray(marketOrders) ? marketOrders : []),
    [marketOrders]
  );
  const safeBankAccounts = useMemo(
    () => (bankAccounts && typeof bankAccounts === 'object' ? bankAccounts : {}),
    [bankAccounts]
  );
  const safePaymentMethods = useMemo(
    () => (paymentMethodsMap && typeof paymentMethodsMap === 'object' ? paymentMethodsMap : {}),
    [paymentMethodsMap]
  );

  const [amountStr, setAmountStr] = useState('10000');
  const [upiApp, setUpiApp] = useState('mobikwik');
  const [upiId, setUpiId] = useState(settings?.adminUpiId || '');
  const [qrUrl, setQrUrl] = useState(settings?.adminQrUrl || '');
  const [useDefaultPayment, setUseDefaultPayment] = useState(true);
  const [posting, setPosting] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | MarketOrderStatus>('all');
  const [busyReleaseId, setBusyReleaseId] = useState<string | null>(null);
  const [busyCancelId, setBusyCancelId] = useState<string | null>(null);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [inspectItem, setInspectItem] = useState<MarketOrder | null>(null);
  const [lazyInspectMedia, setLazyInspectMedia] = useState<{
    proofUrl: string;
    qrUrl: string;
  }>({ proofUrl: '', qrUrl: '' });
  const [loadingInspectMedia, setLoadingInspectMedia] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    setLightboxOpen(false);
  }, [inspectItem?.id]);

  useEffect(() => {
    if (useDefaultPayment) {
      setUpiId(settings?.adminUpiId || '');
      setQrUrl(settings?.adminQrUrl || '');
    }
  }, [settings, useDefaultPayment]);

  useEffect(() => {
    setLazyInspectMedia({ proofUrl: '', qrUrl: '' });
    if (!inspectItem) {
      setLoadingInspectMedia(false);
      return;
    }
    const inlineProof = isValidSafeImageUrl(inspectItem.proofImageBase64)
      ? inspectItem.proofImageBase64
      : isValidSafeImageUrl(inspectItem.paymentScreenshot)
        ? inspectItem.paymentScreenshot
        : '';
    if (inlineProof) {
      setLoadingInspectMedia(false);
      return;
    }
    if (!inspectItem.hasProof && !inspectItem.claimedByName) {
      setLoadingInspectMedia(false);
      return;
    }
    let active = true;
    setLoadingInspectMedia(true);
    fetchMarketOrderProofMedia(inspectItem.id)
      .then((media) => {
        if (!active) return;
        setLazyInspectMedia({
          proofUrl: media.proofImageBase64 || media.paymentScreenshot || '',
          qrUrl: media.qrUrl || '',
        });
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingInspectMedia(false);
      });
    return () => {
      active = false;
    };
  }, [inspectItem]);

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

  const amount = Math.max(0, Number(amountStr) || 0);
  const commissionRate = Number(settings.commissionPercent || 4);
  const commissionAmount = Math.round((amount * commissionRate) / 100);
  const totalReturn = amount + commissionAmount;

  const handleQrUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const base64 = await compressImageToBase64(file, 800, 0.6);
      setUseDefaultPayment(false);
      setQrUrl(base64);
      showToast('Custom QR image attached', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to process QR image.', 'error');
    }
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setPosting(true);
    try {
      const created = await createMarketOrder({
        amount,
        commissionRate,
        upiId: useDefaultPayment ? settings.adminUpiId : upiId,
        upiApp,
        qrUrl: useDefaultPayment ? settings.adminQrUrl : qrUrl,
      });
      showToast(
        `Published ${formatINR(created.amount)} order (${created.id}) to Market Pool!`,
        'success'
      );
      await onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not post market order.', 'error');
    } finally {
      setPosting(false);
    }
  };

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      const seeded = await seedDemoMarketOrders(settings);
      showToast(`Published ${seeded.length} sample market orders to pool!`, 'success');
      await onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to seed demo orders.', 'error');
    } finally {
      setSeeding(false);
    }
  };

  const handleReleaseOrder = useCallback(
    async (item: MarketOrder) => {
      setBusyReleaseId(item.id);
      try {
        const res = await adminReleaseMarketOrder(item.id);
        if (res.creditedAmount > 0) {
          showToast(
            `Order ${item.id} completed & ${formatINR(res.creditedAmount)} credited to ${
              res.creditedBuyerName || 'Buyer'
            }.`,
            'success'
          );
        } else {
          showToast(`Order ${item.id} marked as completed.`, 'success');
        }
        await onUpdated();
      } catch (err) {
        console.error('Admin adminReleaseMarketOrder failed:', err);
        showToast(err instanceof Error ? err.message : 'Failed to release market order.', 'error');
      } finally {
        setBusyReleaseId(null);
      }
    },
    [onUpdated, showToast]
  );

  const handleCancelOrder = useCallback(
    async (item: MarketOrder) => {
      setBusyCancelId(item.id);
      setConfirmDeleteId(null);
      try {
        const res = await adminCancelMarketOrder(item.id);
        if (res.refundedAmount > 0) {
          showToast(
            `Order ${item.id} cancelled & ${formatINR(res.refundedAmount)} refunded to ${
              res.refundedSellerName || 'Seller'
            }.`,
            'success'
          );
        } else {
          showToast(`Order ${item.id} cancelled and removed from Market Pool.`, 'success');
        }
        await onUpdated();
      } catch (err) {
        console.error('Admin adminCancelMarketOrder failed:', err);
        showToast(err instanceof Error ? err.message : 'Failed to cancel market order.', 'error');
      } finally {
        setBusyCancelId(null);
      }
    },
    [onUpdated, showToast]
  );

  const handleDeleteOrder = useCallback(
    async (item: MarketOrder) => {
      setBusyDeleteId(item.id);
      try {
        await adminDeleteMarketOrder(item.id);
        setConfirmDeleteId(null);
        showToast(`Order ${item.id} deleted from Market Pool (balances unchanged).`, 'success');
        await onUpdated();
      } catch (err) {
        console.error('Admin adminDeleteMarketOrder failed:', err);
        showToast(err instanceof Error ? err.message : 'Failed to delete market order.', 'error');
      } finally {
        setBusyDeleteId(null);
      }
    },
    [onUpdated, showToast]
  );

  const handleKeepDelete = useCallback(() => setConfirmDeleteId(null), []);

  const counts = useMemo(() => {
    let activeCount = 0;
    let lockedCount = 0;
    let paidCount = 0;
    let appealCount = 0;
    let completedCount = 0;
    let cancelledCount = 0;
    for (const m of safeMarketOrders) {
      if (m.status === 'active' || m.status === 'available') activeCount += 1;
      else if (m.status === 'locked' || m.status === 'pending_payment' || m.status === 'claimed')
        lockedCount += 1;
      else if (m.status === 'payment_submitted') paidCount += 1;
      else if (m.status === 'under_appeal') appealCount += 1;
      else if (m.status === 'completed') completedCount += 1;
      else if (m.status === 'cancelled' || m.status === 'cancelled_by_admin') cancelledCount += 1;
    }
    return {
      activeCount,
      lockedCount,
      paidCount,
      appealCount,
      completedCount,
      cancelledCount,
    };
  }, [safeMarketOrders]);

  const filteredWithMethods = useMemo(() => {
    const items =
      statusFilter === 'all'
        ? safeMarketOrders
        : statusFilter === 'active'
          ? safeMarketOrders.filter((m) => m.status === 'active' || m.status === 'available')
          : statusFilter === 'locked'
            ? safeMarketOrders.filter(
                (m) =>
                  m.status === 'locked' ||
                  m.status === 'pending_payment' ||
                  m.status === 'claimed'
              )
            : statusFilter === 'cancelled'
              ? safeMarketOrders.filter(
                  (m) => m.status === 'cancelled' || m.status === 'cancelled_by_admin'
                )
              : safeMarketOrders.filter((m) => m.status === statusFilter);
    return items.map((item) => ({
      item,
      sellerMethods: resolveSellerMethods(item.sellerUid, safePaymentMethods, safeBankAccounts),
    }));
  }, [safeMarketOrders, statusFilter, safePaymentMethods, safeBankAccounts]);

  const effectiveQr = useDefaultPayment ? settings?.adminQrUrl || '' : qrUrl || '';

  const inspectSellerMethods = useMemo(
    () =>
      inspectItem
        ? resolveSellerMethods(inspectItem.sellerUid, safePaymentMethods, safeBankAccounts)
        : { upi: [], bank: [] },
    [inspectItem, safePaymentMethods, safeBankAccounts]
  );

  const inspectProofUrl =
    (inspectItem &&
      (isValidSafeImageUrl(inspectItem.proofImageBase64)
        ? inspectItem.proofImageBase64
        : isValidSafeImageUrl(inspectItem.paymentScreenshot)
          ? inspectItem.paymentScreenshot
          : '')) ||
    lazyInspectMedia.proofUrl;
  const inspectQrUrl =
    (inspectItem && isValidSafeImageUrl(inspectItem.qrUrl) ? inspectItem.qrUrl : '') ||
    lazyInspectMedia.qrUrl;

  return (
    <div className="space-y-6">
      <div className="flex flex-row items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#0F172A]">All Market Orders</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Publish pool orders, verify seller UPI/bank details, or manage any active market order
          </p>
        </div>

        <button
          type="button"
          disabled={seeding}
          onClick={handleSeedDemo}
          className="min-h-[42px] px-4 rounded-xl bg-[#0F172A] hover:bg-[#1E293B] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
        >
          {seeding ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Seeding 5 Orders...
            </>
          ) : (
            <>
              <Layers className="w-4 h-4 text-emerald-400" />
              Quick Seed 5 Demo Orders
            </>
          )}
        </button>
      </div>

      {/* Create Market Order Card */}
      <form
        onSubmit={handlePublish}
        className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5"
      >
        <div className="grid grid-cols-12 gap-5">
          {/* Amount & Presets */}
          <div className="col-span-7 space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Order Amount (INR)
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-base font-bold text-slate-500">
                  ₹
                </span>
                <input
                  type="number"
                  min={100}
                  required
                  value={amountStr}
                  onChange={(e) => setAmountStr(e.target.value)}
                  className="w-full min-h-[46px] pl-9 pr-4 rounded-xl border border-slate-200 bg-[#F8FAFC] text-lg font-bold font-mono tabular-nums text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
                />
              </div>

              <div className="flex flex-wrap gap-2 mt-2.5">
                {PRESET_AMOUNTS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setAmountStr(String(preset))}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold tabular-nums cursor-pointer transition-colors ${
                      amount === preset
                        ? 'bg-[#1E40AF] text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {formatINR(preset)}
                  </button>
                ))}
              </div>
            </div>

            {/* Payment Destination Choice */}
            <div className="pt-2 border-t border-slate-100 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold text-slate-700">
                  Payment Destination (UPI / QR)
                </span>
                <div className="inline-flex p-0.5 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setUseDefaultPayment(true)}
                    className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      useDefaultPayment
                        ? 'bg-white text-[#0F172A] shadow-2xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Default Settings
                  </button>
                  <button
                    type="button"
                    onClick={() => setUseDefaultPayment(false)}
                    className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      !useDefaultPayment
                        ? 'bg-white text-[#0F172A] shadow-2xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Custom UPI / QR
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  UPI Platform (Buy UPI / Sell UPI Filter)
                </label>
                <select
                  value={upiApp}
                  onChange={(e) => setUpiApp(e.target.value)}
                  className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-sm font-semibold text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white cursor-pointer"
                >
                  <optgroup label="Buy UPI">
                    <option value="mobikwik">MobiKwik</option>
                    <option value="fampay">FamPay</option>
                    <option value="supermoney">Super.money</option>
                    <option value="freecharge">Freecharge</option>
                  </optgroup>
                  <optgroup label="Sell UPI">
                    <option value="phonepe">PhonePe</option>
                    <option value="paytm">Paytm</option>
                    <option value="supermoney">Super.money</option>
                    <option value="navi">Navi</option>
                    <option value="airtel">Airtel Pay</option>
                  </optgroup>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  UPI ID
                </label>
                <input
                  type="text"
                  required
                  disabled={useDefaultPayment}
                  value={useDefaultPayment ? settings.adminUpiId : upiId}
                  onChange={(e) => setUpiId(e.target.value)}
                  placeholder="merchant@upi"
                  className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] disabled:opacity-70 text-sm font-mono text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
                />
              </div>

              {!useDefaultPayment && (
                <div className="flex flex-col sm:flex-row gap-3 items-start">
                  <div className="w-24 h-24 rounded-xl border border-slate-200 bg-[#F8FAFC] flex items-center justify-center shrink-0 overflow-hidden p-1.5">
                    {isValidSafeImageUrl(effectiveQr) ? (
                      <img
                        src={effectiveQr}
                        alt="Custom order QR"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <QrCode className="w-7 h-7 text-slate-400" />
                    )}
                  </div>
                  <div className="flex-1 w-full space-y-2">
                    <input
                      type="text"
                      value={(qrUrl || '').startsWith('data:') ? '' : qrUrl || ''}
                      onChange={(e) => setQrUrl(e.target.value)}
                      placeholder="Custom QR Image URL (optional)"
                      className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs font-mono text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
                    />
                    <div className="flex items-center gap-2">
                      <label className="min-h-[36px] px-3 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        Upload QR
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleQrUpload}
                          className="sr-only"
                        />
                      </label>
                      {qrUrl && (
                        <button
                          type="button"
                          onClick={() => setQrUrl('')}
                          className="min-h-[36px] px-2.5 rounded-lg bg-red-50 text-red-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Payout Preview & Publish CTA */}
          <div className="col-span-5 flex flex-col justify-between rounded-2xl bg-[#0F172A] text-white p-5 space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-blue-200">
                <span>Order Pool Preview</span>
                <span className="px-2 py-0.5 rounded bg-[#10B981]/20 border border-[#10B981]/40 text-emerald-300 font-semibold tabular-nums">
                  {commissionRate}% Commission
                </span>
              </div>

              <div className="space-y-2 pt-2 border-t border-white/10 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Order Amount</span>
                  <span className="font-mono font-bold tabular-nums">{formatINR(amount)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Commission Profit</span>
                  <span className="font-mono font-bold tabular-nums text-[#10B981]">
                    +{formatINR(commissionAmount)}
                  </span>
                </div>
                <div className="pt-2 border-t border-white/10 flex items-center justify-between text-base font-bold">
                  <span>Total Return</span>
                  <span className="font-mono tabular-nums text-emerald-300">
                    {formatINR(totalReturn)}
                  </span>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={posting}
              className="w-full min-h-[48px] rounded-xl bg-[#1E40AF] hover:bg-blue-600 disabled:opacity-60 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {posting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Publishing Order...
                </>
              ) : (
                <>
                  <PlusCircle className="w-4 h-4" />
                  Publish to Market Pool
                </>
              )}
            </button>
          </div>
        </div>
      </form>

      {/* Market Orders Pool Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-row items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#0F172A]">
              All Market Orders (Live, Locked &amp; Past)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {counts.activeCount} active · {counts.lockedCount} locked · {counts.paidCount} paid ·{' '}
              {counts.appealCount} under appeal · {counts.completedCount} completed ·{' '}
              {counts.cancelledCount} cancelled
            </p>
          </div>

          <div className="inline-flex flex-wrap p-1 bg-slate-100 rounded-xl">
            {(
              [
                'all',
                'active',
                'locked',
                'payment_submitted',
                'under_appeal',
                'completed',
                'cancelled',
              ] as const
            ).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold capitalize transition-colors cursor-pointer whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-white text-[#0F172A] shadow-2xs'
                    : 'text-slate-600 hover:text-[#0F172A]'
                }`}
              >
                {st.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        {filteredWithMethods.length === 0 ? (
          <div className="px-5 py-12 text-center text-sm text-slate-500">
            No market orders in this state. Use the form above or Quick Seed 5 Demo Orders to
            populate the pool.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3 px-4">Order ID &amp; Created</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4 text-right">Commission</th>
                  <th className="py-3 px-4 text-right">Total Return</th>
                  <th className="py-3 px-4">UPI / Seller</th>
                  <th className="py-3 px-4">Claimed By</th>
                  <th className="py-3 px-4 text-right">Pool Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredWithMethods.map(({ item, sellerMethods }) => (
                  <AdminMarketOrderRow
                    key={item.id}
                    item={item}
                    sellerMethods={sellerMethods}
                    isReleasing={busyReleaseId === item.id}
                    isCancelling={busyCancelId === item.id}
                    isDeleting={busyDeleteId === item.id}
                    isConfirmingDelete={confirmDeleteId === item.id}
                    onCopy={handleCopy}
                    onInspect={setInspectItem}
                    onRelease={handleReleaseOrder}
                    onCancel={handleCancelOrder}
                    onStartDelete={setConfirmDeleteId}
                    onConfirmDelete={handleDeleteOrder}
                    onKeepDelete={handleKeepDelete}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {hasMoreMarketOrders && onLoadMoreMarketOrders && (
          <div className="p-3.5 border-t border-slate-200 bg-[#F8FAFC] flex justify-center">
            <button
              type="button"
              onClick={onLoadMoreMarketOrders}
              disabled={loadingMoreMarketOrders}
              className="min-h-[38px] px-5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 disabled:opacity-60 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-2 cursor-pointer"
            >
              {loadingMoreMarketOrders ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1E40AF]" />
                  Loading older market orders...
                </>
              ) : (
                'Load More Market Orders'
              )}
            </button>
          </div>
        )}
      </div>

      {/* Market Order Inspection Modal */}
      {inspectItem && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/80 flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-[#F8FAFC] shrink-0">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">Market Order Details</h3>
                <p className="text-xs text-slate-500 font-mono mt-0.5">
                  {inspectItem.id} · {inspectItem.sellerName || 'Admin / Demo Order'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectItem(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer"
                aria-label="Close market order modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              {/* Order Summary */}
              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <p className="text-slate-500 text-[11px]">Amount</p>
                  <p className="font-bold font-mono text-[#0F172A] mt-0.5">
                    {formatINR(inspectItem.amount)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500 text-[11px]">Commission ({inspectItem.commissionRate}%)</p>
                  <p className="font-bold font-mono text-[#10B981] mt-0.5">
                    +{formatINR(inspectItem.commissionAmount)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500 text-[11px]">Total Return</p>
                  <p className="font-bold font-mono text-[#0F172A] mt-0.5">
                    {formatINR(inspectItem.totalReturn)}
                  </p>
                </div>
              </div>

              {/* Order Destination UPI */}
              <div className="rounded-xl bg-blue-50/50 border border-blue-200 p-4 space-y-2">
                <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider inline-flex items-center gap-1.5">
                  <CreditCard className="w-4 h-4 text-[#1E40AF]" />
                  Order Payout UPI
                </p>
                {inspectItem.upiId ? (
                  <div className="rounded-lg bg-white border border-blue-200/80 p-3 flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-bold text-[#1E40AF]">
                        {inspectItem.upiId}
                      </span>
                      {inspectItem.upiApp && (
                        <span className="px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 text-[#1E40AF] text-[10px] font-bold uppercase">
                          {inspectItem.upiApp}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopy(inspectItem.upiId, 'Order UPI ID')}
                      className="min-h-[30px] px-2.5 rounded-lg bg-[#1E40AF] hover:bg-[#1E3A8A] text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      Copy UPI
                    </button>
                  </div>
                ) : (
                  <p className="text-slate-500 bg-white border border-slate-200 rounded-lg px-3 py-2">
                    No direct UPI on order record
                  </p>
                )}

                {isValidSafeImageUrl(inspectQrUrl) && (
                  <div className="flex items-center justify-center rounded-xl border border-blue-200 bg-white p-3">
                    <img
                      src={inspectQrUrl}
                      alt={`Order QR for ${inspectItem.id}`}
                      className="max-h-48 w-auto object-contain"
                    />
                  </div>
                )}
              </div>

              {/* Seller Linked UPIs & Bank Accounts */}
              {inspectItem.sellerUid && (
                <>
                  <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 space-y-2">
                    <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider inline-flex items-center gap-1.5">
                      <CreditCard className="w-4 h-4 text-[#1E40AF]" />
                      Seller Linked / Saved UPI ({inspectSellerMethods.upi.length})
                    </p>
                    {inspectSellerMethods.upi.length === 0 ? (
                      <p className="text-slate-500">No UPI Linked</p>
                    ) : (
                      <div className="space-y-2">
                        {inspectSellerMethods.upi.map((u) => (
                          <div
                            key={u.id || u.upiId}
                            className="rounded-lg bg-white border border-slate-200 p-2.5 flex items-center justify-between gap-2 flex-wrap"
                          >
                            <div>
                              <span className="font-mono font-bold text-[#1E40AF]">{u.upiId}</span>
                              <span className="text-slate-500 ml-2">
                                ({u.holderName || inspectItem.sellerName} ·{' '}
                                {(u.upiApp || 'UPI').toUpperCase()})
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleCopy(u.upiId, 'Seller UPI ID')}
                              className="px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Copy className="w-3 h-3" />
                              Copy
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {inspectSellerMethods.bank.length > 0 && (
                    <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 space-y-2">
                      <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider inline-flex items-center gap-1.5">
                        <Building2 className="w-4 h-4 text-slate-600" />
                        Seller Bank Accounts ({inspectSellerMethods.bank.length})
                      </p>
                      <div className="space-y-2">
                        {inspectSellerMethods.bank.map((b) => (
                          <div
                            key={b.id || b.accountNumber}
                            className="rounded-lg bg-white border border-slate-200 p-3 grid grid-cols-1 sm:grid-cols-2 gap-1.5"
                          >
                            <p>
                              <strong>Holder:</strong> {b.accountHolder}
                            </p>
                            <p>
                              <strong>Bank:</strong> {b.bankName}
                            </p>
                            <div className="flex items-center justify-between gap-2 font-mono">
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
                            <div className="flex items-center justify-between gap-2 font-mono">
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
                    </div>
                  )}
                </>
              )}

              {/* Buyer Claim & Payment Proof */}
              {inspectItem.claimedByName && (
                <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 space-y-2">
                  <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider">
                    Buyer Claim &amp; Proof
                  </p>
                  <p>
                    <strong>Claimed By:</strong> {inspectItem.claimedByName}
                  </p>
                  {inspectItem.utrNumber && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono">
                        <strong>UTR:</strong> {inspectItem.utrNumber}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopy(inspectItem.utrNumber, 'UTR')}
                        className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                        Copy UTR
                      </button>
                    </div>
                  )}
                  {(inspectItem.hasProof || isValidSafeImageUrl(inspectProofUrl) || loadingInspectMedia) && (
                    <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white p-2 mt-2">
                      {loadingInspectMedia ? (
                        <div className="py-8 flex items-center gap-2 text-xs text-slate-500">
                          <Loader2 className="w-4 h-4 animate-spin text-[#1E40AF]" />
                          Loading buyer payment screenshot...
                        </div>
                      ) : isValidSafeImageUrl(inspectProofUrl) ? (
                        <button
                          type="button"
                          onClick={() => setLightboxOpen(true)}
                          className="group relative rounded-lg overflow-hidden cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-[#1E40AF]"
                          title="Click to open full-screen zoom viewer"
                        >
                          <img
                            src={inspectProofUrl}
                            alt={`Buyer proof for ${inspectItem.id}`}
                            className="max-h-56 w-auto object-contain transition-opacity group-hover:opacity-90"
                          />
                          <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 text-white text-[10px] font-semibold opacity-90 group-hover:opacity-100">
                            Click to Zoom
                          </span>
                        </button>
                      ) : (
                        <span className="py-6 text-xs text-slate-400">
                          No payment screenshot available.
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 flex items-center justify-end gap-2 bg-white shrink-0">
              {(inspectItem.status === 'payment_submitted' ||
                inspectItem.status === 'locked' ||
                inspectItem.status === 'pending_payment' ||
                inspectItem.status === 'claimed' ||
                inspectItem.status === 'under_appeal') && (
                <button
                  type="button"
                  disabled={busyReleaseId === inspectItem.id}
                  onClick={async () => {
                    await handleReleaseOrder(inspectItem);
                    setInspectItem(null);
                  }}
                  className="min-h-[38px] px-4 rounded-xl bg-[#10B981] hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {busyReleaseId === inspectItem.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Release &amp; Complete
                </button>
              )}
              {inspectItem.status !== 'completed' &&
                inspectItem.status !== 'cancelled' &&
                inspectItem.status !== 'cancelled_by_admin' && (
                  <button
                    type="button"
                    disabled={busyCancelId === inspectItem.id}
                    onClick={async () => {
                      await handleCancelOrder(inspectItem);
                      setInspectItem(null);
                    }}
                    className="min-h-[38px] px-4 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 disabled:opacity-50 text-amber-900 text-xs font-semibold cursor-pointer"
                  >
                    Cancel &amp; Refund
                  </button>
                )}
              <button
                type="button"
                onClick={() => setInspectItem(null)}
                className="min-h-[38px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <AdminScreenshotLightbox
        open={Boolean(inspectItem && lightboxOpen)}
        src={inspectProofUrl}
        loading={loadingInspectMedia}
        title="Market Order Payment Proof"
        subtitle={
          inspectItem
            ? `${inspectItem.claimedByName || 'Buyer'} · ${inspectItem.id}`
            : undefined
        }
        metaChips={
          inspectItem
            ? [
                { label: 'UTR', value: inspectItem.utrNumber || '—', mono: true },
                { label: 'Amount', value: formatINR(inspectItem.amount), mono: true },
                { label: 'Time', value: formatDateTime(inspectItem.createdAt), mono: true },
              ]
            : []
        }
        onClose={() => setLightboxOpen(false)}
      />
    </div>
  );
});
