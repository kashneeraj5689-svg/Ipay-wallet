import React, { memo, useEffect, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Coins,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Headphones,
  History,
  KeyRound,
  Landmark,
  Loader2,
  LogOut,
  Pencil,
  ReceiptText,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  BankAccount,
  OrderRecord,
  TokenHistoryEntry,
  TransactionRecord,
  UsdtOrder,
  UserPaymentMethods,
  UserRecord,
} from '../types/ipay';
import {
  NEW_USER_BONUS_TITLE,
  changeUserPassword,
  updateUserProfileName,
} from '../lib/database';
import { copyText, formatDateTime, formatDecimal, formatINR, getUserDisplayId } from '../lib/utils';
import { OrdersTab, type OrderFilterOption } from './OrdersTab';
import { BankTab } from './BankTab';
import { StatusBadge } from './StatusBadge';
import { useToast } from './Toast';
import { PWAInstallMenuItem } from './PWAInstallButton';

export type MeSubView =
  | 'menu'
  | 'orders'
  | 'bank'
  | 'recharge_history'
  | 'token_history'
  | 'support';

interface MeTabProps {
  user: UserRecord;
  bankAccount: BankAccount | null;
  paymentMethods: UserPaymentMethods;
  orders: OrderRecord[];
  usdtOrders: UsdtOrder[];
  tokenLogs: TokenHistoryEntry[];
  transactions?: TransactionRecord[];
  settings: AppSettings;
  activeMarketOrderIds: Set<string>;
  refreshing: boolean;
  releasingOrderId: string | null;
  cancellingOrderId: string | null;
  hasMoreOrders?: boolean;
  loadingMoreOrders?: boolean;
  hasMoreTransactions?: boolean;
  loadingMoreTransactions?: boolean;
  hasMoreUsdtOrders?: boolean;
  loadingMoreUsdtOrders?: boolean;
  subViewRequest?: { view: MeSubView; nonce: number } | null;
  ordersFilterRequest?: { filter: OrderFilterOption; nonce: number } | null;
  onRefresh: () => void;
  onLoadMoreOrders?: () => void;
  onLoadMoreTransactions?: () => void;
  onLoadMoreUsdtOrders?: () => void;
  onUserUpdated: (patch: Partial<UserRecord>) => void;
  onBankSaved: (account: BankAccount) => void;
  onPaymentMethodsUpdated: (methods: UserPaymentMethods) => void;
  onPreviewScreenshot: (url: string, subtitle?: string) => void;
  onSelectOrder: (order: OrderRecord) => void;
  onSubmitLateProof: (order: OrderRecord) => void;
  onOpenExpiredAppeal?: (order: OrderRecord) => void;
  onOpenVerifyReleaseForOrder?: (order: OrderRecord) => void;
  onReleaseEscrowForOrder: (order: OrderRecord) => void;
  onOpenAppealForOrder: (order: OrderRecord) => void;
  onCancelSellOrder: (order: OrderRecord) => void;
  onGoToTeam: () => void;
  onLogout: () => void;
}

