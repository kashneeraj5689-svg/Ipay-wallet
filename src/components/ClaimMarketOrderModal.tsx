import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Copy,
  Check,
  Clock,
  Upload,
  QrCode,
  Loader2,
  Trash2,
  ShieldCheck,
  Plus,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
  Smartphone,
} from 'lucide-react';
import type {
  BankAccount,
  MarketOrder,
  OrderRecord,
  UpiProviderId,
  UserPaymentMethods,
  UserRecord,
} from '../types/ipay';
import {
  CLAIM_EXPIRY_MS,
  addUpiPaymentMethod,
  expireClaimedMarketOrder,
  getUserPaymentMethods,
  releaseMarketOrder,
  submitClaimedMarketOrder,
} from '../lib/database';
import {
  compressImageToBase64,
  copyText,
  formatINR,
  isValidSafeImageUrl,
} from '../lib/utils';
import { useToast } from './Toast';

interface ClaimMarketOrderModalProps {
  order: MarketOrder;
  user: UserRecord;
  initialPaymentMethods?: UserPaymentMethods;
  onPaymentMethodsUpdated?: (methods: UserPaymentMethods, bankAccount: BankAccount) => void;
  onCloseKeepClaim: () => void;
  onReleased: (marketOrderId: string) => void;
  onExpired: (expiredOrder: OrderRecord, marketOrderId: string) => void;
  onSubmitted: (createdOrder: OrderRecord, marketOrderId: string) => void;
}

function inferUpiProviderFromId(upiId: string): UpiProviderId {
  const lower = (upiId || '').toLowerCase();
  if (lower.includes('@ok')) return 'gpay';
  if (lower.includes('@pt') || lower.includes('@paytm')) return 'paytm';
  if (lower.includes('@ikwik')) return 'mobikwik';
  if (lower.includes('@fam')) return 'fampay';
  if (lower.includes('@super')) return 'supermoney';
  if (lower.includes('@freecharge')) return 'freecharge';
  if (lower.includes('@naviaxis') || lower.includes('@navi')) return 'navi';
  if (lower.includes('@airtel')) return 'airtel';
  return 'phonepe';
}

