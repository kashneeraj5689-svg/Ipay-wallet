import React, { useEffect, useState } from 'react';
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
  Mail,
  AlertCircle,
} from 'lucide-react';
import { ADMIN_MOBILE, loginUser, registerUser } from '../lib/database';
import { getReadableFirebaseError } from '../lib/firebase';
import type { UserRecord } from '../types/ipay';
import { useToast } from './Toast';

interface AuthScreenProps {
  onSuccess: (user: UserRecord) => void;
  commissionPercent?: number;
  usdtRateInr?: number;
}

export function AuthScreen({ onSuccess }: AuthScreenProps) {
  const { showToast } = useToast();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showForgotHelp, setShowForgotHelp] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Sign In state
  const [loginMobile, setLoginMobile] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Create Account state
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [referredBy, setReferredBy] = useState('');
  const [regPassword, setRegPassword] = useState('');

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
  }, []);

  const cleanRegMobile = mobile.replace(/\D/g, '');

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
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
      const msg = getReadableFirebaseError(err, 'Unable to sign in.');
      setAuthError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (cleanRegMobile === ADMIN_MOBILE) {
      const msg = 'This mobile number is reserved';
      setAuthError(msg);
      showToast(msg, 'error');
      return;
    }
    if (!referredBy.trim()) {
      const msg = 'Valid Referral Code is required to register';
      setAuthError(msg);
      showToast(msg, 'error');
      return;
    }

    setLoading(true);
    let partialWarning = '';
    try {
      const user = await registerUser({
        name,
        mobile: cleanRegMobile,
        email: email.trim() || undefined,
        password: regPassword,
        referredBy: referredBy.trim().toUpperCase(),
        onWarning: (msg) => {
          partialWarning = msg;
          console.error('[AuthScreen] Signup partial write warning:', msg);
        },
      });
      if (partialWarning) {
        showToast(partialWarning, 'info', 8000);
      } else {
        showToast('Account created! +88 INR Welcome Bonus credited.', 'success');
      }
      onSuccess(user);
    } catch (err) {
      const msg = getReadableFirebaseError(err, 'Registration failed. Unable to save account.');
      setAuthError(msg);
      showToast(msg, 'error');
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
                setAuthError(null);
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
                setAuthError(null);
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

          {authError && (
            <div
              role="alert"
              className="mb-4 rounded-2xl bg-rose-500/12 border border-rose-400/35 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-rose-200 leading-relaxed"
            >
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}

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
                    Contact 24/7 Official Support on Telegram at{' '}
                    <a
                      href="https://t.me/ipay_official_support"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono font-bold text-white underline hover:text-[#F3E5AB]"
                    >
                      @ipay_official_support
                    </a>{' '}
                    with your registered mobile number to verify and reset access.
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

              <div>
                <label className="block text-xs font-semibold text-[#CBD2DC] mb-1.5">
                  Mobile Number (+91)
                </label>
                <div className="relative flex items-center rounded-2xl border border-[#D4AF37]/20 bg-[#0B0D10]/75 focus-within:border-[#D4AF37] transition-colors overflow-hidden">
                  <span className="pl-3 pr-2 py-2 text-xs font-mono font-bold text-[#F3E5AB] border-r border-[#D4AF37]/20 shrink-0 select-none">
                    +91
                  </span>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    required
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="10-digit mobile number"
                    className="w-full min-h-[46px] px-3 bg-transparent text-sm font-mono tabular-nums text-white placeholder:font-sans placeholder:text-[#5F6775] focus:outline-none"
                  />
                </div>

                {cleanRegMobile === ADMIN_MOBILE && (
                  <p className="text-[11px] font-semibold text-rose-400 mt-1">
                    This mobile number is reserved
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#CBD2DC] mb-1.5">
                  Email Address <span className="font-normal text-[#8E96A4]">(Optional)</span>
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#8E96A4] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full min-h-[46px] pl-10 pr-4 rounded-2xl border border-[#D4AF37]/20 bg-[#0B0D10]/75 text-sm text-white placeholder:text-[#5F6775] focus:outline-none focus:border-[#D4AF37] transition-colors"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#CBD2DC] mb-1.5">
                  Referral Code <span className="text-rose-400">*</span>
                </label>
                <div className="relative">
                  <Ticket className="w-4 h-4 text-[#8E96A4] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    value={referredBy}
                    onChange={(e) => setReferredBy(e.target.value.trim().toUpperCase())}
                    placeholder="e.g. X9K4M2P"
                    className="w-full min-h-[46px] pl-10 pr-4 rounded-2xl border border-[#D4AF37]/20 bg-[#0B0D10]/75 text-sm font-mono uppercase text-white placeholder:font-sans placeholder:normal-case placeholder:text-[#5F6775] focus:outline-none focus:border-[#D4AF37] transition-colors"
                  />
                </div>
                <p className="text-[11px] text-[#8E96A4] mt-1">
                  Required to register. Ask an existing member for their invite code.
                </p>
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
                disabled={loading || cleanRegMobile === ADMIN_MOBILE}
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
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
