import React, { useState } from 'react';
import {
  X,
  ShieldAlert,
  Upload,
  Loader2,
  Trash2,
  CheckCircle2,
  Clock,
  AlertTriangle,
} from 'lucide-react';
import type { OrderRecord, UserRecord } from '../types/ipay';
import { submitExpiredOrderAppeal } from '../lib/database';
import {
  compressImageToBase64,
  formatDateTime,
  formatINR,
  isValidSafeImageUrl,
} from '../lib/utils';
import { useToast } from './Toast';

interface ExpiredOrderAppealModalProps {
  order: OrderRecord;
  user: UserRecord;
  onClose: () => void;
  onSubmitted: (updatedOrder: OrderRecord) => void;
}

export function ExpiredOrderAppealModal({
  order,
  user,
  onClose,
  onSubmitted,
}: ExpiredOrderAppealModalProps) {
  const { showToast } = useToast();
  const [reason, setReason] = useState(
    'I completed the UPI payment but the 10-minute timer expired before I could submit the proof.'
  );
  const [utrNumber, setUtrNumber] = useState(order.utrNumber || '');
  const [bankName, setBankName] = useState(order.payerUpiId ? 'UPI' : '');
  const [proofBase64, setProofBase64] = useState(
    order.paymentScreenshot || order.proofImageBase64 || ''
  );
  const [compressingImg, setCompressingImg] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCompressingImg(true);
    setErrorMsg('');
    try {
      const base64 = await compressImageToBase64(file, 800, 0.6);
      setProofBase64(base64);
      showToast('Payment screenshot attached', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to process screenshot.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setCompressingImg(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const cleanReason = reason.trim();
    const cleanUtr = utrNumber.replace(/\D/g, '').trim();

    if (cleanReason.length < 5) {
      setErrorMsg('Please enter a clear explanation for your appeal (at least 5 characters).');
      return;
    }
    if (!/^\d{12}$/.test(cleanUtr)) {
      setErrorMsg('Please enter a valid 12-digit numeric UTR number.');
      return;
    }
    if (!proofBase64 || !isValidSafeImageUrl(proofBase64)) {
      setErrorMsg('Please upload your payment screenshot for admin review.');
      return;
    }

    setSubmitting(true);
    try {
      const updated = await submitExpiredOrderAppeal({
        orderId: order.orderId,
        marketOrderId: order.marketOrderId,
        user,
        reason: cleanReason,
        utrNumber: cleanUtr,
        proofImageBase64: proofBase64,
        bankName: bankName.trim() || undefined,
      });

      showToast('Appeal submitted! Status set to "Appeal Under Review".', 'success');
      onSubmitted(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to submit appeal.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center">
      <div className="w-full max-w-md glass-modal rounded-t-3xl sm:rounded-2xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              Appeal / Dispute
            </h2>
            <p className="text-xs font-mono text-slate-400 mt-0.5">{order.orderId}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
            aria-label="Close appeal modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-5 space-y-4">
          {/* Order Snapshot Card */}
          <div className="glass-card-strong rounded-2xl p-4 space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Order Amount</span>
              <span className="text-rose-400 font-semibold flex items-center gap-1">
                <Clock className="w-3 h-3" />
                Time Expired
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-2xl font-extrabold font-mono text-white tabular-nums">
                {formatINR(order.amount)}
              </span>
              <span className="text-xs font-bold text-emerald-400 tabular-nums">
                +{formatINR(order.commissionAmount)} Bonus
              </span>
            </div>
            <div className="pt-2 border-t border-[#D4AF37]/15 flex items-center justify-between text-xs text-slate-400">
              <span>Locked At</span>
              <span className="text-slate-300 tabular-nums font-mono">
                {formatDateTime(order.lockedAt || order.createdAt)}
              </span>
            </div>
          </div>

          {/* Info Notice */}
          <div className="rounded-xl bg-amber-500/12 border border-amber-400/40 p-3.5 flex items-start gap-2.5 text-xs text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <p>
              <span className="font-bold text-amber-300">Paid before expiry?</span> If you
              already transferred funds, provide your UTR and screenshot below. Once submitted,
              your order will be marked <span className="font-bold text-white">Appeal Under Review</span> and
              audited by our support team.
            </p>
          </div>

          <div className="glass-card rounded-2xl p-4 space-y-4">
            {/* Reason for Appeal */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Reason / Message <span className="text-rose-400">*</span>
              </label>
              <textarea
                required
                rows={3}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                placeholder="Explain what happened (e.g. transferred via PhonePe, app froze right before submission)..."
                className="w-full p-3 rounded-xl glass-inset text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37] resize-none"
              />
            </div>

            {/* UTR Number */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                12-Digit UTR Number <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={12}
                required
                value={utrNumber}
                onChange={(e) => {
                  setUtrNumber(e.target.value.replace(/\D/g, '').slice(0, 12));
                  if (errorMsg) setErrorMsg('');
                }}
                placeholder="Enter 12-digit UTR (e.g. 425619874523)"
                className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm font-mono text-white placeholder:font-sans placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            {/* Bank or App Name */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Payment Source App / Bank <span className="text-slate-400">(Optional)</span>
              </label>
              <input
                type="text"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder="e.g. PhonePe, Google Pay, Paytm, HDFC"
                className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            {/* Payment Proof Screenshot */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Payment Screenshot <span className="text-rose-400">*</span>
              </label>
              {proofBase64 && isValidSafeImageUrl(proofBase64) ? (
                <div className="relative rounded-xl border border-emerald-500/40 p-2 bg-emerald-500/10 space-y-2">
                  <img
                    src={proofBase64}
                    alt="Payment proof"
                    referrerPolicy="no-referrer"
                    className="w-full max-h-40 object-contain rounded-lg bg-black/40"
                  />
                  <div className="flex items-center justify-between text-xs text-emerald-300 px-1">
                    <span className="flex items-center gap-1 font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Screenshot attached
                    </span>
                    <button
                      type="button"
                      onClick={() => setProofBase64('')}
                      className="text-rose-400 hover:text-rose-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Remove
                    </button>
                  </div>
                </div>
              ) : (
                <label className="flex flex-col items-center justify-center p-4 rounded-xl border border-dashed border-[#D4AF37]/40 bg-[#D4AF37]/5 hover:bg-[#D4AF37]/10 transition-colors cursor-pointer text-center">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleImageUpload}
                    disabled={compressingImg}
                    className="hidden"
                  />
                  {compressingImg ? (
                    <div className="flex items-center gap-2 text-xs text-[#F3E5AB]">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Optimizing image...</span>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <Upload className="w-5 h-5 mx-auto text-[#D4AF37]" />
                      <p className="text-xs font-semibold text-white">Upload Payment Receipt</p>
                      <p className="text-[11px] text-slate-400">PNG, JPG, WEBP (Max 5MB)</p>
                    </div>
                  )}
                </label>
              )}
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-400/40 p-3 text-xs text-rose-300 font-semibold">
              {errorMsg}
            </div>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={submitting || compressingImg}
              className="w-full min-h-[48px] rounded-full gold-btn disabled:opacity-55 text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Submitting Appeal...
                </>
              ) : (
                <>
                  <ShieldAlert className="w-4 h-4" />
                  Submit Appeal
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
