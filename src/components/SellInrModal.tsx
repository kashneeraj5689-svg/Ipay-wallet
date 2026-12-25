import { useState, useId } from 'react';
import {
  AlertCircle,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  CreditCard,
  Loader2,
  Lock,
  Plus,
  QrCode,
  ShieldCheck,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import type {
  BankAccount,
  OrderRecord,
  PaymentMethodBank,
  PaymentMethodUpi,
  UserPaymentMethods,
  UserRecord,
} from '../types/ipay';
import { createSellInrOrder } from '../lib/database';
import { formatINR } from '../lib/utils';
import { useToast } from './Toast';

interface SellInrModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: UserRecord;
  paymentMethods: UserPaymentMethods;
  bankAccount?: BankAccount | null;
  maxOrderAmount?: number;
  onSuccess: (order: OrderRecord, newWallet: number, newFrozen: number) => void;
  onOpenAddPayment: () => void;
}

type PayoutOption =
  | {
      id: string;
      kind: 'upi';
      label: string;
      sublabel: string;
      rawUpi: string;
      provider?: string;
    }
  | {
      id: string;
      kind: 'bank';
      label: string;
      sublabel: string;
      accountNumber: string;
      bankName: string;
      ifsc: string;
      holder: string;
    };

export function SellInrModal({
  isOpen,
  onClose,
  user,
  paymentMethods,
  bankAccount,
  maxOrderAmount,
  onSuccess,
  onOpenAddPayment,
}: SellInrModalProps) {
  const { showToast } = useToast();
  const selectId = useId();
  const amountInputId = useId();

  const [amountStr, setAmountStr] = useState('');
  const [selectedOptionId, setSelectedOptionId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [selectorOpen, setSelectorOpen] = useState(false);

  if (!isOpen) return null;

  const availableBalance = Number(user.walletBalance || 0);

  // Compile all available payout options from paymentMethods and legacy bankAccount
  const options: PayoutOption[] = [];

  const upiList: PaymentMethodUpi[] = Array.isArray(paymentMethods?.upi)
    ? paymentMethods.upi
    : [];
  for (const u of upiList) {
    if (u.upiId) {
      options.push({
        id: `upi-${u.id || u.upiId}`,
        kind: 'upi',
        label: u.upiId,
        sublabel: u.upiApp ? `${String(u.upiApp).toUpperCase()} UPI` : 'UPI ID',
        rawUpi: u.upiId,
        provider: String(u.upiApp || ''),
      });
    }
  }

  const bankList: PaymentMethodBank[] = Array.isArray(paymentMethods?.bank)
    ? paymentMethods.bank
    : [];
  for (const b of bankList) {
    if (b.accountNumber) {
      options.push({
        id: `bank-${b.id || b.accountNumber}`,
        kind: 'bank',
        label: `${b.bankName || 'Bank'} A/C ••••${b.accountNumber.slice(-4)}`,
        sublabel: `IFSC: ${b.ifsc} · ${b.accountHolder}`,
        accountNumber: b.accountNumber,
        bankName: b.bankName,
        ifsc: b.ifsc,
        holder: b.accountHolder,
      });
    }
  }

  // Fallback to legacy single bankAccount if not already in list
  if (
    bankAccount?.accountNumber &&
    !options.some(
      (o) => o.kind === 'bank' && o.accountNumber === bankAccount.accountNumber
    )
  ) {
    options.push({
      id: `bank-legacy-${bankAccount.accountNumber}`,
      kind: 'bank',
      label: `${bankAccount.bankName || 'Bank'} A/C ••••${bankAccount.accountNumber.slice(-4)}`,
      sublabel: `IFSC: ${bankAccount.ifsc} · ${bankAccount.accountHolder}`,
      accountNumber: bankAccount.accountNumber,
      bankName: bankAccount.bankName,
      ifsc: bankAccount.ifsc,
      holder: bankAccount.accountHolder,
    });
  }

  if (
    bankAccount?.upiId &&
    !options.some((o) => o.kind === 'upi' && o.rawUpi === bankAccount.upiId)
  ) {
    options.push({
      id: `upi-legacy-${bankAccount.upiId}`,
      kind: 'upi',
      label: bankAccount.upiId,
      sublabel: bankAccount.upiProvider
        ? `${bankAccount.upiProvider.toUpperCase()} UPI`
        : 'UPI ID',
      rawUpi: bankAccount.upiId,
      provider: bankAccount.upiProvider,
    });
  }

  // Auto-select first option if none selected
  const activeOption =
    options.find((o) => o.id === selectedOptionId) || options[0] || null;

  const hasMaxLimit = Number.isFinite(Number(maxOrderAmount)) && Number(maxOrderAmount) > 0;
  const maxAllowed = hasMaxLimit
    ? Math.min(availableBalance, Number(maxOrderAmount))
    : availableBalance;
  const maxMultipleOf100 = Math.floor(maxAllowed / 100) * 100;

  const trimmedAmount = amountStr.trim();
  const hasAmountInput = trimmedAmount.length > 0;
  const isWholeNumber = /^\d+$/.test(trimmedAmount);
  const currentAmount = isWholeNumber ? Number(trimmedAmount) : Number(trimmedAmount);
  const isMultipleOf100 =
    Number.isFinite(currentAmount) &&
    Number.isInteger(currentAmount) &&
    currentAmount >= 100 &&
    currentAmount % 100 === 0;
  const isExceedingBalance = Number.isFinite(currentAmount) && currentAmount > availableBalance;
  const isExceedingMaxLimit =
    hasMaxLimit && Number.isFinite(currentAmount) && currentAmount > Number(maxOrderAmount);
  const isNotMultipleOf100 =
    hasAmountInput &&
    (!isWholeNumber || !Number.isFinite(currentAmount) || currentAmount <= 0 || currentAmount % 100 !== 0);

  const isAmountValid =
    hasAmountInput &&
    isWholeNumber &&
    isMultipleOf100 &&
    !isExceedingBalance &&
    !isExceedingMaxLimit;

  const QUICK_AMOUNTS = [300, 500, 1000, 2000, 5000] as const;

  const handleAmountChange = (raw: string) => {
    const digitsOnly = raw.replace(/\D/g, '');
    setAmountStr(digitsOnly);
  };

  const handleAmountKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === '.' || e.key === ',' || e.key === 'e' || e.key === 'E' || e.key === '+' || e.key === '-') {
      e.preventDefault();
    }
  };

  const handleSetPercent = (pct: number) => {
    const calculated = Math.floor(((maxAllowed * pct) / 100) / 100) * 100;
    setAmountStr(calculated >= 100 ? String(calculated) : '');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOption) {
      showToast('Please add or select a payout UPI ID or Bank account.', 'error');
      return;
    }
    if (!hasAmountInput || !isWholeNumber || !isMultipleOf100) {
      showToast('Please enter an amount in multiples of ₹100 (e.g., 300, 400, 500)', 'error');
      return;
    }
    if (isExceedingMaxLimit) {
      showToast(`Maximum sell order amount is ${formatINR(Number(maxOrderAmount))}.`, 'error');
      return;
    }
    if (isExceedingBalance) {
      showToast('Entered amount exceeds your available wallet balance.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const payoutMethod = activeOption.kind;
      const payoutDetails =
        activeOption.kind === 'upi'
          ? `UPI ID: ${activeOption.rawUpi}${activeOption.provider ? ` (${activeOption.provider.toUpperCase()})` : ''}`
          : `Bank: ${activeOption.bankName} - A/C ${activeOption.accountNumber} (IFSC: ${activeOption.ifsc}, Holder: ${activeOption.holder})`;

      const res = await createSellInrOrder({
        user,
        amount: currentAmount,
        payoutMethod,
        payoutDetails,
        payerUpiId: activeOption.kind === 'upi' ? activeOption.rawUpi : undefined,
      });

      showToast(
        `Sell order for ${formatINR(currentAmount)} placed successfully! Admin will process your payout.`,
        'success'
      );
      onSuccess(res.order, res.newWalletBalance, res.newFrozenBalance);
      onClose();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to place sell order.',
        'error'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sell-inr-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 animate-in fade-in duration-200"
    >
      <div className="relative w-full max-w-md rounded-3xl bg-gradient-to-b from-[#1E1912] via-[#14120E] to-[#0D0B08] border border-[#D4AF37]/35 p-6 shadow-[0_25px_60px_rgba(0,0,0,0.8)] space-y-5">
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          disabled={submitting}
          className="absolute right-4 top-4 w-9 h-9 rounded-full glass-card hover:border-[#D4AF37]/50 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          aria-label="Close Sell INR dialog"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Modal Header */}
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl gold-logo-badge flex items-center justify-center shadow-lg shadow-[#D4AF37]/20 shrink-0">
            <Zap className="w-6 h-6 text-[#14120E]" />
          </div>
          <div>
            <h2 id="sell-inr-modal-title" className="text-lg font-extrabold text-white">Sell INR</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Direct settlement to your saved UPI or Bank account
            </p>
          </div>
        </div>

        {/* Available Wallet Balance Pill */}
        <div className="rounded-2xl glass-card p-4 border border-[#D4AF37]/20 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl glass-inset flex items-center justify-center text-[#F3E5AB]">
              <Wallet className="w-4 h-4" />
            </div>
            <div>
              <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                Available to Sell
              </p>
              <p className="text-base font-extrabold font-mono text-[#F3E5AB] tabular-nums mt-0.5">
                {formatINR(availableBalance)}
              </p>
            </div>
          </div>
          <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[11px] font-bold">
            0% Cashout Fee
          </span>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Payout Destination Selector */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor={selectId} className="text-xs font-bold text-slate-300">
                Receive Payout via
              </label>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAddPayment();
                }}
                className="text-[11px] font-bold text-[#F3E5AB] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                Add New Method
              </button>
            </div>

            {options.length === 0 ? (
              <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-bold text-amber-300">
                      No Saved UPI ID or Bank Account
                    </p>
                    <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                      You need to save at least one UPI ID or Bank Account before selling INR.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAddPayment();
                  }}
                  className="w-full min-h-[38px] rounded-xl gold-btn text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add UPI or Bank Now
                </button>
              </div>
            ) : (
              <div className="relative">
                <button
                  id={selectId}
                  type="button"
                  onClick={() => setSelectorOpen((v) => !v)}
                  className="w-full min-h-[50px] px-3.5 rounded-xl glass-inset border border-[#D4AF37]/35 hover:border-[#D4AF37]/60 text-left flex items-center justify-between gap-3 cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg glass-card flex items-center justify-center text-[#F3E5AB] shrink-0">
                      {activeOption?.kind === 'upi' ? (
                        <QrCode className="w-4 h-4" />
                      ) : (
                        <Building2 className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold font-mono text-white truncate">
                        {activeOption?.label}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {activeOption?.sublabel}
                      </p>
                    </div>
                  </div>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
                      selectorOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {selectorOpen && (
                  <div className="absolute top-full left-0 right-0 mt-2 z-20 rounded-2xl bg-[#1A1611] border border-[#D4AF37]/45 shadow-2xl overflow-hidden divide-y divide-[#D4AF37]/15 animate-in fade-in zoom-in-95 duration-150 max-h-56 overflow-y-auto">
                    {options.map((opt) => {
                      const isSelected = activeOption?.id === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setSelectedOptionId(opt.id);
                            setSelectorOpen(false);
                          }}
                          className={`w-full p-3 text-left flex items-center justify-between gap-3 hover:bg-[#D4AF37]/10 transition-colors cursor-pointer ${
                            isSelected ? 'bg-[#D4AF37]/15' : ''
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-7 h-7 rounded-lg glass-inset flex items-center justify-center text-[#F3E5AB] shrink-0">
                              {opt.kind === 'upi' ? (
                                <QrCode className="w-3.5 h-3.5" />
                              ) : (
                                <Building2 className="w-3.5 h-3.5" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <p className="text-xs font-bold font-mono text-white truncate">
                                {opt.label}
                              </p>
                              <p className="text-[10px] text-slate-400 truncate">
                                {opt.sublabel}
                              </p>
                            </div>
                          </div>
                          {isSelected && (
                            <Check className="w-4 h-4 text-[#F3E5AB] shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Amount Input */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor={amountInputId} className="text-xs font-bold text-slate-300">
                Amount (INR)
              </label>
              <span className="text-[11px] text-slate-400">
                Multiples of ₹100{hasMaxLimit ? ` · Max ${formatINR(Number(maxOrderAmount))}` : ''}
              </span>
            </div>

            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-lg font-bold text-[#F3E5AB]">
                ₹
              </span>
              <input
                id={amountInputId}
                type="number"
                inputMode="numeric"
                min={100}
                max={maxMultipleOf100 > 0 ? maxMultipleOf100 : undefined}
                step={100}
                value={amountStr}
                onChange={(e) => handleAmountChange(e.target.value)}
                onKeyDown={handleAmountKeyDown}
                placeholder="e.g. 300, 400, 500"
                className="w-full min-h-[48px] pl-9 pr-16 rounded-xl glass-inset border border-[#D4AF37]/35 text-white font-mono text-base font-bold placeholder-slate-600 focus:outline-none focus:border-[#D4AF37] focus:ring-1 focus:ring-[#D4AF37]"
              />
              <button
                type="button"
                onClick={() => setAmountStr(maxMultipleOf100 >= 100 ? String(maxMultipleOf100) : '')}
                disabled={maxMultipleOf100 < 100}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 px-2 py-1 rounded-lg bg-[#D4AF37]/20 border border-[#D4AF37]/40 text-[#F3E5AB] text-[10px] font-extrabold hover:bg-[#D4AF37]/30 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                MAX
              </button>
            </div>

            {/* Quick-Select Fixed Amount Chips */}
            <div className="grid grid-cols-5 gap-1.5 pt-1">
              {QUICK_AMOUNTS.map((amt) => {
                const isSelected = isWholeNumber && currentAmount === amt;
                const exceeds = amt > maxAllowed;
                return (
                  <button
                    key={amt}
                    type="button"
                    disabled={exceeds}
                    onClick={() => setAmountStr(String(amt))}
                    className={`min-h-[32px] rounded-lg text-[11px] font-bold font-mono transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                      isSelected
                        ? 'gold-btn text-[#14120E]'
                        : 'glass-card hover:border-[#D4AF37]/50 text-slate-200 hover:text-white'
                    }`}
                  >
                    ₹{amt}
                  </button>
                );
              })}
            </div>

            {/* Quick Percentage Chips */}
            <div className="grid grid-cols-4 gap-2 pt-0.5">
              {[25, 50, 75, 100].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => handleSetPercent(pct)}
                  className="min-h-[30px] rounded-lg glass-card hover:border-[#D4AF37]/50 text-slate-300 hover:text-white text-[11px] font-bold transition-colors cursor-pointer"
                >
                  {pct === 100 ? 'Max' : `${pct}%`}
                </button>
              ))}
            </div>

            {isNotMultipleOf100 && (
              <p className="text-[11px] text-rose-400 font-semibold flex items-center gap-1 mt-1">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                Please enter an amount in multiples of ₹100 (e.g., 300, 400, 500)
              </p>
            )}
            {!isNotMultipleOf100 && isExceedingMaxLimit && (
              <p className="text-[11px] text-rose-400 font-semibold flex items-center gap-1 mt-1">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                Maximum sell order amount is {formatINR(Number(maxOrderAmount))}.
              </p>
            )}
            {!isNotMultipleOf100 && !isExceedingMaxLimit && isExceedingBalance && (
              <p className="text-[11px] text-rose-400 font-semibold flex items-center gap-1 mt-1">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                Amount exceeds your available balance of {formatINR(availableBalance)}.
              </p>
            )}
          </div>

          {/* Breakdown / Review Card */}
          {currentAmount > 0 && (
            <div className="rounded-2xl glass-inset p-3.5 border border-[#D4AF37]/20 space-y-2 text-xs">
              <div className="flex items-center justify-between text-slate-400">
                <span>Cashout Amount</span>
                <span className="font-mono text-white font-bold">{formatINR(currentAmount)}</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>Platform Fee</span>
                <span className="text-emerald-400 font-bold">₹0 (Free)</span>
              </div>
              <div className="pt-2 border-t border-[#D4AF37]/15 flex items-center justify-between font-bold text-white">
                <span>Net Transfer Amount</span>
                <span className="text-sm font-mono text-[#F3E5AB]">{formatINR(currentAmount)}</span>
              </div>
            </div>
          )}

          {/* Security Notice */}
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>Funds are placed in escrow until verified by admin.</span>
          </div>

          {/* Submit Button */}
          <button
            type="submit"
            disabled={submitting || !isAmountValid || !activeOption}
            className="w-full min-h-[48px] rounded-xl gold-btn text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-[#D4AF37]/25 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-[#14120E]" />
                Processing Sell Order...
              </>
            ) : (
              <>
                <Lock className="w-4 h-4 text-[#14120E]" />
                Confirm &amp; Sell INR
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
