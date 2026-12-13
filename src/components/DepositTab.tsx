import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  HelpCircle,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Store,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AppSettings,
  MarketOrder,
  OrderRecord,
  UpiProviderId,
  UsdtDepositConfig,
  UsdtNetwork,
  UsdtOrder,
  UserRecord,
} from '../types/ipay';
import {
  APPEAL_UNLOCK_MS,
  CLAIM_EXPIRY_MS,
  DEFAULT_USDT_DEPOSIT_CONFIG,
  submitUsdtOrder,
} from '../lib/database';
import {
  compressImageToBase64,
  copyText,
  formatDateTime,
  formatDecimal,
  formatINR,
  isToday,
  isValidSafeImageUrl,
} from '../lib/utils';
import { MarketOrderQueue } from './MarketOrderQueue';
import { useToast } from './Toast';

interface DepositTabProps {
  user: UserRecord;
  orders: OrderRecord[];
  usdtOrders: UsdtOrder[];
  marketOrders: MarketOrder[];
  activeClaim: MarketOrder | null;
  buyerSubmittedOrders: MarketOrder[];
  pinnedPendingBuyOrders?: OrderRecord[];
  claimingId: string | null;
  cancellingOrderId: string | null;
  isClaimFlowActive: boolean;
  settings: AppSettings;
  usdtConfig: UsdtDepositConfig;
  refreshing: boolean;
  initialSubMode?: { mode: 'usdt' | 'inr'; nonce: number } | null;
  onRefresh: () => void;
  onClaimMarketOrder: (order: MarketOrder) => void;
  onCancelOwnOrder: (order: MarketOrder) => void;
  onResumeActiveClaim: () => void;
  onViewSubmittedOrder: (order: MarketOrder) => void;
  onViewPendingOrder?: (order: OrderRecord) => void;
  onOpenAppeal: (order: MarketOrder) => void;
  onUsdtOrderCreated: (created: UsdtOrder) => void;
}

const BUY_UPI_PLATFORMS: { id: UpiProviderId; label: string }[] = [
  { id: 'mobikwik', label: 'MobiKwik' },
  { id: 'fampay', label: 'FamPay' },
  { id: 'supermoney', label: 'Super.money' },
  { id: 'freecharge', label: 'Freecharge' },
];

const SELL_UPI_PLATFORMS: { id: UpiProviderId; label: string }[] = [
  { id: 'phonepe', label: 'PhonePe' },
  { id: 'paytm', label: 'Paytm' },
  { id: 'supermoney', label: 'Super.money' },
  { id: 'navi', label: 'Navi' },
  { id: 'airtel', label: 'Airtel Pay' },
];

const BUY_UPI_SET = new Set<string>(BUY_UPI_PLATFORMS.map((p) => p.id));
const SELL_UPI_SET = new Set<string>(SELL_UPI_PLATFORMS.map((p) => p.id));

function resolveMarketOrderUpiApp(order: MarketOrder): UpiProviderId | null {
  const rawApp = (order.upiApp || '').toLowerCase().trim();
  if (rawApp) {
    if (rawApp === 'airtelpay' || rawApp === 'airtel pay') return 'airtel';
    if (rawApp === 'super.money') return 'supermoney';
    return rawApp as UpiProviderId;
  }

  const upi = (order.upiId || '').toLowerCase();
  if (upi.includes('@ikwik') || upi.includes('mobikwik')) return 'mobikwik';
  if (upi.includes('@fam') || upi.includes('fampay')) return 'fampay';
  if (upi.includes('@super') || upi.includes('supermoney')) return 'supermoney';
  if (upi.includes('@freecharge')) return 'freecharge';
  if (upi.includes('@pt') || upi.includes('@paytm')) return 'paytm';
  if (upi.includes('@navi')) return 'navi';
  if (upi.includes('@airtel')) return 'airtel';
  if (upi.includes('@ybl') || upi.includes('@ibl') || upi.includes('@axl')) return 'phonepe';
  return null;
}

const DAILY_MILESTONES = [
  { count: 1, reward: 10 },
  { count: 5, reward: 15 },
  { count: 10, reward: 50 },
  { count: 20, reward: 100 },
  { count: 30, reward: 200 },
];

