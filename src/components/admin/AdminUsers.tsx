import { useState } from 'react';
import {
  Search,
  ShieldCheck,
  ShieldBan,
  Loader2,
  QrCode,
  X,
  Wallet,
  Copy,
  Info,
  User,
  Phone,
  Mail,
  Calendar,
  Shield,
} from 'lucide-react';
import type { BankAccount, UserRecord } from '../../types/ipay';
import { adminUpdateUserBalance, toggleUserStatus } from '../../lib/database';
import { copyText, formatDateTime, formatINR } from '../../lib/utils';
import { useToast } from '../Toast';

interface AdminUsersProps {
  users: UserRecord[];
  bankAccounts: Record<string, BankAccount>;
  onUpdated: () => Promise<void>;
}

export function AdminUsers({ users = [], bankAccounts = {}, onUpdated }: AdminUsersProps) {
  const { showToast } = useToast();
  const safeUsers = Array.isArray(users) ? users : [];
  const safeBankAccounts = bankAccounts && typeof bankAccounts === 'object' ? bankAccounts : {};
  const [search, setSearch] = useState('');
  const [togglingUid, setTogglingUid] = useState<string | null>(null);
  const [qrModal, setQrModal] = useState<{
    user: UserRecord;
    bank: BankAccount;
  } | null>(null);
  const [balanceModalUser, setBalanceModalUser] = useState<UserRecord | null>(null);
  const [balanceMode, setBalanceMode] = useState<'add' | 'deduct' | 'set'>('add');
  const [balanceAmountStr, setBalanceAmountStr] = useState('');
  const [balanceReason, setBalanceReason] = useState('');
  const [updatingBalance, setUpdatingBalance] = useState(false);
  const [detailsUser, setDetailsUser] = useState<UserRecord | null>(null);

  const q = search.trim().toLowerCase();
  const filtered = safeUsers.filter((u) => {
    if (!q) return true;
    const bank = safeBankAccounts[u.uid];
    return (
      (u.name || '').toLowerCase().includes(q) ||
      (u.mobile || '').includes(q) ||
      (u.email || '').toLowerCase().includes(q) ||
      (u.referralCode || '').toLowerCase().includes(q) ||
      (bank?.bankName || '').toLowerCase().includes(q) ||
      (bank?.accountNumber || '').includes(q) ||
      (bank?.upiId || '').toLowerCase().includes(q)
    );
  });

  const handleToggleStatus = async (user: UserRecord) => {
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
      showToast(err instanceof Error ? err.message : 'Status update failed.', 'error');
    } finally {
      setTogglingUid(null);
    }
  };

  const openBalanceModal = (user: UserRecord) => {
    setBalanceModalUser(user);
    setBalanceMode('add');
    setBalanceAmountStr('');
    setBalanceReason('');
  };

  const handleUpdateBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!balanceModalUser) return;
    const amount = Number(balanceAmountStr);
    if (!Number.isFinite(amount) || (balanceMode !== 'set' && amount <= 0) || (balanceMode === 'set' && amount < 0)) {
      showToast('Please enter a valid INR amount.', 'error');
      return;
    }

    setUpdatingBalance(true);
    try {
      const updated = await adminUpdateUserBalance(
        balanceModalUser.uid,
        {
          mode: balanceMode,
          amount,
          reason: balanceReason.trim(),
        },
        'admin'
      );
      showToast(
        `Updated ${updated.name}'s wallet balance to ${formatINR(updated.walletBalance)}.`,
        'success'
      );
      setBalanceModalUser(null);
      await onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update balance.', 'error');
    } finally {
      setUpdatingBalance(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#0F172A]">
            Users &amp; Bank Accounts Directory
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {safeUsers.length} registered {safeUsers.length === 1 ? 'account' : 'accounts'}
          </p>
        </div>

        <div className="relative w-full sm:w-80">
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
        {filtered.length === 0 ? (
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
                  <th className="py-3.5 px-4">Linked Bank &amp; UPI</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Control</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((user) => {
                  const bank = safeBankAccounts[user.uid];
                  const busy = togglingUid === user.uid;
                  return (
                    <tr key={user.uid} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-4">
                        <button
                          type="button"
                          onClick={() => setDetailsUser(user)}
                          className="text-left group cursor-pointer"
                        >
                          <div className="flex items-center gap-1.5">
                            <p className="font-bold text-[#0F172A] group-hover:text-[#1E40AF] transition-colors">{user.name}</p>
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
                        <p className="font-mono text-xs font-semibold text-[#0F172A]">
                          {user.referralCode}
                        </p>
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
                      <td className="py-3.5 px-4 min-w-[240px]">
                        {bank ? (
                          <div className="text-xs space-y-1">
                            <p className="font-semibold text-[#0F172A]">
                              {bank.bankName} · {bank.accountHolder}
                            </p>
                            <p className="font-mono text-slate-600">
                              A/C {bank.accountNumber} · {bank.ifsc}
                            </p>
                            {(bank.upiId || bank.userQrBase64) && (
                              <div className="flex items-center flex-wrap gap-2 pt-0.5">
                                {bank.upiId && (
                                  <span className="font-mono text-[#1E40AF]">
                                    UPI: {bank.upiId}
                                    {bank.upiProvider ? ` (${bank.upiProvider})` : ''}
                                  </span>
                                )}
                                {bank.userQrBase64 && (
                                  <button
                                    type="button"
                                    onClick={() => setQrModal({ user, bank })}
                                    className="min-h-[28px] px-2.5 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <QrCode className="w-3 h-3" />
                                    View QR
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">Not linked</span>
                        )}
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
                            onClick={() => openBalanceModal(user)}
                            className="min-h-[34px] px-3 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1E40AF] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Wallet className="w-3.5 h-3.5" />
                            Edit Balance
                          </button>

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleToggleStatus(user)}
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
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* User UPI QR Modal */}
      {qrModal && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">User Payout UPI QR</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {qrModal.user.name} ·{' '}
                  <span className="font-mono font-semibold text-[#1E40AF]">
                    {qrModal.bank.upiId || 'No UPI ID'}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQrModal(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer"
                aria-label="Close QR modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 bg-[#F8FAFC] space-y-3">
              <div className="rounded-xl bg-white border border-slate-200 p-3 text-xs space-y-1">
                <p className="font-semibold text-[#0F172A]">
                  Account Holder: {qrModal.bank.accountHolder}
                </p>
                <p className="text-slate-600">
                  {qrModal.bank.bankName} · A/C{' '}
                  <span className="font-mono">{qrModal.bank.accountNumber}</span> ·{' '}
                  <span className="font-mono">{qrModal.bank.ifsc}</span>
                </p>
              </div>

              <div className="flex items-center justify-center">
                <img
                  src={qrModal.bank.userQrBase64}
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
        <div className="fixed inset-0 z-50 bg-[#0F172A]/70 backdrop-blur-xs flex items-center justify-center p-4">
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
        <div className="fixed inset-0 z-50 bg-[#0F172A]/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between shrink-0 bg-[#F8FAFC]">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">Complete User Details</h3>
                <p className="text-xs text-slate-500 font-mono mt-0.5">UID: {detailsUser.uid}</p>
              </div>
              <button
                type="button"
                onClick={() => setDetailsUser(null)}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer"
                aria-label="Close user details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              {/* Profile Card */}
              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 space-y-3">
                <p className="font-bold text-[#0F172A] text-sm flex items-center gap-2">
                  <User className="w-4 h-4 text-[#1E40AF]" />
                  <span>{detailsUser.name}</span>
                  {detailsUser.role === 'admin' && (
                    <span className="px-1.5 py-0.5 rounded bg-[#0B2545] text-white text-[10px] font-bold uppercase">
                      Admin
                    </span>
                  )}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-slate-600">
                  <div className="flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="font-mono font-semibold">+91 {detailsUser.mobile}</span>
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
                    <span>Status: <strong className={detailsUser.status === 'active' ? 'text-emerald-600' : 'text-red-600'}>{detailsUser.status}</strong></span>
                  </div>
                </div>
              </div>

              {/* Referral & Network Info */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1">
                  <p className="font-semibold text-slate-500">Referral Code</p>
                  <p className="font-mono font-bold text-[#0F172A] text-sm">{detailsUser.referralCode || '—'}</p>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1">
                  <p className="font-semibold text-slate-500">Referred By</p>
                  <p className="font-mono font-bold text-[#0F172A] text-sm">{detailsUser.referredBy || 'Direct Signup'}</p>
                </div>
              </div>

              {/* Financial Balances */}
              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 space-y-2">
                <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider">Wallet &amp; Balances</p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div>
                    <p className="text-slate-500 text-[11px]">Wallet Balance</p>
                    <p className="text-sm font-bold font-mono text-[#0F172A] mt-0.5">{formatINR(detailsUser.walletBalance || 0)}</p>
                  </div>
                  <div>
                    <p className="text-slate-500 text-[11px]">USDT Balance</p>
                    <p className="text-sm font-bold font-mono text-[#0F172A] mt-0.5">{detailsUser.usdtBalance || 0} USDT</p>
                  </div>
                  <div>
                    <p className="text-slate-500 text-[11px]">Total Commission</p>
                    <p className="text-sm font-bold font-mono text-[#10B981] mt-0.5">{formatINR(detailsUser.totalCommission || 0)}</p>
                  </div>
                  {Number(detailsUser.frozenBalance || 0) > 0 && (
                    <div>
                      <p className="text-slate-500 text-[11px]">Reserved Escrow</p>
                      <p className="text-sm font-bold font-mono text-amber-700 mt-0.5">{formatINR(detailsUser.frozenBalance || 0)}</p>
                    </div>
                  )}
                  {Number(detailsUser.appealHoldBalance || 0) > 0 && (
                    <div>
                      <p className="text-slate-500 text-[11px]">Dispute Hold</p>
                      <p className="text-sm font-bold font-mono text-rose-600 mt-0.5">{formatINR(detailsUser.appealHoldBalance || 0)}</p>
                    </div>
                  )}
                </div>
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

              {/* Saved Bank Account & UPI Details */}
              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-4 space-y-2">
                <p className="font-bold text-[#0F172A] text-xs uppercase tracking-wider">Saved Bank Account &amp; UPI</p>
                {safeBankAccounts[detailsUser.uid] ? (
                  (() => {
                    const b = safeBankAccounts[detailsUser.uid];
                    return (
                      <div className="space-y-2 text-xs">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <p className="text-slate-700"><strong>Account Holder:</strong> {b.accountHolder}</p>
                          <p className="text-slate-700"><strong>Bank Name:</strong> {b.bankName}</p>
                          <p className="text-slate-700 font-mono"><strong>Account Number:</strong> {b.accountNumber}</p>
                          <p className="text-slate-700 font-mono"><strong>IFSC Code:</strong> {b.ifsc}</p>
                        </div>
                        {b.upiId && (
                          <p className="text-[#1E40AF] font-mono pt-1">
                            <strong>UPI ID:</strong> {b.upiId} {b.upiProvider ? `(${b.upiProvider})` : ''}
                          </p>
                        )}
                        {b.userQrBase64 && (
                          <div className="pt-2 flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setDetailsUser(null);
                                setQrModal({ user: detailsUser, bank: b });
                              }}
                              className="min-h-[32px] px-3 rounded-lg bg-blue-50 hover:bg-blue-100 text-[#1E40AF] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <QrCode className="w-3.5 h-3.5" />
                              View UPI QR Code
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()
                ) : (
                  <p className="text-slate-400 text-xs italic">No bank account or UPI ID linked yet.</p>
                )}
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
}
