import React, { useState } from 'react';
import { X, Upload, Loader2, Trash2, AlertTriangle, ShieldCheck } from 'lucide-react';
import type { OrderRecord, UserRecord } from '../types/ipay';
import { submitLateOrderProof } from '../lib/database';
import { compressImageToBase64, formatINR } from '../lib/utils';
import { useToast } from './Toast';

interface LateProofModalProps {
  order: OrderRecord;
  user: UserRecord;
  onClose: () => void;
  onSubmitted: (updatedOrder: OrderRecord) => void;
}

export function LateProofModal({
  order,
  user,
  onClose,
  onSubmitted,
}: LateProofModalProps) {
  const { showToast } = useToast();
  const [utrNumber, setUtrNumber] = useState(order.utrNumber || '');
  const [proofBase64, setProofBase64] = useState(order.proofImageBase64 || '');
  const [proofSizeKb, setProofSizeKb] = useState(
    order.proofImageBase64 ? Math.round((order.proofImageBase64.length * 3) / 4 / 1024) : 0
  );
  const [compressing, setCompressing] = useState(false);
  const [submitting, setSubmitting] = useState(false);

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const updated = await submitLateOrderProof({
        orderId: order.orderId,
        uid: user.uid,
        utrNumber,
        proofImageBase64: proofBase64,
      });
      showToast('Late payment proof submitted! Pending verification.', 'success');
      onSubmitted(updated);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Could not submit late payment proof.',
        'error'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center">
      <div className="w-full max-w-md glass-modal rounded-t-3xl sm:rounded-2xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-base font-bold text-white">Submit Late Payment Proof</h2>
            <p className="text-[11px] font-mono text-slate-400 mt-0.5">Order {order.orderId}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
            aria-label="Close late submission modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-5 space-y-4">
          {/* Summary */}
          <div className="glass-card-strong rounded-2xl p-4 space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Expired Order Recovery</span>
              <span className="px-2 py-0.5 rounded-md bg-[#D4AF37]/15 text-[#F3E5AB] font-bold">
                Late Submission
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-2xl font-extrabold font-mono tabular-nums text-white">
                {formatINR(order.amount)}
              </span>
              <span className="text-xs font-bold text-emerald-400 tabular-nums">
                +{formatINR(order.commissionAmount)} ({order.commissionRate}%)
              </span>
            </div>
            <div className="pt-2 border-t border-[#D4AF37]/15 flex items-center justify-between text-sm">
              <span className="text-slate-300">Expected Wallet Credit</span>
              <span className="font-bold font-mono tabular-nums text-[#F3E5AB]">
                {formatINR(order.totalPayout)}
              </span>
            </div>
          </div>

          {/* Info Note */}
          <div className="rounded-xl bg-[#D4AF37]/12 border border-[#D4AF37]/35 p-3 flex items-start gap-2.5 text-xs text-slate-200">
            <AlertTriangle className="w-4 h-4 text-[#F3E5AB] shrink-0 mt-0.5" />
            <p>
              This order timed out after 10 minutes. If you already transferred{' '}
              <span className="font-bold text-[#F3E5AB]">{formatINR(order.amount)}</span>, enter your
              12-digit UTR and screenshot below for verification.
            </p>
          </div>

          {/* UTR & Screenshot Form */}
          <div className="glass-card rounded-2xl p-4 space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                12-Digit UTR / Reference Number
              </label>
              <input
                type="text"
                required
                maxLength={12}
                value={utrNumber}
                onChange={(e) =>
                  setUtrNumber(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase())
                }
                placeholder="e.g. 432198765432"
                className="w-full min-h-[46px] px-3.5 rounded-xl glass-inset text-sm font-mono tracking-wider text-white placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
              />
              <p className="text-[11px] text-slate-400 mt-1">
                Enter exact 12-character UTR reference ({utrNumber.length}/12)
              </p>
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
                Submitting Late Proof...
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4" />
                Submit Proof for Review
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
