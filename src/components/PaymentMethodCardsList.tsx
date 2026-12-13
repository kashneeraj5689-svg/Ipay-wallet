import { useState } from 'react';
import {
  Eye,
  EyeOff,
  FileText,
  Landmark,
  Loader2,
  Plus,
  QrCode,
  Smartphone,
  Trash2,
} from 'lucide-react';
import type {
  BankAccount,
  PaymentMethodBank,
  PaymentMethodUpi,
  UserPaymentMethods,
} from '../types/ipay';
import {
  deletePaymentMethod,
  togglePaymentMethodAvailability,
} from '../lib/database';
import { isValidSafeImageUrl, maskAccountNumber } from '../lib/utils';
import { UPI_APP_OPTIONS } from './AddPaymentMethodTabs';
import { useToast } from './Toast';

interface PaymentMethodCardsListProps {
  uid: string;
  paymentMethods: UserPaymentMethods;
  onUpdated: (result: {
    methods: UserPaymentMethods;
    bankAccount: BankAccount;
    sellingEnabled: boolean;
  }) => void;
  onPreviewQr?: (url: string, subtitle?: string) => void;
  onQuickAdd?: (tab: 'upi' | 'bank') => void;
}

const EXTRA_UPI_BADGE: Record<string, { name: string; shortLabel: string; badgeBg: string }> = {
  airtel: { name: 'Airtel', shortLabel: 'AT', badgeBg: 'bg-[#E40000] text-white' },
};

