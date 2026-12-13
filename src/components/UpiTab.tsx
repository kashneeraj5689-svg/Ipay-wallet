import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Image as ImageIcon,
  Landmark,
  Loader2,
  Lock,
  Plus,
  Power,
  Send,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AppSettings,
  BankAccount,
  MarketOrder,
  OrderRecord,
  UserPaymentMethods,
  UserRecord,
} from '../types/ipay';
import { createSellOrder, toggleUserSelling } from '../lib/database';
import {
  copyText,
  formatDateTime,
  formatINR,
  isValidSafeImageUrl,
} from '../lib/utils';
import { AddPaymentMethodTabs } from './AddPaymentMethodTabs';
import { PaymentMethodCardsList } from './PaymentMethodCardsList';
import { useToast } from './Toast';

interface UpiTabProps {
  user: UserRecord;
  bankAccount: BankAccount | null;
  paymentMethods: UserPaymentMethods;
  settings: AppSettings;
  ownActiveMarketOrders: MarketOrder[];
  sellerOrders: MarketOrder[];
  releasingOrderId: string | null;
  cancellingOrderId: string | null;
  initialSubMode?: { mode: 'receive' | 'send'; nonce: number } | null;
  onUserUpdated: (patch: Partial<UserRecord>) => void;
  onBankUpdated: (account: BankAccount) => void;
  onPaymentMethodsUpdated: (methods: UserPaymentMethods) => void;
  onOrderCreated: (result: {
    order: OrderRecord;
    marketOrder: MarketOrder;
    newWalletBalance: number;
    newFrozenBalance: number;
  }) => void;
  onReleaseEscrow: (order: MarketOrder) => void;
  onOpenAppeal: (order: MarketOrder) => void;
  onCancelOwnOrder: (marketOrderId: string) => void;
  onPreviewScreenshot: (url: string, subtitle?: string) => void;
  onGoToFullBank: () => void;
}

const SELL_PRESETS = [300, 500, 1000, 2000, 5000];

