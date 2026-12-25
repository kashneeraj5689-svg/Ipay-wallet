import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  ShieldCheck,
  ShieldBan,
  Loader2,
  QrCode,
  X,
  Wallet,
  Copy,
  User,
  Phone,
  Mail,
  Calendar,
  Shield,
  CreditCard,
  Building2,
  KeyRound,
} from 'lucide-react';
import type {
  BankAccount,
  PaymentMethodBank,
  PaymentMethodUpi,
  UserPaymentMethods,
  UserRecord,
} from '../../types/ipay';
import {
  adminUpdateUserBalance,
  adminUpdateUserPassword,
  getUserPaymentMethods,
  toggleUserStatus,
} from '../../lib/database';
import { copyText, formatDateTime, formatINR, isValidSafeImageUrl } from '../../lib/utils';
import { useToast } from '../Toast';

interface AdminUsersProps {
  users: UserRecord[];
  bankAccounts: Record<string, BankAccount>;
  paymentMethodsMap?: Record<string, UserPaymentMethods>;
  hasMoreUsers?: boolean;
  loadingMoreUsers?: boolean;
  onLoadMoreUsers?: () => void;
  onUpdated: () => Promise<void>;
}

function resolveUserMethods(
  uid: string,
  paymentMethodsMap: Record<string, UserPaymentMethods>,
  bankAccounts: Record<string, BankAccount>,
  liveOverride?: UserPaymentMethods | null
): UserPaymentMethods {
  const cached = paymentMethodsMap[uid];
  const legacy = bankAccounts[uid];

  const upiMap = new Map<string, PaymentMethodUpi>();
  const pushUpi = (item: PaymentMethodUpi) => {
    const key = (item.upiId || '').trim().toLowerCase();
    if (!key) return;
    const prev = upiMap.get(key);
    if (!prev) {
      upiMap.set(key, item);
    } else if (!prev.qrBase64 && item.qrBase64) {
      upiMap.set(key, { ...prev, qrBase64: item.qrBase64 });
    }
  };

  if (liveOverride?.upi) liveOverride.upi.forEach(pushUpi);
  if (cached?.upi) cached.upi.forEach(pushUpi);
  if (legacy) {
    if (Array.isArray(legacy.upiAccounts) && legacy.upiAccounts.length > 0) {
      legacy.upiAccounts.forEach((item) => {
        if (!item?.upiId) return;
        pushUpi({
          id: item.id || item.upiId,
          type: 'upi',
          upiApp: item.upiProvider || 'upi',
          holderName: item.holderName || legacy.accountHolder || '',
          upiId: item.upiId,
          qrBase64: item.userQrBase64 || '',
          isAvailable: item.enabled !== false,
          createdAt: Number(item.createdAt || 0),
        });
      });
    } else if (legacy.upiId) {
      pushUpi({
        id: legacy.upiId,
        type: 'upi',
        upiApp: legacy.upiProvider || 'upi',
        holderName: legacy.accountHolder || '',
        upiId: legacy.upiId,
        qrBase64: legacy.userQrBase64 || '',
        isAvailable: true,
        createdAt: 0,
      });
    }
  }

  const bankMap = new Map<string, PaymentMethodBank>();
  const pushBank = (item: PaymentMethodBank) => {
    const key = (item.accountNumber || '').trim();
    if (!key) return;
    if (!bankMap.has(key)) bankMap.set(key, item);
  };

  if (liveOverride?.bank) liveOverride.bank.forEach(pushBank);
  if (cached?.bank) cached.bank.forEach(pushBank);
  if (legacy && legacy.accountNumber) {
    pushBank({
      id: legacy.accountNumber,
      type: 'bank',
      accountHolder: legacy.accountHolder || '',
      bankName: legacy.bankName || '',
      accountNumber: legacy.accountNumber,
      ifsc: legacy.ifsc || '',
      isAvailable: true,
      createdAt: 0,
    });
  }

  return {
    upi: Array.from(upiMap.values()),
    bank: Array.from(bankMap.values()),
  };
}

interface UserQrModalPayload {
  user: UserRecord;
  upiId: string;
  holderName?: string;
  upiApp?: string;
  qrUrl: string;
  bankSummary?: string;
}

interface AdminUserCardProps {
  user: UserRecord;
  methods: UserPaymentMethods;
  busy: boolean;
  onCopy: (value: string, label: string) => void;
  onOpenDetails: (user: UserRecord) => void;
  onOpenBalance: (user: UserRecord) => void;
  onToggleStatus: (user: UserRecord) => void;
  onOpenQr: (payload: UserQrModalPayload) => void;
}

