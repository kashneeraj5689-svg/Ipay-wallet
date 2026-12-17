import React, { useEffect, useState } from 'react';
import {
  X,
  ShieldAlert,
  Upload,
  Video,
  Loader2,
  Trash2,
  CheckCircle2,
} from 'lucide-react';
import type { AppealRecord, UserRecord } from '../types/ipay';
import { fetchMarketOrderProofMedia, submitAppeal } from '../lib/database';
import {
  compressImageToBase64,
  formatINR,
  isValidSafeImageUrl,
  isValidSafeVideoUrl,
  readVideoFileToDataUrl,
} from '../lib/utils';
import { useToast } from './Toast';

export interface AppealTarget {
  marketOrderId: string;
  orderId?: string;
  amount: number;
  utrNumber?: string;
  screenshotUrl?: string;
  counterpartyName?: string;
  role: 'buyer' | 'seller';
}

interface AppealModalProps {
  user: UserRecord;
  target: AppealTarget;
  onClose: () => void;
  onSubmitted: (appeal: AppealRecord) => void;
}

export function AppealModal({ user, target, onClose, onSubmitted }: AppealModalProps) {
  const { showToast } = useToast();
  const [bankName, setBankName] = useState('');
  const [utrNumber, setUtrNumber] = useState(target.utrNumber || '');
  const [screenshotMode, setScreenshotMode] = useState<'upload' | 'url'>(
    target.screenshotUrl && !target.screenshotUrl.startsWith('data:') ? 'url' : 'upload'
  );
  const [screenshotData, setScreenshotData] = useState(target.screenshotUrl || '');
  const [videoMode, setVideoMode] = useState<'upload' | 'url'>('upload');
  const [videoProofUrl, setVideoProofUrl] = useState('');
  const [videoFileName, setVideoFileName] = useState('');
  const [reason, setReason] = useState('');
  const [compressingImg, setCompressingImg] = useState(false);
  const [loadingVideo, setLoadingVideo] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (target.screenshotUrl || !target.marketOrderId) return;
    let active = true;
    fetchMarketOrderProofMedia(target.marketOrderId)
      .then((media) => {
        const url = media.paymentScreenshot || media.proofImageBase64 || '';
        if (active && url) {
          setScreenshotData((prev) => prev || url);
          setScreenshotMode(url.startsWith('data:') ? 'upload' : 'url');
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [target.marketOrderId, target.screenshotUrl]);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCompressingImg(true);
    try {
      const base64 = await compressImageToBase64(file, 800, 0.6);
      setScreenshotData(base64);
      setScreenshotMode('upload');
      showToast('Payment screenshot updated', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to process image.', 'error');
    } finally {
      setCompressingImg(false);
    }
  };

  const handleVideoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoadingVideo(true);
    try {
      const dataUrl = await readVideoFileToDataUrl(file, 8);
      setVideoProofUrl(dataUrl);
      setVideoFileName(file.name);
      showToast('Screen recording attached', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not attach video file.', 'error');
    } finally {
      setLoadingVideo(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const appeal = await submitAppeal({
        marketOrderId: target.marketOrderId,
        orderId: target.orderId,
        currentUser: user,
        bankName,
        utrNumber,
        screenshotUrl: screenshotData,
        videoProofUrl,
        reason,
      });
      showToast('Dispute submitted! Funds are locked safely under review.', 'info');
      onSubmitted(appeal);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to submit dispute.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const hasValidVideo = isValidSafeVideoUrl(videoProofUrl);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center">
      <div className="w-full max-w-md glass-modal rounded-t-3xl sm:rounded-2xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-base font-bold text-white">Raise Dispute</h2>
            <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
              Disputed Amount:{' '}
              <span className="font-bold text-[#F3E5AB]">{formatINR(target.amount)}</span>
              {target.counterpartyName ? ` · With ${target.counterpartyName}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
            aria-label="Close dispute modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-5 space-y-4">
          {/* Protected Dispute Notice Banner */}
          <div className="rounded-xl bg-rose-500/12 border border-rose-400/40 p-3.5 flex items-start gap-2.5 text-xs text-rose-300">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
            <p>
              <span className="font-bold text-rose-400">Protected Dispute Review:</span> Filing a
              dispute locks{' '}
              <span className="font-bold text-white">{formatINR(target.amount)}</span> safely until
              support reviews your bank statement video and resolves the case.
            </p>
          </div>

          <div className="glass-card rounded-2xl p-4 space-y-4">
            {/* Bank Name */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Bank Name (Payment Source / Receiving Bank)
              </label>
              <input
                type="text"
                required
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder="e.g. HDFC Bank, State Bank of India"
                className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            {/* UTR Number */}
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
                className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm font-mono tracking-wider text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            {/* Payment Screenshot */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-semibold text-slate-300">
                  Payment Screenshot
                </label>
                <div className="inline-flex p-0.5 rounded-lg glass-inset">
                  <button
                    type="button"
                    onClick={() => setScreenshotMode('upload')}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold cursor-pointer ${
                      screenshotMode === 'upload' ? 'gold-pill-active' : 'text-slate-400'
                    }`}
                  >
                    Upload
                  </button>
                  <button
                    type="button"
                    onClick={() => setScreenshotMode('url')}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold cursor-pointer ${
                      screenshotMode === 'url' ? 'gold-pill-active' : 'text-slate-400'
                    }`}
                  >
                    URL
                  </button>
                </div>
              </div>

              {screenshotMode === 'upload' ? (
                screenshotData && isValidSafeImageUrl(screenshotData) ? (
                  <div className="rounded-xl glass-inset p-2">
                    <img
                      src={screenshotData}
                      alt="Attached payment screenshot"
                      referrerPolicy="no-referrer"
                      className="w-full max-h-40 object-contain rounded-lg bg-white"
                    />
                    <div className="mt-2 flex items-center justify-between px-1 text-xs">
                      <label className="text-[#F3E5AB] font-semibold hover:underline cursor-pointer">
                        Replace image
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleImageUpload}
                          className="sr-only"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => setScreenshotData('')}
                        className="text-rose-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Remove
                      </button>
                    </div>
                  </div>
                ) : (
                  <label className="flex flex-col items-center justify-center min-h-[88px] rounded-xl border-2 border-dashed border-[#D4AF37]/30 glass-inset hover:border-[#D4AF37] cursor-pointer p-3 text-center">
                    {compressingImg ? (
                      <Loader2 className="w-5 h-5 text-[#F3E5AB] animate-spin mb-1" />
                    ) : (
                      <Upload className="w-5 h-5 text-[#F3E5AB] mb-1" />
                    )}
                    <span className="text-xs font-semibold text-white">
                      {compressingImg ? 'Compressing...' : 'Upload Payment Screenshot'}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleImageUpload}
                      className="sr-only"
                    />
                  </label>
                )
              ) : (
                <input
                  type="url"
                  value={screenshotData.startsWith('data:') ? '' : screenshotData}
                  onChange={(e) => setScreenshotData(e.target.value)}
                  placeholder="https://example.com/screenshot.png"
                  className="w-full min-h-[42px] px-3 rounded-xl glass-inset text-xs font-mono text-white"
                />
              )}
            </div>

            {/* Screen Recording / Video Proof */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-semibold text-slate-300">
                  Screen Recording / Video Proof
                </label>
                <div className="inline-flex p-0.5 rounded-lg glass-inset">
                  <button
                    type="button"
                    onClick={() => setVideoMode('upload')}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold cursor-pointer ${
                      videoMode === 'upload' ? 'gold-pill-active' : 'text-slate-400'
                    }`}
                  >
                    Upload Video
                  </button>
                  <button
                    type="button"
                    onClick={() => setVideoMode('url')}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold cursor-pointer ${
                      videoMode === 'url' ? 'gold-pill-active' : 'text-slate-400'
                    }`}
                  >
                    Video URL
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-slate-400">
                Record your live bank app / UPI transaction history clearly showing the exact date,
                time, and UTR.
              </p>

              {videoMode === 'upload' ? (
                hasValidVideo && videoProofUrl.startsWith('data:video/') ? (
                  <div className="rounded-xl glass-inset p-2.5 space-y-2">
                    <video
                      controls
                      playsInline
                      src={videoProofUrl}
                      className="w-full max-h-48 rounded-lg bg-black"
                    />
                    <div className="flex items-center justify-between text-xs text-slate-400 px-1">
                      <span className="inline-flex items-center gap-1 truncate max-w-[200px]">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        {videoFileName || 'Video attached'}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setVideoProofUrl('');
                          setVideoFileName('');
                        }}
                        className="inline-flex items-center gap-1 text-rose-400 font-semibold cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Remove
                      </button>
                    </div>
                  </div>
                ) : (
                  <label className="flex flex-col items-center justify-center min-h-[96px] rounded-xl border-2 border-dashed border-[#D4AF37]/30 glass-inset hover:border-[#D4AF37] cursor-pointer p-3 text-center">
                    {loadingVideo ? (
                      <Loader2 className="w-5 h-5 text-[#F3E5AB] animate-spin mb-1" />
                    ) : (
                      <Video className="w-5 h-5 text-[#F3E5AB] mb-1" />
                    )}
                    <span className="text-xs font-semibold text-white">
                      {loadingVideo
                        ? 'Reading video file...'
                        : 'Tap to upload Screen Recording (MP4/WEBM/MOV)'}
                    </span>
                    <span className="text-[11px] text-slate-400 mt-0.5">
                      Max 8 MB direct upload, or switch to Video URL
                    </span>
                    <input
                      type="file"
                      accept="video/*"
                      onChange={handleVideoUpload}
                      className="sr-only"
                    />
                  </label>
                )
              ) : (
                <div className="space-y-2">
                  <input
                    type="url"
                    value={videoProofUrl.startsWith('data:') ? '' : videoProofUrl}
                    onChange={(e) => setVideoProofUrl(e.target.value)}
                    placeholder="https://example.com/bank-recording.mp4"
                    className="w-full min-h-[42px] px-3 rounded-xl glass-inset text-xs font-mono text-white"
                  />
                  {hasValidVideo && !videoProofUrl.startsWith('data:') && (
                    <video
                      controls
                      playsInline
                      src={videoProofUrl.trim()}
                      className="w-full max-h-48 rounded-lg bg-black"
                    />
                  )}
                </div>
              )}
            </div>

            {/* Reason */}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Dispute Reason / Description
              </label>
              <textarea
                required
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={
                  target.role === 'buyer'
                    ? 'Explain when you paid and why the seller has not released the balance...'
                    : 'Explain why you are disputing this payment (e.g. amount not credited in bank statement)...'
                }
                className="w-full p-3 rounded-xl glass-inset text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37] resize-none"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || compressingImg || loadingVideo}
            className="w-full min-h-[48px] rounded-full bg-rose-500 hover:bg-rose-400 disabled:opacity-60 text-white font-extrabold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Submitting Dispute &amp; Locking Balance...
              </>
            ) : (
              <>
                <ShieldAlert className="w-4 h-4" />
                Submit Dispute &amp; Hold Balance
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
