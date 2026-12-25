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

function MarketStatusPill({ status }: { status: MarketOrderStatus }) {
  if (status === 'active' || status === 'available') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-sky-500/15 text-sky-300 border border-sky-400/35 whitespace-nowrap">
        <Store className="w-3 h-3" />
        Active
      </span>
    );
  }
  if (status === 'locked' || status === 'pending_payment' || status === 'claimed') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-400/35 whitespace-nowrap">
        <Clock className="w-3 h-3" />
        Locked
      </span>
    );
  }
  if (status === 'payment_submitted') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#D4AF37]/18 text-[#F3E5AB] border border-[#D4AF37]/45 whitespace-nowrap">
        <Clock className="w-3 h-3 text-[#E5C158]" />
        Paid
      </span>
    );
  }
  if (status === 'under_appeal') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/15 text-rose-300 border border-rose-400/40 whitespace-nowrap">
        Appeal
      </span>
    );
  }
  if (status === 'completed') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-400/35 whitespace-nowrap">
        <CheckCircle2 className="w-3 h-3" />
        Completed
      </span>
    );
  }
  if (status === 'cancelled_by_admin') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/12 text-rose-300 border border-rose-400/30 whitespace-nowrap">
        Admin Cancelled
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-white/8 text-slate-300 border border-white/15 whitespace-nowrap">
      Cancelled
    </span>
  );
}

