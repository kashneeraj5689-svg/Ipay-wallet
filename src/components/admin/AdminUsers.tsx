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

  if (liveOverride?.upi) {
    liveOverride.upi.forEach(pushUpi);
  }
  if (cached?.upi) {
    cached.upi.forEach(pushUpi);
  }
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
    if (!bankMap.has(key)) {
      bankMap.set(key, item);
    }
  };

  if (liveOverride?.bank) {
    liveOverride.bank.forEach(pushBank);
  }
  if (cached?.bank) {
    cached.bank.forEach(pushBank);
  }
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

interface AdminUserRowProps {
  user: UserRecord;
  methods: UserPaymentMethods;
  busy: boolean;
  onCopy: (value: string, label: string) => void;
  onOpenDetails: (user: UserRecord) => void;
  onOpenBalance: (user: UserRecord) => void;
  onToggleStatus: (user: UserRecord) => void;
  onOpenQr: (payload: UserQrModalPayload) => void;
}

const AdminUserRow = memo(function AdminUserRow({
  user,
  methods,
  busy,
  onCopy,
  onOpenDetails,
  onOpenBalance,
  onToggleStatus,
  onOpenQr,
}: AdminUserRowProps) {
  const primaryBank = methods.bank[0];
  return (
    <tr className="hover:bg-slate-50/70 align-top">
      <td className="py-3.5 px-4">
        <button
          type="button"
          onClick={() => onOpenDetails(user)}
          className="text-left group cursor-pointer"
        >
          <div className="flex items-center gap-1.5">
            <p className="font-bold text-[#0F172A] group-hover:text-[#1E40AF] transition-colors">
              {user.name}
            </p>
            {user.role === 'admin' && (
              <span className="px-1.5 py-0.5 rounded bg-[#0B2545] text-white text-[10px] font-bold uppercase">
                Admin
              </span>
            )}
          </div>
          <p className="text-xs font-mono text-slate-600">+91 {user.mobile}</p>
          {user.email && <p className="text-xs text-slate-500">{user.email}</p>}
          <p className="text-[11px] text-slate-400 mt-0.5 tabular-nums flex items-center gap-1">
            <span>Joined {formatDateTime(user.createdAt)}</span>
            <span className="text-[#1E40AF] font-semibold underline">· View Details</span>
          </p>
        </button>
      </td>
      <td className="py-3.5 px-4 whitespace-nowrap">
        <p className="font-mono text-xs font-semibold text-[#0F172A]">{user.referralCode}</p>
        {user.referredBy && (
          <p className="text-[11px] text-slate-500 mt-0.5">
            By: <span className="font-mono">{user.referredBy}</span>
          </p>
        )}
      </td>
      <td className="py-3.5 px-4 text-right font-bold font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
        <p>{formatINR(user.walletBalance)}</p>
        {Number(user.frozenBalance || 0) > 0 && (
          <p className="text-[11px] font-semibold text-amber-700 mt-0.5">
            Reserved: {formatINR(user.frozenBalance || 0)}
          </p>
        )}
        {Number(user.appealHoldBalance || 0) > 0 && (
          <p className="text-[11px] font-semibold text-rose-600 mt-0.5">
            Dispute Hold: {formatINR(user.appealHoldBalance || 0)}
          </p>
        )}
      </td>
      <td className="py-3.5 px-4 text-right font-semibold font-mono tabular-nums text-[#10B981] whitespace-nowrap">
        {formatINR(user.totalCommission)}
      </td>
      <td className="py-3.5 px-4 min-w-[270px]">
        <div className="text-xs space-y-2">
          {/* Linked / Saved UPIs */}
          {methods.upi.length > 0 ? (
            <div className="space-y-1.5">
              {methods.upi.map((upiItem) => (
                <div
                  key={upiItem.id || upiItem.upiId}
                  className="rounded-lg bg-blue-50/70 border border-blue-200/80 px-2.5 py-1.5 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-[#1E40AF] break-all">
                      {upiItem.upiId}
                    </span>
                    <button
                      type="button"
                      onClick={() => onCopy(upiItem.upiId, 'UPI ID')}
                      className="shrink-0 min-h-[24px] px-2 rounded-md bg-white hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      title={`Copy ${upiItem.upiId}`}
                    >
                      <Copy className="w-3 h-3" />
                      Copy
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
                    <span className="truncate">
                      {upiItem.holderName || 'UPI User'}
                      {upiItem.upiApp ? ` · ${upiItem.upiApp.toUpperCase()}` : ''}
                    </span>
                    {upiItem.qrBase64 && isValidSafeImageUrl(upiItem.qrBase64) && (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenQr({
                            user,
                            upiId: upiItem.upiId,
                            holderName: upiItem.holderName,
                            upiApp: upiItem.upiApp,
                            qrUrl: upiItem.qrBase64 || '',
                            bankSummary: primaryBank
                              ? `${primaryBank.bankName} · A/C ${primaryBank.accountNumber} · ${primaryBank.ifsc}`
                              : undefined,
                          })
                        }
                        className="shrink-0 px-1.5 py-0.5 rounded bg-white hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <QrCode className="w-3 h-3" />
                        QR
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-500 text-[11px] font-medium">
              No UPI Linked
            </span>
          )}

          {/* Linked Bank Summary */}
          {methods.bank.length > 0 && (
            <div className="pt-0.5 space-y-0.5">
              {methods.bank.map((bankItem) => (
                <div key={bankItem.id || bankItem.accountNumber} className="text-[11px]">
                  <p className="font-semibold text-[#0F172A]">
                    {bankItem.bankName} · {bankItem.accountHolder}
                  </p>
                  <p className="font-mono text-slate-600">
                    A/C {bankItem.accountNumber} · {bankItem.ifsc}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </td>
      <td className="py-3.5 px-4 whitespace-nowrap">
        {user.status === 'active' ? (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <ShieldCheck className="w-3 h-3 text-[#10B981]" />
            Active
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-red-50 text-red-700 border border-red-200">
            <ShieldBan className="w-3 h-3 text-red-600" />
            Blocked
          </span>
        )}
      </td>
      <td className="py-3.5 px-4 text-right whitespace-nowrap">
        <div className="inline-flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => onOpenDetails(user)}
            className="min-h-[34px] px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#0F172A] text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
          >
            Details
          </button>

          <button
            type="button"
            onClick={() => onOpenBalance(user)}
            className="min-h-[34px] px-3 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Wallet className="w-3.5 h-3.5" />
            Edit Balance
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => onToggleStatus(user)}
            className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              user.status === 'active'
                ? 'bg-red-50 hover:bg-red-100 border border-red-200 text-red-700'
                : 'bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700'
            }`}
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {user.status === 'active' ? 'Block' : 'Unblock'}
          </button>
        </div>
      </td>
    </tr>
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
        if (active) {
          setLiveDetailsMethods(res);
        }
      })
      .catch(() => {
        // Keep cached map fallback
      })
      .finally(() => {
        if (active) {
          setLoadingDetailsMethods(false);
        }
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
    <div className="space-y-5">
      <div className="flex flex-row items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#0F172A]">
            Users &amp; Bank Accounts Directory
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {safeUsers.length} registered {safeUsers.length === 1 ? 'account' : 'accounts'}
          </p>
        </div>

        <div className="relative w-80 shrink-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search user, mobile, bank, IFSC, UPI..."
            className="w-full min-h-[42px] pl-9 pr-4 rounded-xl border border-slate-200 bg-white text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF]"
          />
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {filteredWithMethods.length === 0 ? (
          <div className="px-5 py-12 text-center text-sm text-slate-500">
            No matching users found.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3.5 px-4">User Details</th>
                  <th className="py-3.5 px-4">Referral</th>
                  <th className="py-3.5 px-4 text-right">Wallet Balance</th>
                  <th className="py-3.5 px-4 text-right">Total Commission</th>
                  <th className="py-3.5 px-4">Linked UPI &amp; Bank</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Control</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredWithMethods.map(({ user, methods }) => (
                  <AdminUserRow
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
              </tbody>
            </table>
          </div>
        )}

        {hasMoreUsers && onLoadMoreUsers && (
          <div className="p-3.5 border-t border-slate-200 bg-[#F8FAFC] flex justify-center">
            <button
              type="button"
              onClick={onLoadMoreUsers}
              disabled={loadingMoreUsers}
              className="min-h-[38px] px-5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 disabled:opacity-60 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-2 cursor-pointer"
            >
              {loadingMoreUsers ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1E40AF]" />
                  Loading older users...
                </>
              ) : (
                'Load More Users'
              )}
            </button>
          </div>
        )}
      </div>

      {/* User UPI QR Modal */}
      {qrModal && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[#0F172A]">User Payout UPI QR</h3>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                  <span className="text-xs text-slate-500">{qrModal.user.name} ·</span>
                  <span className="font-mono text-xs font-semibold text-[#1E40AF] break-all">
                    {qrModal.upiId || 'No UPI ID'}
                  </span>
                  {qrModal.upiId && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(qrModal.upiId, 'UPI ID')}
                      className="px-2 py-0.5 rounded bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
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
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer shrink-0"
                aria-label="Close QR modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 bg-[#F8FAFC] space-y-3">
              <div className="rounded-xl bg-white border border-slate-200 p-3 text-xs space-y-1">
                {qrModal.holderName && (
                  <p className="font-semibold text-[#0F172A]">
                    UPI Holder: {qrModal.holderName}{' '}
                    {qrModal.upiApp ? `(${qrModal.upiApp.toUpperCase()})` : ''}
                  </p>
                )}
                {qrModal.bankSummary && (
                  <p className="text-slate-600 font-mono text-[11px]">{qrModal.bankSummary}</p>
                )}
              </div>

              <div className="flex items-center justify-center">
                <img
                  src={qrModal.qrUrl}
                  alt={`UPI QR for ${qrModal.user.name}`}
                  className="max-h-[55vh] w-auto object-contain rounded-xl border border-slate-200 bg-white p-2"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit User Wallet Balance Modal */}
      {balanceModalUser && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">Edit Wallet Balance</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {balanceModalUser.name} · +91 {balanceModalUser.mobile}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBalanceModalUser(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer"
                aria-label="Close balance modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateBalance} className="p-5 space-y-4">
              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-3 flex items-center justify-between text-xs">
                <span className="text-slate-500 font-medium">Current Wallet Balance</span>
                <span className="font-mono text-base font-extrabold text-[#0F172A] tabular-nums">
                  {formatINR(balanceModalUser.walletBalance || 0)}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 rounded-xl">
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
                    className={`min-h-[36px] rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                      balanceMode === modeOpt.id
                        ? 'bg-white text-[#0F172A] shadow-2xs'
                        : 'text-slate-600 hover:text-[#0F172A]'
                    }`}
                  >
                    {modeOpt.label}
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Amount (INR)
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-base font-bold text-slate-500">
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
                    className="w-full min-h-[44px] pl-9 pr-4 rounded-xl border border-slate-200 bg-[#F8FAFC] text-base font-mono font-bold text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Note / Reason (Optional)
                </label>
                <input
                  type="text"
                  value={balanceReason}
                  onChange={(e) => setBalanceReason(e.target.value)}
                  placeholder="e.g. Manual settlement adjustment"
                  className="w-full min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
                />
              </div>

              <div className="pt-1 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={updatingBalance}
                  onClick={() => setBalanceModalUser(null)}
                  className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updatingBalance}
                  className="min-h-[42px] px-5 rounded-xl bg-[#1E40AF] hover:bg-[#1E3A8A] disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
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
        <div className="fixed inset-0 z-50 bg-[#0F172A]/80 flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-2xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0 bg-[#F8FAFC]">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[#0F172A]">Complete User Details</h3>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                  <p className="text-xs text-slate-500 font-mono truncate">UID: {detailsUser.uid}</p>
                  <button
                    type="button"
                    onClick={() => void handleCopy(detailsUser.uid, 'User UID')}
                    className="px-1.5 py-0.5 rounded bg-slate-200/70 hover:bg-slate-200 text-slate-700 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-2.5 h-2.5" />
                    Copy UID
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailsUser(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer shrink-0"
                aria-label="Close user details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto space-y-4 text-xs">
              {/* Profile Card */}
              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 space-y-3">
                <p className="font-bold text-[#0F172A] text-sm flex items-center gap-2 flex-wrap">
                  <User className="w-4 h-4 text-[#1E40AF]" />
                  <span>{detailsUser.name}</span>
                  {detailsUser.role === 'admin' && (
                    <span className="px-1.5 py-0.5 rounded bg-[#0B2545] text-white text-[10px] font-bold uppercase">
                      Admin
                    </span>
                  )}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-slate-600">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="font-mono font-semibold">+91 {detailsUser.mobile}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(detailsUser.mobile, 'Mobile')}
                      className="px-1.5 py-0.5 rounded bg-white hover:bg-slate-100 border border-slate-200 text-slate-600 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Copy className="w-2.5 h-2.5" />
                      Copy
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 truncate">
                    <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="truncate">{detailsUser.email || 'No email provided'}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>Joined: {formatDateTime(detailsUser.createdAt)}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Shield className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>
                      Status:{' '}
                      <strong
                        className={
                          detailsUser.status === 'active' ? 'text-emerald-600' : 'text-red-600'
                        }
                      >
                        {detailsUser.status}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* User Password & Set New Password */}
                <div className="pt-3 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                        <KeyRound className="w-3 h-3 text-[#1E40AF]" />
                        User Password
                      </p>
                      <p className="font-mono font-bold text-[#0F172A] text-xs mt-0.5 break-all">
                        {detailsUser.plainPassword ? (
                          detailsUser.plainPassword
                        ) : (
                          <span className="font-sans font-normal text-slate-400 italic">
                            Not recorded yet (legacy hashed)
                          </span>
                        )}
                      </p>
                    </div>
                    {detailsUser.plainPassword && (
                      <button
                        type="button"
                        onClick={() => void handleCopy(detailsUser.plainPassword || '', 'User Password')}
                        className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-700 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <Copy className="w-3 h-3" />
                        Copy
                      </button>
                    )}
                  </div>

                  <form onSubmit={handleSaveUserPassword} className="space-y-1">
                    <label
                      htmlFor="admin-set-new-password"
                      className="block text-[11px] font-semibold text-slate-500"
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
                        placeholder="New password (min 6 chars)"
                        className="flex-1 min-w-0 min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-mono text-[#0F172A] placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:border-[#1E40AF]"
                      />
                      <button
                        type="submit"
                        disabled={savingPassword || newPasswordInput.length < 6}
                        className="min-h-[36px] px-3 rounded-lg bg-[#1E40AF] hover:bg-[#1E3A8A] disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        {savingPassword && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        Save
                      </button>
                    </div>
                  </form>
                </div>
              </div>

              {/* Referral & Network Info */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-slate-500">Referral Code</p>
                    <p className="font-mono font-bold text-[#0F172A] text-sm mt-0.5">
                      {detailsUser.referralCode || '—'}
                    </p>
                  </div>
                  {detailsUser.referralCode && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(detailsUser.referralCode, 'Referral Code')}
                      className="px-2 py-1 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      Copy
                    </button>
                  )}
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-0.5">
                  <p className="font-semibold text-slate-500">Referred By</p>
                  <p className="font-mono font-bold text-[#0F172A] text-sm">
                    {detailsUser.referredBy || 'Direct Signup'}
                  </p>
                </div>
              </div>

              {/* Financial Balances */}
              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 space-y-2">
                <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider">
                  Wallet &amp; Balances
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div>
                    <p className="text-slate-500 text-[11px]">Wallet Balance</p>
                    <p className="text-sm font-bold font-mono text-[#0F172A] mt-0.5">
                      {formatINR(detailsUser.walletBalance || 0)}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500 text-[11px]">USDT Balance</p>
                    <p className="text-sm font-bold font-mono text-[#0F172A] mt-0.5">
                      {detailsUser.usdtBalance || 0} USDT
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500 text-[11px]">Total Commission</p>
                    <p className="text-sm font-bold font-mono text-[#10B981] mt-0.5">
                      {formatINR(detailsUser.totalCommission || 0)}
                    </p>
                  </div>
                  {Number(detailsUser.frozenBalance || 0) > 0 && (
                    <div>
                      <p className="text-slate-500 text-[11px]">Reserved Escrow</p>
                      <p className="text-sm font-bold font-mono text-amber-700 mt-0.5">
                        {formatINR(detailsUser.frozenBalance || 0)}
                      </p>
                    </div>
                  )}
                  {Number(detailsUser.appealHoldBalance || 0) > 0 && (
                    <div>
                      <p className="text-slate-500 text-[11px]">Dispute Hold</p>
                      <p className="text-sm font-bold font-mono text-rose-600 mt-0.5">
                        {formatINR(detailsUser.appealHoldBalance || 0)}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Dedicated Linked / Saved UPI Section */}
              <div className="rounded-xl bg-blue-50/50 border border-blue-200 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider inline-flex items-center gap-1.5">
                    <CreditCard className="w-4 h-4 text-[#1E40AF]" />
                    Linked / Saved UPI ({modalMethods.upi.length})
                  </p>
                  {loadingDetailsMethods && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#1E40AF]">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      Syncing...
                    </span>
                  )}
                </div>

                {modalMethods.upi.length === 0 ? (
                  <div className="rounded-lg bg-white border border-slate-200 px-3.5 py-3 text-slate-500 text-xs font-medium">
                    No UPI Linked
                  </div>
                ) : (
                  <div className="space-y-2">
                    {modalMethods.upi.map((upiItem) => (
                      <div
                        key={upiItem.id || upiItem.upiId}
                        className="rounded-xl bg-white border border-blue-200/80 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-sm font-bold text-[#1E40AF] break-all">
                              {upiItem.upiId}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-[#1E40AF] text-[10px] font-bold uppercase">
                              {upiItem.upiApp || 'UPI'}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                upiItem.isAvailable
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-slate-100 text-slate-500 border border-slate-200'
                              }`}
                            >
                              {upiItem.isAvailable ? 'Active' : 'Disabled'}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600">
                            Holder:{' '}
                            <strong className="text-[#0F172A]">
                              {upiItem.holderName || detailsUser.name}
                            </strong>
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleCopy(upiItem.upiId, 'UPI ID')}
                            className="min-h-[34px] px-3 rounded-lg bg-[#1E40AF] hover:bg-[#1E3A8A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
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
                              className="min-h-[34px] px-3 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <QrCode className="w-3.5 h-3.5" />
                              QR
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Saved Bank Accounts Section */}
              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 space-y-2.5">
                <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider inline-flex items-center gap-1.5">
                  <Building2 className="w-4 h-4 text-slate-600" />
                  Saved Bank Accounts ({modalMethods.bank.length})
                </p>

                {modalMethods.bank.length === 0 ? (
                  <p className="text-slate-400 text-xs italic">No bank account linked yet.</p>
                ) : (
                  <div className="space-y-2">
                    {modalMethods.bank.map((bankItem) => (
                      <div
                        key={bankItem.id || bankItem.accountNumber}
                        className="rounded-xl bg-white border border-slate-200 p-3 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs"
                      >
                        <p className="text-slate-700">
                          <strong>Account Holder:</strong> {bankItem.accountHolder}
                        </p>
                        <p className="text-slate-700">
                          <strong>Bank Name:</strong> {bankItem.bankName}
                        </p>
                        <div className="flex items-center justify-between gap-2 text-slate-700 font-mono">
                          <span>
                            <strong>A/C:</strong> {bankItem.accountNumber}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopy(bankItem.accountNumber, 'Account Number')}
                            className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-sans font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-2.5 h-2.5" />
                            Copy
                          </button>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-slate-700 font-mono">
                          <span>
                            <strong>IFSC:</strong> {bankItem.ifsc}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopy(bankItem.ifsc, 'IFSC Code')}
                            className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-sans font-semibold inline-flex items-center gap-1 cursor-pointer"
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
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1.5 text-xs">
                <p className="font-bold text-[#0F172A]">Device &amp; IP Tracking</p>
                <p className="text-slate-600 font-mono">
                  Last IP: <strong className="text-[#0F172A]">{detailsUser.lastIp || 'Not recorded'}</strong>
                </p>
                <p className="text-slate-500 text-[11px] truncate">
                  User-Agent: {detailsUser.userAgent || 'Not recorded'}
                </p>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0 bg-[#F8FAFC]">
              <button
                type="button"
                onClick={() => {
                  const u = detailsUser;
                  setDetailsUser(null);
                  openBalanceModal(u);
                }}
                className="min-h-[38px] px-4 rounded-xl bg-blue-50 hover:bg-blue-100 text-[#1E40AF] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Wallet className="w-3.5 h-3.5" />
                Edit Balance
              </button>
              <button
                type="button"
                onClick={() => setDetailsUser(null)}
                className="min-h-[38px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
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
