import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowRightLeft,
  Award,
  Check,
  Copy,
  FileText,
  History,
  Loader2,
  RefreshCw,
  Share2,
  ShieldCheck,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
} from 'lucide-react';
import type {
  AppSettings,
  CommissionHistoryRecord,
  ReferralDoc,
  TeamMemberSummary,
  TeamSummary,
  UserRecord,
} from '../types/ipay';
import {
  getTeamSummary,
  subscribeUserCommissionHistoryRealtime,
  subscribeUserReferralsRealtime,
  transferTeamCommissionToMainWallet,
} from '../lib/database';
import { copyText, formatDateTime, formatDecimal, formatINR } from '../lib/utils';
import { useToast } from './Toast';

interface TeamTabProps {
  user: UserRecord;
  settings?: AppSettings;
  onUserUpdated?: (patch: Partial<UserRecord>) => void;
}

function maskMobile(mobile: string): string {
  const digits = (mobile || '').replace(/\D/g, '');
  if (digits.length < 6) return mobile;
  return `${digits.slice(0, 2)}••••${digits.slice(-4)}`;
}

export const TeamTab = memo(function TeamTab({ user, settings, onUserUpdated }: TeamTabProps) {
  const { showToast } = useToast();
  const [summary, setSummary] = useState<TeamSummary | null>(null);
  const [liveReferrals, setLiveReferrals] = useState<ReferralDoc[]>([]);
  const [commissionHistory, setCommissionHistory] = useState<CommissionHistoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [transferring, setTransferring] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const l1Rate = Number(settings?.level1CommissionPercent ?? 0.9);
  const l2Rate = Number(settings?.level2CommissionPercent ?? 0.45);
  const availableTeamWallet = Math.max(0, Number(user?.teamCommissionWallet ?? 0));

  const referralCode = (user?.referralCode || '').trim();
  const inviteLink = `https://ipay-p2p-wallet-india-platform.onrender.com/?ref=${encodeURIComponent(referralCode)}`;

  const loadTeam = useCallback(async () => {
    try {
      const data = await getTeamSummary(user);
      setSummary({
        ...data,
        members: Array.isArray(data?.members) ? data.members : [],
      });
    } catch {
      // Background catch
    }
  }, [user]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getTeamSummary(user)
      .then((data) => {
        if (!active) return;
        setSummary({
          ...data,
          members: Array.isArray(data?.members) ? data.members : [],
        });
      })
      .catch(() => {
        // Background catch
      });

    const unsubReferrals = subscribeUserReferralsRealtime(
      user.uid,
      (list) => {
        if (!active) return;
        setLiveReferrals(list);
        setLoading(false);
      },
      () => {
        if (!active) return;
        setLoading(false);
      }
    );

    const unsubHistory = subscribeUserCommissionHistoryRealtime(user.uid, (items) => {
      if (!active) return;
      setCommissionHistory(items);
    });

    return () => {
      active = false;
      unsubReferrals();
      unsubHistory();
    };
  }, [user]);

  const handleCopyCode = async () => {
    if (!referralCode) return;
    const ok = await copyText(referralCode);
    if (ok) {
      setCopiedCode(true);
      showToast('Referral code copied!', 'success');
      window.setTimeout(() => setCopiedCode(false), 2000);
    }
  };

  const handleCopyLink = async () => {
    const ok = await copyText(inviteLink);
    if (ok) {
      setCopiedLink(true);
      showToast('Invite link copied!', 'success');
      window.setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const handleShareLink = async () => {
    const shareText = `Join me on iPay! Use my referral code ${referralCode} or download the official iPay app here: ${inviteLink}`;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Join iPay & Earn Together',
          text: shareText,
          url: inviteLink,
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    const ok = await copyText(shareText);
    if (ok) {
      showToast('Referral invite message copied to share!', 'success');
    }
  };

  const handleTransferToMainWallet = async () => {
    if (availableTeamWallet <= 0 || transferring) return;
    setTransferring(true);
    try {
      const res = await transferTeamCommissionToMainWallet(user.uid);
      onUserUpdated?.({
        walletBalance: res.newWalletBalance,
        balance: res.newWalletBalance,
        teamCommissionWallet: res.newTeamCommissionWallet,
      });
      showToast(
        `₹${formatDecimal(res.transferredAmount, 2)} transferred to your Main Wallet!`,
        'success'
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to transfer team commission.',
        'error'
      );
    } finally {
      setTransferring(false);
    }
  };

  const {
    displayMembers,
    level1Count,
    level2Count,
    totalTeamCount,
    totalTeamEarnings,
  } = useMemo(() => {
    const summaryMembers = Array.isArray(summary?.members) ? summary.members : [];
    const byUid = new Map<string, TeamMemberSummary>();

    for (const m of summaryMembers) {
      byUid.set(m.uid, m);
    }
    for (const ref of liveReferrals) {
      const existing = byUid.get(ref.uid);
      byUid.set(ref.uid, {
        uid: ref.uid,
        name: ref.name || existing?.name || 'iPay User',
        mobile: ref.mobile || ref.phone || existing?.mobile || '',
        level: ref.level === 'B' ? 'B' : 'A',
        volume: existing?.volume || 0,
        earnedCommission: existing?.earnedCommission || 0,
        createdAt: ref.joinedAt || existing?.createdAt || 0,
      });
    }

    const members = Array.from(byUid.values()).sort(
      (a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)
    );

    const l1 = Math.max(
      summary?.levelACount || 0,
      members.filter((m) => m.level === 'A').length,
      Number(user?.level1Count || 0)
    );
    const l2 = Math.max(
      summary?.levelBCount || 0,
      members.filter((m) => m.level === 'B').length,
      Number(user?.level2Count || 0)
    );

    const earnings = Math.max(
      Number(user?.totalTeamEarnings ?? 0),
      Number(user?.totalCommission ?? 0),
      Number(summary?.totalTeamCommission ?? 0)
    );

    return {
      displayMembers: members,
      level1Count: l1,
      level2Count: l2,
      totalTeamCount: Math.max(l1 + l2, Number(user?.teamCount || 0)),
      totalTeamEarnings: earnings,
    };
  }, [
    summary,
    liveReferrals,
    user?.totalTeamEarnings,
    user?.totalCommission,
    user?.level1Count,
    user?.level2Count,
    user?.teamCount,
  ]);

  return (
    <div className="space-y-4">
      {/* Top Header */}
      <div className="flex items-center justify-between pt-1">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-white">Refer &amp; Team</h1>
          <p className="text-xs text-slate-400">
            2-Level team income · {l1Rate}% Level 1 &amp; {l2Rate}% Level 2
          </p>
        </div>
        <button
          type="button"
          onClick={loadTeam}
          disabled={loading}
          className="min-h-[36px] min-w-[36px] rounded-xl glass-card hover:border-[#D4AF37]/45 text-slate-300 flex items-center justify-center cursor-pointer transition-colors"
          aria-label="Refresh team"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-[#F3E5AB]' : ''}`} />
        </button>
      </div>

      {/* Team Commission Wallet & Transfer Card */}
      <section className="glass-card-strong rounded-2xl p-4 space-y-3.5 border border-[#D4AF37]/25">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Wallet className="w-3.5 h-3.5 text-[#F3E5AB]" />
              Available Team Commission
            </p>
            <p className="text-2xl font-extrabold font-mono tabular-nums text-[#F3E5AB] mt-1">
              ₹{formatDecimal(availableTeamWallet, 2)}
            </p>
          </div>
          <div className="text-right">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Total Team Earnings
            </p>
            <p className="text-sm font-extrabold font-mono tabular-nums text-emerald-400 mt-1">
              ₹{formatDecimal(totalTeamEarnings, 2)}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleTransferToMainWallet}
          disabled={availableTeamWallet <= 0 || transferring}
          className="w-full min-h-[42px] rounded-xl gold-btn disabled:opacity-45 font-extrabold text-xs inline-flex items-center justify-center gap-2 cursor-pointer transition-opacity"
        >
          {transferring ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Transferring...
            </>
          ) : (
            <>
              <ArrowRightLeft className="w-4 h-4" />
              Transfer to Main Wallet
            </>
          )}
        </button>
      </section>

      {/* Team Counts Stats Card */}
      <section className="glass-card rounded-2xl p-4 space-y-3">
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-xl glass-inset p-3 text-center">
            <div className="w-6 h-6 mx-auto rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center mb-1.5">
              <UserCheck className="w-3.5 h-3.5" />
            </div>
            <p className="text-lg font-extrabold font-mono tabular-nums text-emerald-400 leading-tight">
              {level1Count}
            </p>
            <p className="text-[10px] font-semibold text-slate-400 mt-0.5 leading-tight">
              Level 1 ({l1Rate}%)
            </p>
          </div>

          <div className="rounded-xl glass-inset p-3 text-center">
            <div className="w-6 h-6 mx-auto rounded-lg bg-[#D4AF37]/15 text-[#F3E5AB] flex items-center justify-center mb-1.5">
              <Users className="w-3.5 h-3.5" />
            </div>
            <p className="text-lg font-extrabold font-mono tabular-nums text-[#F3E5AB] leading-tight">
              {level2Count}
            </p>
            <p className="text-[10px] font-semibold text-slate-400 mt-0.5 leading-tight">
              Level 2 ({l2Rate}%)
            </p>
          </div>

          <div className="rounded-xl glass-inset p-3 text-center">
            <div className="w-6 h-6 mx-auto rounded-lg bg-blue-500/15 text-blue-300 flex items-center justify-center mb-1.5">
              <Award className="w-3.5 h-3.5" />
            </div>
            <p className="text-lg font-extrabold font-mono tabular-nums text-white leading-tight">
              {totalTeamCount}
            </p>
            <p className="text-[10px] font-semibold text-slate-400 mt-0.5 leading-tight">
              Total Team
            </p>
          </div>
        </div>

        <div className="pt-2.5 border-t border-[#D4AF37]/15 flex items-center justify-between text-xs">
          <div className="text-slate-400">
            Completed Team Volume:{' '}
            <span className="font-mono font-bold text-white tabular-nums">
              {summary ? formatDecimal(summary.totalTeamVolume, 2) : '0.00'} INR
            </span>
          </div>
        </div>
      </section>

      {/* Referral Code & Link Card */}
      <section className="glass-card rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-[#F3E5AB]">
            Your Referral Code &amp; Link
          </span>
          <span className="text-[11px] font-semibold text-emerald-400">
            {l1Rate}% + {l2Rate}% Commission
          </span>
        </div>

        {/* Referral Code Row */}
        <div className="rounded-xl glass-inset px-3 py-2.5 flex items-center justify-between gap-2.5">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Unique Referral Code
            </p>
            <p className="text-sm font-mono font-extrabold text-[#F3E5AB] tracking-wider mt-0.5">
              {referralCode || '—'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopyCode}
            disabled={!referralCode}
            className="min-h-[34px] px-3 rounded-lg glass-card hover:border-[#D4AF37]/45 text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            {copiedCode ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-[#F3E5AB]" />
            )}
            {copiedCode ? 'Copied' : 'Copy Code'}
          </button>
        </div>

        {/* Referral Link Row */}
        <div className="rounded-xl glass-inset px-3 py-2.5 space-y-2">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Shareable Invite Link
            </p>
            <p className="text-xs font-mono text-slate-200 truncate mt-0.5">{inviteLink}</p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleCopyLink}
              className="min-h-[36px] px-3 rounded-lg gold-btn text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedLink ? 'Link Copied' : 'Copy Link'}
            </button>
            <button
              type="button"
              onClick={handleShareLink}
              className="min-h-[36px] px-3 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-emerald-300 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Share2 className="w-3.5 h-3.5" />
              Share Invite
            </button>
          </div>
        </div>
      </section>

      {/* Team Benefits & Rules Card */}
      <section className="glass-card rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-extrabold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#F3E5AB]" />
            2-Level Earning Structure
          </h2>
          <span className="px-2 py-0.5 rounded-md bg-[#D4AF37]/15 border border-[#D4AF37]/30 text-[10px] font-bold text-[#F3E5AB]">
            Official Policy
          </span>
        </div>

        <div className="space-y-2.5 text-xs">
          <div className="rounded-xl glass-inset p-3 flex items-start gap-2.5">
            <span className="w-7 h-7 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0 mt-0.5">
              <Award className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <p className="font-bold text-white">Level 1 Direct Commission ({l1Rate}%)</p>
              <p className="text-slate-300 mt-0.5 leading-relaxed">
                Earn <span className="font-mono font-bold text-emerald-400">{l1Rate}%</span> on
                every completed/approved Buy or Sell order placed by users you directly invite.
              </p>
            </div>
          </div>

          <div className="rounded-xl glass-inset p-3 flex items-start gap-2.5">
            <span className="w-7 h-7 rounded-lg bg-[#D4AF37]/15 text-[#F3E5AB] flex items-center justify-center shrink-0 mt-0.5">
              <TrendingUp className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <p className="font-bold text-white">Level 2 Indirect Commission ({l2Rate}%)</p>
              <p className="text-slate-300 mt-0.5 leading-relaxed">
                Earn <span className="font-mono font-bold text-[#F3E5AB]">{l2Rate}%</span> on
                every completed/approved Buy or Sell order placed by your Level 1 members&apos;
                referrals.
              </p>
            </div>
          </div>

          <div className="rounded-xl glass-inset p-3 flex items-start gap-2.5">
            <span className="w-7 h-7 rounded-lg bg-blue-500/15 text-blue-300 flex items-center justify-center shrink-0 mt-0.5">
              <Activity className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <p className="font-bold text-white">Instant Team Wallet Transfer</p>
              <p className="text-slate-300 mt-0.5 leading-relaxed">
                Commissions credit automatically into your Team Commission Wallet. Tap Transfer to
                Main Wallet anytime to use your earnings.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Commission History Section */}
      <section className="glass-card rounded-2xl overflow-hidden">
        <div className="px-4 py-3.5 border-b border-[#D4AF37]/15 flex items-center justify-between">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <History className="w-4 h-4 text-[#F3E5AB]" />
            Commission History
          </h2>
          <span className="text-xs text-slate-400 tabular-nums">
            {commissionHistory.length} records
          </span>
        </div>

        {commissionHistory.length === 0 ? (
          <div className="py-8 px-5 text-center">
            <p className="text-xs text-slate-400">
              No commission payouts recorded yet. Earn {l1Rate}% (Level 1) and {l2Rate}% (Level 2)
              when your team completes Buy or Sell orders.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-white/10">
            {commissionHistory.map((item) => (
              <div key={item.id} className="px-4 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                        item.level === 'Level 1'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-[#D4AF37]/15 text-[#F3E5AB]'
                      }`}
                    >
                      {item.level} ({item.commissionRate}%)
                    </span>
                    <span className="text-xs font-bold text-white truncate">
                      {item.senderName || `ID: ${item.senderUid.slice(0, 8)}`}
                    </span>
                  </div>
                  <p className="text-[11px] font-mono text-slate-400 mt-0.5 tabular-nums">
                    {item.orderType === 'BUY' ? 'Buy' : 'Sell'} {formatINR(item.orderAmount)} ·{' '}
                    {formatDateTime(item.createdAt)}
                  </p>
                </div>
                <p className="text-xs font-extrabold font-mono text-emerald-400 shrink-0 tabular-nums">
                  +{formatINR(item.commissionAmount)}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Team Detail Section */}
      <section className="glass-card rounded-2xl overflow-hidden">
        <div className="px-4 py-3.5 border-b border-[#D4AF37]/15 flex items-center justify-between">
          <h2 className="text-sm font-bold text-white">Team Detail</h2>
          <span className="text-xs text-slate-400 tabular-nums">
            {displayMembers.length} members
          </span>
        </div>

        {loading && displayMembers.length === 0 ? (
          <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-400">
            <Loader2 className="w-5 h-5 animate-spin text-[#F3E5AB]" />
            <p className="text-xs">Loading team members...</p>
          </div>
        ) : displayMembers.length === 0 ? (
          <div className="py-12 px-5 flex flex-col items-center justify-center text-center">
            <div className="w-12 h-12 rounded-2xl glass-inset text-slate-500 flex items-center justify-center mb-3">
              <FileText className="w-6 h-6" />
            </div>
            <p className="text-sm font-bold text-slate-300">No members yet</p>
            <p className="text-xs text-slate-400 mt-1 max-w-[260px]">
              Share your invite link above to earn {l1Rate}% (Level 1) &amp; {l2Rate}% (Level 2)
              when your team completes Buy or Sell orders.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-white/10">
            {displayMembers.map((member) => (
              <div key={member.uid} className="px-4 py-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-white truncate">
                      {member.name || 'iPay User'}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                        member.level === 'A'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-[#D4AF37]/15 text-[#F3E5AB]'
                      }`}
                    >
                      {member.level === 'A' ? `Level 1 (${l1Rate}%)` : `Level 2 (${l2Rate}%)`}
                    </span>
                  </div>
                  <p className="text-[11px] font-mono text-slate-400 mt-0.5 tabular-nums">
                    +91 {maskMobile(member.mobile || '')} · {formatDateTime(member.createdAt || 0)}
                  </p>
                </div>
                <div className="text-right shrink-0 tabular-nums">
                  <p className="text-xs font-extrabold font-mono text-emerald-400">
                    +{formatINR(member.earnedCommission || 0)}
                  </p>
                  <p className="text-[11px] text-slate-400">Vol: {formatINR(member.volume || 0)}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
});
