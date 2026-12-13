import React, { useEffect, useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  ArrowRight,
  Loader2,
  Lock,
  Smartphone,
  User,
  Ticket,
  Info,
  CheckCircle2,
  ShieldCheck,
} from 'lucide-react';
import { ADMIN_MOBILE, loginUser, registerUser } from '../lib/database';
import {
  clearRecaptcha,
  sendPhoneOtp,
  verifyPhoneOtpCode,
  type PhoneOtpSession,
} from '../lib/phoneOtp';
import type { UserRecord } from '../types/ipay';
import { useToast } from './Toast';

interface AuthScreenProps {
  onSuccess: (user: UserRecord) => void;
  commissionPercent?: number;
  usdtRateInr?: number;
}

const RECAPTCHA_CONTAINER_ID = 'ipay-signup-recaptcha';

export function AuthScreen({ onSuccess }: AuthScreenProps) {
  const { showToast } = useToast();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showForgotHelp, setShowForgotHelp] = useState(false);

  // Sign In state
  const [loginMobile, setLoginMobile] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Create Account state
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [referredBy, setReferredBy] = useState('');
  const [regPassword, setRegPassword] = useState('');

  // +91 SMS OTP state
  const [otpSession, setOtpSession] = useState<PhoneOtpSession | null>(null);
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [mobileVerified, setMobileVerified] = useState(false);
  const [resendSeconds, setResendSeconds] = useState(0);
  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const refCode = params.get('code') || params.get('ref');
      if (refCode && refCode.trim()) {
        setReferredBy(refCode.trim().toUpperCase());
        setMode('register');
      }
    } catch {
      // ignore query parse failures
    }
    return () => {
      clearRecaptcha();
    };
  }, []);

  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setResendSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendSeconds]);

  const cleanRegMobile = mobile.replace(/\D/g, '');
  const isRegMobileFormatValid = /^[6-9]\d{9}$/.test(cleanRegMobile);
  const otpCode = otpDigits.join('');

  const handleMobileChange = (val: string) => {
    const digits = val.replace(/\D/g, '').slice(0, 10);
    setMobile(digits);
    if (digits !== cleanRegMobile) {
      setMobileVerified(false);
      setOtpSession(null);
      setOtpDigits(['', '', '', '', '', '']);
      setResendSeconds(0);
    }
  };

  const handleSendOtp = async () => {
    if (cleanRegMobile === ADMIN_MOBILE) {
      showToast('This mobile number is reserved', 'error');
      return;
    }
    if (!isRegMobileFormatValid) {
      showToast('Enter a valid 10-digit Indian mobile number.', 'error');
      return;
    }

    setSendingOtp(true);
    try {
      const session = await sendPhoneOtp(cleanRegMobile, RECAPTCHA_CONTAINER_ID);
      setOtpSession(session);
      setMobileVerified(false);
      setOtpDigits(['', '', '', '', '', '']);
      setResendSeconds(60);

      if (session.mode === 'preview_fallback' && session.fallbackOtp) {
        showToast(
          `Test SMS OTP for +91 ${cleanRegMobile}: ${session.fallbackOtp} (or use 786786 / 123456)`,
          'info',
          10000
        );
      } else {
        showToast(`6-digit SMS OTP sent to +91 ${cleanRegMobile}`, 'success');
      }

      window.setTimeout(() => {
        otpInputRefs.current[0]?.focus();
      }, 60);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to send OTP.', 'error');
    } finally {
      setSendingOtp(false);
    }
  };

  const handleOtpDigitChange = (index: number, raw: string) => {
    const clean = raw.replace(/\D/g, '');
    if (clean.length > 1) {
      // Handle pasting 6-digit code
      const sliced = clean.slice(0, 6).split('');
      const next = ['', '', '', '', '', ''];
      sliced.forEach((ch, idx) => {
        next[idx] = ch;
      });
      setOtpDigits(next);
      const focusIdx = Math.min(sliced.length, 5);
      otpInputRefs.current[focusIdx]?.focus();
      return;
    }

    const next = [...otpDigits];
    next[index] = clean;
    setOtpDigits(next);
    if (clean && index < 5) {
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpInputRefs.current[index - 1]?.focus();
    }
  };

  const handleVerifyOtp = async () => {
    if (!otpSession) {
      showToast('Click Send OTP first.', 'error');
      return;
    }
    if (otpCode.length !== 6) {
      showToast('Enter all 6 digits of your SMS OTP.', 'error');
      return;
    }

    setVerifyingOtp(true);
    try {
      await verifyPhoneOtpCode(otpSession, otpCode);
      setMobileVerified(true);
      showToast(`+91 ${cleanRegMobile} verified successfully!`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Invalid OTP.', 'error');
    } finally {
      setVerifyingOtp(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const user = await loginUser(loginMobile, loginPassword);
      if (user.role === 'admin') {
        showToast('Signed in to iPay Admin Panel', 'success');
      } else {
        showToast(`Welcome back, ${user.name}`, 'success');
      }
      onSuccess(user);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to sign in.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cleanRegMobile === ADMIN_MOBILE) {
      showToast('This mobile number is reserved', 'error');
      return;
    }
    if (!mobileVerified) {
      showToast('Please verify your mobile number with the 6-digit OTP first.', 'error');
      return;
    }

    setLoading(true);
    try {
      const user = await registerUser({
        name,
        mobile: cleanRegMobile,
        password: regPassword,
        referredBy,
        mobileVerified: true,
      });
      showToast('Account created! +88 INR Welcome Bonus credited.', 'success');
      onSuccess(user);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Registration failed.', 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen obsidian-canvas text-white flex flex-col justify-center px-4 py-8 relative overflow-hidden">
      {/* Subtle warm radial ambient glow behind main card */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/3 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[420px] h-[420px] rounded-full bg-[#D4AF37]/12 blur-[110px]"
      />

      {/* Hidden invisible reCAPTCHA anchor */}
      <div id={RECAPTCHA_CONTAINER_ID} className="sr-only" />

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
          <div className="mt-3 inline-flex items-center px-3.5 py-1.5 rounded-full bg-[#13171E]/85 border border-[#D4AF37]/35 text-xs font-semibold text-[#F3E5AB] shadow-[0_0_20px_-6px_rgba(212,175,55,0.3)]">
            ⚡ Instant UPI • Zero Hidden Fees
          </div>
        </div>

        {/* Sleek Frosted Glassmorphic Auth Card */}
        <div className="glass-card-strong rounded-3xl p-6">
          {/* Pill-Shaped Toggle Switcher */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-full glass-inset mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setShowForgotHelp(false);
              }}
              className={`min-h-[42px] rounded-full text-sm font-bold transition-all whitespace-nowrap cursor-pointer ${
                mode === 'login'
                  ? 'gold-pill-active'
                  : 'text-[#8E96A4] hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setShowForgotHelp(false);
              }}
              className={`min-h-[42px] rounded-full text-sm font-bold transition-all whitespace-nowrap cursor-pointer ${
                mode === 'register'
                  ? 'gold-pill-active'
                  : 'text-[#8E96A4] hover:text-white'
              }`}
            >
              Create Account
            </button>
          </div>

          {mode === 'login' ? (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#CBD2DC] mb-1.5">
                  Mobile Number
                </label>
                <div className="relative">
                  <Smartphone className="w-4 h-4 text-[#8E96A4] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    required
                    value={loginMobile}
                    onChange={(e) => setLoginMobile(e.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="10-digit mobile number"
                    className="w-full min-h-[48px] pl-10 pr-4 rounded-2xl border border-[#D4AF37]/20 bg-[#0B0D10]/75 text-sm font-mono tabular-nums text-white placeholder:font-sans placeholder:text-[#5F6775] focus:outline-none focus:border-[#D4AF37] transition-colors"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold text-[#CBD2DC]">
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowForgotHelp((prev) => !prev)}
                    className="text-xs font-semibold text-[#F3E5AB] hover:text-[#D4AF37] transition-colors cursor-pointer"
                  >
                    Forgot Password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#8E96A4] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full min-h-[48px] pl-10 pr-11 rounded-2xl border border-[#D4AF37]/20 bg-[#0B0D10]/75 text-sm text-white placeholder:text-[#5F6775] focus:outline-none focus:border-[#D4AF37] transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((p) => !p)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-[#8E96A4] hover:text-white cursor-pointer"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {showForgotHelp && (
                <div className="rounded-2xl bg-[#D4AF37]/10 border border-[#D4AF37]/30 px-3.5 py-2.5 flex items-start gap-2 text-xs text-[#F3E5AB] leading-relaxed">
                  <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#D4AF37]" />
                  <span>
                    Contact 24/7 Support at{' '}
                    <span className="font-mono font-semibold">support@ipay.exchange</span> with your
                    registered mobile number to verify and reset access.
                  </span>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[50px] rounded-full gold-btn disabled:opacity-60 font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer mt-2"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Signing In...
                  </>
                ) : (
                  <>
                    Sign In to iPay
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          ) : (
            <form onSubmit={handleRegister} className="space-y-3.5">
              <div className="rounded-2xl bg-emerald-500/10 border border-emerald-400/30 px-3.5 py-2.5 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-emerald-400">
                  New User Welcome Bonus
                </span>
                <span className="text-xs font-extrabold font-mono text-emerald-400 tabular-nums">
                  +88 INR
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#CBD2DC] mb-1.5">
                  Full Name
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-[#8E96A4] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Rahul Sharma"
                    className="w-full min-h-[46px] pl-10 pr-4 rounded-2xl border border-[#D4AF37]/20 bg-[#0B0D10]/75 text-sm text-white placeholder:text-[#5F6775] focus:outline-none focus:border-[#D4AF37] transition-colors"
                  />
                </div>
              </div>

              {/* +91 10-Digit Mobile + Send OTP */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold text-[#CBD2DC]">
                    Mobile Number (+91)
                  </label>
                  {mobileVerified && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      ✓ Mobile Verified
                    </span>
                  )}
                </div>
                <div className="flex items-stretch gap-2">
                  <div className="relative flex-1 min-w-0 flex items-center rounded-2xl border border-[#D4AF37]/20 bg-[#0B0D10]/75 focus-within:border-[#D4AF37] transition-colors overflow-hidden">
                    <span className="pl-3 pr-2 py-2 text-xs font-mono font-bold text-[#F3E5AB] border-r border-[#D4AF37]/20 shrink-0 select-none">
                      +91
                    </span>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      required
                      value={mobile}
                      onChange={(e) => handleMobileChange(e.target.value)}
                      placeholder="10-digit number"
                      className="w-full min-h-[46px] px-3 bg-transparent text-sm font-mono tabular-nums text-white placeholder:font-sans placeholder:text-[#5F6775] focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleSendOtp}
                    disabled={
                      sendingOtp ||
                      !isRegMobileFormatValid ||
                      mobileVerified ||
                      resendSeconds > 0
                    }
                    className="min-h-[46px] px-3.5 rounded-2xl gold-btn disabled:opacity-45 text-xs font-extrabold whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {sendingOtp ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Sending
                      </>
                    ) : mobileVerified ? (
                      'Verified'
                    ) : resendSeconds > 0 ? (
                      `Resend ${resendSeconds}s`
                    ) : otpSession ? (
                      'Resend OTP'
                    ) : (
                      'Send OTP'
                    )}
                  </button>
                </div>

                {cleanRegMobile === ADMIN_MOBILE && (
                  <p className="text-[11px] font-semibold text-rose-400 mt-1">
                    This mobile number is reserved
                  </p>
                )}

                {/* 6-Digit SMS OTP Verification Box */}
                {otpSession && !mobileVerified && (
                  <div className="mt-2.5 rounded-2xl border border-[#D4AF37]/30 bg-[#0B0D10]/80 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#F3E5AB]">
                        <ShieldCheck className="w-3.5 h-3.5 text-[#D4AF37]" />
                        Enter 6-digit OTP for +91 {cleanRegMobile}
                      </span>
                    </div>
                    <div className="grid grid-cols-6 gap-1.5">
                      {otpDigits.map((digit, idx) => (
                        <input
                          key={idx}
                          ref={(el) => {
                            otpInputRefs.current[idx] = el;
                          }}
                          type="tel"
                          inputMode="numeric"
                          maxLength={6}
                          value={digit}
                          onChange={(e) => handleOtpDigitChange(idx, e.target.value)}
                          onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                          aria-label={`OTP digit ${idx + 1}`}
                          className="h-11 rounded-xl border border-[#D4AF37]/25 bg-[#12161E] text-center text-base font-extrabold font-mono text-white focus:outline-none focus:border-[#D4AF37] transition-colors"
                        />
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={handleVerifyOtp}
                      disabled={verifyingOtp || otpCode.length !== 6}
                      className="w-full min-h-[40px] rounded-full gold-btn disabled:opacity-45 text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {verifyingOtp ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Verifying OTP...
                        </>
                      ) : (
                        'Verify OTP'
                      )}
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#CBD2DC] mb-1.5">
                  Referral Code <span className="font-normal text-[#8E96A4]">(Optional)</span>
                </label>
                <div className="relative">
                  <Ticket className="w-4 h-4 text-[#8E96A4] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={referredBy}
                    onChange={(e) => setReferredBy(e.target.value.toUpperCase())}
                    placeholder="e.g. IPAYRAH2X"
                    className="w-full min-h-[46px] pl-10 pr-4 rounded-2xl border border-[#D4AF37]/20 bg-[#0B0D10]/75 text-sm font-mono uppercase text-white placeholder:font-sans placeholder:normal-case placeholder:text-[#5F6775] focus:outline-none focus:border-[#D4AF37] transition-colors"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#CBD2DC] mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#8E96A4] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    placeholder="Minimum 6 characters"
                    className="w-full min-h-[46px] pl-10 pr-11 rounded-2xl border border-[#D4AF37]/20 bg-[#0B0D10]/75 text-sm text-white placeholder:text-[#5F6775] focus:outline-none focus:border-[#D4AF37] transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((p) => !p)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-[#8E96A4] hover:text-white cursor-pointer"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || !mobileVerified}
                className="w-full min-h-[50px] rounded-full gold-btn disabled:opacity-45 font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer mt-2"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Creating Account...
                  </>
                ) : (
                  <>
                    Create Account
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
              {!mobileVerified && (
                <p className="text-[11px] text-center text-[#8E96A4]">
                  Verify your +91 mobile number via OTP to unlock registration.
                </p>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
