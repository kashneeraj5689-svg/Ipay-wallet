import { useState } from 'react';
import { Check, Copy, Download, ShieldCheck, Smartphone, Ticket } from 'lucide-react';
import { copyText } from '../lib/utils';
import { useToast } from './Toast';

export const IPAY_APK_DOWNLOAD_URL =
  'https://github.com/kashneeraj5689-svg/ipay-wallet/releases/download/V1.0/app-release.apk';

interface ApkDownloadGateProps {
  referralCode?: string;
}

export function ApkDownloadGate({ referralCode = '' }: ApkDownloadGateProps) {
  const { showToast } = useToast();
  const [copied, setCopied] = useState(false);

  const handleCopyReferral = async () => {
    if (!referralCode) return;
    const ok = await copyText(referralCode);
    if (ok) {
      setCopied(true);
      showToast('Referral code copied! Paste it when registering in the app.', 'success');
      window.setTimeout(() => setCopied(false), 2500);
    } else {
      showToast('Copy failed. Please copy the code manually.', 'error');
    }
  };

  const steps = [
    {
      num: 1,
      title: 'Tap Download APK',
      desc: 'Download the official iPay Android installer (v1.0) using the gold button above.',
    },
    {
      num: 2,
      title: 'Open downloaded file & allow "Install from Unknown Sources"',
      desc: 'Open the downloaded APK and allow installation from your browser or file manager.',
    },
    {
      num: 3,
      title: 'Open iPay App & paste your Referral Code to register',
      desc: referralCode
        ? `Launch the iPay app, go to Create Account, and paste ${referralCode}.`
        : 'Launch the iPay app, tap Create Account, and paste your Referral Code if you have one.',
    },
  ];

  return (
    <div className="min-h-screen obsidian-canvas text-white flex flex-col justify-center px-4 py-8 relative overflow-hidden">
      {/* Subtle warm radial ambient glow behind main card */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/3 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[440px] h-[440px] rounded-full bg-[#D4AF37]/12 blur-[110px]"
      />

      <div className="w-full max-w-[440px] mx-auto relative z-10 space-y-6">
        {/* Centered Metallic Gold Brand Header */}
        <div className="flex flex-col items-center text-center">
          <div className="w-14 h-14 rounded-2xl gold-logo-badge flex items-center justify-center font-extrabold text-xl tracking-tight mb-3.5">
            iP
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight text-white leading-none">
            iPay
          </h1>
          <p className="text-sm font-medium text-[#B8C0CC] mt-2">
            Fast &amp; Secure Digital Payments
          </p>
          <div className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#13171E]/85 border border-[#D4AF37]/35 text-xs font-semibold text-[#F3E5AB] shadow-[0_0_20px_-6px_rgba(212,175,55,0.3)]">
            <Smartphone className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>Official Android App • v1.0</span>
          </div>
        </div>

        {/* Sleek Dark & Gold Glassmorphic Download Gate Card */}
        <div className="glass-card-strong rounded-3xl p-6 space-y-5">
          <div className="text-center space-y-1.5">
            <h2 className="text-xl font-extrabold tracking-tight text-white">
              Download Official iPay App
            </h2>
            <p className="text-xs text-[#B8C0CC] leading-relaxed">
              For enhanced UPI security and instant payments, iPay is available exclusively through our official Android app.
            </p>
          </div>

          {/* Referral Code Card (shown when ?ref=XXXX is in URL) */}
          {referralCode && (
            <div className="rounded-2xl border border-[#D4AF37]/40 bg-[#D4AF37]/10 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#F3E5AB]">
                  <Ticket className="w-3.5 h-3.5 text-[#D4AF37]" />
                  Your Referral Code
                </span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-bold text-emerald-400">
                  +88 INR Bonus
                </span>
              </div>

              <div className="rounded-xl glass-inset px-3.5 py-3 flex items-center justify-between gap-3">
                <span className="text-lg font-mono font-extrabold tracking-widest text-[#F3E5AB] select-all truncate">
                  {referralCode}
                </span>
                <button
                  type="button"
                  onClick={handleCopyReferral}
                  className="min-h-[36px] px-3.5 rounded-full gold-btn text-xs font-extrabold inline-flex items-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy Referral Code
                    </>
                  )}
                </button>
              </div>

              <p className="text-[11px] text-[#CBD2DC] leading-relaxed">
                Copy this code above and paste it into the <span className="font-semibold text-[#F3E5AB]">Referral Code</span> field when signing up inside the iPay app.
              </p>
            </div>
          )}

          {/* Primary Gold Download APK Button */}
          <a
            href={IPAY_APK_DOWNLOAD_URL}
            download="iPay-v1.0.apk"
            className="w-full min-h-[54px] px-5 rounded-full gold-btn font-extrabold text-sm sm:text-base flex items-center justify-center gap-2.5 cursor-pointer"
          >
            <Download className="w-5 h-5" />
            <span>Download iPay APK</span>
          </a>

          {/* 3 Simple Installation Steps */}
          <div className="rounded-2xl glass-inset p-4 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#F3E5AB]">
              <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
              <span>How to Install in 3 Simple Steps</span>
            </div>

            <ol className="space-y-2.5">
              {steps.map((step) => (
                <li key={step.num} className="flex items-start gap-3">
                  <span className="w-6 h-6 rounded-full bg-[#D4AF37]/20 border border-[#D4AF37]/45 text-[#F3E5AB] text-xs font-extrabold flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                    {step.num}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white leading-snug">{step.title}</p>
                    <p className="text-[11px] text-[#9CA3AF] leading-relaxed mt-0.5">
                      {step.desc}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}