export function PaymentMethodCardsList({
  uid,
  paymentMethods,
  onUpdated,
  onPreviewQr,
  onQuickAdd,
}: PaymentMethodCardsListProps) {
  const { showToast } = useToast();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [revealedBankIds, setRevealedBankIds] = useState<Record<string, boolean>>({});
  const upiList = Array.isArray(paymentMethods?.upi) ? paymentMethods.upi : [];
  const bankList = Array.isArray(paymentMethods?.bank) ? paymentMethods.bank : [];

  const handleToggle = async (type: 'upi' | 'bank', item: PaymentMethodUpi | PaymentMethodBank) => {
    const key = `${type}:${item.id}`;
    setBusyKey(key);
    try {
      const next = !item.isAvailable;
      const res = await togglePaymentMethodAvailability(uid, type, item.id, next);
      onUpdated(res);
      showToast(
        next
          ? `${type === 'upi' ? 'UPI ID' : 'Bank account'} turned ON.`
          : `${type === 'upi' ? 'UPI ID' : 'Bank account'} turned OFF.`,
        'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update availability.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (type: 'upi' | 'bank', id: string) => {
    const key = `${type}:${id}`;
    setBusyKey(key);
    try {
      const res = await deletePaymentMethod(uid, type, id);
      onUpdated(res);
      setConfirmDeleteKey(null);
      showToast(`${type === 'upi' ? 'UPI ID' : 'Bank account'} removed.`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete account.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const hasUpi = upiList.length > 0;
  const hasBank = bankList.length > 0;

  if (!hasUpi && !hasBank) {
    return (
      <div className="py-10 px-5 flex flex-col items-center justify-center text-center">
        <div className="w-12 h-12 rounded-2xl glass-inset text-slate-500 flex items-center justify-center mb-3">
          <FileText className="w-6 h-6" />
        </div>
        <p className="text-sm font-bold text-slate-300">No payment accounts linked</p>
        <p className="text-xs text-slate-400 mt-1 max-w-[260px]">
          Add your UPI ID or Bank Account separately to receive direct payouts.
        </p>
        {onQuickAdd && (
          <div className="flex items-center gap-2 mt-4">
            <button
              type="button"
              onClick={() => onQuickAdd('upi')}
              className="min-h-[36px] px-3.5 rounded-full gold-btn text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add UPI
            </button>
            <button
              type="button"
              onClick={() => onQuickAdd('bank')}
              className="min-h-[36px] px-3.5 rounded-full glass-inset hover:border-[#D4AF37]/40 text-white text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Bank
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Saved UPI IDs Section */}
      <div className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <Smartphone className="w-3.5 h-3.5 text-[#F3E5AB]" />
            <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
              Saved UPI IDs ({upiList.length})
            </span>
          </div>
          {onQuickAdd && (
            <button
              type="button"
              onClick={() => onQuickAdd('upi')}
              className="text-[11px] font-bold text-[#F3E5AB] hover:underline cursor-pointer"
            >
              + Add UPI
            </button>
          )}
        </div>

        {!hasUpi ? (
          <div className="rounded-xl glass-inset px-3.5 py-3 text-xs text-slate-400">
            No UPI IDs added yet.
          </div>
        ) : (
          <div className="space-y-2">
            {upiList.map((item) => {
              const tool =
                UPI_APP_OPTIONS.find((t) => t.id === item.upiApp) ||
                EXTRA_UPI_BADGE[item.upiApp || ''];
              const key = `upi:${item.id}`;
              const isBusy = busyKey === key;
              const confirmingDelete = confirmDeleteKey === key;

              return (
                <div key={item.id} className="rounded-xl glass-inset p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span
                        className={`w-9 h-9 rounded-xl text-xs font-extrabold flex items-center justify-center shrink-0 ${
                          tool?.badgeBg || 'bg-[#D4AF37]/20 text-[#F3E5AB]'
                        }`}
                      >
                        {tool?.shortLabel || 'UP'}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="px-1.5 py-0.5 rounded gold-logo-badge text-[10px] font-extrabold uppercase tracking-wide">
                            UPI
                          </span>
                          <p className="text-xs font-bold text-white">
                            {tool?.name || item.upiApp || 'UPI'}
                          </p>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              item.isAvailable
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : 'bg-rose-500/15 text-rose-400'
                            }`}
                          >
                            {item.isAvailable ? 'Available' : 'Unavailable'}
                          </span>
                        </div>
                        <p className="text-xs font-mono text-[#F3E5AB] truncate mt-1">
                          {item.upiId}
                        </p>
                        {item.holderName && (
                          <p className="text-[11px] text-slate-400 truncate mt-0.5">
                            Holder: {item.holderName}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {item.qrBase64 && isValidSafeImageUrl(item.qrBase64) ? (
                        <button
                          type="button"
                          onClick={() => onPreviewQr?.(item.qrBase64 || '', item.upiId)}
                          className="w-9 h-9 rounded-lg bg-white p-0.5 border border-[#D4AF37]/30 cursor-pointer"
                          title="View UPI QR"
                        >
                          <img
                            src={item.qrBase64}
                            alt="UPI QR"
                            className="w-full h-full object-contain"
                          />
                        </button>
                      ) : (
                        <div className="w-9 h-9 rounded-lg glass-card flex items-center justify-center text-slate-500">
                          <QrCode className="w-4 h-4" />
                        </div>
                      )}

                      <button
                        type="button"
                        role="switch"
                        aria-checked={item.isAvailable}
                        aria-label={`Toggle ${item.upiId}`}
                        disabled={isBusy}
                        onClick={() => handleToggle('upi', item)}
                        className={`min-h-[32px] px-2.5 rounded-full text-[11px] font-extrabold transition-colors cursor-pointer ${
                          item.isAvailable
                            ? 'bg-emerald-500 text-[#0B0D10]'
                            : 'glass-card text-slate-300'
                        }`}
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : item.isAvailable ? (
                          'ON'
                        ) : (
                          'OFF'
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          setConfirmDeleteKey((prev) => (prev === key ? null : key))
                        }
                        aria-label={`Delete ${item.upiId}`}
                        className="w-8 h-8 rounded-lg glass-card hover:border-rose-400/60 text-slate-400 hover:text-rose-400 flex items-center justify-center transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {confirmingDelete && (
                    <div className="pt-2 border-t border-white/10 flex items-center justify-between gap-2 text-xs">
                      <span className="text-rose-400 font-semibold">Delete this UPI ID?</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteKey(null)}
                          className="min-h-[28px] px-2.5 rounded-lg glass-card text-slate-300 font-semibold cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleDelete('upi', item.id)}
                          className="min-h-[28px] px-2.5 rounded-lg bg-rose-500 text-white font-bold cursor-pointer"
                        >
                          {isBusy ? 'Removing...' : 'Confirm'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Saved Bank Accounts Section */}
      <div className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <Landmark className="w-3.5 h-3.5 text-emerald-400" />
            <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
              Saved Bank Accounts ({bankList.length})
            </span>
          </div>
          {onQuickAdd && (
            <button
              type="button"
              onClick={() => onQuickAdd('bank')}
              className="text-[11px] font-bold text-[#F3E5AB] hover:underline cursor-pointer"
            >
              + Add Bank
            </button>
          )}
        </div>

        {!hasBank ? (
          <div className="rounded-xl glass-inset px-3.5 py-3 text-xs text-slate-400">
            No bank accounts added yet.
          </div>
        ) : (
          <div className="space-y-2">
            {bankList.map((item) => {
              const key = `bank:${item.id}`;
              const isBusy = busyKey === key;
              const confirmingDelete = confirmDeleteKey === key;

              return (
                <div key={item.id} className="rounded-xl glass-inset p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-emerald-400 flex items-center justify-center shrink-0">
                        <Landmark className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500 text-[#0B0D10] text-[10px] font-extrabold uppercase tracking-wide">
                            BANK
                          </span>
                          <p className="text-xs font-bold text-white truncate">
                            {item.bankName}
                          </p>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              item.isAvailable
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : 'bg-rose-500/15 text-rose-400'
                            }`}
                          >
                            {item.isAvailable ? 'Available' : 'Unavailable'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                          <p className="text-xs font-mono text-white tabular-nums">
                            {revealedBankIds[item.id]
                              ? item.accountNumber
                              : maskAccountNumber(item.accountNumber)}{' '}
                            · <span className="text-[#F3E5AB]">{item.ifsc}</span>
                          </p>
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedBankIds((prev) => ({
                                ...prev,
                                [item.id]: !prev[item.id],
                              }))
                            }
                            aria-label={
                              revealedBankIds[item.id]
                                ? 'Hide account number'
                                : 'Show account number'
                            }
                            className="p-0.5 rounded text-slate-400 hover:text-[#F3E5AB] transition-colors cursor-pointer"
                          >
                            {revealedBankIds[item.id] ? (
                              <EyeOff className="w-3.5 h-3.5" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                        <p className="text-[11px] text-slate-400 truncate mt-0.5">
                          Holder: {item.accountHolder}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={item.isAvailable}
                        aria-label={`Toggle ${item.bankName}`}
                        disabled={isBusy}
                        onClick={() => handleToggle('bank', item)}
                        className={`min-h-[32px] px-2.5 rounded-full text-[11px] font-extrabold transition-colors cursor-pointer ${
                          item.isAvailable
                            ? 'bg-emerald-500 text-[#0B0D10]'
                            : 'glass-card text-slate-300'
                        }`}
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : item.isAvailable ? (
                          'ON'
                        ) : (
                          'OFF'
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          setConfirmDeleteKey((prev) => (prev === key ? null : key))
                        }
                        aria-label={`Delete ${item.bankName}`}
                        className="w-8 h-8 rounded-lg glass-card hover:border-rose-400/60 text-slate-400 hover:text-rose-400 flex items-center justify-center transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {confirmingDelete && (
                    <div className="pt-2 border-t border-white/10 flex items-center justify-between gap-2 text-xs">
                      <span className="text-rose-400 font-semibold">Delete this Bank Account?</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteKey(null)}
                          className="min-h-[28px] px-2.5 rounded-lg glass-card text-slate-300 font-semibold cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleDelete('bank', item.id)}
                          className="min-h-[28px] px-2.5 rounded-lg bg-rose-500 text-white font-bold cursor-pointer"
                        >
                          {isBusy ? 'Removing...' : 'Confirm'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