export const MeTab = memo(function MeTab({
  user,
  paymentMethods,
  orders = [],
  usdtOrders = [],
  tokenLogs = [],
  transactions = [],
  settings,
  activeMarketOrderIds,
  refreshing,
  releasingOrderId,
  cancellingOrderId,
  hasMoreOrders = false,
  loadingMoreOrders = false,
  hasMoreTransactions = false,
  loadingMoreTransactions = false,
  hasMoreUsdtOrders = false,
  loadingMoreUsdtOrders = false,
  subViewRequest,
  ordersFilterRequest,
  onRefresh,
  onLoadMoreOrders,
  onLoadMoreTransactions,
  onLoadMoreUsdtOrders,
  onUserUpdated,
  onBankSaved,
  onPaymentMethodsUpdated,
  onPreviewScreenshot,
  onSelectOrder,
  onSubmitLateProof,
  onOpenExpiredAppeal,
  onOpenVerifyReleaseForOrder,
  onReleaseEscrowForOrder,
  onOpenAppealForOrder,
  onCancelSellOrder,
  onGoToTeam,
  onLogout,
}: MeTabProps) {
  const { showToast } = useToast();
  const safeOrders = Array.isArray(orders) ? orders : [];
  const safeUsdtOrders = Array.isArray(usdtOrders) ? usdtOrders : [];
  const safeTokenLogs = Array.isArray(tokenLogs) ? tokenLogs : [];
  const safeTransactions = Array.isArray(transactions) ? transactions : [];
  const safePaymentMethods: UserPaymentMethods = {
    upi: Array.isArray(paymentMethods?.upi) ? paymentMethods.upi : [],
    bank: Array.isArray(paymentMethods?.bank) ? paymentMethods.bank : [],
  };

  const [subView, setSubView] = useState<MeSubView>('menu');
  const [showEditProfile, setShowEditProfile] = useState(false);
  const [nameInput, setNameInput] = useState(user?.name || '');
  const [savingName, setSavingName] = useState(false);

  const [showLanguageModal, setShowLanguageModal] = useState(false);
  const [language, setLanguage] = useState<'English' | 'Hindi'>('English');

  const [showGoogleAuthModal, setShowGoogleAuthModal] = useState(false);
  const [google2FaEnabled, setGoogle2FaEnabled] = useState(
    () => localStorage.getItem(`ipay_2fa_${user.uid}`) === '1'
  );

  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false);
  const [oldPasswordInput, setOldPasswordInput] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showOldPassword, setShowOldPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  useEffect(() => {
    if (subViewRequest) {
      setSubView(subViewRequest.view);
    }
  }, [subViewRequest]);

  useEffect(() => {
    setNameInput(user?.name || '');
  }, [user?.name]);

  const displayId = getUserDisplayId(user.uid);
  const rewardRatio = Number(settings?.commissionPercent || 2);
  const actionOrdersCount = safeOrders.filter(
    (o) => o.status === 'payment_submitted' || o.status === 'under_appeal'
  ).length;

  const handleSaveProfileName = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingName(true);
    try {
      const updatedName = await updateUserProfileName(user.uid, nameInput);
      onUserUpdated({ name: updatedName });
      setShowEditProfile(false);
      showToast('Profile name updated!', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update profile.', 'error');
    } finally {
      setSavingName(false);
    }
  };

  const handleCopyId = async () => {
    const ok = await copyText(displayId);
    if (ok) showToast(`User ID ${displayId} copied!`, 'success');
  };

  const handleToggle2FA = () => {
    const next = !google2FaEnabled;
    setGoogle2FaEnabled(next);
    localStorage.setItem(`ipay_2fa_${user.uid}`, next ? '1' : '0');
    showToast(
      next ? 'Google Authenticator protection enabled!' : 'Google Authenticator turned off.',
      next ? 'success' : 'info'
    );
  };

  const resetChangePasswordModal = () => {
    setShowChangePasswordModal(false);
    setOldPasswordInput('');
    setNewPasswordInput('');
    setConfirmPasswordInput('');
    setShowOldPassword(false);
    setShowNewPassword(false);
    setShowConfirmPassword(false);
    setPasswordError('');
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError('');

    if (!oldPasswordInput || !newPasswordInput || !confirmPasswordInput) {
      setPasswordError('Please fill in all password fields.');
      return;
    }
    if (newPasswordInput.length < 6) {
      setPasswordError('New password must be at least 6 characters long.');
      return;
    }
    if (newPasswordInput !== confirmPasswordInput) {
      setPasswordError('New password and confirm password do not match.');
      return;
    }

    setSavingPassword(true);
    try {
      const result = await changeUserPassword({
        uid: user.uid,
        oldPassword: oldPasswordInput,
        newPassword: newPasswordInput,
      });
      onUserUpdated({
        password: result.password,
        plainPassword: result.plainPassword,
      });
      resetChangePasswordModal();
      showToast('Password updated successfully!', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update password.';
      setPasswordError(msg);
      showToast(msg, 'error');
    } finally {
      setSavingPassword(false);
    }
  };

  if (subView === 'orders') {
    return (
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => setSubView('menu')}
          className="min-h-[38px] px-3 rounded-xl glass-card text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Me
        </button>
        <OrdersTab
          orders={safeOrders}
          activeMarketOrderIds={activeMarketOrderIds}
          refreshing={refreshing}
          releasingOrderId={releasingOrderId}
          cancellingOrderId={cancellingOrderId}
          hasMoreOrders={hasMoreOrders}
          loadingMoreOrders={loadingMoreOrders}
          initialFilterRequest={ordersFilterRequest}
          onRefresh={onRefresh}
          onLoadMoreOrders={onLoadMoreOrders}
          onSelectOrder={onSelectOrder}
          onSubmitLateProof={onSubmitLateProof}
          onOpenExpiredAppeal={onOpenExpiredAppeal}
          onOpenVerifyReleaseForOrder={onOpenVerifyReleaseForOrder}
          onReleaseEscrowForOrder={onReleaseEscrowForOrder}
          onOpenAppealForOrder={onOpenAppealForOrder}
          onCancelSellOrder={onCancelSellOrder}
        />
      </div>
    );
  }

  if (subView === 'bank') {
    return (
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => setSubView('menu')}
          className="min-h-[38px] px-3 rounded-xl glass-card text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Me
        </button>
        <BankTab
          uid={user.uid}
          userName={user?.name || 'iPay User'}
          paymentMethods={safePaymentMethods}
          onPaymentMethodsUpdated={onPaymentMethodsUpdated}
          onSaved={onBankSaved}
          onSellingEnabledUpdated={(sellingEnabled) => onUserUpdated({ sellingEnabled })}
          onPreviewScreenshot={onPreviewScreenshot}
        />
      </div>
    );
  }

  if (subView === 'recharge_history' || subView === 'token_history') {
    const isRecharge = subView === 'recharge_history';
    const buyOrders = safeOrders.filter((o) => o.type === 'BUY');
    const sellOrders = safeOrders.filter((o) => o.type === 'SELL' || o.type === 'sell_inr');

    const baseLogs: TokenHistoryEntry[] = [...safeTokenLogs];
    for (const tx of safeTransactions) {
      if (
        (tx.type === 'referral_commission' ||
          tx.type === 'admin_credit' ||
          tx.type === 'admin_debit' ||
          tx.type === 'admin_set' ||
          tx.type === 'usdt_credit') &&
        !baseLogs.some(
          (l) => l.title === tx.title && Math.abs(Number(l.createdAt || 0) - Number(tx.createdAt || 0)) < 2000
        )
      ) {
        baseLogs.push({
          id: tx.id,
          uid: tx.uid,
          title: tx.title,
          amount: Number(tx.amount || 0),
          createdAt: Number(tx.createdAt || 0),
          kind:
            tx.type === 'referral_commission'
              ? 'referral_commission'
              : tx.type === 'usdt_credit'
                ? 'usdt_credit'
                : 'admin_credit',
        });
      }
    }

    const effectiveTokenLogs: TokenHistoryEntry[] = (
      user.bonusReceived &&
      user.bonusReceived > 0 &&
      !baseLogs.some((entry) => entry.kind === 'bonus')
        ? [
            ...baseLogs,
            {
              id: `bonus_${user.uid}`,
              uid: user.uid,
              title: NEW_USER_BONUS_TITLE,
              amount: user.bonusReceived,
              createdAt: user.createdAt,
              kind: 'bonus' as const,
            },
          ]
        : baseLogs
    ).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

    type RechargeItem =
      | { kind: 'inr'; createdAt: number; order: OrderRecord }
      | { kind: 'usdt'; createdAt: number; usdtOrder: UsdtOrder };

    const rechargeItems: RechargeItem[] = isRecharge
      ? [
          ...buyOrders.map((order) => ({ kind: 'inr' as const, createdAt: order.createdAt, order })),
          ...safeUsdtOrders.map((usdtOrder) => ({
            kind: 'usdt' as const,
            createdAt: usdtOrder.createdAt,
            usdtOrder,
          })),
        ].sort((a, b) => b.createdAt - a.createdAt)
      : [];

    const totalCount = isRecharge
      ? rechargeItems.length
      : effectiveTokenLogs.length + sellOrders.length;

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setSubView('menu')}
            className="min-h-[38px] px-3 rounded-xl glass-card text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Me
          </button>
          <span className="text-xs font-semibold text-slate-400 tabular-nums">
            {totalCount} entries
          </span>
        </div>

        <div className="glass-card rounded-2xl overflow-hidden">
          <div className="px-4 py-3.5 border-b border-[#D4AF37]/15">
            <h2 className="text-base font-bold text-white">
              {isRecharge ? 'Recharge History' : 'Token History'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {isRecharge
                ? 'INR Buy deposits, USDT recharges & UTR/TXID verifications'
                : 'Welcome bonuses, wallet credits & direct payout orders'}
            </p>
          </div>

          {totalCount === 0 ? (
            <div className="px-5 py-12 text-center text-xs text-slate-400">
              No {isRecharge ? 'recharge' : 'token'} transactions recorded yet.
            </div>
          ) : isRecharge ? (
            <div className="divide-y divide-white/10">
              {rechargeItems.map((entry) => {
                if (entry.kind === 'usdt') {
                  const uo = entry.usdtOrder;
                  const isApproved = uo.status === 'approved';
                  return (
                    <div
                      key={uo.id}
                      className="w-full px-4 py-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                            isApproved
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : 'bg-[#D4AF37]/15 text-[#F3E5AB]'
                          }`}
                        >
                          <ArrowDownLeft className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-bold text-white">
                              USDT Recharge ({uo.network})
                            </span>
                            <StatusBadge status={uo.status} />
                          </div>
                          <p className="text-[11px] font-mono text-slate-400 truncate mt-0.5">
                            TXID: {uo.txid}
                          </p>
                          <p className="text-[11px] text-slate-500 tabular-nums">
                            {formatDateTime(uo.createdAt)}
                          </p>
                        </div>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <p
                          className={`text-sm font-extrabold font-mono ${
                            isApproved ? 'text-emerald-400' : 'text-white'
                          }`}
                        >
                          {isApproved ? `+${formatINR(uo.calculatedInr)}` : formatINR(uo.calculatedInr)}
                        </p>
                        <p className="text-[10px] font-mono text-[#F3E5AB]">
                          {uo.amountUsdt} USDT
                        </p>
                      </div>
                    </div>
                  );
                }

                const ord = entry.order;
                const isCredit = ord.status === 'approved' || ord.status === 'completed';

                return (
                  <button
                    key={ord.orderId}
                    type="button"
                    onClick={() => onSelectOrder(ord)}
                    className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-white/5 text-left cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                          isCredit
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : 'bg-[#D4AF37]/15 text-[#F3E5AB]'
                        }`}
                      >
                        <ArrowDownLeft className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-white">Instant Deposit</span>
                          <StatusBadge status={ord.status} />
                        </div>
                        <p className="text-[11px] text-slate-400 tabular-nums mt-0.5 truncate">
                          {formatDateTime(ord.createdAt)} · {ord.orderId}
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0 tabular-nums">
                      <p
                        className={`text-sm font-extrabold font-mono ${
                          isCredit ? 'text-emerald-400' : 'text-white'
                        }`}
                      >
                        {isCredit ? `+${formatINR(ord.totalPayout)}` : formatINR(ord.amount)}
                      </p>
                      {ord.commissionAmount > 0 && (
                        <p className="text-[10px] font-semibold text-emerald-400">
                          +{formatINR(ord.commissionAmount)} bonus
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="divide-y divide-white/10">
              {effectiveTokenLogs.map((log) => (
                <div
                  key={log.id}
                  className="w-full px-4 py-3.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                      <Coins className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white">{log.title}</p>
                      <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                        {formatDateTime(log.createdAt)}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <p className="text-sm font-extrabold font-mono text-emerald-400">
                      +{formatINR(log.amount)}
                    </p>
                    <p className="text-[10px] font-semibold text-emerald-400">Credited</p>
                  </div>
                </div>
              ))}

              {sellOrders.map((ord) => {
                const isRefunded = ord.status === 'cancelled' || ord.status === 'rejected';

                return (
                  <button
                    key={ord.orderId}
                    type="button"
                    onClick={() => onSelectOrder(ord)}
                    className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-white/5 text-left cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                          isRefunded
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : 'bg-[#D4AF37]/15 text-[#F3E5AB]'
                        }`}
                      >
                        <ArrowUpRight className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-white">Direct Payout Order</span>
                          <StatusBadge status={ord.status} />
                        </div>
                        <p className="text-[11px] text-slate-400 tabular-nums mt-0.5 truncate">
                          {formatDateTime(ord.createdAt)} · {ord.orderId}
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0 tabular-nums">
                      <p
                        className={`text-sm font-extrabold font-mono ${
                          isRefunded ? 'text-emerald-400' : 'text-white'
                        }`}
                      >
                        {isRefunded ? `+${formatINR(ord.amount)}` : formatINR(ord.amount)}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {isRecharge && (hasMoreOrders || hasMoreUsdtOrders) && (
          <button
            type="button"
            disabled={loadingMoreOrders || loadingMoreUsdtOrders}
            onClick={() => {
              if (hasMoreOrders) onLoadMoreOrders?.();
              if (hasMoreUsdtOrders) onLoadMoreUsdtOrders?.();
            }}
            className="w-full min-h-[42px] rounded-xl glass-card hover:border-[#D4AF37]/45 disabled:opacity-60 text-xs font-bold text-[#F3E5AB] inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            {loadingMoreOrders || loadingMoreUsdtOrders ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Loading older entries...
              </>
            ) : (
              'Load More Recharge History'
            )}
          </button>
        )}

        {!isRecharge && (hasMoreTransactions || hasMoreOrders) && (
          <button
            type="button"
            disabled={loadingMoreTransactions || loadingMoreOrders}
            onClick={() => {
              if (hasMoreTransactions) onLoadMoreTransactions?.();
              if (hasMoreOrders) onLoadMoreOrders?.();
            }}
            className="w-full min-h-[42px] rounded-xl glass-card hover:border-[#D4AF37]/45 disabled:opacity-60 text-xs font-bold text-[#F3E5AB] inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            {loadingMoreTransactions || loadingMoreOrders ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Loading older entries...
              </>
            ) : (
              'Load More Token History'
            )}
          </button>
        )}
      </div>
    );
  }

  if (subView === 'support') {
    const handleCopyTelegram = async () => {
      const ok = await copyText('@ipay_official_support');
      if (ok) showToast('Telegram handle @ipay_official_support copied!', 'success');
    };

    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => setSubView('menu')}
          className="min-h-[38px] px-3 rounded-xl glass-card text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Me
        </button>

        <div className="glass-card-strong rounded-2xl p-5 space-y-2">
          <div className="flex items-center gap-2 text-[#F3E5AB] text-xs font-bold">
            <Headphones className="w-4 h-4" />
            <span>24/7 Official Support</span>
          </div>
          <h2 className="text-lg font-extrabold text-white">Contact Official Telegram Support</h2>
          <p className="text-xs text-slate-300 leading-relaxed">
            Our official 24/7 support team is available on Telegram to assist with UTR verification, deposits, withdrawals, and account help.
          </p>
        </div>

        <div className="glass-card rounded-2xl p-4 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#D4AF37]/15">
            <div>
              <p className="text-xs font-bold text-white">Official Telegram Support Desk</p>
              <a
                href="https://t.me/ipay_official_support"
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-mono font-bold text-[#F3E5AB] hover:underline mt-0.5 inline-block"
              >
                @ipay_official_support
              </a>
            </div>
            <button
              type="button"
              onClick={handleCopyTelegram}
              className="min-h-[36px] px-3 rounded-xl gold-btn text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy
            </button>
          </div>

          <a
            href="https://t.me/ipay_official_support"
            target="_blank"
            rel="noopener noreferrer"
            className="w-full min-h-[46px] rounded-xl gold-btn text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-[#D4AF37]/20"
          >
            <Headphones className="w-4 h-4 text-[#14120E]" />
            Open Telegram Support Chat
          </a>

          <div className="space-y-2 text-xs text-slate-300 leading-relaxed pt-2 border-t border-[#D4AF37]/15">
            <p className="font-bold text-white">Support Checklist:</p>
            <p>1. Keep your 12-digit UTR or Order ID ready.</p>
            <p>2. Have your payment proof or statement recording prepared.</p>
            <p>3. Message our official handle @ipay_official_support for instant assistance.</p>
          </div>

          <button
            type="button"
            onClick={() => setSubView('orders')}
            className="w-full min-h-[40px] rounded-xl glass-inset hover:border-[#D4AF37]/40 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            Go to My Orders
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Profile Glass Card */}
      <section className="glass-card-strong rounded-2xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-extrabold text-white truncate">{user.name}</h2>
              <button
                type="button"
                onClick={() => setShowEditProfile(true)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-[#F3E5AB] hover:underline cursor-pointer shrink-0"
              >
                Edit profile
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <p className="text-xs font-mono text-slate-400 mt-0.5">+91 {user.mobile}</p>
          </div>

          <button
            type="button"
            onClick={handleCopyId}
            className="px-2.5 py-1 rounded-lg gold-btn text-[11px] font-mono font-extrabold inline-flex items-center gap-1 shrink-0 cursor-pointer"
            title="Copy ID"
          >
            <span>ID</span>
            <span>{displayId}</span>
          </button>
        </div>

        {/* 2-Column Stats: Wallet Balance & Reward Rate */}
        <div className="grid grid-cols-2 gap-3 pt-3 border-t border-[#D4AF37]/15">
          <div className="rounded-xl glass-inset p-3">
            <p className="text-[11px] text-slate-400">Wallet Balance</p>
            <p className="text-base font-extrabold font-mono tabular-nums text-white mt-0.5">
              {formatDecimal(user.walletBalance, 2)}{' '}
              <span className="text-xs text-[#F3E5AB]">INR</span>
            </p>
          </div>
          <div className="rounded-xl glass-inset p-3">
            <p className="text-[11px] text-slate-400">Reward Rate</p>
            <p className="text-base font-extrabold font-mono tabular-nums text-emerald-400 mt-0.5">
              {rewardRatio}%
            </p>
          </div>
        </div>

        {/* Embedded Invite User Rewards Card */}
        <button
          type="button"
          onClick={onGoToTeam}
          className="w-full rounded-xl bg-gradient-to-r from-[#231D12] via-[#191612] to-[#12161D] border border-[#D4AF37]/30 p-3.5 flex items-center justify-between gap-3 text-left cursor-pointer hover:border-[#D4AF37]/50 transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[#D4AF37]/15 text-[#F3E5AB] flex items-center justify-center shrink-0">
              <Coins className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-extrabold text-white truncate">Invite user rewards</p>
              <p className="text-[11px] text-slate-300 truncate">Earn 0.5% team commissions</p>
            </div>
          </div>
          <span className="px-3 py-1 rounded-full gold-btn text-[11px] font-extrabold shrink-0">
            GO &gt;
          </span>
        </button>
      </section>

      {/* Menu Card */}
      <section className="glass-card rounded-2xl divide-y divide-white/10 overflow-hidden">
        <button
          type="button"
          onClick={() => setSubView('recharge_history')}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/5 transition-colors cursor-pointer text-left"
        >
          <div className="flex items-center gap-3 min-w-0">
            <History className="w-4.5 h-4.5 text-[#F3E5AB] shrink-0" />
            <span className="text-sm font-bold text-white">Recharge History</span>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setSubView('token_history')}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/5 transition-colors cursor-pointer text-left"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Coins className="w-4.5 h-4.5 text-emerald-400 shrink-0" />
            <span className="text-sm font-bold text-white">Token History</span>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setSubView('orders')}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/5 transition-colors cursor-pointer text-left"
        >
          <div className="flex items-center gap-3 min-w-0">
            <ReceiptText className="w-4.5 h-4.5 text-[#D4AF37] shrink-0" />
            <span className="text-sm font-bold text-white">My Orders &amp; Disputes</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {actionOrdersCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-400 text-[11px] font-bold tabular-nums">
                {actionOrdersCount}
              </span>
            )}
            <ChevronRight className="w-4 h-4 text-slate-400" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => setSubView('bank')}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/5 transition-colors cursor-pointer text-left"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Landmark className="w-4.5 h-4.5 text-emerald-400 shrink-0" />
            <span className="text-sm font-bold text-white">Bank &amp; UPI Settings</span>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setShowLanguageModal(true)}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/5 transition-colors cursor-pointer text-left"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Globe className="w-4.5 h-4.5 text-slate-300 shrink-0" />
            <span className="text-sm font-bold text-white">Languages</span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-slate-400 shrink-0">
            <span>{language}</span>
            <ChevronRight className="w-4 h-4" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => setShowGoogleAuthModal(true)}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/5 transition-colors cursor-pointer text-left"
        >
          <div className="flex items-center gap-3 min-w-0">
            <ShieldCheck className="w-4.5 h-4.5 text-[#F3E5AB] shrink-0" />
            <span className="text-sm font-bold text-white">Google Authentication</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span
              className={`text-[11px] font-bold ${
                google2FaEnabled ? 'text-emerald-400' : 'text-slate-400'
              }`}
            >
              {google2FaEnabled ? 'Active' : 'Off'}
            </span>
            <ChevronRight className="w-4 h-4 text-slate-400" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setPasswordError('');
            setShowChangePasswordModal(true);
          }}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/5 transition-colors cursor-pointer text-left"
        >
          <div className="flex items-center gap-3 min-w-0">
            <KeyRound className="w-4.5 h-4.5 text-[#D4AF37] shrink-0" />
            <span className="text-sm font-bold text-white">Change Password</span>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setSubView('support')}
          className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/5 transition-colors cursor-pointer text-left"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Headphones className="w-4.5 h-4.5 text-slate-300 shrink-0" />
            <span className="text-sm font-bold text-white">Contact Us</span>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
        </button>

        <PWAInstallMenuItem />
      </section>

      {/* Coral Sign Out Button */}
      <button
        type="button"
        onClick={onLogout}
        className="w-full min-h-[48px] rounded-2xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-400 text-sm font-extrabold flex items-center justify-between px-4 transition-colors cursor-pointer"
      >
        <span className="inline-flex items-center gap-2">
          <LogOut className="w-4 h-4" />
          Sign Out
        </span>
        <ChevronRight className="w-4 h-4" />
      </button>

      {/* Edit Profile Modal */}
      {showEditProfile && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-[440px] glass-modal rounded-t-3xl sm:rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Pencil className="w-4 h-4 text-[#F3E5AB]" />
                <h3 className="text-base font-bold text-white">Edit Profile</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowEditProfile(false)}
                className="min-h-[36px] min-w-[36px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveProfileName} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Display Name
                </label>
                <input
                  type="text"
                  required
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset focus:border-[#D4AF37] text-sm font-semibold text-white focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={savingName}
                className="w-full min-h-[46px] rounded-full gold-btn disabled:opacity-50 text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer"
              >
                {savingName ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                {savingName ? 'Saving...' : 'Save Changes'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Languages Modal */}
      {showLanguageModal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-[440px] glass-modal rounded-t-3xl sm:rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Select Language</h3>
              <button
                type="button"
                onClick={() => setShowLanguageModal(false)}
                className="min-h-[36px] min-w-[36px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-2.5">
              {(['English', 'Hindi'] as const).map((lang) => (
                <button
                  key={lang}
                  type="button"
                  onClick={() => {
                    setLanguage(lang);
                    setShowLanguageModal(false);
                    showToast(`Language set to ${lang}`, 'success');
                  }}
                  className={`w-full min-h-[46px] px-4 rounded-xl border flex items-center justify-between text-sm font-bold cursor-pointer ${
                    language === lang
                      ? 'gold-pill-active'
                      : 'glass-inset text-white'
                  }`}
                >
                  <span>{lang}</span>
                  {language === lang && <Check className="w-4 h-4" />}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Google Authentication Modal */}
      {showGoogleAuthModal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-[440px] glass-modal rounded-t-3xl sm:rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Google Authentication</h3>
              <button
                type="button"
                onClick={() => setShowGoogleAuthModal(false)}
                className="min-h-[36px] min-w-[36px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="rounded-xl glass-inset p-3.5 space-y-1">
                <p className="text-[11px] text-slate-400">Security Setup Key (Account {displayId})</p>
                <p className="text-xs font-mono font-bold text-[#F3E5AB]">
                  IPAY-{displayId}-2FA
                </p>
              </div>
              <button
                type="button"
                onClick={handleToggle2FA}
                className={`w-full min-h-[46px] rounded-full text-sm font-extrabold cursor-pointer ${
                  google2FaEnabled
                    ? 'bg-rose-500/15 border border-rose-400/40 text-rose-400'
                    : 'gold-btn'
                }`}
              >
                {google2FaEnabled ? 'Disable Google Authenticator' : 'Enable Google Authenticator'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Change Password Modal */}
      {showChangePasswordModal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-[440px] glass-modal rounded-t-3xl sm:rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#F3E5AB]" />
                <h3 className="text-base font-bold text-white">Change Password</h3>
              </div>
              <button
                type="button"
                onClick={resetChangePasswordModal}
                disabled={savingPassword}
                className="min-h-[36px] min-w-[36px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer disabled:opacity-50"
                aria-label="Close change password modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleUpdatePassword} className="p-5 space-y-4">
              {passwordError && (
                <div className="rounded-xl bg-rose-500/15 border border-rose-400/40 px-3.5 py-2.5 text-xs font-semibold text-rose-300">
                  {passwordError}
                </div>
              )}

              <div>
                <label
                  htmlFor="old-password-input"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  Old Password
                </label>
                <div className="relative">
                  <input
                    id="old-password-input"
                    type={showOldPassword ? 'text' : 'password'}
                    required
                    value={oldPasswordInput}
                    onChange={(e) => {
                      setOldPasswordInput(e.target.value);
                      if (passwordError) setPasswordError('');
                    }}
                    placeholder="Enter your current password"
                    autoComplete="current-password"
                    className="w-full min-h-[44px] pl-3.5 pr-11 rounded-xl glass-inset focus:border-[#D4AF37] text-sm font-semibold text-white placeholder:text-slate-500 placeholder:font-normal focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOldPassword((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] rounded-lg text-slate-400 hover:text-[#F3E5AB] flex items-center justify-center cursor-pointer"
                    aria-label={showOldPassword ? 'Hide old password' : 'Show old password'}
                  >
                    {showOldPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="new-password-input"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  New Password
                </label>
                <div className="relative">
                  <input
                    id="new-password-input"
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    maxLength={128}
                    value={newPasswordInput}
                    onChange={(e) => {
                      setNewPasswordInput(e.target.value);
                      if (passwordError) setPasswordError('');
                    }}
                    placeholder="Minimum 6 characters"
                    autoComplete="new-password"
                    className="w-full min-h-[44px] pl-3.5 pr-11 rounded-xl glass-inset focus:border-[#D4AF37] text-sm font-semibold text-white placeholder:text-slate-500 placeholder:font-normal focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] rounded-lg text-slate-400 hover:text-[#F3E5AB] flex items-center justify-center cursor-pointer"
                    aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                  >
                    {showNewPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="confirm-password-input"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  Confirm New Password
                </label>
                <div className="relative">
                  <input
                    id="confirm-password-input"
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    maxLength={128}
                    value={confirmPasswordInput}
                    onChange={(e) => {
                      setConfirmPasswordInput(e.target.value);
                      if (passwordError) setPasswordError('');
                    }}
                    placeholder="Re-enter your new password"
                    autoComplete="new-password"
                    className="w-full min-h-[44px] pl-3.5 pr-11 rounded-xl glass-inset focus:border-[#D4AF37] text-sm font-semibold text-white placeholder:text-slate-500 placeholder:font-normal focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] rounded-lg text-slate-400 hover:text-[#F3E5AB] flex items-center justify-center cursor-pointer"
                    aria-label={
                      showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'
                    }
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <button
                  type="button"
                  onClick={resetChangePasswordModal}
                  disabled={savingPassword}
                  className="min-h-[46px] rounded-full glass-inset border border-white/15 hover:border-white/30 text-sm font-bold text-slate-200 cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPassword}
                  className="min-h-[46px] rounded-full gold-btn disabled:opacity-50 text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer"
                >
                  {savingPassword ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  {savingPassword ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
});
