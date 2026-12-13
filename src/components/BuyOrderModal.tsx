import React, { useState } from 'react';
import {
  X,
  Copy,
  Check,
  Upload,
  QrCode,
  Loader2,
  Calculator,
  Trash2,
  ShieldCheck,
} from 'lucide-react';
import type { AppSettings, OrderRecord, UserRecord } from '../types/ipay';
import { createBuyOrder } from '../lib/database';
import {
  compressImageToBase64,
  copyText,
  formatINR,
  isValidSafeImageUrl,
} from '../lib/utils';
import { useToast } from './Toast';

interface BuyOrderModalProps {
  user: UserRecord;
  settings: AppSettings;
  onClose: () => void;
  onCreated: (order: OrderRecord) => void;
}

const QUICK_AMOUNTS = [2000, 5000, 10000, 20000, 50000];

export function BuyOrderModal({
  user,
  settings,
  onClose,
  onCreated,
}: BuyOrderModalProps) {
  const { showToast } = useToast();
  const [amountStr, setAmountStr] = useState('10000');
  const [utrNumber, setUtrNumber] = useState('');
  const [proofBase64, setProofBase64] = useState('');
  const [proofSizeKb, setProofSizeKb] = useState(0);
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [compressing, setCompressing] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const amount = Math.max(0, Number(amountStr) || 0);
  const commissionRate = Number(settings.commissionPercent || 2);
  const commissionAmount = Math.round((amount * commissionRate) / 100);
  const totalReturn = amount + commissionAmount;

  const handleCopyUpi = async () => {
    const ok = await copyText(settings.adminUpiId);
    if (ok) {
      setCopiedUpi(true);
      showToast('Merchant UPI ID copied to clipboard', 'success');
      window.setTimeout(() => setCopiedUpi(false), 2000);
    } else {
      showToast('Could not copy UPI ID', 'error');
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
      showToast(err instanceof Error ? err.message : 'Failed to process image', 'error');
    } finally {
      setCompressing(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (amount < settings.minOrderAmount || amount > settings.maxOrderAmount) {
      showToast(
        `Amount must be between ${formatINR(settings.minOrderAmount)} and ${formatINR(settings.maxOrderAmount)}.`,
        'error'
      );
      return;
    }

    setSubmitting(true);
    try {
      const order = await createBuyOrder({
        user,
        amount,
        commissionRate,
        utrNumber,
        proofImageBase64: proofBase64,
      });
      showToast('Deposit order submitted for verification!', 'success');
      onCreated(order);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create order.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const hasValidQr = isValidSafeImageUrl(settings.adminQrUrl);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center">
      <div className="w-full max-w-md glass-modal rounded-t-3xl sm:rounded-2xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-base font-bold text-white">Submit Deposit Proof</h2>
            <p className="text-xs text-slate-400">
              Limits: {formatINR(settings.minOrderAmount)} – {formatINR(settings.maxOrderAmount)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-5 space-y-4">
          {/* Amount Input & Quick Chips */}
          <div className="glass-card rounded-2xl p-4 space-y-3">
            <label className="block text-xs font-semibold text-slate-300">
              Deposit Amount (INR)
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-lg font-bold text-slate-400">
                ₹
              </span>
              <input
                type="number"
                inputMode="numeric"
                min={settings.minOrderAmount}
                max={settings.maxOrderAmount}
                required
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                className="w-full min-h-[48px] pl-9 pr-4 rounded-xl glass-inset text-xl font-bold font-mono tabular-nums text-white focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              {QUICK_AMOUNTS.map((chip) => {
                const active = amount === chip;
                return (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => setAmountStr(String(chip))}
                    className={`min-h-[36px] px-3 rounded-full text-xs font-bold tabular-nums transition-all cursor-pointer whitespace-nowrap ${
                      active
                        ? 'gold-pill-active'
                        : 'glass-inset text-slate-300 hover:text-white'
                    }`}
                  >
                    {formatINR(chip)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Auto-Calculator Box */}
          <div className="glass-card-strong rounded-2xl p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Calculator className="w-3.5 h-3.5 text-emerald-400" />
                Credit Breakdown
              </span>
              <span className="font-bold text-emerald-400 tabular-nums">
                +{commissionRate}% Bonus
              </span>
            </div>

            <div className="pt-2 border-t border-[#D4AF37]/15 space-y-1.5 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Deposit Amount</span>
                <span className="font-semibold font-mono tabular-nums text-white">
                  {formatINR(amount)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Bonus ({commissionRate}%)</span>
                <span className="font-semibold font-mono tabular-nums text-emerald-400">
                  +{formatINR(commissionAmount)}
                </span>
              </div>
              <div className="pt-2 border-t border-[#D4AF37]/15 flex items-center justify-between text-base font-bold">
                <span className="text-white">Total Wallet Credit</span>
                <span className="font-mono tabular-nums text-[#F3E5AB]">
                  {formatINR(totalReturn)}
                </span>
              </div>
            </div>
          </div>

          {/* Merchant Payment Destination */}
          <div className="glass-card rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                Pay to Merchant UPI
              </h3>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" />
                Verified Transfer
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 p-3 rounded-xl glass-inset">
              <div className="min-w-0">
                <p className="text-[11px] text-slate-400">Merchant UPI ID</p>
                <p className="text-sm font-bold font-mono text-[#F3E5AB] truncate">
                  {settings.adminUpiId}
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
                  src={settings.adminQrUrl}
                  alt="Merchant payment QR code"
                  referrerPolicy="no-referrer"
                  className="w-40 h-40 object-contain rounded-lg bg-white p-1"
                />
              ) : (
                <div className="py-4 text-center">
                  <QrCode className="w-12 h-12 text-slate-400 mx-auto mb-1.5" />
                  <p className="text-xs font-medium text-slate-300">
                    Pay {formatINR(amount)} via Direct UPI Payment and submit proof below
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* UTR Number & Screenshot Proof */}
          <div className="glass-card rounded-2xl p-4 space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                UTR / TXID Reference Number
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
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Upload Payment Screenshot
              </label>
              {proofBase64 ? (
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
                    {compressing ? 'Compressing screenshot...' : 'Tap to upload payment screenshot'}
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
              )}
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || compressing}
            className="w-full min-h-[48px] rounded-full gold-btn disabled:opacity-60 font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Submitting Order...
              </>
            ) : (
              `Submit Deposit (${formatINR(amount)})`
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