/** Deterministic 21x21 QR matrix SVG derived from address string (fallback when no custom QR image set) */
function DeterministicQrSvg({ value }: { value: string }) {
  const size = 21;
  const cells: boolean[][] = [];
  let seed = 0;
  for (let i = 0; i < value.length; i++) {
    seed = (seed * 31 + value.charCodeAt(i)) >>> 0;
  }

  const isFinder = (r: number, c: number) => {
    const inTopLeft = r < 7 && c < 7;
    const inTopRight = r < 7 && c >= size - 7;
    const inBottomLeft = r >= size - 7 && c < 7;
    if (!inTopLeft && !inTopRight && !inBottomLeft) return null;

    const lr = r >= size - 7 ? r - (size - 7) : r;
    const lc = c >= size - 7 ? c - (size - 7) : c;
    if (lr === 0 || lr === 6 || lc === 0 || lc === 6) return true;
    if (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4) return true;
    return false;
  };

  for (let r = 0; r < size; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < size; c++) {
      const finder = isFinder(r, c);
      if (finder !== null) {
        row.push(finder);
      } else if ((r === 7 && c < 8) || (c === 7 && r < 8)) {
        row.push(false);
      } else {
        const hash = ((seed ^ (r * 73856093) ^ (c * 19349663)) >>> 0) % 7;
        row.push(hash < 3);
      }
    }
    cells.push(row);
  }

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      className="w-40 h-40 block"
      role="img"
      aria-label={`Deposit QR code for ${value}`}
    >
      <rect width={size} height={size} fill="#FFFFFF" />
      {cells.map((row, r) =>
        row.map((filled, c) =>
          filled ? (
            <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#0B0D10" />
          ) : null
        )
      )}
    </svg>
  );
}

