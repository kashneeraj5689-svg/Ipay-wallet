import { memo, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  Coins,
  Equal,
  Lock,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AppNotification,
  AppSettings,
  MarketOrder,
  OrderRecord,
  TransactionRecord,
  UserRecord,
} from '../types/ipay';
import { formatDateTime, formatDecimal, formatINR, isToday } from '../lib/utils';

const PROMO_COIN_ART = '/src/assets/images/invite_coins_banner_1796991167945.jpg';

interface HomeTabProps {
  user: UserRecord;
  orders: OrderRecord[];
  transactions?: TransactionRecord[];
  notifications?: AppNotification[];
  activeClaim: MarketOrder | null;
  sellerOrders: MarketOrder[];
  buyerSubmittedOrders: MarketOrder[];
  ownActiveMarketOrders: MarketOrder[];
  pinnedPendingBuyCount?: number;
  settings: AppSettings;
  refreshing: boolean;
  onRefresh: () => void;
  onGoToDepositInr: () => void;
  onGoToDepositUsdt: () => void;
  onOpenSellInr?: () => void;
  onGoToUpiSend: () => void;
  onGoToUpiReceive: () => void;
  onGoToTeam: () => void;
  onResumeActiveClaim: () => void;
  onOpenVerifyRelease?: (marketOrder: MarketOrder) => void;
}