interface AdminMarketOrderCardProps {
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

const AdminMarketOrderCard = memo(function AdminMarketOrderCard({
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
}: AdminMarketOrderCardProps) {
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
    <article className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/20 p-4 space-y-3 shadow-[0_6px_24px_-12px_rgba(0,0,0,0.75)]">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-xs font-bold text-white break-all">{item.id}</p>
          <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
            {formatDateTime(item.createdAt)}
          </p>
        </div>
        <MarketStatusPill status={item.status} />
      </div>

      {/* Amounts */}
      <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#0B0D12]/80 border border-white/6 p-3">
        <div className="min-w-0">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            Amount
          </p>
          <p className="text-sm font-extrabold font-mono text-white tabular-nums mt-0.5 truncate">
            {formatINR(item.amount)}
          </p>
        </div>
        <div className="min-w-0">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            Reward ({item.commissionRate}%)
          </p>
          <p className="text-xs sm:text-sm font-bold font-mono text-emerald-400 tabular-nums mt-0.5 truncate">
            +{formatINR(item.commissionAmount)}
          </p>
        </div>
        <div className="min-w-0 text-right">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            Return
          </p>
          <p className="text-sm font-extrabold font-mono text-[#F3E5AB] tabular-nums mt-0.5 truncate">
            {formatINR(item.totalReturn)}
          </p>
        </div>
      </div>

      {/* Seller / UPI */}
      <div className="space-y-2 text-xs">
        <div className="flex items-center justify-between gap-2 rounded-xl bg-[#0B0D12]/60 border border-white/6 px-3 py-2">
          <div className="min-w-0">
            <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
              {item.sellerName ? `Seller: ${item.sellerName}` : 'Admin / Pool Order'}
              {item.upiApp ? ` · ${item.upiApp.toUpperCase()}` : ''}
              {extraUpiCount > 0 ? ` (+${extraUpiCount})` : ''}
            </span>
            <span className="font-mono font-semibold text-[#E5C158] break-all">
              {displayUpi || 'No UPI Linked'}
            </span>
          </div>
          {displayUpi && (
            <button
              type="button"
              onClick={() => onCopy(displayUpi, 'UPI ID')}
              className="min-h-[30px] px-2.5 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-[#F3E5AB] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Copy className="w-3 h-3" />
              Copy
            </button>
          )}
        </div>

        {/* Buyer / UTR */}
        <div className="flex items-center justify-between gap-2 px-1 text-[11px]">
          <div className="min-w-0">
            {item.claimedByName ? (
              <span className="text-slate-300">
                Buyer: <strong className="text-white">{item.claimedByName}</strong>
              </span>
            ) : (
              <span className="text-slate-500">Open in pool</span>
            )}
          </div>
          {item.utrNumber && (
            <button
              type="button"
              onClick={() => onCopy(item.utrNumber, 'UTR')}
              className="inline-flex items-center gap-1 font-mono text-slate-200 hover:text-[#F3E5AB] cursor-pointer shrink-0"
            >
              <span>UTR: {item.utrNumber}</span>
              <Copy className="w-3 h-3 text-[#E5C158]" />
            </button>
          )}
        </div>
      </div>

      {/* Actions */}
      <div className="pt-2 border-t border-white/8 space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onInspect(item)}
            className="min-h-[40px] px-3 rounded-xl bg-white/8 hover:bg-white/14 border border-white/12 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5 text-[#E5C158]" />
            Inspect
          </button>

          {canRelease ? (
            <button
              type="button"
              disabled={isReleasing || isCancelling || isDeleting}
              onClick={() => onRelease(item)}
              className="min-h-[40px] px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-[#062216] text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isReleasing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              Release
            </button>
          ) : (
            <button
              type="button"
              disabled={!canCancel || isReleasing || isCancelling || isDeleting}
              onClick={() => onCancel(item)}
              className="min-h-[40px] px-3 rounded-xl bg-amber-500/12 hover:bg-amber-500/22 border border-amber-400/30 disabled:opacity-35 text-amber-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isCancelling ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <XCircle className="w-3.5 h-3.5" />
              )}
              Cancel
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canRelease && canCancel && (
            <button
              type="button"
              disabled={isReleasing || isCancelling || isDeleting}
              onClick={() => onCancel(item)}
              className="flex-1 min-h-[38px] px-3 rounded-xl bg-amber-500/12 hover:bg-amber-500/22 border border-amber-400/30 disabled:opacity-40 text-amber-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isCancelling ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <XCircle className="w-3.5 h-3.5" />
              )}
              Cancel &amp; Refund
            </button>
          )}

          {isConfirmingDelete ? (
            <div className="flex-1 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => onConfirmDelete(item)}
                className="min-h-[38px] px-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                {isDeleting && <Loader2 className="w-3 h-3 animate-spin" />}
                Confirm
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={onKeepDelete}
                className="min-h-[38px] px-2.5 rounded-xl bg-white/8 border border-white/12 text-slate-200 text-xs font-semibold cursor-pointer"
              >
                Keep
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={isCancelling || isDeleting}
              onClick={() => onStartDelete(item.id)}
              className="flex-1 min-h-[38px] px-3 rounded-xl bg-rose-500/12 hover:bg-rose-500/22 border border-rose-400/30 disabled:opacity-40 text-rose-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
          )}
        </div>
      </div>
    </article>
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
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
            All Market Orders
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
            Publish pool orders or manage live P2P listings
          </p>
        </div>

        <button
          type="button"
          disabled={seeding}
          onClick={handleSeedDemo}
          className="min-h-[40px] px-3.5 rounded-xl bg-[#12151E] hover:bg-[#191D29] border border-[#D4AF37]/30 disabled:opacity-60 text-[#F3E5AB] text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
        >
          {seeding ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Seeding...
            </>
          ) : (
            <>
              <Layers className="w-3.5 h-3.5 text-emerald-400" />
              Seed 5 Demo
            </>
          )}
        </button>
      </div>

      {/* Create Market Order Card */}
      <form
        onSubmit={handlePublish}
        className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/25 p-4 space-y-4"
      >
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          <div className="md:col-span-7 space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Order Amount (INR)
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-base font-bold text-[#E5C158]">
                  ₹
                </span>
                <input
                  type="number"
                  min={100}
                  required
                  value={amountStr}
                  onChange={(e) => setAmountStr(e.target.value)}
                  className="w-full min-h-[44px] pl-9 pr-4 rounded-xl border border-[#D4AF37]/25 bg-[#0B0D12] text-base font-bold font-mono tabular-nums text-white focus:outline-none focus:border-[#D4AF37]"
                />
              </div>

              <div className="flex flex-wrap gap-1.5 mt-2">
                {PRESET_AMOUNTS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setAmountStr(String(preset))}
                    className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-bold tabular-nums cursor-pointer border ${
                      amount === preset
                        ? 'bg-[#E5C158] border-[#E5C158] text-[#0B0D12]'
                        : 'bg-[#0B0D12] border-white/10 text-slate-300 hover:text-white'
                    }`}
                  >
                    {formatINR(preset)}
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-2 border-t border-white/8 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-300">UPI / QR Source</span>
                <div className="inline-flex p-0.5 bg-[#0B0D12] border border-white/10 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setUseDefaultPayment(true)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                      useDefaultPayment ? 'bg-[#D4AF37]/25 text-[#F3E5AB]' : 'text-slate-400'
                    }`}
                  >
                    Default
                  </button>
                  <button
                    type="button"
                    onClick={() => setUseDefaultPayment(false)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                      !useDefaultPayment ? 'bg-[#D4AF37]/25 text-[#F3E5AB]' : 'text-slate-400'
                    }`}
                  >
                    Custom
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1">
                    UPI Platform
                  </label>
                  <select
                    value={upiApp}
                    onChange={(e) => setUpiApp(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-[#D4AF37]/20 bg-[#0B0D12] text-xs font-semibold text-white focus:outline-none focus:border-[#D4AF37]"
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
                  <label className="block text-[11px] font-medium text-slate-400 mb-1">
                    UPI ID
                  </label>
                  <input
                    type="text"
                    required
                    disabled={useDefaultPayment}
                    value={useDefaultPayment ? settings.adminUpiId : upiId}
                    onChange={(e) => setUpiId(e.target.value)}
                    placeholder="merchant@upi"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-[#D4AF37]/20 bg-[#0B0D12] disabled:opacity-60 text-xs font-mono text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>
              </div>

              {!useDefaultPayment && (
                <div className="flex items-start gap-3 pt-1">
                  <div className="w-20 h-20 rounded-xl border border-[#D4AF37]/25 bg-[#0B0D12] flex items-center justify-center shrink-0 overflow-hidden p-1.5">
                    {isValidSafeImageUrl(effectiveQr) ? (
                      <img
                        src={effectiveQr}
                        alt="Custom order QR"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <QrCode className="w-6 h-6 text-slate-500" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0 space-y-2">
                    <input
                      type="text"
                      value={(qrUrl || '').startsWith('data:') ? '' : qrUrl || ''}
                      onChange={(e) => setQrUrl(e.target.value)}
                      placeholder="QR Image URL (optional)"
                      className="w-full min-h-[38px] px-3 rounded-xl border border-[#D4AF37]/20 bg-[#0B0D12] text-xs font-mono text-white"
                    />
                    <div className="flex items-center gap-2">
                      <label className="min-h-[36px] px-3 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-xs font-bold text-[#F3E5AB] inline-flex items-center gap-1.5 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        Upload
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
                          className="min-h-[36px] px-2.5 rounded-lg bg-rose-500/15 text-rose-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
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

          {/* Payout Preview */}
          <div className="md:col-span-5 flex flex-col justify-between rounded-2xl bg-[#0B0D12] border border-[#D4AF37]/30 p-4 space-y-4">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400 font-semibold">Pool Preview</span>
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/35 text-emerald-400 font-bold tabular-nums text-[11px]">
                  +{commissionRate}%
                </span>
              </div>
              <div className="space-y-1.5 pt-2 border-t border-white/8 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Amount</span>
                  <span className="font-mono font-bold text-white tabular-nums">
                    {formatINR(amount)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Reward</span>
                  <span className="font-mono font-bold text-emerald-400 tabular-nums">
                    +{formatINR(commissionAmount)}
                  </span>
                </div>
                <div className="pt-2 border-t border-white/8 flex items-center justify-between text-sm font-extrabold">
                  <span className="text-white">Total Return</span>
                  <span className="font-mono text-[#F3E5AB] tabular-nums">
                    {formatINR(totalReturn)}
                  </span>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={posting}
              className="w-full min-h-[46px] rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#E5C158] hover:brightness-110 disabled:opacity-60 text-[#0B0D12] text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {posting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Publishing...
                </>
              ) : (
                <>
                  <PlusCircle className="w-4 h-4" />
                  Publish to Pool
                </>
              )}
            </button>
          </div>
        </div>
      </form>

      {/* Filter Bar */}
      <div className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/20 p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 tabular-nums">
          <span className="font-bold text-white text-xs">
            Pool Records ({filteredWithMethods.length})
          </span>
          <span>
            {counts.activeCount} active · {counts.lockedCount} locked · {counts.paidCount} paid ·{' '}
            {counts.appealCount} appeal
          </span>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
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
              className={`min-h-[34px] px-3 rounded-lg text-[11px] font-bold capitalize cursor-pointer whitespace-nowrap shrink-0 border ${
                statusFilter === st
                  ? 'bg-[#D4AF37]/20 border-[#D4AF37]/60 text-[#F3E5AB]'
                  : 'bg-[#0B0D12] border-white/8 text-slate-400 hover:text-white'
              }`}
            >
              {st.replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>

      {/* Cards Grid */}
      {filteredWithMethods.length === 0 ? (
        <div className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/15 px-5 py-12 text-center text-xs sm:text-sm text-slate-400">
          No market orders in this state.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredWithMethods.map(({ item, sellerMethods }) => (
            <AdminMarketOrderCard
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
        </div>
      )}

      {hasMoreMarketOrders && onLoadMoreMarketOrders && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={onLoadMoreMarketOrders}
            disabled={loadingMoreMarketOrders}
            className="min-h-[42px] px-5 rounded-xl bg-[#12151E] hover:bg-[#191D29] border border-[#D4AF37]/30 disabled:opacity-60 text-xs font-bold text-[#F3E5AB] inline-flex items-center gap-2 cursor-pointer"
          >
            {loadingMoreMarketOrders ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E5C158]" />
                Loading older market orders...
              </>
            ) : (
              'Load More Market Orders'
            )}
          </button>
        </div>
      )}

      {/* Market Order Inspection Modal */}
      {inspectItem && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-xl bg-[#12151E] rounded-2xl border border-[#D4AF37]/30 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col text-white">
            <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between gap-2 bg-[#0B0D12] shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold text-[#F3E5AB]">
                  Market Order Details
                </h3>
                <p className="text-[11px] text-slate-400 font-mono mt-0.5 truncate">
                  {inspectItem.id} · {inspectItem.sellerName || 'Admin Order'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectItem(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-white/8 hover:bg-white/15 flex items-center justify-center text-slate-200 cursor-pointer shrink-0"
                aria-label="Close market order modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-3.5 text-xs">
              <div className="rounded-xl bg-[#0B0D12]/80 border border-white/8 p-3.5 grid grid-cols-3 gap-2">
                <div>
                  <p className="text-slate-400 text-[10px] uppercase">Amount</p>
                  <p className="font-bold font-mono text-white mt-0.5">
                    {formatINR(inspectItem.amount)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-400 text-[10px] uppercase">
                    Reward ({inspectItem.commissionRate}%)
                  </p>
                  <p className="font-bold font-mono text-emerald-400 mt-0.5">
                    +{formatINR(inspectItem.commissionAmount)}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-slate-400 text-[10px] uppercase">Return</p>
                  <p className="font-bold font-mono text-[#F3E5AB] mt-0.5">
                    {formatINR(inspectItem.totalReturn)}
                  </p>
                </div>
              </div>

              <div className="rounded-xl bg-[#0B0D12]/60 border border-[#D4AF37]/20 p-3.5 space-y-2">
                <p className="font-bold text-[#F3E5AB] text-[11px] uppercase tracking-wider inline-flex items-center gap-1.5">
                  <CreditCard className="w-3.5 h-3.5 text-[#E5C158]" />
                  Order Payout UPI
                </p>
                {inspectItem.upiId ? (
                  <div className="rounded-lg bg-[#12151E] border border-white/8 p-2.5 flex items-center justify-between gap-2 flex-wrap">
                    <span className="font-mono font-bold text-[#E5C158] break-all">
                      {inspectItem.upiId}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(inspectItem.upiId, 'Order UPI ID')}
                      className="min-h-[30px] px-2.5 rounded-lg bg-[#E5C158] text-[#0B0D12] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      Copy
                    </button>
                  </div>
                ) : (
                  <p className="text-slate-400">No direct UPI on order record</p>
                )}

                {isValidSafeImageUrl(inspectQrUrl) && (
                  <div className="flex items-center justify-center rounded-xl border border-white/10 bg-white p-2.5">
                    <img
                      src={inspectQrUrl}
                      alt={`Order QR for ${inspectItem.id}`}
                      className="max-h-48 w-auto object-contain"
                    />
                  </div>
                )}
              </div>

              {inspectItem.sellerUid && (
                <>
                  <div className="rounded-xl bg-[#0B0D12]/60 border border-white/8 p-3.5 space-y-2">
                    <p className="font-bold text-slate-200 text-[11px] uppercase tracking-wider inline-flex items-center gap-1.5">
                      <CreditCard className="w-3.5 h-3.5 text-[#E5C158]" />
                      Seller Linked UPI ({inspectSellerMethods.upi.length})
                    </p>
                    {inspectSellerMethods.upi.length === 0 ? (
                      <p className="text-slate-500">No UPI Linked</p>
                    ) : (
                      <div className="space-y-2">
                        {inspectSellerMethods.upi.map((u) => (
                          <div
                            key={u.id || u.upiId}
                            className="rounded-lg bg-[#12151E] border border-white/8 p-2.5 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <span className="font-mono font-bold text-[#E5C158] break-all block">
                                {u.upiId}
                              </span>
                              <span className="text-slate-400 text-[11px]">
                                {u.holderName || inspectItem.sellerName} ·{' '}
                                {(u.upiApp || 'UPI').toUpperCase()}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleCopy(u.upiId, 'Seller UPI ID')}
                              className="px-2 py-1 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-[#F3E5AB] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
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
                    <div className="rounded-xl bg-[#0B0D12]/60 border border-white/8 p-3.5 space-y-2">
                      <p className="font-bold text-slate-200 text-[11px] uppercase tracking-wider inline-flex items-center gap-1.5">
                        <Building2 className="w-3.5 h-3.5 text-slate-400" />
                        Seller Banks ({inspectSellerMethods.bank.length})
                      </p>
                      <div className="space-y-2">
                        {inspectSellerMethods.bank.map((b) => (
                          <div
                            key={b.id || b.accountNumber}
                            className="rounded-lg bg-[#12151E] border border-white/8 p-3 space-y-1"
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
                                className="px-2 py-0.5 rounded bg-white/8 text-slate-200 text-[10px] font-sans font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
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
                                className="px-2 py-0.5 rounded bg-white/8 text-slate-200 text-[10px] font-sans font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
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

              {inspectItem.claimedByName && (
                <div className="rounded-xl bg-[#0B0D12]/60 border border-white/8 p-3.5 space-y-2">
                  <p className="font-bold text-slate-200 text-[11px] uppercase tracking-wider">
                    Buyer Claim &amp; Proof
                  </p>
                  <p className="text-slate-200">
                    <strong className="text-slate-400">Claimed By:</strong>{' '}
                    {inspectItem.claimedByName}
                  </p>
                  {inspectItem.utrNumber && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-white break-all">
                        <strong className="text-slate-400">UTR:</strong> {inspectItem.utrNumber}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopy(inspectItem.utrNumber, 'UTR')}
                        className="px-2 py-1 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-[#F3E5AB] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <Copy className="w-3 h-3" />
                        Copy
                      </button>
                    </div>
                  )}
                  {(inspectItem.hasProof ||
                    isValidSafeImageUrl(inspectProofUrl) ||
                    loadingInspectMedia) && (
                    <div className="flex items-center justify-center rounded-xl border border-white/10 bg-black p-2 mt-2">
                      {loadingInspectMedia ? (
                        <div className="py-8 flex items-center gap-2 text-xs text-slate-400">
                          <Loader2 className="w-4 h-4 animate-spin text-[#E5C158]" />
                          Loading screenshot...
                        </div>
                      ) : isValidSafeImageUrl(inspectProofUrl) ? (
                        <button
                          type="button"
                          onClick={() => setLightboxOpen(true)}
                          className="group relative rounded-lg overflow-hidden cursor-zoom-in"
                        >
                          <img
                            src={inspectProofUrl}
                            alt={`Buyer proof for ${inspectItem.id}`}
                            className="max-h-56 w-auto object-contain"
                          />
                          <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 text-white text-[10px] font-semibold">
                            Tap to Zoom
                          </span>
                        </button>
                      ) : (
                        <span className="py-6 text-xs text-slate-500">
                          No payment screenshot available.
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="p-3.5 border-t border-white/10 flex flex-wrap items-center justify-end gap-2 bg-[#0B0D12] shrink-0">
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
                  className="min-h-[40px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-[#062216] text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {busyReleaseId === inspectItem.id && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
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
                    className="min-h-[40px] px-3.5 rounded-xl bg-amber-500/15 border border-amber-400/35 disabled:opacity-50 text-amber-300 text-xs font-semibold cursor-pointer"
                  >
                    Cancel &amp; Refund
                  </button>
                )}
              <button
                type="button"
                onClick={() => setInspectItem(null)}
                className="min-h-[40px] px-4 rounded-xl border border-white/15 bg-white/6 hover:bg-white/12 text-xs font-semibold text-white cursor-pointer"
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