export function DepositTab({
  user,
  orders = [],
  usdtOrders = [],
  marketOrders = [],
  activeClaim,
  buyerSubmittedOrders = [],
  pinnedPendingBuyOrders = [],
  claimingId,
  cancellingOrderId,
  isClaimFlowActive,
  settings,
  usdtConfig,
  refreshing,
  initialSubMode,
  onRefresh,
  onClaimMarketOrder,
  onCancelOwnOrder,
  onResumeActiveClaim,
  onViewSubmittedOrder,
  onViewPendingOrder,
  onOpenAppeal,
  onUsdtOrderCreated,
}: DepositTabProps) {
  const { showToast } = useToast();
  const [mode, setMode] = useState<'usdt' | 'inr'>('inr');
  const [network, setNetwork] = useState<UsdtNetwork>('TRC20');
  const [usdtInput, setUsdtInput] = useState('100');
  const [txidInput, setTxidInput] = useState('');
  const [screenshotUrl, setScreenshotUrl] = useState('');
  const [submittingUsdt, setSubmittingUsdt] = useState(false);
  const [usdtFormError, setUsdtFormError] = useState('');
  const [copiedAddr, setCopiedAddr] = useState(false);

  const [inrSubTab, setInrSubTab] = useState<'buy_upi' | 'sell_upi'>('buy_upi');
  const [selectedUpiPlatform, setSelectedUpiPlatform] = useState<'all' | UpiProviderId>('all');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc' | 'default'>('asc');
  const [minAmount, setMinAmount] = useState('');
  const [maxAmount, setMaxAmount] = useState('');
  const [showHowBuyModal, setShowHowBuyModal] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (initialSubMode) {
      setMode(initialSubMode.mode);
    }
  }, [initialSubMode]);

  const safeBuyerSubmittedOrders = Array.isArray(buyerSubmittedOrders) ? buyerSubmittedOrders : [];
  const safePinnedPendingBuyOrders = Array.isArray(pinnedPendingBuyOrders)
    ? pinnedPendingBuyOrders
    : [];
  const hasBuyerWaitingRelease = safeBuyerSubmittedOrders.some(
    (item) => item.status === 'payment_submitted'
  );
  const shouldTickTimers = Boolean(activeClaim) || hasBuyerWaitingRelease;

  useEffect(() => {
    if (!shouldTickTimers) return;
    setNowMs(Date.now());
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [shouldTickTimers]);

  const usdtRate = Number(usdtConfig.rateInr || settings.usdtRateInr || 117);
  const trc20Address =
    usdtConfig.trc20Address ||
    settings.usdtTrc20Address ||
    DEFAULT_USDT_DEPOSIT_CONFIG.trc20Address;
  const bep20Address =
    usdtConfig.bep20Address ||
    settings.usdtBep20Address ||
    DEFAULT_USDT_DEPOSIT_CONFIG.bep20Address;
  const activeAddress = network === 'TRC20' ? trc20Address : bep20Address;
  const activeQrUrl = network === 'TRC20' ? usdtConfig.trc20QrUrl : usdtConfig.bep20QrUrl;
  const hasCustomQr = isValidSafeImageUrl(activeQrUrl);

  const parsedUsdt = Math.max(0, Number(usdtInput) || 0);
  const calculatedInrCredit = Math.round(parsedUsdt * usdtRate * 100) / 100;

  const handleCopyAddress = async () => {
    const ok = await copyText(activeAddress);
    if (ok) {
      setCopiedAddr(true);
      showToast(`${network === 'TRC20' ? 'TRC-20' : 'BEP-20'} address copied!`, 'success');
      window.setTimeout(() => setCopiedAddr(false), 2000);
    }
  };

  const handleScreenshotUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUsdtFormError('');
    try {
      const base64 = await compressImageToBase64(file, 900, 0.7);
      setScreenshotUrl(base64);
      showToast('Payment screenshot attached.', 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to process screenshot.';
      setUsdtFormError(msg);
      showToast(msg, 'error');
    }
  };

  const handleSubmitUsdtOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setUsdtFormError('');

    const amountVal = Number(usdtInput);
    const cleanTxid = txidInput.trim();
    if (!Number.isFinite(amountVal) || amountVal <= 0) {
      const msg = 'Please enter a valid positive USDT amount.';
      setUsdtFormError(msg);
      showToast(msg, 'error');
      return;
    }
    if (cleanTxid.length < 8 || /\s/.test(cleanTxid)) {
      const msg = 'Please enter a valid Transaction Hash (TXID) without spaces.';
      setUsdtFormError(msg);
      showToast(msg, 'error');
      return;
    }
    if (!isValidSafeImageUrl(screenshotUrl)) {
      const msg = 'Please upload your USDT payment screenshot first.';
      setUsdtFormError(msg);
      showToast(msg, 'error');
      return;
    }

    setSubmittingUsdt(true);
    try {
      const created = await submitUsdtOrder({
        user,
        network,
        amountUsdt: amountVal,
        txid: cleanTxid,
        screenshotUrl,
      });
      onUsdtOrderCreated(created);
      setTxidInput('');
      setScreenshotUrl('');
      showToast('USDT deposit order submitted for verification!', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not submit USDT deposit order.';
      setUsdtFormError(msg);
      showToast(msg, 'error');
    } finally {
      setSubmittingUsdt(false);
    }
  };

  const todayCompletedCount = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.type === 'BUY' &&
          (o.status === 'approved' || o.status === 'completed') &&
          isToday(o.createdAt)
      ).length,
    [orders]
  );

  const nextMilestone = DAILY_MILESTONES.find((m) => todayCompletedCount < m.count) || null;
  const milestoneNeeded = nextMilestone ? nextMilestone.count - todayCompletedCount : 0;

  const visibleMarketOrders = useMemo(() => {
    let list = marketOrders.filter((item) => !(item.sellerUid && item.sellerUid === user.uid));

    const allowedSet = inrSubTab === 'buy_upi' ? BUY_UPI_SET : SELL_UPI_SET;
    list = list.filter((item) => {
      const appId = resolveMarketOrderUpiApp(item);
      if (!appId || !allowedSet.has(appId)) return false;
      if (selectedUpiPlatform !== 'all' && appId !== selectedUpiPlatform) return false;
      return true;
    });

    const minVal = minAmount.trim() !== '' ? Number(minAmount) : null;
    const maxVal = maxAmount.trim() !== '' ? Number(maxAmount) : null;

    if (minVal !== null && Number.isFinite(minVal)) {
      list = list.filter((item) => Number(item.amount) >= minVal);
    }
    if (maxVal !== null && Number.isFinite(maxVal) && maxVal > 0) {
      list = list.filter((item) => Number(item.amount) <= maxVal);
    }

    if (sortOrder === 'asc') {
      return [...list].sort((a, b) => Number(a.amount) - Number(b.amount));
    }
    if (sortOrder === 'desc') {
      return [...list].sort((a, b) => Number(b.amount) - Number(a.amount));
    }
    return list;
  }, [marketOrders, user.uid, inrSubTab, selectedUpiPlatform, minAmount, maxAmount, sortOrder]);

  const activePlatformsForTab =
    inrSubTab === 'buy_upi' ? BUY_UPI_PLATFORMS : SELL_UPI_PLATFORMS;

  const activeClaimRemainingMs = activeClaim
    ? Math.max(0, Number(activeClaim.claimedAt || nowMs) + CLAIM_EXPIRY_MS - nowMs)
    : 0;
  const activeClaimMins = String(Math.floor(activeClaimRemainingMs / 60000)).padStart(2, '0');
  const activeClaimSecs = String(Math.floor((activeClaimRemainingMs % 60000) / 1000)).padStart(
    2,
    '0'
  );

  return (
    <div className="space-y-4">
      {/* Top Toggle Pill: [ USDT | INR ] */}
      <div className="pt-1 flex items-center justify-between gap-3">
        <div className="flex-1 grid grid-cols-2 gap-1 p-1 rounded-full glass-card">
          <button
            type="button"
            onClick={() => setMode('usdt')}
            className={`min-h-[40px] rounded-full text-sm font-extrabold transition-all cursor-pointer ${
              mode === 'usdt'
                ? 'gold-pill-active'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            USDT
          </button>
          <button
            type="button"
            onClick={() => setMode('inr')}
            className={`min-h-[40px] rounded-full text-sm font-extrabold transition-all cursor-pointer ${
              mode === 'inr'
                ? 'bg-emerald-500/18 border border-emerald-400/65 text-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.16)]'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            INR
          </button>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="min-h-[40px] min-w-[40px] rounded-full glass-card hover:border-[#D4AF37]/45 text-slate-300 flex items-center justify-center cursor-pointer shrink-0 transition-colors"
          aria-label="Refresh deposit pool"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-[#F3E5AB]' : ''}`} />
        </button>
      </div>

      {mode === 'usdt' ? (
        /* ==================== USDT DEPOSIT VIEW ==================== */
        <div className="space-y-4">
          {/* Network Selector Pills */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setNetwork('TRC20')}
              className={`min-h-[42px] px-3 rounded-full text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap ${
                network === 'TRC20'
                  ? 'gold-pill-active'
                  : 'glass-card text-slate-300 hover:text-white'
              }`}
            >
              TRON (TRC20)
            </button>
            <button
              type="button"
              onClick={() => setNetwork('BEP20')}
              className={`min-h-[42px] px-3 rounded-full text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap ${
                network === 'BEP20'
                  ? 'gold-pill-active'
                  : 'glass-card text-slate-300 hover:text-white'
              }`}
            >
              BNB Smart Chain (BEP20)
            </button>
          </div>

          {/* Centered QR Code Card */}
          <section className="glass-card-strong rounded-2xl p-5 flex flex-col items-center space-y-3.5">
            <div className="relative p-3 rounded-2xl bg-white border-4 border-white shadow-lg">
              {hasCustomQr ? (
                <img
                  src={activeQrUrl}
                  alt={`${network} deposit QR code`}
                  referrerPolicy="no-referrer"
                  className="w-40 h-40 object-contain block"
                />
              ) : (
                <>
                  <DeterministicQrSvg value={activeAddress} />
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 flex items-center justify-center pointer-events-none"
                  >
                    <div className="w-10 h-10 rounded-full bg-[#26A17B] border-2 border-white text-white font-extrabold text-lg flex items-center justify-center shadow-md">
                      ₮
                    </div>
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowHowBuyModal(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#F3E5AB] hover:underline cursor-pointer"
            >
              <HelpCircle className="w-3.5 h-3.5" />
              How to Buy INR?
            </button>

            {/* Wallet Address Box */}
            <div className="w-full rounded-xl glass-inset p-3.5 space-y-2">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Wallet Address ({network === 'TRC20' ? 'TRC-20' : 'BEP-20'})</span>
                <span>Network fee applies</span>
              </div>
              <div className="flex items-center justify-between gap-2.5">
                <p className="text-xs font-mono text-white break-all">{activeAddress}</p>
                <button
                  type="button"
                  onClick={handleCopyAddress}
                  className="min-h-[36px] px-3.5 rounded-lg gold-btn text-xs font-extrabold inline-flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap"
                >
                  {copiedAddr ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedAddr ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          </section>

          {/* USDT Calculator + Submit Form */}
          <form
            onSubmit={handleSubmitUsdtOrder}
            className="glass-card rounded-2xl p-4 space-y-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-white">Submit USDT Order</h3>
              <span className="text-xs font-mono font-semibold text-[#F3E5AB] tabular-nums">
                Ratio: 1 USDT = {usdtRate} INR
              </span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                USDT Amount Sent ({network})
              </label>
              <input
                type="number"
                inputMode="decimal"
                min="0.01"
                step="any"
                required
                value={usdtInput}
                onChange={(e) => {
                  setUsdtInput(e.target.value);
                  setUsdtFormError('');
                }}
                placeholder="Enter USDT amount"
                className="w-full min-h-[46px] px-3.5 rounded-xl glass-inset focus:border-[#D4AF37] text-sm font-mono font-bold text-white placeholder:text-slate-500 focus:outline-none"
              />
            </div>

            <div className="rounded-xl glass-inset px-3.5 py-3 flex items-center justify-between">
              <span className="text-xs text-slate-400">Wallet Balance Credited</span>
              <span className="text-lg font-extrabold font-mono tabular-nums text-emerald-400">
                +{formatDecimal(calculatedInrCredit, 2)} INR
              </span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Transaction Hash (TXID)
              </label>
              <input
                type="text"
                required
                value={txidInput}
                onChange={(e) => {
                  setTxidInput(e.target.value);
                  if (usdtFormError) setUsdtFormError('');
                }}
                placeholder="Paste unique blockchain TXID hash"
                className="w-full min-h-[46px] px-3.5 rounded-xl glass-inset focus:border-[#D4AF37] text-xs font-mono text-white placeholder:font-sans placeholder:text-slate-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Payment Screenshot
              </label>
              {screenshotUrl ? (
                <div className="rounded-xl glass-inset p-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src={screenshotUrl}
                      alt="USDT deposit screenshot"
                      className="w-14 h-14 rounded-lg object-cover border border-[#D4AF37]/25 bg-white shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-emerald-400">Screenshot Attached</p>
                      <p className="text-[11px] text-slate-400">Ready for verification</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setScreenshotUrl('')}
                    className="min-h-[34px] px-2.5 rounded-lg bg-rose-500/15 border border-rose-400/35 text-rose-400 text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove
                  </button>
                </div>
              ) : (
                <label className="w-full min-h-[54px] rounded-xl border border-dashed border-[#D4AF37]/30 hover:border-[#D4AF37]/65 glass-inset px-4 py-3 flex items-center justify-center gap-2 text-xs font-bold text-slate-300 hover:text-white cursor-pointer transition-colors">
                  <Upload className="w-4 h-4 text-[#F3E5AB]" />
                  <span>Upload USDT Transfer Screenshot</span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleScreenshotUpload}
                    className="sr-only"
                  />
                </label>
              )}
            </div>

            {usdtFormError && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-400/40 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-300 font-semibold">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                <span>{usdtFormError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submittingUsdt}
              className="w-full min-h-[46px] rounded-xl gold-btn disabled:opacity-60 text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer"
            >
              {submittingUsdt ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Verifying &amp; Submitting...
                </>
              ) : (
                'Submit USDT Deposit Order'
              )}
            </button>
          </form>

          {/* User's USDT Orders History */}
          {usdtOrders.length > 0 && (
            <section className="glass-card rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#D4AF37]/15 flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  My USDT Deposit Orders
                </h3>
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {usdtOrders.length} total
                </span>
              </div>
              <div className="divide-y divide-white/10">
                {usdtOrders.map((item) => {
                  const statusCfg =
                    item.status === 'approved'
                      ? {
                          label: 'Approved',
                          cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-400/35',
                          Icon: CheckCircle2,
                        }
                      : item.status === 'rejected'
                        ? {
                            label: 'Rejected',
                            cls: 'bg-rose-500/15 text-rose-400 border-rose-400/35',
                            Icon: XCircle,
                          }
                        : {
                            label: 'Pending Review',
                            cls: 'bg-[#D4AF37]/15 text-[#F3E5AB] border-[#D4AF37]/35',
                            Icon: Clock,
                          };
                  const Icon = statusCfg.Icon;

                  return (
                    <div key={item.id} className="p-3.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="px-2 py-0.5 rounded glass-inset text-[10px] font-bold text-[#F3E5AB]">
                            {item.network}
                          </span>
                          <span className="text-sm font-extrabold font-mono text-white tabular-nums">
                            {item.amountUsdt} USDT
                          </span>
                          <span className="text-xs font-mono font-bold text-emerald-400 tabular-nums">
                            (+{formatINR(item.calculatedInr)})
                          </span>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-bold shrink-0 ${statusCfg.cls}`}
                        >
                          <Icon className="w-3 h-3" />
                          {statusCfg.label}
                        </span>
                      </div>

                      <p className="text-[11px] font-mono text-slate-400 truncate">
                        TXID: {item.txid}
                      </p>
                      <p className="text-[10px] text-slate-500 tabular-nums">
                        {formatDateTime(item.createdAt)}
                      </p>
                      {item.status === 'rejected' && item.rejectionReason && (
                        <p className="text-[11px] text-rose-400">
                          Reason: {item.rejectionReason}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      ) : (
        /* ==================== INR P2P MARKET LIST ==================== */
        <div className="space-y-3.5">
          {/* Pinned Active / Picked Orders at Top (Above Filters & Milestones) */}
          {(activeClaim ||
            safeBuyerSubmittedOrders.length > 0 ||
            safePinnedPendingBuyOrders.length > 0) && (
            <section className="space-y-2.5" aria-label="Pinned active orders">
              {activeClaim && (
                <div
                  role="button"
                  tabIndex={0}
                  onClick={onResumeActiveClaim}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onResumeActiveClaim();
                    }
                  }}
                  className="glass-card-strong rounded-2xl border-2 border-[#D4AF37]/80 hover:border-[#F3E5AB] bg-gradient-to-br from-[#D4AF37]/16 via-[#141821]/95 to-[#0B0D10]/95 p-4 space-y-2.5 shadow-[0_0_26px_-6px_rgba(212,175,55,0.45)] transition-all cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="px-2 py-0.5 rounded-full gold-logo-badge text-[10px] font-extrabold uppercase tracking-wider shrink-0">
                        Active Order
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/18 border border-amber-400/40 text-amber-300 text-[10px] font-bold truncate">
                        Payment Pending
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[#F3E5AB] text-xs font-mono font-bold tabular-nums shrink-0">
                      <Clock className="w-3 h-3" />
                      {activeClaimMins}:{activeClaimSecs}
                    </span>
                  </div>

                  <div className="flex items-baseline justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xl font-extrabold font-mono tabular-nums text-white">
                        {formatINR(activeClaim.amount)}{' '}
                        <span className="text-xs font-bold text-emerald-400">
                          +{formatINR(activeClaim.commissionAmount)}
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-300 truncate mt-0.5">
                        {activeClaim.sellerName
                          ? `Seller: ${activeClaim.sellerName}`
                          : `Order ${activeClaim.id}`}{' '}
                        · Tap to complete payment &amp; UTR
                      </p>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-[#D4AF37]/20 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono text-slate-400 truncate">
                      {activeClaim.id}
                    </span>
                    <span className="min-h-[34px] px-3.5 rounded-full gold-btn text-xs font-extrabold inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
                      Continue / View Order
                      <ChevronRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              )}

              {safeBuyerSubmittedOrders.map((item) => {
                const isUnderAppeal = item.status === 'under_appeal';
                const submittedAt = Number(item.paymentSubmittedAt || item.createdAt);
                const msElapsed = Math.max(0, nowMs - submittedAt);
                const msRemaining = Math.max(0, APPEAL_UNLOCK_MS - msElapsed);
                const appealUnlocked = msRemaining === 0;
                const mins = String(Math.floor(msRemaining / 60000)).padStart(2, '0');
                const secs = String(Math.floor((msRemaining % 60000) / 1000)).padStart(2, '0');

                return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => onViewSubmittedOrder(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onViewSubmittedOrder(item);
                      }
                    }}
                    className={`glass-card-strong rounded-2xl border-2 p-4 space-y-2.5 transition-all cursor-pointer ${
                      isUnderAppeal
                        ? 'border-rose-400/60 bg-gradient-to-br from-rose-500/10 via-[#141821]/95 to-[#0B0D10]/95'
                        : 'border-[#D4AF37]/70 hover:border-[#F3E5AB] bg-gradient-to-br from-[#D4AF37]/12 via-[#141821]/95 to-[#0B0D10]/95 shadow-[0_0_24px_-8px_rgba(212,175,55,0.35)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="px-2 py-0.5 rounded-full gold-logo-badge text-[10px] font-extrabold uppercase tracking-wider shrink-0">
                          Active Order
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[10px] font-bold truncate ${
                            isUnderAppeal
                              ? 'bg-rose-500/15 border-rose-400/40 text-rose-300'
                              : 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                          }`}
                        >
                          {isUnderAppeal ? 'Under Review' : 'Awaiting Confirmation'}
                        </span>
                      </div>

                      {!isUnderAppeal && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md glass-inset text-[#F3E5AB] text-xs font-mono font-bold tabular-nums shrink-0">
                          <Clock className="w-3 h-3" />
                          {appealUnlocked ? '00:00' : `${mins}:${secs}`}
                        </span>
                      )}
                    </div>

                    <div>
                      <p className="text-xl font-extrabold font-mono tabular-nums text-white">
                        {formatINR(item.amount)}{' '}
                        <span className="text-xs font-bold text-emerald-400">
                          +{formatINR(item.commissionAmount)}
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-300 tabular-nums truncate mt-0.5">
                        Seller: {item.sellerName || 'Merchant'} · UTR: {item.utrNumber || '—'}
                      </p>
                    </div>

                    <div className="pt-2 border-t border-[#D4AF37]/15 flex items-center justify-between gap-2">
                      {!isUnderAppeal ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenAppeal(item);
                          }}
                          className="min-h-[32px] px-2.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-300 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Dispute
                        </button>
                      ) : (
                        <span className="text-[11px] text-rose-300 font-medium truncate">
                          Balance held under dispute
                        </span>
                      )}

                      <span className="min-h-[34px] px-3.5 rounded-full gold-btn text-xs font-extrabold inline-flex items-center gap-1 shrink-0 whitespace-nowrap ml-auto">
                        Continue / View Order
                        <ChevronRight className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </div>
                );
              })}

              {safePinnedPendingBuyOrders.map((ord) => {
                const isUnderAppeal = ord.status === 'under_appeal';
                return (
                  <div
                    key={ord.orderId}
                    role="button"
                    tabIndex={0}
                    onClick={() => onViewPendingOrder?.(ord)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onViewPendingOrder?.(ord);
                      }
                    }}
                    className={`glass-card-strong rounded-2xl border-2 p-4 space-y-2.5 transition-all cursor-pointer ${
                      isUnderAppeal
                        ? 'border-rose-400/60 bg-gradient-to-br from-rose-500/10 via-[#141821]/95 to-[#0B0D10]/95'
                        : 'border-[#D4AF37]/70 hover:border-[#F3E5AB] bg-gradient-to-br from-[#D4AF37]/12 via-[#141821]/95 to-[#0B0D10]/95 shadow-[0_0_24px_-8px_rgba(212,175,55,0.35)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="px-2 py-0.5 rounded-full gold-logo-badge text-[10px] font-extrabold uppercase tracking-wider shrink-0">
                          Active Order
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[10px] font-bold truncate ${
                            isUnderAppeal
                              ? 'bg-rose-500/15 border-rose-400/40 text-rose-300'
                              : 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                          }`}
                        >
                          {isUnderAppeal ? 'Under Review' : 'Awaiting Confirmation'}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono text-slate-400 shrink-0 tabular-nums">
                        {formatDateTime(ord.createdAt)}
                      </span>
                    </div>

                    <div>
                      <p className="text-xl font-extrabold font-mono tabular-nums text-white">
                        {formatINR(ord.amount)}{' '}
                        <span className="text-xs font-bold text-emerald-400">
                          +{formatINR(ord.commissionAmount)}
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-300 tabular-nums truncate mt-0.5">
                        {ord.sellerName ? `Seller: ${ord.sellerName}` : 'Verified Order'} · UTR:{' '}
                        {ord.utrNumber || 'Submitted'}
                      </p>
                    </div>

                    <div className="pt-2 border-t border-[#D4AF37]/15 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-mono text-slate-400 truncate">
                        {ord.orderId}
                      </span>
                      <span className="min-h-[34px] px-3.5 rounded-full gold-btn text-xs font-extrabold inline-flex items-center gap-1 shrink-0 whitespace-nowrap ml-auto">
                        Continue / View Order
                        <ChevronRight className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          {/* Daily Order Milestone Progress Bar */}
          <section className="glass-card rounded-2xl p-4 space-y-3">
            <div className="relative flex items-center justify-between">
              <div
                aria-hidden="true"
                className="absolute left-5 right-5 top-4 h-0.5 bg-white/10"
              />
              {DAILY_MILESTONES.map((step) => {
                const reached = todayCompletedCount >= step.count;
                return (
                  <div key={step.count} className="relative z-10 flex flex-col items-center gap-1">
                    <div
                      className={`w-8 h-8 rounded-full border text-xs font-extrabold flex items-center justify-center tabular-nums ${
                        reached
                          ? 'bg-emerald-500 border-emerald-400 text-[#0B0D10]'
                          : 'bg-[#0B0D10] border-[#D4AF37]/30 text-slate-300'
                      }`}
                    >
                      {step.count}
                    </div>
                    <span className="text-[10px] font-mono font-bold text-emerald-400 tabular-nums">
                      +₹{step.reward}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="flex items-center justify-between text-xs pt-2 border-t border-[#D4AF37]/15">
              <span className="text-slate-300 tabular-nums">
                {nextMilestone
                  ? `${milestoneNeeded} more for ${nextMilestone.count} reward`
                  : 'All 30 daily milestone rewards unlocked!'}
              </span>
              <button
                type="button"
                onClick={() => setShowHowBuyModal(true)}
                className="text-[#F3E5AB] font-semibold hover:underline cursor-pointer whitespace-nowrap"
              >
                How to Buy INR?
              </button>
            </div>
          </section>

          {/* Header Filter Tabs: Buy UPI & Sell UPI */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setInrSubTab('buy_upi');
                    setSelectedUpiPlatform('all');
                  }}
                  className={`min-h-[36px] px-4 rounded-full text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap ${
                    inrSubTab === 'buy_upi'
                      ? 'gold-pill-active'
                      : 'glass-card text-slate-400 hover:text-white'
                  }`}
                >
                  Buy UPI
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInrSubTab('sell_upi');
                    setSelectedUpiPlatform('all');
                  }}
                  className={`min-h-[36px] px-4 rounded-full text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap ${
                    inrSubTab === 'sell_upi'
                      ? 'gold-pill-active'
                      : 'glass-card text-slate-400 hover:text-white'
                  }`}
                >
                  Sell UPI
                </button>
              </div>

              <span className="text-[11px] text-slate-400 tabular-nums">
                {visibleMarketOrders.length} active
              </span>
            </div>

            {/* Exact UPI Platform Filter Pills */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
              <button
                type="button"
                onClick={() => setSelectedUpiPlatform('all')}
                className={`min-h-[30px] px-3 rounded-full text-[11px] font-bold transition-all cursor-pointer shrink-0 whitespace-nowrap ${
                  selectedUpiPlatform === 'all'
                    ? 'bg-[#D4AF37]/20 border border-[#D4AF37]/70 text-[#F3E5AB]'
                    : 'glass-inset text-slate-400 hover:text-white'
                }`}
              >
                All
              </button>
              {activePlatformsForTab.map((platform) => {
                const selected = selectedUpiPlatform === platform.id;
                return (
                  <button
                    key={platform.id}
                    type="button"
                    onClick={() => setSelectedUpiPlatform(platform.id)}
                    className={`min-h-[30px] px-3 rounded-full text-[11px] font-bold transition-all cursor-pointer shrink-0 whitespace-nowrap ${
                      selected
                        ? 'bg-[#D4AF37]/20 border border-[#D4AF37]/70 text-[#F3E5AB]'
                        : 'glass-inset text-slate-400 hover:text-white'
                    }`}
                  >
                    {platform.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Filter Bar */}
          <div className="flex items-center gap-2">
            <select
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as 'asc' | 'desc' | 'default')}
              aria-label="Sort market orders"
              className="min-h-[38px] px-2.5 rounded-xl glass-inset text-xs font-semibold text-white focus:outline-none focus:border-[#D4AF37] cursor-pointer"
            >
              <option value="asc">From low to high</option>
              <option value="desc">From high to low</option>
              <option value="default">Newest first</option>
            </select>

            <input
              type="number"
              inputMode="numeric"
              value={minAmount}
              onChange={(e) => setMinAmount(e.target.value)}
              placeholder="Min"
              aria-label="Minimum amount"
              className="w-20 min-h-[38px] px-2.5 rounded-xl glass-inset text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
            />

            <span className="text-slate-500 text-xs">-</span>

            <input
              type="number"
              inputMode="numeric"
              value={maxAmount}
              onChange={(e) => setMaxAmount(e.target.value)}
              placeholder="Max"
              aria-label="Maximum amount"
              className="w-20 min-h-[38px] px-2.5 rounded-xl glass-inset text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
            />

            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="min-h-[38px] min-w-[38px] rounded-xl glass-card hover:border-[#D4AF37]/45 text-slate-300 flex items-center justify-center cursor-pointer ml-auto shrink-0"
              aria-label="Refresh INR orders"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-emerald-400' : ''}`}
              />
            </button>
          </div>

          {/* Live Market Order Cards */}
          {visibleMarketOrders.length === 0 ? (
            <div className="glass-card rounded-2xl px-5 py-10 text-center">
              <div className="w-11 h-11 rounded-2xl glass-inset text-slate-400 flex items-center justify-center mx-auto mb-3">
                <Store className="w-5 h-5" />
              </div>
              <p className="text-sm font-bold text-white">No active INR orders right now</p>
              <p className="text-xs text-slate-400 mt-1 max-w-[260px] mx-auto">
                {selectedUpiPlatform === 'all'
                  ? `Active ${inrSubTab === 'buy_upi' ? 'Buy UPI' : 'Sell UPI'} orders appear here immediately.`
                  : `No active orders for ${
                      activePlatformsForTab.find((p) => p.id === selectedUpiPlatform)?.label ||
                      'this UPI app'
                    } right now.`}
              </p>
              <button
                type="button"
                onClick={onRefresh}
                className="mt-4 min-h-[40px] px-5 rounded-full gold-btn text-xs font-extrabold cursor-pointer"
              >
                Refresh Market
              </button>
            </div>
          ) : (
            <MarketOrderQueue
              orders={visibleMarketOrders}
              currentUserUid={user.uid}
              sortFilterKey={`${inrSubTab}:${selectedUpiPlatform}:${sortOrder}:${minAmount}:${maxAmount}`}
              claimingId={claimingId}
              cancellingId={cancellingOrderId}
              isModalOpen={isClaimFlowActive}
              onClaimMarketOrder={onClaimMarketOrder}
              onCancelOwnOrder={onCancelOwnOrder}
            />
          )}
        </div>
      )}

      {/* How to Buy Guide Modal */}
      {showHowBuyModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-[460px] glass-modal rounded-t-3xl sm:rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between">
              <h3 className="text-base font-bold text-white">How to Buy INR?</h3>
              <button
                type="button"
                onClick={() => setShowHowBuyModal(false)}
                className="min-h-[36px] min-w-[36px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
                aria-label="Close guide"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-300 leading-relaxed">
              <p>
                <span className="font-bold text-[#F3E5AB]">Option A (USDT):</span> Transfer USDT via
                TRC20 or BEP20 to the deposit address above, enter your unique TXID + screenshot,
                and receive INR wallet credit at 1 USDT = {usdtRate} INR upon verification.
              </p>
              <p>
                <span className="font-bold text-emerald-400">Option B (INR Market):</span> Pick any
                live INR order, tap <span className="font-bold text-white">Buy &gt;</span>, pay the
                seller via UPI within 10 minutes, and upload your UTR + screenshot to receive your
                balance + bonus.
              </p>
              <button
                type="button"
                onClick={() => setShowHowBuyModal(false)}
                className="w-full min-h-[42px] rounded-xl gold-btn font-extrabold cursor-pointer mt-2"
              >
                Got It
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