export const HomeTab = memo(function HomeTab({
  user,
  orders = [],
  transactions = [],
  notifications = [],
  activeClaim,
  sellerOrders = [],
  buyerSubmittedOrders = [],
  ownActiveMarketOrders = [],
  pinnedPendingBuyCount = 0,
  settings,
  refreshing,
  onRefresh,
  onGoToDepositInr,
  onGoToDepositUsdt,
  onOpenSellInr,
  onGoToUpiSend,
  onGoToUpiReceive,
  onGoToTeam,
  onResumeActiveClaim,
  onOpenVerifyRelease,
}: HomeTabProps) {
  const [bannerIndex, setBannerIndex] = useState(0);
  const [coinImgFailed, setCoinImgFailed] = useState(false);
  const [showTutorial, setShowTutorial] = useState(false);

  const safeOrders = useMemo(() => (Array.isArray(orders) ? orders : []), [orders]);
  const safeSellerOrders = useMemo(
    () => (Array.isArray(sellerOrders) ? sellerOrders : []),
    [sellerOrders]
  );
  const safeBuyerSubmittedOrders = useMemo(
    () => (Array.isArray(buyerSubmittedOrders) ? buyerSubmittedOrders : []),
    [buyerSubmittedOrders]
  );
  const safeOwnActiveMarketOrders = useMemo(
    () => (Array.isArray(ownActiveMarketOrders) ? ownActiveMarketOrders : []),
    [ownActiveMarketOrders]
  );

  const usdtRate = Number(settings?.usdtRateInr || 117);
  const bonusRatio = Number(settings?.commissionPercent || 2);
  const availableBalance = Number(user?.walletBalance || 0);
  const frozenBalance = Number(user?.frozenBalance || 0);
  const appealHoldBalance = Number(user?.appealHoldBalance || 0);

  const { todayReceivedCount, todayReceivedAmount, inTransactionCount } = useMemo(() => {
    const received = safeOrders.filter(
      (o) =>
        (o.type === 'BUY' || o.type === 'SELL' || o.type === 'sell_inr') &&
        (o.status === 'approved' || o.status === 'completed') &&
        isToday(o.approvedAt || o.createdAt)
    );
    const amount = received.reduce((sum, o) => sum + Number(o.totalPayout || o.amount || 0), 0);
    const activeCount = safeOrders.filter((o) =>
      ['pending', 'locked', 'pending_payment', 'payment_submitted', 'under_appeal'].includes(
        o.status
      )
    ).length;

    return {
      todayReceivedCount: received.length,
      todayReceivedAmount: amount,
      inTransactionCount:
        (activeClaim ? 1 : 0) +
        safeSellerOrders.length +
        safeBuyerSubmittedOrders.length +
        safeOwnActiveMarketOrders.length +
        pinnedPendingBuyCount +
        activeCount,
    };
  }, [
    safeOrders,
    activeClaim,
    safeSellerOrders.length,
    safeBuyerSubmittedOrders.length,
    safeOwnActiveMarketOrders.length,
    pinnedPendingBuyCount,
  ]);

  const sellerPendingRelease = useMemo(
    () => safeSellerOrders.filter((o) => o.status === 'payment_submitted'),
    [safeSellerOrders]
  );

  const recentEntries = useMemo(() => {
    const safeTransactions = Array.isArray(transactions) ? transactions : [];
    const financialTransactions = safeTransactions.filter(
      (tx) =>
        ![
          'user_login',
          'upi_added',
          'upi_removed',
          'bank_added',
          'bank_removed',
          'referral_joined',
        ].includes(tx.type)
    );

    if (financialTransactions.length > 0) {
      return financialTransactions.slice(0, 5).map((tx) => ({
        id: tx.id,
        label: tx.message || tx.title,
        status:
          tx.status ||
          (tx.type === 'order_rejected' || tx.type === 'admin_debit'
            ? 'rejected'
            : tx.amount > 0
              ? 'approved'
              : 'info'),
        amount: Number(tx.amount || 0),
        createdAt: Number(tx.createdAt || 0),
      }));
    }

    return notifications.slice(0, 5).map((n) => ({
      id: n.id,
      label: n.message || n.title,
      status: n.status,
      amount: n.status === 'approved' ? Number(n.amount || 0) : 0,
      createdAt: Number(n.createdAt || 0),
    }));
  }, [transactions, notifications]);

  const slides = useMemo(
    () => [
      {
        title: 'Invite user rewards',
        subtitle: 'Earn 0.5% team commissions',
        ctaLabel: 'GO',
        onClick: onGoToTeam,
      },
      {
        title: 'INR Market P2P Bonus',
        subtitle: `Instant +${bonusRatio}% reward on every order`,
        ctaLabel: 'GO',
        onClick: onGoToDepositInr,
      },
    ],
    [onGoToTeam, bonusRatio, onGoToDepositInr]
  );
  const currentSlide = slides[bannerIndex] || slides[0];

  return (
    <div className="space-y-4">
      {/* Top Header */}
      <div className="flex items-center justify-between pt-1">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg gold-logo-badge flex items-center justify-center font-extrabold text-sm tracking-tight">
            iP
          </div>
          <h1 className="text-xl font-extrabold tracking-tight text-white">iPay</h1>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="min-h-[38px] px-3 rounded-xl glass-card hover:border-[#D4AF37]/45 text-xs font-semibold text-slate-300 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          aria-label="Refresh home balances"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[#F3E5AB]' : ''}`} />
          Sync
        </button>
      </div>

      {/* Wallet Balance Card */}
      <section className="glass-card-strong rounded-2xl p-5 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold tracking-[0.16em] uppercase text-[#F3E5AB]/85">
            Wallet Balance
          </span>
          <div className="flex items-center gap-2 flex-wrap justify-end">
            {frozenBalance > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#D4AF37]/15 border border-[#D4AF37]/35 text-[#F3E5AB] text-[11px] font-bold tabular-nums">
                <Lock className="w-3 h-3" />
                Reserved: {formatINR(frozenBalance)}
              </span>
            )}
            {appealHoldBalance > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-400/35 text-rose-400 text-[11px] font-bold tabular-nums">
                <ShieldAlert className="w-3 h-3" />
                Under Review: {formatINR(appealHoldBalance)}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-baseline gap-2">
          <span className="text-3xl font-extrabold font-mono tabular-nums tracking-tight text-white">
            {formatDecimal(availableBalance, 2)}
          </span>
          <span className="text-base font-bold text-[#F3E5AB]">INR</span>
        </div>

        <div className="pt-3 border-t border-[#D4AF37]/15 grid grid-cols-4 gap-2">
          <button
            type="button"
            onClick={onGoToDepositInr}
            className="min-h-[68px] px-1.5 py-2 rounded-xl gold-btn flex flex-col items-center justify-center gap-1.5 text-center cursor-pointer"
          >
            <span className="w-7 h-7 rounded-lg bg-[#0B0D10]/15 flex items-center justify-center shrink-0">
              <ArrowDownLeft className="w-4 h-4" />
            </span>
            <span className="text-[11px] font-extrabold leading-tight">Buy</span>
          </button>

          <button
            type="button"
            onClick={onOpenSellInr || onGoToUpiSend}
            className="min-h-[68px] px-1.5 py-2 rounded-xl glass-inset hover:border-[#D4AF37]/45 text-white flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
          >
            <span className="w-7 h-7 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
              <ArrowUpRight className="w-4 h-4" />
            </span>
            <span className="text-[11px] font-bold leading-tight">Sell</span>
          </button>

          <button
            type="button"
            onClick={onGoToDepositUsdt}
            className="min-h-[68px] px-1.5 py-2 rounded-xl glass-inset hover:border-[#D4AF37]/45 text-white flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
          >
            <span className="w-7 h-7 rounded-lg bg-[#26A17B]/20 text-[#34D399] flex items-center justify-center shrink-0">
              <Coins className="w-4 h-4" />
            </span>
            <span className="text-[11px] font-bold leading-tight whitespace-nowrap">USDT Sell</span>
          </button>

          <button
            type="button"
            onClick={onGoToTeam}
            className="min-h-[68px] px-1.5 py-2 rounded-xl glass-inset hover:border-[#D4AF37]/45 text-white flex flex-col items-center justify-center gap-1.5 text-center transition-colors cursor-pointer"
          >
            <span className="w-7 h-7 rounded-lg bg-[#D4AF37]/15 text-[#F3E5AB] flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </span>
            <span className="text-[11px] font-bold leading-tight">Team</span>
          </button>
        </div>
      </section>

      {/* Live Action Shortcuts */}
      {activeClaim && (
        <section className="glass-card rounded-2xl border border-[#D4AF37]/45 p-3.5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#F3E5AB]">
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>Locked Order Pending Payment</span>
            </div>
            <p className="text-xs text-slate-300 mt-0.5 tabular-nums">
              {formatINR(activeClaim.amount)} · Bonus +{formatINR(activeClaim.commissionAmount)}
            </p>
          </div>
          <button
            type="button"
            onClick={onResumeActiveClaim}
            className="min-h-[38px] px-4 rounded-xl gold-btn text-xs font-extrabold shrink-0 cursor-pointer whitespace-nowrap"
          >
            Pay Now
          </button>
        </section>
      )}

      {sellerPendingRelease.length > 0 && (
        <section className="glass-card rounded-2xl border border-emerald-400/45 p-3.5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-400">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>
                {sellerPendingRelease.length} Buyer Payment{sellerPendingRelease.length > 1 ? 's' : ''} Submitted
              </span>
            </div>
            <p className="text-xs text-slate-300 mt-0.5">
              Inspect buyer UTR &amp; screenshot to release funds
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onOpenVerifyRelease
                ? onOpenVerifyRelease(sellerPendingRelease[0])
                : onGoToUpiSend()
            }
            className="min-h-[38px] px-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-[#0B0D10] text-xs font-extrabold shrink-0 cursor-pointer whitespace-nowrap transition-colors"
          >
            Release
          </button>
        </section>
      )}

      {/* Promo Banner Carousel */}
      <section className="space-y-2">
        <div className="relative rounded-2xl bg-gradient-to-r from-[#231D12] via-[#191612] to-[#12161D] border border-[#D4AF37]/30 p-4 flex items-center justify-between gap-3 overflow-hidden shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-14 h-14 rounded-2xl bg-[#0B0D10]/80 border border-[#D4AF37]/25 overflow-hidden shrink-0 flex items-center justify-center">
              {!coinImgFailed ? (
                <img
                  src={PROMO_COIN_ART}
                  alt="Gold reward coins"
                  referrerPolicy="no-referrer"
                  onError={() => setCoinImgFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Coins className="w-7 h-7 text-[#F3E5AB]" />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-extrabold text-white leading-tight truncate">
                {currentSlide.title}
              </p>
              <p className="text-xs text-slate-300 mt-1 truncate">{currentSlide.subtitle}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={currentSlide.onClick}
            className="min-h-[36px] px-3.5 rounded-full gold-btn text-xs font-extrabold inline-flex items-center gap-0.5 shrink-0 cursor-pointer whitespace-nowrap"
          >
            {currentSlide.ctaLabel}
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Carousel Pagination Dots */}
        <div className="flex items-center justify-center gap-1.5">
          {slides.map((s, idx) => (
            <button
              key={s.title}
              type="button"
              onClick={() => setBannerIndex(idx)}
              aria-label={`Banner slide ${idx + 1}`}
              className={`h-1.5 rounded-full transition-all cursor-pointer ${
                bannerIndex === idx ? 'w-5 bg-[#D4AF37]' : 'w-1.5 bg-white/15'
              }`}
            />
          ))}
        </div>
      </section>

      {/* 2x2 Stats Grid */}
      <section className="grid grid-cols-2 gap-3">
        <div className="glass-card rounded-2xl p-4 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-400">
            <span className="w-5 h-5 rounded-md bg-[#D4AF37]/15 text-[#F3E5AB] flex items-center justify-center">
              <Plus className="w-3.5 h-3.5" />
            </span>
            <span>USDT RATE</span>
          </div>
          <p className="text-sm font-extrabold font-mono tabular-nums text-white">
            1 USDT ≈ {usdtRate} INR
          </p>
        </div>

        <div className="glass-card rounded-2xl p-4 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-400">
            <span className="w-5 h-5 rounded-md bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
              <Equal className="w-3.5 h-3.5" />
            </span>
            <span>BONUS RATIO</span>
          </div>
          <p className="text-lg font-extrabold font-mono tabular-nums text-emerald-400">
            {bonusRatio}%
          </p>
        </div>

        <div className="glass-card rounded-2xl p-4 space-y-1.5">
          <p className="text-[11px] font-bold text-slate-400">TODAY RECEIVED</p>
          <p className="text-lg font-extrabold font-mono tabular-nums text-white">
            {formatDecimal(todayReceivedAmount, 2)}{' '}
            <span className="text-xs text-slate-400">INR</span>
          </p>
          <p className="text-[11px] text-slate-400 tabular-nums">
            {todayReceivedCount} settled today
          </p>
        </div>

        <div className="glass-card rounded-2xl p-4 space-y-1.5">
          <p className="text-[11px] font-bold text-slate-400">IN TRANSACTION</p>
          <p className="text-lg font-extrabold font-mono tabular-nums text-[#F3E5AB]">
            {inTransactionCount}
          </p>
          <p className="text-[11px] text-slate-400 tabular-nums">Active transfers</p>
        </div>
      </section>

      {/* Live Recent Activity Feed */}
      {recentEntries.length > 0 && (
        <section className="glass-card rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#F3E5AB]">
              Recent Activity
            </p>
            <span className="text-[10px] text-slate-400 font-semibold">Live Sync</span>
          </div>

          <div className="space-y-2">
            {recentEntries.map((entry) => {
              const isRejected = entry.status === 'rejected';
              const isPositive = entry.amount > 0 && !isRejected;
              return (
                <div
                  key={entry.id}
                  className="rounded-xl glass-inset px-3 py-2.5 flex items-center justify-between gap-2.5"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                        isRejected
                          ? 'bg-rose-500/15 text-rose-400'
                          : isPositive
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : 'bg-[#D4AF37]/15 text-[#F3E5AB]'
                      }`}
                    >
                      {isRejected ? (
                        <XCircle className="w-4 h-4" />
                      ) : isPositive ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <Clock className="w-4 h-4" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white leading-snug line-clamp-2">
                        {entry.label}
                      </p>
                      <p className="text-[10px] text-slate-400 tabular-nums mt-0.5">
                        {formatDateTime(entry.createdAt)}
                      </p>
                    </div>
                  </div>
                  {entry.amount !== 0 && (
                    <span
                      className={`text-xs font-extrabold font-mono tabular-nums shrink-0 ${
                        entry.amount > 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {entry.amount > 0 ? '+' : '-'}
                      {formatINR(Math.abs(entry.amount))}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Tutorial Card */}
      <button
        type="button"
        onClick={() => setShowTutorial(true)}
        className="w-full glass-card hover:border-[#D4AF37]/40 rounded-2xl p-4 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-[#F3E5AB] flex items-center justify-center shrink-0">
            <BookOpen className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-bold text-white">Quick Guide</p>
            <p className="text-xs text-slate-400 mt-0.5 truncate">
              About UPI linking &amp; instant INR transfers
            </p>
          </div>
        </div>
        <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
      </button>

      {/* Tutorial Modal */}
      {showTutorial && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-[460px] glass-modal rounded-t-3xl sm:rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between">
              <h3 className="text-base font-bold text-white">How iPay Works</h3>
              <button
                type="button"
                onClick={() => setShowTutorial(false)}
                className="min-h-[36px] min-w-[36px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
                aria-label="Close tutorial"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5 text-xs text-slate-300 leading-relaxed">
              <div className="rounded-xl glass-inset p-3.5">
                <p className="font-bold text-[#F3E5AB] mb-1">1. Link UPI in the UPI Tab</p>
                <p>
                  Add your PhonePe, Paytm, MobiKwik, Freecharge, Airtel, or Navi UPI ID and QR
                  code, and keep your Receive Payment switch ON when listing INR payouts.
                </p>
              </div>
              <div className="rounded-xl glass-inset p-3.5">
                <p className="font-bold text-emerald-400 mb-1">2. Buy INR &amp; Earn Bonus</p>
                <p>
                  Open Deposit &rarr; INR, tap Buy on any seller listing, pay via UPI within 10
                  minutes, and upload your UTR + screenshot to receive your balance + instant bonus.
                </p>
              </div>
              <div className="rounded-xl glass-inset p-3.5">
                <p className="font-bold text-white mb-1">3. Verified Transfer Protection</p>
                <p>
                  Selling reserves your listed balance safely until you verify the buyer&apos;s UTR
                  credit. If a dispute is filed, funds stay under protected review until resolved.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setShowTutorial(false);
                    onGoToUpiReceive();
                  }}
                  className="min-h-[42px] rounded-xl glass-inset hover:border-[#D4AF37]/40 text-white font-bold cursor-pointer"
                >
                  Link UPI Now
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowTutorial(false);
                    onGoToDepositInr();
                  }}
                  className="min-h-[42px] rounded-xl gold-btn font-extrabold cursor-pointer"
                >
                  Explore INR Market
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
