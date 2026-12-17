import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Expand,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { fetchMarketOrderProofMedia, fetchOrderProofMedia } from '../lib/database';
import { copyText, formatDateTime, formatINR, isValidSafeImageUrl } from '../lib/utils';
import { useToast } from './Toast';

export interface VerifyReleaseTarget {
  marketOrderId: string;
  orderId?: string;
  amount: number;
  buyerName?: string;
  utrNumber?: string;
  screenshotUrl?: string;
  paymentSubmittedAt?: number;
}

interface VerifyReleaseModalProps {
  target: VerifyReleaseTarget;
  releasing?: boolean;
  onClose: () => void;
  onConfirmRelease: (target: VerifyReleaseTarget) => void;
  onRaiseAppeal: (target: VerifyReleaseTarget) => void;
  onPreviewImage?: (url: string, subtitle?: string) => void;
}

export function VerifyReleaseModal({
  target,
  releasing = false,
  onClose,
  onConfirmRelease,
  onRaiseAppeal,
  onPreviewImage,
}: VerifyReleaseModalProps) {
  const { showToast } = useToast();
  const [copiedUtr, setCopiedUtr] = useState(false);
  const [lazyScreenshot, setLazyScreenshot] = useState('');
  const [loadingScreenshot, setLoadingScreenshot] = useState(false);

  useEffect(() => {
    setLazyScreenshot('');
    if (target.screenshotUrl) {
      setLoadingScreenshot(false);
      return;
    }
    let active = true;
    setLoadingScreenshot(true);
    fetchMarketOrderProofMedia(target.marketOrderId)
      .then(async (media) => {
        let url = media.paymentScreenshot || media.proofImageBase64 || '';
        if (!url && target.orderId) {
          const orderMedia = await fetchOrderProofMedia(target.orderId).catch(() => null);
          url = orderMedia?.paymentScreenshot || orderMedia?.proofImageBase64 || '';
        }
        if (active && url) {
          setLazyScreenshot(url);
        }
      })
      .catch(() => {
        // Ignore fetch errors cleanly
      })
      .finally(() => {
        if (active) setLoadingScreenshot(false);
      });
    return () => {
      active = false;
    };
  }, [target.marketOrderId, target.orderId, target.screenshotUrl]);

  const resolvedScreenshot = target.screenshotUrl || lazyScreenshot;
  const utr = (target.utrNumber || '').trim();
  const hasScreenshot = Boolean(resolvedScreenshot && isValidSafeImageUrl(resolvedScreenshot));

  const handleCopyUtr = async () => {
    if (!utr) return;
    const ok = await copyText(utr);
    if (ok) {
      setCopiedUtr(true);
      showToast(`UTR ${utr} copied!`, 'success');
      window.setTimeout(() => setCopiedUtr(false), 1800);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-md glass-modal rounded-t-3xl sm:rounded-2xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              Verify &amp; Release Funds
            </h2>
            <p className="text-[11px] font-mono text-slate-400 mt-0.5 truncate">
              {target.orderId || target.marketOrderId}
            </p>
          </div>
          <button
            type="button"
            disabled={releasing}
            onClick={onClose}
            className="min-h-[38px] min-w-[38px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer disabled:opacity-50"
            aria-label="Close verification modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-5 space-y-4">
          {/* Amount & Buyer Summary */}
          <div className="glass-card rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Order Amount
                </p>
                <p className="text-2xl font-extrabold font-mono text-white tabular-nums mt-0.5">
                  {formatINR(target.amount)}
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-md bg-emerald-500/15 border border-emerald-400/35 text-emerald-400 text-[11px] font-bold">
                Payment Submitted
              </span>
            </div>

            <div className="pt-2.5 border-t border-white/10 flex items-center justify-between text-xs">
              <span className="text-slate-400 inline-flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5 text-[#F3E5AB]" />
                Matched Buyer
              </span>
              <span className="font-bold text-white">{target.buyerName || 'Verified Buyer'}</span>
            </div>

            {target.paymentSubmittedAt ? (
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Submitted At</span>
                <span className="font-medium text-slate-200 tabular-nums">
                  {formatDateTime(target.paymentSubmittedAt)}
                </span>
              </div>
            ) : null}
          </div>

          {/* Buyer UTR Number Box */}
          <div className="glass-card rounded-2xl p-4 space-y-2">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#F3E5AB]">
              Buyer Submitted UTR / Reference Number
            </p>
            <div className="rounded-xl glass-inset px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-sm font-extrabold font-mono tracking-wider text-white break-all">
                {utr || 'Not provided'}
              </span>
              {utr && (
                <button
                  type="button"
                  onClick={handleCopyUtr}
                  className="min-h-[34px] px-3 rounded-lg bg-[#D4AF37]/15 hover:bg-[#D4AF37]/25 border border-[#D4AF37]/40 text-[#F3E5AB] text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
                >
                  {copiedUtr ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy
                    </>
                  )}
                </button>
              )}
            </div>
          </div>

          {/* Payment Screenshot Preview */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-slate-300">Payment Screenshot Proof</p>
              {hasScreenshot && onPreviewImage && (
                <button
                  type="button"
                  onClick={() =>
                    onPreviewImage(
                      resolvedScreenshot,
                      `Order ${target.orderId || target.marketOrderId} · UTR: ${utr || 'N/A'}`
                    )
                  }
                  className="text-[11px] font-bold text-[#F3E5AB] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <Expand className="w-3 h-3" />
                  Full Preview
                </button>
              )}
            </div>

            {hasScreenshot ? (
              <button
                type="button"
                onClick={() =>
                  onPreviewImage?.(
                    resolvedScreenshot,
                    `Order ${target.orderId || target.marketOrderId} · UTR: ${utr || 'N/A'}`
                  )
                }
                className="w-full rounded-2xl glass-card p-2 hover:border-[#D4AF37]/45 transition-colors cursor-pointer block"
              >
                <img
                  src={resolvedScreenshot}
                  alt="Buyer payment proof screenshot"
                  referrerPolicy="no-referrer"
                  className="w-full max-h-60 object-contain rounded-xl bg-white"
                />
              </button>
            ) : loadingScreenshot ? (
              <div className="rounded-2xl glass-inset px-4 py-6 flex items-center justify-center gap-2 text-xs text-slate-300">
                <Loader2 className="w-4 h-4 animate-spin text-[#F3E5AB]" />
                Loading payment screenshot...
              </div>
            ) : (
              <div className="rounded-2xl glass-inset px-4 py-6 text-center text-xs text-slate-400">
                No screenshot image attached for this submission.
              </div>
            )}
          </div>

          {/* Safety Check Reminder */}
          <div className="rounded-xl bg-[#D4AF37]/10 border border-[#D4AF37]/30 px-3.5 py-2.5 text-[11px] text-[#F3E5AB] leading-relaxed">
            Verify inside your bank or UPI app that <span className="font-bold text-white">{formatINR(target.amount)}</span> has been credited with UTR{' '}
            <span className="font-mono font-bold text-white">{utr || '—'}</span> before releasing funds.
          </div>

          {/* Action Buttons */}
          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              disabled={releasing}
              onClick={() => onConfirmRelease(target)}
              className="w-full min-h-[48px] rounded-full gold-btn disabled:opacity-60 text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-[#D4AF37]/20"
            >
              {releasing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Confirming &amp; Releasing Funds...
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  Confirm &amp; Release Funds
                </>
              )}
            </button>

            <button
              type="button"
              disabled={releasing}
              onClick={() => onRaiseAppeal(target)}
              className="w-full min-h-[44px] rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 disabled:opacity-60 text-rose-400 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <ShieldAlert className="w-4 h-4" />
              Raise Appeal / Issue
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