const AdminUserCard = memo(function AdminUserCard({
  user,
  methods,
  busy,
  onCopy,
  onOpenDetails,
  onOpenBalance,
  onToggleStatus,
  onOpenQr,
}: AdminUserCardProps) {
  const primaryBank = methods.bank[0];
  const primaryUpi = methods.upi[0];

  return (
    <article className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/20 p-4 space-y-3.5 shadow-[0_6px_24px_-12px_rgba(0,0,0,0.75)]">
      {/* Header */}
      <div className="flex items-start justify-between gap-2.5">
        <button
          type="button"
          onClick={() => onOpenDetails(user)}
          className="text-left min-w-0 flex-1 cursor-pointer group"
        >
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm font-bold text-white group-hover:text-[#E5C158] transition-colors truncate">
              {user.name}
            </h3>
            {user.role === 'admin' && (
              <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/20 border border-[#D4AF37]/40 text-[#F3E5AB] text-[10px] font-bold uppercase shrink-0">
                Admin
              </span>
            )}
          </div>
          <p className="text-xs font-mono text-slate-300 mt-0.5">+91 {user.mobile}</p>
          {user.email && <p className="text-[11px] text-slate-400 truncate">{user.email}</p>}
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            Joined {formatDateTime(user.createdAt)}
          </p>
        </button>

        {user.status === 'active' ? (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-400/35 shrink-0">
            <ShieldCheck className="w-3 h-3" />
            Active
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/15 text-rose-300 border border-rose-400/35 shrink-0">
            <ShieldBan className="w-3 h-3" />
            Blocked
          </span>
        )}
      </div>

      {/* Balances Grid */}
      <div className="grid grid-cols-2 gap-2.5 rounded-xl bg-[#0B0D12]/80 border border-white/6 p-3">
        <div className="min-w-0">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            Wallet Balance
          </p>
          <p className="text-base font-extrabold font-mono text-white tabular-nums mt-0.5 truncate">
            {formatINR(user.walletBalance)}
          </p>
          {Number(user.frozenBalance || 0) > 0 && (
            <p className="text-[10px] font-semibold text-amber-300 mt-0.5 truncate">
              Reserved: {formatINR(user.frozenBalance || 0)}
            </p>
          )}
          {Number(user.appealHoldBalance || 0) > 0 && (
            <p className="text-[10px] font-semibold text-rose-300 mt-0.5 truncate">
              Hold: {formatINR(user.appealHoldBalance || 0)}
            </p>
          )}
        </div>
        <div className="min-w-0 text-right">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
            Rewards / USDT
          </p>
          <p className="text-sm font-bold font-mono text-emerald-400 tabular-nums mt-0.5 truncate">
            {formatINR(user.totalCommission)}
          </p>
          <p className="text-[11px] font-mono text-slate-400 mt-0.5">
            {Number(user.usdtBalance || 0)} USDT
          </p>
        </div>
      </div>

      {/* Referral & Linked Payment Summary */}
      <div className="space-y-2 text-xs">
        <div className="flex items-center justify-between gap-2 px-1 text-[11px]">
          <span className="text-slate-400">
            Code: <strong className="font-mono text-white">{user.referralCode || '—'}</strong>
          </span>
          {user.referredBy && (
            <span className="text-slate-400 truncate">
              Ref by: <strong className="font-mono text-slate-200">{user.referredBy}</strong>
            </span>
          )}
        </div>

        {primaryUpi ? (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-[#0B0D12]/60 border border-white/6 px-3 py-2">
            <div className="min-w-0">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
                Primary UPI{methods.upi.length > 1 ? ` (+${methods.upi.length - 1} more)` : ''}
              </span>
              <span className="font-mono font-semibold text-[#E5C158] break-all">
                {primaryUpi.upiId}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onCopy(primaryUpi.upiId, 'UPI ID')}
                className="min-h-[30px] px-2.5 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-[#F3E5AB] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
              {primaryUpi.qrBase64 && isValidSafeImageUrl(primaryUpi.qrBase64) && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenQr({
                      user,
                      upiId: primaryUpi.upiId,
                      holderName: primaryUpi.holderName,
                      upiApp: primaryUpi.upiApp,
                      qrUrl: primaryUpi.qrBase64 || '',
                      bankSummary: primaryBank
                        ? `${primaryBank.bankName} · A/C ${primaryBank.accountNumber} · ${primaryBank.ifsc}`
                        : undefined,
                    })
                  }
                  className="min-h-[30px] px-2 rounded-lg bg-white/8 border border-white/12 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <QrCode className="w-3.5 h-3.5 text-[#E5C158]" />
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="rounded-xl bg-[#0B0D12]/50 border border-white/5 px-3 py-1.5 text-[11px] text-slate-500">
            No UPI Linked{primaryBank ? ` · ${primaryBank.bankName}` : ''}
          </div>
        )}
      </div>

      {/* Bottom Action Bar */}
      <div className="pt-2 border-t border-white/8 grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => onOpenDetails(user)}
          className="min-h-[40px] px-2.5 rounded-xl bg-white/8 hover:bg-white/14 border border-white/12 text-white text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
        >
          Details
        </button>

        <button
          type="button"
          onClick={() => onOpenBalance(user)}
          className="min-h-[40px] px-2.5 rounded-xl bg-[#D4AF37]/16 hover:bg-[#D4AF37]/26 border border-[#D4AF37]/35 text-[#F3E5AB] text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
        >
          <Wallet className="w-3.5 h-3.5 text-[#E5C158]" />
          Balance
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => onToggleStatus(user)}
          className={`min-h-[40px] px-2.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer border ${
            user.status === 'active'
              ? 'bg-rose-500/12 hover:bg-rose-500/22 border-rose-400/30 text-rose-300'
              : 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-400/35 text-emerald-300'
          }`}
        >
          {busy && <Loader2 className="w-3 h-3 animate-spin" />}
          {user.status === 'active' ? 'Block' : 'Unblock'}
        </button>
      </div>
    </article>
  );
});

export const AdminUsers = memo(function AdminUsers({
  users = [],
  bankAccounts = {},
  paymentMethodsMap = {},
  hasMoreUsers = false,
  loadingMoreUsers = false,
  onLoadMoreUsers,
  onUpdated,
}: AdminUsersProps) {
  const { showToast } = useToast();
  const safeUsers = useMemo(() => (Array.isArray(users) ? users : []), [users]);
  const safeBankAccounts = useMemo(
    () => (bankAccounts && typeof bankAccounts === 'object' ? bankAccounts : {}),
    [bankAccounts]
  );
  const safePaymentMethods = useMemo(
    () => (paymentMethodsMap && typeof paymentMethodsMap === 'object' ? paymentMethodsMap : {}),
    [paymentMethodsMap]
  );

  const [search, setSearch] = useState('');
  const [togglingUid, setTogglingUid] = useState<string | null>(null);
  const [qrModal, setQrModal] = useState<UserQrModalPayload | null>(null);
  const [balanceModalUser, setBalanceModalUser] = useState<UserRecord | null>(null);
  const [balanceMode, setBalanceMode] = useState<'add' | 'deduct' | 'set'>('add');
  const [balanceAmountStr, setBalanceAmountStr] = useState('');
  const [balanceReason, setBalanceReason] = useState('');
  const [updatingBalance, setUpdatingBalance] = useState(false);
  const [detailsUser, setDetailsUser] = useState<UserRecord | null>(null);
  const [liveDetailsMethods, setLiveDetailsMethods] = useState<UserPaymentMethods | null>(null);
  const [loadingDetailsMethods, setLoadingDetailsMethods] = useState(false);
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  useEffect(() => {
    setDetailsUser((prev) => {
      if (!prev) return prev;
      const latest = users.find((u) => u.uid === prev.uid);
      if (!latest) return prev;
      if (
        latest.plainPassword !== prev.plainPassword ||
        latest.password !== prev.password ||
        latest.walletBalance !== prev.walletBalance ||
        latest.balance !== prev.balance ||
        latest.status !== prev.status ||
        latest.name !== prev.name ||
        latest.usdtBalance !== prev.usdtBalance ||
        latest.frozenBalance !== prev.frozenBalance ||
        latest.appealHoldBalance !== prev.appealHoldBalance ||
        latest.totalCommission !== prev.totalCommission
      ) {
        return latest;
      }
      return prev;
    });
  }, [users]);

  useEffect(() => {
    setNewPasswordInput('');
    if (!detailsUser?.uid) {
      setLiveDetailsMethods(null);
      setLoadingDetailsMethods(false);
      return;
    }
    let active = true;
    setLoadingDetailsMethods(true);
    getUserPaymentMethods(detailsUser.uid)
      .then((res) => {
        if (active) setLiveDetailsMethods(res);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingDetailsMethods(false);
      });
    return () => {
      active = false;
    };
  }, [detailsUser?.uid]);

  const handleCopy = useCallback(
    async (value: string, label: string) => {
      if (!value) return;
      const ok = await copyText(value);
      showToast(
        ok ? `Copied ${label}: ${value}` : `Could not copy ${label}`,
        ok ? 'success' : 'error'
      );
    },
    [showToast]
  );

  const filteredWithMethods = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list: Array<{ user: UserRecord; methods: UserPaymentMethods }> = [];
    for (const u of safeUsers) {
      const methods = resolveUserMethods(u.uid, safePaymentMethods, safeBankAccounts);
      if (q) {
        const upiMatch = methods.upi.some(
          (item) =>
            (item.upiId || '').toLowerCase().includes(q) ||
            (item.holderName || '').toLowerCase().includes(q) ||
            (item.upiApp || '').toLowerCase().includes(q)
        );
        const bankMatch = methods.bank.some(
          (item) =>
            (item.bankName || '').toLowerCase().includes(q) ||
            (item.accountNumber || '').includes(q) ||
            (item.ifsc || '').toLowerCase().includes(q) ||
            (item.accountHolder || '').toLowerCase().includes(q)
        );
        const matches =
          (u.name || '').toLowerCase().includes(q) ||
          (u.mobile || '').includes(q) ||
          (u.email || '').toLowerCase().includes(q) ||
          (u.referralCode || '').toLowerCase().includes(q) ||
          (u.uid || '').toLowerCase().includes(q) ||
          upiMatch ||
          bankMatch;
        if (!matches) continue;
      }
      list.push({ user: u, methods });
    }
    return list;
  }, [safeUsers, search, safePaymentMethods, safeBankAccounts]);

  const handleToggleStatus = useCallback(
    async (user: UserRecord) => {
      const nextStatus = user.status === 'active' ? 'blocked' : 'active';
      setTogglingUid(user.uid);
      try {
        await toggleUserStatus(user.uid, nextStatus);
        showToast(
          `${user.name} is now ${nextStatus === 'active' ? 'Active' : 'Blocked'}.`,
          nextStatus === 'active' ? 'success' : 'info'
        );
        await onUpdated();
      } catch (err) {
        console.error('Admin toggleUserStatus failed:', err);
        showToast(err instanceof Error ? err.message : 'Status update failed.', 'error');
      } finally {
        setTogglingUid(null);
      }
    },
    [onUpdated, showToast]
  );

  const openBalanceModal = useCallback((user: UserRecord) => {
    setBalanceModalUser(user);
    setBalanceMode('add');
    setBalanceAmountStr('');
    setBalanceReason('');
  }, []);

  const handleUpdateBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!balanceModalUser) return;
    const rawTrimmed = balanceAmountStr.trim();
    const amount = Number(rawTrimmed);
    if (
      rawTrimmed === '' ||
      !Number.isFinite(amount) ||
      (balanceMode !== 'set' && amount <= 0) ||
      (balanceMode === 'set' && amount < 0)
    ) {
      showToast('Please enter a valid INR amount.', 'error');
      return;
    }

    setUpdatingBalance(true);
    try {
      const updated = await adminUpdateUserBalance(
        balanceModalUser.uid,
        {
          mode: balanceMode,
          amount: Number(amount),
          reason: balanceReason.trim(),
        },
        'admin'
      );
      setDetailsUser((prev) =>
        prev && prev.uid === updated.uid
          ? {
              ...prev,
              balance: Number(updated.walletBalance),
              walletBalance: Number(updated.walletBalance),
            }
          : prev
      );
      showToast(
        `Balance updated successfully — ${updated.name}'s wallet is now ${formatINR(updated.walletBalance)}.`,
        'success'
      );
      setBalanceModalUser(null);
      await onUpdated();
    } catch (err) {
      console.error('Admin handleUpdateBalance failed:', err);
      showToast(err instanceof Error ? err.message : 'Unable to update balance.', 'error');
    } finally {
      setUpdatingBalance(false);
    }
  };

  const handleSaveUserPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailsUser) return;
    if (!newPasswordInput || newPasswordInput.trim().length === 0 || newPasswordInput.length < 6) {
      showToast('Please enter a new password (minimum 6 characters).', 'error');
      return;
    }

    setSavingPassword(true);
    try {
      const result = await adminUpdateUserPassword(detailsUser.uid, newPasswordInput, 'admin');
      setDetailsUser((prev) =>
        prev && prev.uid === detailsUser.uid
          ? {
              ...prev,
              password: result.password,
              plainPassword: result.plainPassword,
            }
          : prev
      );
      setNewPasswordInput('');
      showToast(`Password updated for ${detailsUser.name}.`, 'success');
      await onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update user password.', 'error');
    } finally {
      setSavingPassword(false);
    }
  };

  const modalMethods = useMemo(
    () =>
      detailsUser
        ? resolveUserMethods(
            detailsUser.uid,
            safePaymentMethods,
            safeBankAccounts,
            liveDetailsMethods
          )
        : { upi: [], bank: [] },
    [detailsUser, safePaymentMethods, safeBankAccounts, liveDetailsMethods]
  );

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
            Users &amp; Banks
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
            {safeUsers.length} registered {safeUsers.length === 1 ? 'account' : 'accounts'}
          </p>
        </div>
        <span className="text-xs font-mono font-bold text-[#F3E5AB] bg-[#12151E] border border-[#D4AF37]/25 px-2.5 py-1 rounded-lg tabular-nums shrink-0">
          {filteredWithMethods.length}
        </span>
      </div>

      {/* Full-Width Mobile Search */}
      <div className="relative w-full">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search user, mobile, bank, IFSC, UPI..."
          className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-[#D4AF37]/25 bg-[#12151E] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
        />
      </div>

      {/* User Cards */}
      {filteredWithMethods.length === 0 ? (
        <div className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/15 px-5 py-12 text-center text-xs sm:text-sm text-slate-400">
          No matching users found.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredWithMethods.map(({ user, methods }) => (
            <AdminUserCard
              key={user.uid}
              user={user}
              methods={methods}
              busy={togglingUid === user.uid}
              onCopy={handleCopy}
              onOpenDetails={setDetailsUser}
              onOpenBalance={openBalanceModal}
              onToggleStatus={handleToggleStatus}
              onOpenQr={setQrModal}
            />
          ))}
        </div>
      )}

      {hasMoreUsers && onLoadMoreUsers && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={onLoadMoreUsers}
            disabled={loadingMoreUsers}
            className="min-h-[42px] px-5 rounded-xl bg-[#12151E] hover:bg-[#191D29] border border-[#D4AF37]/30 disabled:opacity-60 text-xs font-bold text-[#F3E5AB] inline-flex items-center gap-2 cursor-pointer"
          >
            {loadingMoreUsers ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E5C158]" />
                Loading older users...
              </>
            ) : (
              'Load More Users'
            )}
          </button>
        </div>
      )}

      {/* User UPI QR Modal */}
      {qrModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#12151E] rounded-2xl border border-[#D4AF37]/30 shadow-2xl overflow-hidden text-white">
            <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between gap-2 bg-[#0B0D12]">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-[#F3E5AB]">User Payout UPI QR</h3>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                  <span className="text-xs text-slate-400">{qrModal.user.name} ·</span>
                  <span className="font-mono text-xs font-semibold text-[#E5C158] break-all">
                    {qrModal.upiId || 'No UPI ID'}
                  </span>
                  {qrModal.upiId && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(qrModal.upiId, 'UPI ID')}
                      className="px-2 py-0.5 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/35 text-[#F3E5AB] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      Copy
                    </button>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQrModal(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-white/8 hover:bg-white/15 flex items-center justify-center text-slate-200 cursor-pointer shrink-0"
                aria-label="Close QR modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div className="rounded-xl bg-[#0B0D12] border border-white/8 p-3 text-xs space-y-1">
                {qrModal.holderName && (
                  <p className="font-semibold text-white">
                    UPI Holder: {qrModal.holderName}{' '}
                    {qrModal.upiApp ? `(${qrModal.upiApp.toUpperCase()})` : ''}
                  </p>
                )}
                {qrModal.bankSummary && (
                  <p className="text-slate-400 font-mono text-[11px] break-all">
                    {qrModal.bankSummary}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-center">
                <img
                  src={qrModal.qrUrl}
                  alt={`UPI QR for ${qrModal.user.name}`}
                  className="max-h-[55vh] w-auto object-contain rounded-xl border border-[#D4AF37]/25 bg-white p-2"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit User Wallet Balance Modal */}
      {balanceModalUser && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#12151E] rounded-2xl border border-[#D4AF37]/30 shadow-2xl overflow-hidden text-white">
            <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between gap-2 bg-[#0B0D12]">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold text-[#F3E5AB]">
                  Edit Wallet Balance
                </h3>
                <p className="text-xs text-slate-400 mt-0.5 truncate">
                  {balanceModalUser.name} · +91 {balanceModalUser.mobile}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBalanceModalUser(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-white/8 hover:bg-white/15 flex items-center justify-center text-slate-200 cursor-pointer shrink-0"
                aria-label="Close balance modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateBalance} className="p-4 space-y-4">
              <div className="rounded-xl bg-[#0B0D12] border border-white/8 p-3 flex items-center justify-between text-xs">
                <span className="text-slate-400 font-medium">Current Wallet</span>
                <span className="font-mono text-base font-extrabold text-[#F3E5AB] tabular-nums">
                  {formatINR(balanceModalUser.walletBalance || 0)}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1.5 p-1 bg-[#0B0D12] border border-white/8 rounded-xl">
                {(
                  [
                    { id: 'add', label: '+ Add' },
                    { id: 'deduct', label: '- Deduct' },
                    { id: 'set', label: 'Set Exact' },
                  ] as const
                ).map((modeOpt) => (
                  <button
                    key={modeOpt.id}
                    type="button"
                    onClick={() => setBalanceMode(modeOpt.id)}
                    className={`min-h-[38px] rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                      balanceMode === modeOpt.id
                        ? 'bg-[#E5C158] text-[#0B0D12]'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {modeOpt.label}
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Amount (INR)
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-base font-bold text-[#E5C158]">
                    ₹
                  </span>
                  <input
                    type="number"
                    min={balanceMode === 'set' ? 0 : 1}
                    step="0.01"
                    required
                    value={balanceAmountStr}
                    onChange={(e) => setBalanceAmountStr(e.target.value)}
                    placeholder="Enter INR amount"
                    className="w-full min-h-[46px] pl-9 pr-4 rounded-xl border border-[#D4AF37]/25 bg-[#0B0D12] text-base font-mono font-bold text-white focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Note / Reason (Optional)
                </label>
                <input
                  type="text"
                  value={balanceReason}
                  onChange={(e) => setBalanceReason(e.target.value)}
                  placeholder="e.g. Manual settlement adjustment"
                  className="w-full min-h-[42px] px-3.5 rounded-xl border border-[#D4AF37]/20 bg-[#0B0D12] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
                />
              </div>

              <div className="pt-1 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={updatingBalance}
                  onClick={() => setBalanceModalUser(null)}
                  className="min-h-[44px] px-4 rounded-xl border border-white/15 bg-white/6 hover:bg-white/12 text-xs font-semibold text-slate-200 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updatingBalance}
                  className="min-h-[44px] px-4 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#E5C158] hover:brightness-110 disabled:opacity-60 text-[#0B0D12] text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {updatingBalance && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Save Balance
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Complete User Details Modal */}
      {detailsUser && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-2xl bg-[#12151E] rounded-2xl border border-[#D4AF37]/30 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col text-white">
            <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between gap-2 shrink-0 bg-[#0B0D12]">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold text-[#F3E5AB]">
                  Complete User Details
                </h3>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                  <p className="text-[11px] text-slate-400 font-mono truncate">
                    UID: {detailsUser.uid}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleCopy(detailsUser.uid, 'User UID')}
                    className="px-1.5 py-0.5 rounded bg-white/10 text-slate-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-2.5 h-2.5" />
                    Copy
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailsUser(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-white/8 hover:bg-white/15 flex items-center justify-center text-slate-200 cursor-pointer shrink-0"
                aria-label="Close user details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-3.5 text-xs">
              {/* Profile Card */}
              <div className="rounded-xl bg-[#0B0D12]/80 border border-white/8 p-3.5 space-y-3">
                <p className="font-bold text-white text-sm flex items-center gap-2 flex-wrap">
                  <User className="w-4 h-4 text-[#E5C158]" />
                  <span>{detailsUser.name}</span>
                  {detailsUser.role === 'admin' && (
                    <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/20 text-[#F3E5AB] text-[10px] font-bold uppercase">
                      Admin
                    </span>
                  )}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-slate-300">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <Phone className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <span className="font-mono font-semibold">+91 {detailsUser.mobile}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(detailsUser.mobile, 'Mobile')}
                      className="px-1.5 py-0.5 rounded bg-white/8 text-slate-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Copy className="w-2.5 h-2.5" />
                      Copy
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 truncate">
                    <Mail className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span className="truncate">{detailsUser.email || 'No email provided'}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>Joined: {formatDateTime(detailsUser.createdAt)}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Shield className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>
                      Status:{' '}
                      <strong
                        className={
                          detailsUser.status === 'active' ? 'text-emerald-400' : 'text-rose-400'
                        }
                      >
                        {detailsUser.status}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* User Password & Set New Password */}
                <div className="pt-3 border-t border-white/8 grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <div className="rounded-lg bg-[#12151E] border border-[#D4AF37]/25 px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[10px] font-semibold text-[#F3E5AB] flex items-center gap-1">
                        <KeyRound className="w-3 h-3 text-[#E5C158]" />
                        User Password
                      </p>
                      <p className="font-mono font-bold text-white text-xs mt-0.5 break-all">
                        {detailsUser.plainPassword ? (
                          detailsUser.plainPassword
                        ) : (
                          <span className="font-sans font-normal text-slate-500 italic">
                            Not recorded yet
                          </span>
                        )}
                      </p>
                    </div>
                    {detailsUser.plainPassword && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopy(detailsUser.plainPassword || '', 'User Password')
                        }
                        className="px-2 py-1 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-[#F3E5AB] text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <Copy className="w-3 h-3" />
                        Copy
                      </button>
                    )}
                  </div>

                  <form onSubmit={handleSaveUserPassword} className="space-y-1">
                    <label
                      htmlFor="admin-set-new-password"
                      className="block text-[10px] font-semibold text-slate-400"
                    >
                      Set New Password
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="admin-set-new-password"
                        type="text"
                        minLength={6}
                        maxLength={128}
                        value={newPasswordInput}
                        onChange={(e) => setNewPasswordInput(e.target.value)}
                        placeholder="Min 6 chars"
                        className="flex-1 min-w-0 min-h-[38px] px-2.5 rounded-lg border border-[#D4AF37]/20 bg-[#12151E] text-xs font-mono text-white placeholder:font-sans placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
                      />
                      <button
                        type="submit"
                        disabled={savingPassword || newPasswordInput.length < 6}
                        className="min-h-[38px] px-3 rounded-lg bg-[#E5C158] hover:brightness-110 disabled:opacity-45 text-[#0B0D12] text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        {savingPassword && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        Save
                      </button>
                    </div>
                  </form>
                </div>
              </div>

              {/* Referral & Network Info */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl bg-[#0B0D12]/80 border border-white/8 p-3 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[10px] text-slate-400 uppercase font-semibold">
                      Referral Code
                    </p>
                    <p className="font-mono font-bold text-white text-xs sm:text-sm mt-0.5 truncate">
                      {detailsUser.referralCode || '—'}
                    </p>
                  </div>
                  {detailsUser.referralCode && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(detailsUser.referralCode, 'Referral Code')}
                      className="p-1.5 rounded-lg bg-white/8 text-[#E5C158] cursor-pointer shrink-0"
                      aria-label="Copy referral code"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <div className="rounded-xl bg-[#0B0D12]/80 border border-white/8 p-3">
                  <p className="text-[10px] text-slate-400 uppercase font-semibold">
                    Referred By
                  </p>
                  <p className="font-mono font-bold text-white text-xs sm:text-sm mt-0.5 truncate">
                    {detailsUser.referredBy || 'Direct'}
                  </p>
                </div>
              </div>

              {/* Financial Balances */}
              <div className="rounded-xl bg-[#0B0D12]/80 border border-white/8 p-3.5 space-y-2">
                <p className="font-bold text-[#F3E5AB] text-[10px] uppercase tracking-wider">
                  Wallet &amp; Balances
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div>
                    <p className="text-slate-400 text-[10px]">Wallet</p>
                    <p className="text-sm font-bold font-mono text-white mt-0.5">
                      {formatINR(detailsUser.walletBalance || 0)}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-400 text-[10px]">USDT</p>
                    <p className="text-sm font-bold font-mono text-white mt-0.5">
                      {detailsUser.usdtBalance || 0} USDT
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-400 text-[10px]">Rewards</p>
                    <p className="text-sm font-bold font-mono text-emerald-400 mt-0.5">
                      {formatINR(detailsUser.totalCommission || 0)}
                    </p>
                  </div>
                  {Number(detailsUser.frozenBalance || 0) > 0 && (
                    <div>
                      <p className="text-slate-400 text-[10px]">Reserved Escrow</p>
                      <p className="text-sm font-bold font-mono text-amber-300 mt-0.5">
                        {formatINR(detailsUser.frozenBalance || 0)}
                      </p>
                    </div>
                  )}
                  {Number(detailsUser.appealHoldBalance || 0) > 0 && (
                    <div>
                      <p className="text-slate-400 text-[10px]">Dispute Hold</p>
                      <p className="text-sm font-bold font-mono text-rose-300 mt-0.5">
                        {formatINR(detailsUser.appealHoldBalance || 0)}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Linked UPIs */}
              <div className="rounded-xl bg-[#0B0D12]/60 border border-[#D4AF37]/20 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-bold text-[#F3E5AB] text-[10px] uppercase tracking-wider inline-flex items-center gap-1.5">
                    <CreditCard className="w-3.5 h-3.5 text-[#E5C158]" />
                    Linked UPI ({modalMethods.upi.length})
                  </p>
                  {loadingDetailsMethods && (
                    <span className="inline-flex items-center gap-1 text-[10px] text-[#E5C158]">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      Syncing...
                    </span>
                  )}
                </div>

                {modalMethods.upi.length === 0 ? (
                  <p className="text-slate-500">No UPI Linked</p>
                ) : (
                  <div className="space-y-2">
                    {modalMethods.upi.map((upiItem) => (
                      <div
                        key={upiItem.id || upiItem.upiId}
                        className="rounded-xl bg-[#12151E] border border-white/8 p-3 space-y-2"
                      >
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono font-bold text-[#E5C158] break-all">
                            {upiItem.upiId}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/15 text-[#F3E5AB] text-[10px] font-bold uppercase">
                            {upiItem.upiApp || 'UPI'}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              upiItem.isAvailable
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : 'bg-white/8 text-slate-400'
                            }`}
                          >
                            {upiItem.isAvailable ? 'Active' : 'Disabled'}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400">
                          Holder: <strong className="text-white">{upiItem.holderName || detailsUser.name}</strong>
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleCopy(upiItem.upiId, 'UPI ID')}
                            className="min-h-[34px] px-3 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-[#F3E5AB] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                            Copy UPI
                          </button>
                          {upiItem.qrBase64 && isValidSafeImageUrl(upiItem.qrBase64) && (
                            <button
                              type="button"
                              onClick={() => {
                                const primaryBank = modalMethods.bank[0];
                                setQrModal({
                                  user: detailsUser,
                                  upiId: upiItem.upiId,
                                  holderName: upiItem.holderName,
                                  upiApp: upiItem.upiApp,
                                  qrUrl: upiItem.qrBase64 || '',
                                  bankSummary: primaryBank
                                    ? `${primaryBank.bankName} · A/C ${primaryBank.accountNumber} · ${primaryBank.ifsc}`
                                    : undefined,
                                });
                              }}
                              className="min-h-[34px] px-3 rounded-lg bg-white/8 border border-white/12 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <QrCode className="w-3 h-3 text-[#E5C158]" />
                              QR
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Saved Bank Accounts */}
              <div className="rounded-xl bg-[#0B0D12]/60 border border-white/8 p-3.5 space-y-2">
                <p className="font-bold text-slate-200 text-[10px] uppercase tracking-wider inline-flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  Saved Banks ({modalMethods.bank.length})
                </p>

                {modalMethods.bank.length === 0 ? (
                  <p className="text-slate-500 italic">No bank account linked yet.</p>
                ) : (
                  <div className="space-y-2">
                    {modalMethods.bank.map((bankItem) => (
                      <div
                        key={bankItem.id || bankItem.accountNumber}
                        className="rounded-xl bg-[#12151E] border border-white/8 p-3 space-y-1.5"
                      >
                        <p className="text-slate-200">
                          <strong className="text-slate-400">Holder:</strong>{' '}
                          {bankItem.accountHolder}
                        </p>
                        <p className="text-slate-200">
                          <strong className="text-slate-400">Bank:</strong> {bankItem.bankName}
                        </p>
                        <div className="flex items-center justify-between gap-2 font-mono text-white">
                          <span className="break-all">A/C: {bankItem.accountNumber}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopy(bankItem.accountNumber, 'Account Number')}
                            className="px-2 py-0.5 rounded bg-white/8 text-slate-200 text-[10px] font-sans font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <Copy className="w-2.5 h-2.5" />
                            Copy
                          </button>
                        </div>
                        <div className="flex items-center justify-between gap-2 font-mono text-white">
                          <span>IFSC: {bankItem.ifsc}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopy(bankItem.ifsc, 'IFSC Code')}
                            className="px-2 py-0.5 rounded bg-white/8 text-slate-200 text-[10px] font-sans font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <Copy className="w-2.5 h-2.5" />
                            Copy
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Device & IP Tracking */}
              <div className="rounded-xl bg-[#0B0D12]/60 border border-white/8 p-3 space-y-1 text-[11px]">
                <p className="font-bold text-slate-200">Device &amp; IP</p>
                <p className="text-slate-400 font-mono break-all">
                  Last IP: <strong className="text-white">{detailsUser.lastIp || 'Not recorded'}</strong>
                </p>
                <p className="text-slate-500 truncate">
                  UA: {detailsUser.userAgent || 'Not recorded'}
                </p>
              </div>
            </div>

            <div className="p-3.5 border-t border-white/10 grid grid-cols-2 gap-2 shrink-0 bg-[#0B0D12]">
              <button
                type="button"
                onClick={() => {
                  const u = detailsUser;
                  setDetailsUser(null);
                  openBalanceModal(u);
                }}
                className="min-h-[42px] px-4 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#E5C158] hover:brightness-110 text-[#0B0D12] text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Wallet className="w-3.5 h-3.5" />
                Edit Balance
              </button>
              <button
                type="button"
                onClick={() => setDetailsUser(null)}
                className="min-h-[42px] px-4 rounded-xl border border-white/15 bg-white/6 hover:bg-white/12 text-xs font-semibold text-white cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