export function UpiTab({
  user,
  bankAccount,
  paymentMethods,
  settings,
  ownActiveMarketOrders = [],
  sellerOrders = [],
  releasingOrderId,
  cancellingOrderId,
  initialSubMode,
  onUserUpdated,
  onBankUpdated,
  onPaymentMethodsUpdated,
  onOrderCreated,
  onReleaseEscrow,
  onOpenAppeal,
  onCancelOwnOrder,
  onPreviewScreenshot,
  onGoToFullBank,
}: UpiTabProps) {
  const { showToast } = useToast();
  const safePaymentMethods: UserPaymentMethods = {
    upi: Array.isArray(paymentMethods?.upi) ? paymentMethods.upi : [],
    bank: Array.isArray(paymentMethods?.bank) ? paymentMethods.bank : [],
  };
  const safeOwnActiveMarketOrders = Array.isArray(ownActiveMarketOrders) ? ownActiveMarketOrders : [];
  const safeSellerOrders = Array.isArray(sellerOrders) ? sellerOrders : [];
  const safeWalletBalance = Number(user?.walletBalance || 0);

  const [subMode, setSubMode] = useState<'receive' | 'send'>('receive');
  const [accordionOpen, setAccordionOpen] = useState(true);
  const [showBindGuide, setShowBindGuide] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [addModalInitialTab, setAddModalInitialTab] = useState<'upi' | 'bank'>('upi');
  const [togglingSell, setTogglingSell] = useState(false);

  const minSellAmount = Math.min(300, Number(settings?.minOrderAmount || 300));
  const [amountStr, setAmountStr] = useState(() =>
    safeWalletBalance >= 1000
      ? '1000'
      : safeWalletBalance >= minSellAmount
        ? String(Math.floor(safeWalletBalance))
        : ''
  );
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [copiedUtrId, setCopiedUtrId] = useState<string | null>(null);

  useEffect(() => {
    if (initialSubMode) {
      setSubMode(initialSubMode.mode);
    }
  }, [initialSubMode]);

  const availableCount =
    safePaymentMethods.upi.filter((u) => u.isAvailable).length +
    safePaymentMethods.bank.filter((b) => b.isAvailable).length;
  const unavailableCount =
    safePaymentMethods.upi.filter((u) => !u.isAvailable).length +
    safePaymentMethods.bank.filter((b) => !b.isAvailable).length;

  const sellingEnabled = user?.sellingEnabled !== false;
  const hasLinkedUpi =
    safePaymentMethods.upi.some((u) => u.isAvailable) ||
    Boolean(bankAccount?.upiId?.includes('@'));

  const handleToggleSelling = async () => {
    setTogglingSell(true);
    const next = !sellingEnabled;
    try {
      await toggleUserSelling(user.uid, next);
      onUserUpdated({ sellingEnabled: next });
      showToast(
        next ? 'Selling Switch turned ON! You can publish sell orders.' : 'Selling Switch paused.',
        next ? 'success' : 'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update selling status.', 'error');
    } finally {
      setTogglingSell(false);
    }
  };

  const openAddAccountModal = (tab: 'upi' | 'bank' = 'upi') => {
    setAddModalInitialTab(tab);
    setShowAddModal(true);
  };

  const sellAmount = Math.max(0, Number(amountStr) || 0);
  const insufficientBalance = safeWalletBalance <= 0 || sellAmount > safeWalletBalance;
  const belowMin = sellAmount > 0 && sellAmount < minSellAmount;
  const canCreateOrder =
    !creatingOrder &&
    sellingEnabled &&
    hasLinkedUpi &&
    sellAmount >= minSellAmount &&
    sellAmount <= safeWalletBalance;

  const handleCreateSellOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sellingEnabled) {
      showToast('Turn ON your Selling Switch first.', 'error');
      return;
    }
    if (!hasLinkedUpi) {
      showToast('Link and enable a UPI ID first.', 'error');
      openAddAccountModal('upi');
      return;
    }
    if (insufficientBalance) {
      showToast('Insufficient wallet balance to sell.', 'error');
      return;
    }
    if (sellAmount < minSellAmount) {
      showToast(`Minimum sell amount is ${formatINR(minSellAmount)}.`, 'error');
      return;
    }

    setCreatingOrder(true);
    try {
      const res = await createSellOrder({
        user,
        amount: sellAmount,
        commissionRate: settings.commissionPercent,
        bankAccount,
      });
      onOrderCreated(res);
      showToast(
        `${formatINR(sellAmount)} reserved and listed live in Deposit -> INR!`,
        'success'
      );
      setAmountStr('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not publish sell order.', 'error');
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleCopyUtr = async (id: string, utr: string) => {
    const ok = await copyText(utr);
    if (ok) {
      setCopiedUtrId(id);
      showToast('UTR copied to clipboard', 'success');
      window.setTimeout(() => setCopiedUtrId((prev) => (prev === id ? null : prev)), 2000);
    }
  };

  const frozenBalance = Number(user.frozenBalance || 0);
  const appealHoldBalance = Number(user.appealHoldBalance || 0);

  return (
    <div className="space-y-4">
      {/* Top Toggle Pill: [ Receive Payment | Send Payment ] */}
      <div className="pt-1 grid grid-cols-2 gap-1 p-1 rounded-full glass-card">
        <button
          type="button"
          onClick={() => setSubMode('receive')}
          className={`min-h-[40px] rounded-full text-xs sm:text-sm font-extrabold transition-all cursor-pointer ${
            subMode === 'receive'
              ? 'gold-pill-active'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          Receive Payment
        </button>
        <button
          type="button"
          onClick={() => setSubMode('send')}
          className={`min-h-[40px] rounded-full text-xs sm:text-sm font-extrabold transition-all cursor-pointer ${
            subMode === 'send'
              ? 'gold-pill-active'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          Send Payment
        </button>
      </div>

      {/* Notice Banner */}
      <div className="rounded-xl glass-card px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <Lock className="w-4 h-4 text-[#F3E5AB] shrink-0" />
          <span className="text-slate-200 font-medium truncate">
            Please keep your account available
          </span>
        </div>
        <button
          type="button"
          onClick={() => setShowBindGuide(true)}
          className="text-[#F3E5AB] font-bold hover:underline inline-flex items-center gap-0.5 shrink-0 cursor-pointer whitespace-nowrap"
        >
          How to bind UPI? &rarr;
        </button>
      </div>

      {subMode === 'receive' ? (
        /* ==================== RECEIVE PAYMENT (SEPARATE UPI & BANK LIST) ==================== */
        <div className="space-y-4 pb-16">
          <section className="glass-card rounded-2xl overflow-hidden">
            <button
              type="button"
              onClick={() => setAccordionOpen((p) => !p)}
              className="w-full px-4 py-3.5 flex items-center justify-between gap-2 text-left hover:bg-white/5 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-white">Available</span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/30 text-emerald-400 text-[11px] font-mono font-bold tabular-nums">
                  {availableCount}
                </span>
              </div>
              {accordionOpen ? (
                <ChevronUp className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {accordionOpen && (
              <div className="border-t border-[#D4AF37]/15 p-3.5">
                <PaymentMethodCardsList
                  uid={user.uid}
                  paymentMethods={safePaymentMethods}
                  onUpdated={({ methods, bankAccount: syncedBank, sellingEnabled: nextSell }) => {
                    onPaymentMethodsUpdated(methods);
                    onBankUpdated(syncedBank);
                    onUserUpdated({ sellingEnabled: nextSell });
                  }}
                  onPreviewQr={onPreviewScreenshot}
                  onQuickAdd={(tab) => openAddAccountModal(tab)}
                />
              </div>
            )}
          </section>

          {/* Bank & UPI Settings Shortcut Card */}
          <button
            type="button"
            onClick={onGoToFullBank}
            className="w-full glass-card hover:border-[#D4AF37]/40 rounded-2xl p-4 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl glass-inset text-[#F3E5AB] flex items-center justify-center shrink-0">
                <Landmark className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold text-white">Manage UPI &amp; Bank Accounts</p>
                <p className="text-xs text-slate-400 truncate mt-0.5">
                  {safePaymentMethods.upi.length} UPI IDs · {safePaymentMethods.bank.length} Bank Accounts
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
          </button>

          {/* Action Bar */}
          <div className="glass-card rounded-2xl p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-bold tabular-nums">
              <span className="text-emerald-400">Available {availableCount}</span>
              <span className="text-white/15">|</span>
              <span className="text-rose-400">Unavailable {unavailableCount}</span>
            </div>

            <button
              type="button"
              onClick={() => openAddAccountModal('upi')}
              className="min-h-[40px] px-4 rounded-full gold-btn text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Add new account
            </button>
          </div>
        </div>
      ) : (
        /* ==================== SEND PAYMENT (SELL ORDER & INSTANT SETTLEMENT) ==================== */
        <div className="space-y-4">
          {/* Selling Switch Header */}
          <section className="glass-card-strong rounded-2xl p-4 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-extrabold text-white">Selling Status</h2>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                    sellingEnabled
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-rose-500/15 text-rose-400'
                  }`}
                >
                  {sellingEnabled ? 'ON' : 'OFF'}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1 tabular-nums">
                Wallet Balance:{' '}
                <span className="font-mono text-white">{formatINR(safeWalletBalance)}</span>
                {frozenBalance > 0 ? ` · Reserved: ${formatINR(frozenBalance)}` : ''}
              </p>
            </div>

            <button
              type="button"
              disabled={togglingSell}
              onClick={handleToggleSelling}
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors ${
                sellingEnabled
                  ? 'bg-emerald-500 text-[#0B0D10]'
                  : 'glass-inset text-slate-300'
              }`}
            >
              {togglingSell ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Power className="w-3.5 h-3.5" />
              )}
              {sellingEnabled ? 'ON' : 'OFF'}
            </button>
          </section>

          {appealHoldBalance > 0 && (
            <div className="rounded-2xl bg-rose-500/12 border border-rose-400/40 p-3.5 flex items-start gap-2.5 text-xs text-rose-300">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <p>
                <span className="font-bold text-rose-400">
                  Dispute Review Active ({formatINR(appealHoldBalance)}):
                </span>{' '}
                Disputed funds remain locked until verification is resolved.
              </p>
            </div>
          )}

          {/* Create Sell Order Card */}
          <form
            onSubmit={handleCreateSellOrder}
            className="glass-card rounded-2xl p-4 space-y-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-white">Create Sell Order</h3>
                <p className="text-[11px] text-slate-400">
                  0% Sell Fee · Instant Settlement &amp; lists live in Deposit &rarr; INR
                </p>
              </div>
              <button
                type="button"
                disabled={safeWalletBalance <= 0}
                onClick={() => setAmountStr(String(Math.floor(safeWalletBalance)))}
                className="text-xs font-bold text-[#F3E5AB] hover:underline disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                Max {formatINR(safeWalletBalance)}
              </button>
            </div>

            {!hasLinkedUpi && (
              <div className="rounded-xl bg-[#D4AF37]/12 border border-[#D4AF37]/40 p-3 flex items-center justify-between gap-2 text-xs text-[#F3E5AB]">
                <span>Link and enable an active UPI ID before publishing a sell order.</span>
                <button
                  type="button"
                  onClick={() => openAddAccountModal('upi')}
                  className="px-2.5 py-1 rounded-lg gold-btn font-extrabold shrink-0 cursor-pointer"
                >
                  Add UPI
                </button>
              </div>
            )}

            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-lg font-bold text-slate-400">
                ₹
              </span>
              <input
                type="number"
                inputMode="numeric"
                min={minSellAmount}
                max={Math.max(0, Math.floor(safeWalletBalance))}
                required
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                placeholder={`Enter amount (min ₹${minSellAmount})`}
                className="w-full min-h-[48px] pl-9 pr-4 rounded-xl glass-inset focus:border-[#D4AF37] text-xl font-extrabold font-mono tabular-nums text-white placeholder:text-slate-500 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {SELL_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setAmountStr(String(preset))}
                  className={`min-h-[34px] px-3 rounded-full text-xs font-bold tabular-nums transition-all cursor-pointer whitespace-nowrap ${
                    sellAmount === preset
                      ? 'gold-pill-active'
                      : 'glass-inset text-slate-300 hover:text-white'
                  }`}
                >
                  {formatINR(preset)}
                </button>
              ))}
            </div>

            {!sellingEnabled ? (
              <div className="rounded-xl bg-[#D4AF37]/12 border border-[#D4AF37]/35 p-2.5 flex items-center gap-2 text-xs font-semibold text-[#F3E5AB]">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>Turn ON Selling Status above to publish a new sell order.</span>
              </div>
            ) : insufficientBalance ? (
              <div className="rounded-xl bg-rose-500/12 border border-rose-400/35 p-2.5 flex items-center gap-2 text-xs font-semibold text-rose-400">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>Insufficient wallet balance to sell.</span>
              </div>
            ) : belowMin ? (
              <p className="text-xs font-semibold text-[#F3E5AB]">
                Minimum sell amount is {formatINR(minSellAmount)}.
              </p>
            ) : null}

            <button
              type="submit"
              disabled={!canCreateOrder}
              className="w-full min-h-[46px] rounded-full gold-btn disabled:opacity-50 font-extrabold text-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              {creatingOrder ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Publishing Sell Order...
                </>
              ) : (
                `Create Sell Order (${formatINR(sellAmount)})`
              )}
            </button>
          </form>

          {/* Own Active Unclaimed Listings */}
          {safeOwnActiveMarketOrders.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Live Unclaimed Sell Orders ({safeOwnActiveMarketOrders.length})
              </h3>
              {safeOwnActiveMarketOrders.map((item) => (
                <div
                  key={item.id}
                  className="glass-card rounded-2xl p-4 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-lg font-extrabold font-mono tabular-nums text-white">
                      {formatINR(item.amount)}
                    </p>
                    <p className="text-[11px] text-slate-400 truncate">
                      Active in Market · {item.upiId}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={cancellingOrderId === item.id}
                    onClick={() => onCancelOwnOrder(item.id)}
                    className="min-h-[38px] px-3.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-400 text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    {cancellingOrderId === item.id ? 'Refunding...' : 'Cancel & Refund'}
                  </button>
                </div>
              ))}
            </section>
          )}

          {/* Active Direct Transfers & Release */}
          {safeSellerOrders.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Active Direct Transfers ({safeSellerOrders.length})
                </h3>
                <span className="text-[11px] text-slate-400">Verify UPI credit before release</span>
              </div>

              {safeSellerOrders.map((item) => {
                const screenshot = item.paymentScreenshot || item.proofImageBase64;
                const isPaymentSubmitted = item.status === 'payment_submitted';
                const isUnderAppeal = item.status === 'under_appeal';
                const isReleasing = releasingOrderId === item.id;

                return (
                  <div
                    key={item.id}
                    className={`glass-card rounded-2xl border p-4 space-y-3 ${
                      isPaymentSubmitted
                        ? 'border-emerald-400/50'
                        : isUnderAppeal
                          ? 'border-rose-400/50'
                          : 'border-[#D4AF37]/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        {isPaymentSubmitted ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400 text-[11px] font-bold">
                            <Send className="w-3 h-3" />
                            Buyer Paid — Verify &amp; Release
                          </span>
                        ) : isUnderAppeal ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 text-rose-400 text-[11px] font-bold">
                            <ShieldAlert className="w-3 h-3" />
                            Under Review (Balance Held)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#D4AF37]/15 text-[#F3E5AB] text-[11px] font-bold">
                            <Lock className="w-3 h-3" />
                            Locked by Buyer
                          </span>
                        )}

                        <p className="text-lg font-extrabold font-mono tabular-nums text-white mt-1.5">
                          {formatINR(item.amount)}
                        </p>
                        <p className="text-[11px] text-slate-400 tabular-nums">
                          Buyer: <span className="font-semibold text-white">{item.claimedByName}</span>
                          {item.paymentSubmittedAt
                            ? ` · Paid ${formatDateTime(item.paymentSubmittedAt)}`
                            : ''}
                        </p>
                      </div>

                      {isPaymentSubmitted && screenshot && isValidSafeImageUrl(screenshot) && (
                        <button
                          type="button"
                          onClick={() =>
                            onPreviewScreenshot(
                              screenshot,
                              `Buyer ${item.claimedByName} · UTR ${item.utrNumber}`
                            )
                          }
                          className="rounded-xl border border-[#D4AF37]/25 glass-inset p-1 hover:border-[#D4AF37] shrink-0 cursor-pointer"
                          title="Zoom payment screenshot"
                        >
                          <img
                            src={screenshot}
                            alt="Buyer payment proof"
                            referrerPolicy="no-referrer"
                            className="w-16 h-16 object-cover rounded-lg"
                          />
                        </button>
                      )}
                    </div>

                    {isPaymentSubmitted && (
                      <>
                        <div className="rounded-xl glass-inset px-3 py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[10px] uppercase tracking-wide text-slate-400">
                              Buyer UTR / Reference
                            </p>
                            <p className="text-xs font-mono font-bold text-white truncate">
                              {item.utrNumber}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleCopyUtr(item.id, item.utrNumber)}
                              className="min-h-[32px] px-2.5 rounded-lg glass-card text-[11px] font-semibold text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                            >
                              {copiedUtrId === item.id ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              {copiedUtrId === item.id ? 'Copied' : 'Copy'}
                            </button>
                            {screenshot && isValidSafeImageUrl(screenshot) && (
                              <button
                                type="button"
                                onClick={() =>
                                  onPreviewScreenshot(
                                    screenshot,
                                    `Buyer ${item.claimedByName} · UTR ${item.utrNumber}`
                                  )
                                }
                                className="min-h-[32px] px-2.5 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[11px] font-semibold text-[#F3E5AB] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <ImageIcon className="w-3 h-3" />
                                Zoom
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={isReleasing}
                            onClick={() => onReleaseEscrow(item)}
                            className="min-h-[44px] px-4 rounded-xl gold-btn disabled:opacity-60 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            {isReleasing ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                Releasing...
                              </>
                            ) : (
                              <>
                                <ShieldCheck className="w-4 h-4" />
                                Confirm &amp; Release Balance
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            disabled={isReleasing}
                            onClick={() => onOpenAppeal(item)}
                            className="min-h-[44px] px-4 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-400 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <ShieldAlert className="w-4 h-4" />
                            Raise Dispute
                          </button>
                        </div>
                      </>
                    )}

                    {isUnderAppeal && (
                      <div className="rounded-xl bg-rose-500/12 border border-rose-400/35 px-3 py-2.5 text-xs text-rose-300">
                        <span className="font-bold text-rose-400">Balance Held for Review:</span>{' '}
                        {formatINR(item.amount)} remains reserved until support resolves the dispute.
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          )}
        </div>
      )}

      {/* How to bind UPI Modal */}
      {showBindGuide && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-[460px] glass-modal rounded-t-3xl sm:rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between">
              <h3 className="text-base font-bold text-white">How to Bind UPI &amp; Bank</h3>
              <button
                type="button"
                onClick={() => setShowBindGuide(false)}
                className="min-h-[36px] min-w-[36px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-300 leading-relaxed">
              <p>1. Tap &quot;+ Add new account&quot; and choose either the Add UPI or Add Bank tab.</p>
              <p>2. For UPI, choose your UPI platform from the dropdown (PhonePe, Paytm, MobiKwik, FamPay, Super.money, Freecharge, Navi, Airtel Pay, or Google Pay), enter your holder name &amp; UPI ID, and submit.</p>
              <p>3. For Bank Accounts, enter your Bank Name, Account Number (with confirmation), and 11-character IFSC Code.</p>
              <button
                type="button"
                onClick={() => {
                  setShowBindGuide(false);
                  openAddAccountModal('upi');
                }}
                className="w-full min-h-[44px] rounded-full gold-btn font-extrabold cursor-pointer mt-2"
              >
                Add Payment Account Now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* + Add New Account Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-[460px] glass-modal rounded-t-3xl sm:rounded-2xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between shrink-0">
              <h3 className="text-base font-bold text-white">Add Payment Method</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="min-h-[36px] min-w-[36px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto">
              <AddPaymentMethodTabs
                uid={user.uid}
                defaultHolderName={user.name}
                initialTab={addModalInitialTab}
                onAdded={({ methods, bankAccount: syncedBank, sellingEnabled: nextSell }) => {
                  onPaymentMethodsUpdated(methods);
                  onBankUpdated(syncedBank);
                  onUserUpdated({ sellingEnabled: nextSell });
                  setShowAddModal(false);
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