export function ClaimMarketOrderModal({
  order,
  user,
  initialPaymentMethods,
  onPaymentMethodsUpdated,
  onCloseKeepClaim,
  onReleased,
  onExpired,
  onSubmitted,
}: ClaimMarketOrderModalProps) {
  const { showToast } = useToast();

  // Saved & active user UPI IDs
  const [paymentMethods, setPaymentMethods] = useState<UserPaymentMethods>(() => ({
    upi: Array.isArray(initialPaymentMethods?.upi) ? initialPaymentMethods.upi : [],
    bank: Array.isArray(initialPaymentMethods?.bank) ? initialPaymentMethods.bank : [],
  }));
  const [loadingMethods, setLoadingMethods] = useState(!initialPaymentMethods);
  const [selectedPayerUpiId, setSelectedPayerUpiId] = useState<string>('');

  // Quick inline "+ Add UPI ID" state
  const [showAddUpiForm, setShowAddUpiForm] = useState(false);
  const [newUpiHolderName, setNewUpiHolderName] = useState(user.name || '');
  const [newUpiId, setNewUpiId] = useState('');
  const [savingNewUpi, setSavingNewUpi] = useState(false);
  const [newUpiError, setNewUpiError] = useState('');

  // Payment proof & UTR state
  const [utrNumber, setUtrNumber] = useState('');
  const [proofMode, setProofMode] = useState<'upload' | 'url'>('upload');
  const [proofBase64, setProofBase64] = useState('');
  const [proofUrl, setProofUrl] = useState('');
  const [proofSizeKb, setProofSizeKb] = useState(0);
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [compressing, setCompressing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const hasExpiredRef = useRef(false);
  const fallbackClaimedAtRef = useRef<number>(Date.now());

  const effectiveProof = proofMode === 'upload' ? proofBase64 : proofUrl.trim();
  const activeUpis = useMemo(
    () => (Array.isArray(paymentMethods?.upi) ? paymentMethods.upi.filter((item) => item.isAvailable) : []),
    [paymentMethods]
  );
  const selectedPayerUpi =
    activeUpis.find((item) => item.id === selectedPayerUpiId) || null;

  useEffect(() => {
    let active = true;
    getUserPaymentMethods(user.uid)
      .then((fresh) => {
        if (!active) return;
        setPaymentMethods({
          upi: Array.isArray(fresh?.upi) ? fresh.upi : [],
          bank: Array.isArray(fresh?.bank) ? fresh.bank : [],
        });
      })
      .catch(() => {
        // Keep initial cached payment methods if refresh fails
      })
      .finally(() => {
        if (active) setLoadingMethods(false);
      });
    return () => {
      active = false;
    };
  }, [user.uid]);

  useEffect(() => {
    if (activeUpis.length === 0) {
      if (selectedPayerUpiId) setSelectedPayerUpiId('');
      return;
    }
    const stillValid = activeUpis.some((item) => item.id === selectedPayerUpiId);
    if (!stillValid) {
      setSelectedPayerUpiId(activeUpis[0].id);
    }
  }, [activeUpis, selectedPayerUpiId]);

  const deadline = useMemo(() => {
    if (order.expiresAt && order.expiresAt > 0) return Number(order.expiresAt);
    if (order.lockedAt && order.lockedAt > 0) return Number(order.lockedAt) + CLAIM_EXPIRY_MS;
    return Number(order.claimedAt || order.createdAt || fallbackClaimedAtRef.current) + CLAIM_EXPIRY_MS;
  }, [order.expiresAt, order.lockedAt, order.claimedAt, order.createdAt]);
  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(0, Math.floor((deadline - Date.now()) / 1000))
  );

  useEffect(() => {
    const triggerExpiry = () => {
      if (hasExpiredRef.current) return;
      hasExpiredRef.current = true;
      expireClaimedMarketOrder(order.id, user, order)
        .then((expiredOrder) => {
          showToast(
            '10-minute payment timer expired. Order moved to Failed / Expired.',
            'info'
          );
          onExpired(expiredOrder, order.id);
        })
        .catch(() => {
          showToast('10-minute payment timer expired. Order returned to pool.', 'info');
          onReleased(order.id);
        });
    };

    const initialRemaining = Math.max(0, Math.floor((deadline - Date.now()) / 1000));
    setSecondsLeft(initialRemaining);
    if (initialRemaining === 0) {
      triggerExpiry();
      return;
    }

    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.floor((deadline - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining === 0) {
        window.clearInterval(timer);
        triggerExpiry();
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [deadline, order, user, onExpired, onReleased, showToast]);

  const mins = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const secs = String(secondsLeft % 60).padStart(2, '0');

  const handleCopyUpi = async () => {
    const ok = await copyText(order.upiId);
    if (ok) {
      setCopiedUpi(true);
      showToast('Order UPI ID copied to clipboard', 'success');
      window.setTimeout(() => setCopiedUpi(false), 2000);
    } else {
      showToast('Could not copy UPI ID', 'error');
    }
  };

  const handleSaveNewUpi = async (e: React.FormEvent) => {
    e.preventDefault();
    setNewUpiError('');
    const cleanHolder = newUpiHolderName.trim();
    const cleanUpi = newUpiId.trim();

    if (cleanHolder.length < 2) {
      setNewUpiError('Please enter your UPI holder name.');
      return;
    }
    if (!cleanUpi || !cleanUpi.includes('@') || /\s/.test(cleanUpi)) {
      setNewUpiError('Please enter a valid UPI ID (e.g. name@ybl or number@okaxis).');
      return;
    }

    setSavingNewUpi(true);
    try {
      const res = await addUpiPaymentMethod(user.uid, {
        upiApp: inferUpiProviderFromId(cleanUpi),
        holderName: cleanHolder,
        upiId: cleanUpi,
      });
      setPaymentMethods(res.methods);
      onPaymentMethodsUpdated?.(res.methods, res.bankAccount);
      const added = res.methods.upi.find((u) => u.upiId === cleanUpi && u.isAvailable);
      if (added) {
        setSelectedPayerUpiId(added.id);
      } else if (res.methods.upi[0]) {
        setSelectedPayerUpiId(res.methods.upi[0].id);
      }
      setNewUpiId('');
      setShowAddUpiForm(false);
      showToast(`Saved & selected ${cleanUpi}`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save UPI ID.';
      setNewUpiError(msg);
      showToast(msg, 'error');
    } finally {
      setSavingNewUpi(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCompressing(true);
    try {
      const base64 = await compressImageToBase64(file, 800, 0.62);
      setProofBase64(base64);
      setProofSizeKb(Math.round((base64.length * 3) / 4 / 1024));
      showToast('Screenshot compressed and attached', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to process image.', 'error');
    } finally {
      setCompressing(false);
    }
  };

  const handleRelease = async () => {
    setReleasing(true);
    try {
      await releaseMarketOrder(order.id, user.uid);
      showToast('Order released back to the market pool.', 'info');
      onReleased(order.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not release order.', 'error');
    } finally {
      setReleasing(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPayerUpi) {
      showToast('Please select or add an active UPI ID to pay from.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const created = await submitClaimedMarketOrder({
        marketOrderId: order.id,
        user,
        utrNumber,
        payerUpiId: selectedPayerUpi.upiId,
        proofImageBase64: effectiveProof,
      });
      showToast(
        order.sellerUid
          ? 'Payment submitted! Seller has been notified to verify & release balance.'
          : 'Payment submitted! Pending verification.',
        'success'
      );
      onSubmitted(created, order.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit payment.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const hasValidQr = isValidSafeImageUrl(order.qrUrl);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center">
      <div className="w-full max-w-md glass-modal rounded-t-3xl sm:rounded-2xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between shrink-0">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-white">
                {showAddUpiForm ? 'Add UPI ID' : 'Complete Locked Order'}
              </h2>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-mono font-bold tabular-nums ${
                  secondsLeft <= 60
                    ? 'bg-rose-500/15 border-rose-400/40 text-rose-400'
                    : 'bg-[#D4AF37]/15 border-[#D4AF37]/40 text-[#F3E5AB]'
                }`}
              >
                <Clock className="w-3 h-3" />
                {mins}:{secs}
              </span>
            </div>
            <p className="text-[11px] font-mono text-slate-400 mt-0.5">Order {order.id}</p>
          </div>
          <button
            type="button"
            onClick={onCloseKeepClaim}
            className="min-h-[40px] min-w-[40px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
            aria-label="Minimize order modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {showAddUpiForm ? (
          <form onSubmit={handleSaveNewUpi} className="overflow-y-auto p-5 space-y-4">
            <button
              type="button"
              onClick={() => {
                setShowAddUpiForm(false);
                setNewUpiError('');
              }}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#F3E5AB] hover:text-white cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Order Payment
            </button>

            <div className="glass-card rounded-2xl p-4 space-y-3.5">
              <div>
                <p className="text-xs font-bold text-white uppercase tracking-wider">
                  Save Your UPI ID
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  This UPI ID will be saved to your Payment Tools and marked Active (ON) for paying this order.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Account Holder Name
                </label>
                <input
                  type="text"
                  required
                  value={newUpiHolderName}
                  onChange={(e) => setNewUpiHolderName(e.target.value)}
                  placeholder="e.g. Rahul Sharma"
                  className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Your UPI ID
                </label>
                <input
                  type="text"
                  required
                  value={newUpiId}
                  onChange={(e) => {
                    setNewUpiId(e.target.value.trim());
                    if (newUpiError) setNewUpiError('');
                  }}
                  placeholder="e.g. user@ybl or user@okaxis"
                  className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm font-mono text-white placeholder:font-sans placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
                />
              </div>

              {newUpiError && (
                <div className="rounded-xl bg-rose-500/15 border border-rose-400/40 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-300 font-semibold">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                  <span>{newUpiError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={savingNewUpi}
                className="w-full min-h-[46px] rounded-full gold-btn disabled:opacity-55 text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer"
              >
                {savingNewUpi ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Saving UPI ID...
                  </>
                ) : (
                  'Save & Select UPI ID'
                )}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleSubmit} className="overflow-y-auto p-5 space-y-4">
            {/* Live 10-Minute Lock Countdown Banner */}
            <div
              className={`rounded-2xl p-3.5 border flex items-center justify-between gap-3 ${
                secondsLeft <= 60
                  ? 'bg-rose-500/15 border-rose-400/40 text-rose-300'
                  : 'bg-[#D4AF37]/10 border-[#D4AF37]/30 text-[#F3E5AB]'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                    secondsLeft <= 60 ? 'bg-rose-500/20 text-rose-400' : 'bg-[#D4AF37]/20 text-[#F3E5AB]'
                  }`}
                >
                  <Clock className={`w-5 h-5 ${secondsLeft <= 60 ? 'animate-bounce' : 'animate-pulse'}`} />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white flex items-center gap-1.5">
                    <span>10-Minute Payment Timer</span>
                    {secondsLeft <= 60 && (
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-rose-500 text-white font-black">
                        EXPIRING
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400 truncate">
                    Pay & submit UTR before 00:00 to lock earnings
                  </p>
                </div>
              </div>
              <div className="text-right shrink-0">
                <span
                  className={`text-xl font-mono font-black tabular-nums tracking-wider ${
                    secondsLeft <= 60 ? 'text-rose-400' : 'text-[#F3E5AB]'
                  }`}
                >
                  {mins}:{secs}
                </span>
                <div className="text-[10px] text-slate-400 uppercase font-semibold">Remaining</div>
              </div>
            </div>

            {/* Locked Order Summary Card */}
            <div className="glass-card-strong rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Pay Exact Amount</span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-400 font-bold tabular-nums">
                  +{order.commissionRate}% Income
                </span>
              </div>
              <div className="flex items-baseline justify-between">
                <span className="text-2xl font-extrabold font-mono tabular-nums text-white">
                  {formatINR(order.amount)}
                </span>
                <span className="text-xs font-bold text-emerald-400 tabular-nums">
                  +{formatINR(order.commissionAmount)} Bonus
                </span>
              </div>
              <div className="pt-2 border-t border-[#D4AF37]/15 flex items-center justify-between text-sm">
                <span className="text-slate-300">Total Wallet Credit</span>
                <span className="font-extrabold font-mono tabular-nums text-[#F3E5AB]">
                  {formatINR(order.totalReturn)}
                </span>
              </div>
            </div>

            {/* Step 1: Select User's Saved & Active UPI ID */}
            <div className="glass-card rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                  Select Your Paying UPI ID
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setNewUpiError('');
                    setShowAddUpiForm(true);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[11px] font-bold text-[#F3E5AB] hover:bg-[#D4AF37]/20 transition-colors cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  Add UPI ID
                </button>
              </div>

              {loadingMethods && activeUpis.length === 0 ? (
                <div className="py-4 flex items-center justify-center gap-2 text-xs text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin text-[#D4AF37]" />
                  Loading your saved UPI IDs...
                </div>
              ) : activeUpis.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#D4AF37]/35 bg-[#D4AF37]/8 p-4 text-center space-y-2.5">
                  <div className="w-9 h-9 rounded-full bg-[#D4AF37]/15 border border-[#D4AF37]/35 flex items-center justify-center mx-auto">
                    <Smartphone className="w-4 h-4 text-[#F3E5AB]" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-bold text-white">No Active UPI ID Found</p>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Add a UPI ID (or turn ON an existing one in Payment Tools) so you can select which UPI ID you are paying from.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setNewUpiError('');
                      setShowAddUpiForm(true);
                    }}
                    className="min-h-[40px] px-4 rounded-full gold-btn text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add UPI ID
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  {activeUpis.map((upiItem) => {
                    const isSelected = upiItem.id === selectedPayerUpi?.id;
                    return (
                      <button
                        key={upiItem.id}
                        type="button"
                        onClick={() => setSelectedPayerUpiId(upiItem.id)}
                        className={`w-full px-3.5 py-2.5 rounded-xl border text-left transition-all flex items-center justify-between gap-3 cursor-pointer ${
                          isSelected
                            ? 'border-[#D4AF37] bg-[#D4AF37]/12 shadow-[0_0_16px_-6px_rgba(212,175,55,0.45)]'
                            : 'glass-inset hover:border-[#D4AF37]/40'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                            <p className="text-sm font-bold font-mono text-white truncate">
                              {upiItem.upiId}
                            </p>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-0.5 truncate pl-4">
                            {upiItem.holderName || user.name} · Active
                          </p>
                        </div>
                        <span
                          className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                            isSelected
                              ? 'text-[#F3E5AB]'
                              : 'border border-slate-500/60'
                          }`}
                        >
                          {isSelected && <CheckCircle2 className="w-5 h-5 text-[#D4AF37]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Step 2: Order UPI ID & QR Code */}
            <div className="glass-card rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                  {order.sellerName ? `Pay to Seller · ${order.sellerName}` : 'Pay to Receiver UPI'}
                </h3>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Locked for You
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 p-3 rounded-xl glass-inset">
                <div className="min-w-0">
                  <p className="text-[11px] text-slate-400">
                    {order.sellerName ? 'Seller UPI ID' : 'Order UPI ID'}
                  </p>
                  <p className="text-sm font-bold font-mono text-[#F3E5AB] truncate">
                    {order.upiId}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleCopyUpi}
                  className="min-h-[36px] px-3 rounded-lg gold-btn text-xs font-extrabold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  {copiedUpi ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedUpi ? 'Copied' : 'Copy'}
                </button>
              </div>

              <div className="flex flex-col items-center justify-center p-3 rounded-xl glass-inset border border-dashed border-[#D4AF37]/25">
                {hasValidQr ? (
                  <img
                    src={order.qrUrl}
                    alt="Order UPI QR code"
                    referrerPolicy="no-referrer"
                    className="w-40 h-40 object-contain rounded-lg bg-white p-1"
                  />
                ) : (
                  <div className="py-3 text-center">
                    <QrCode className="w-11 h-11 text-slate-400 mx-auto mb-1.5" />
                    <p className="text-xs font-medium text-slate-300">
                      Transfer{' '}
                      <span className="font-bold text-white">{formatINR(order.amount)}</span> to{' '}
                      <span className="font-mono font-semibold text-[#F3E5AB]">{order.upiId}</span>
                    </p>
                  </div>
                )}
              </div>

              {selectedPayerUpi && (
                <div className="rounded-xl bg-emerald-500/10 border border-emerald-400/25 px-3 py-2 flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-300">Paying from your UPI</span>
                  <span className="font-mono font-bold text-emerald-400 truncate">
                    {selectedPayerUpi.upiId}
                  </span>
                </div>
              )}
            </div>

            {/* Step 3: UTR & Screenshot Upload / URL */}
            <div className="glass-card rounded-2xl p-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  UTR / Reference Number
                </label>
                <input
                  type="text"
                  required
                  maxLength={24}
                  value={utrNumber}
                  onChange={(e) =>
                    setUtrNumber(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase())
                  }
                  placeholder="e.g. 432198765432"
                  className="w-full min-h-[46px] px-3.5 rounded-xl glass-inset text-sm font-mono tracking-wider text-white placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Enter your 12-digit (or 8-24 char) UTR reference ({utrNumber.length} chars)
                </p>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-semibold text-slate-300">
                    Payment Screenshot
                  </label>
                  <div className="inline-flex p-0.5 rounded-lg glass-inset">
                    <button
                      type="button"
                      onClick={() => setProofMode('upload')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                        proofMode === 'upload' ? 'gold-pill-active' : 'text-slate-400'
                      }`}
                    >
                      Upload File
                    </button>
                    <button
                      type="button"
                      onClick={() => setProofMode('url')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                        proofMode === 'url' ? 'gold-pill-active' : 'text-slate-400'
                      }`}
                    >
                      Image URL
                    </button>
                  </div>
                </div>

                {proofMode === 'upload' ? (
                  proofBase64 ? (
                    <div className="relative rounded-xl glass-inset p-2.5">
                      <img
                        src={proofBase64}
                        alt="Uploaded payment proof"
                        className="w-full max-h-48 object-contain rounded-lg bg-white"
                      />
                      <div className="mt-2 flex items-center justify-between text-xs text-slate-400 px-1">
                        <span>Compressed proof ({proofSizeKb} KB)</span>
                        <button
                          type="button"
                          onClick={() => {
                            setProofBase64('');
                            setProofSizeKb(0);
                          }}
                          className="inline-flex items-center gap-1 text-rose-400 font-semibold hover:underline cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remove
                        </button>
                      </div>
                    </div>
                  ) : (
                    <label className="flex flex-col items-center justify-center min-h-[106px] rounded-xl border-2 border-dashed border-[#D4AF37]/30 glass-inset hover:border-[#D4AF37] transition-colors cursor-pointer p-4 text-center">
                      {compressing ? (
                        <Loader2 className="w-6 h-6 text-[#F3E5AB] animate-spin mb-1" />
                      ) : (
                        <Upload className="w-6 h-6 text-[#F3E5AB] mb-1.5" />
                      )}
                      <span className="text-xs font-semibold text-white">
                        {compressing ? 'Compressing screenshot...' : 'Tap to upload payment proof'}
                      </span>
                      <span className="text-[11px] text-slate-400 mt-0.5">
                        PNG, JPG or WEBP · Auto-optimized
                      </span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleFileChange}
                        className="sr-only"
                      />
                    </label>
                  )
                ) : (
                  <div className="space-y-2">
                    <input
                      type="url"
                      value={proofUrl}
                      onChange={(e) => setProofUrl(e.target.value)}
                      placeholder="https://example.com/payment-receipt.png"
                      className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-xs font-mono text-white focus:outline-none focus:border-[#D4AF37]"
                    />
                    {proofUrl.trim() && isValidSafeImageUrl(proofUrl) && (
                      <div className="rounded-xl glass-inset p-2">
                        <img
                          src={proofUrl.trim()}
                          alt="Payment screenshot URL preview"
                          referrerPolicy="no-referrer"
                          className="w-full max-h-44 object-contain rounded-lg bg-white"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="submit"
                disabled={submitting || compressing || releasing || !selectedPayerUpi}
                className="w-full min-h-[48px] rounded-full gold-btn disabled:opacity-45 font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Submitting Payment Proof...
                  </>
                ) : (
                  `Submit Proof (${formatINR(order.amount)})`
                )}
              </button>

              <button
                type="button"
                disabled={submitting || releasing}
                onClick={handleRelease}
                className="w-full min-h-[42px] rounded-full glass-inset hover:border-[#D4AF37]/40 text-slate-300 font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                {releasing ? 'Releasing Order...' : 'Cancel & Release Order to Pool'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
