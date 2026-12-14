import { useEffect, useState } from 'react';
import { Check, Copy, FileText, Loader2, RefreshCw, Users } from 'lucide-react';
import type { ReferralDoc, TeamMemberSummary, TeamSummary, UserRecord } from '../types/ipay';
import { getTeamSummary, subscribeUserReferralsRealtime } from '../lib/database';
import { copyText, formatDateTime, formatDecimal, formatINR } from '../lib/utils';
import { useToast } from './Toast';

interface TeamTabProps {
  user: UserRecord;
}

function maskMobile(mobile: string): string {
  const digits = (mobile || '').replace(/\D/g, '');
  if (digits.length < 6) return mobile;
  return `${digits.slice(0, 2)}••••${digits.slice(-4)}`;
}

export function TeamTab({ user }: TeamTabProps) {
  const { showToast } = useToast();
  const [summary, setSummary] = useState<TeamSummary | null>(null);
  const [liveReferrals, setLiveReferrals] = useState<ReferralDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [copiedLink, setCopiedLink] = useState(false);

  const referralCode = (user?.referralCode || '').trim();
  const inviteLink =
    typeof window !== 'undefined'
      ? `${window.location.origin}/regist?code=${encodeURIComponent(referralCode)}`
      : `https://ipay.app/regist?code=${referralCode}`;

  const loadTeam = async () => {
    try {
      const data = await getTeamSummary(user);
      setSummary({
        ...data,
        members: Array.isArray(data?.members) ? data.members : [],
      });
    } catch {
      // Background catch
    }
  };

  useEffect(() => {
    setLoading(true);
    loadTeam();

    const unsub = subscribeUserReferralsRealtime(
      user.uid,
      (list) => {
        setLiveReferrals(list);
        setLoading(false);
      },
      () => {
        setLoading(false);
      }
    );

    return () => unsub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.uid, user.referralCode]);

  const handleCopyLink = async () => {
    const ok = await copyText(inviteLink);
    if (ok) {
      setCopiedLink(true);
      showToast('Invite link copied!', 'success');
      window.setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const summaryMembers = Array.isArray(summary?.members) ? summary.members : [];
  const displayMembers: TeamMemberSummary[] = liveReferrals.length > 0
    ? liveReferrals.map((ref) => {
        const found = summaryMembers.find((m) => m.uid === ref.uid);
        return {
          uid: ref.uid,
          name: ref.name,
          mobile: ref.mobile || ref.phone || '',
          level: (ref.level as 'A' | 'B') || 'A',
          volume: found?.volume || 0,
          earnedCommission: found?.earnedCommission || 0,
          createdAt: ref.joinedAt || 0,
        };
      })
    : summaryMembers;

  const totalTeamCount = Math.max(summary?.totalTeamCount || 0, displayMembers.length);

  return (
    <div className="space-y-4">
      {/* Top Header */}
      <div className="flex items-center justify-between pt-1">
        <h1 className="text-xl font-extrabold tracking-tight text-white">Team</h1>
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

      {/* Top Stats Card */}
      <section className="glass-card-strong rounded-2xl p-5 space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <p className="text-xs font-semibold text-slate-400">Commission</p>
            <p className="text-xl font-extrabold font-mono tabular-nums text-[#F3E5AB] mt-1">
              {summary ? formatDecimal(summary.totalTeamCommission, 2) : '0.00'}{' '}
              <span className="text-xs text-slate-400">INR</span>
            </p>
            <p className="text-[11px] text-emerald-400 font-semibold mt-0.5">0.5% Team Rate</p>
          </div>

          <div className="text-right">
            <p className="text-xs font-semibold text-slate-400">Team Volume</p>
            <p className="text-xl font-extrabold font-mono tabular-nums text-white mt-1">
              {summary ? formatDecimal(summary.totalTeamVolume, 2) : '0.00'}{' '}
              <span className="text-xs text-slate-400">INR</span>
            </p>
            <p className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
              L1: {Math.max(summary?.levelACount || 0, displayMembers.length)} · L2: {summary?.levelBCount || 0}
            </p>
          </div>
        </div>

        <div className="pt-3 border-t border-[#D4AF37]/15 flex items-center justify-between text-xs">
          <div className="flex items-center gap-2 text-slate-300">
            <Users className="w-4 h-4 text-[#F3E5AB]" />
            <span className="font-bold text-white tabular-nums">
              {totalTeamCount}
            </span>
            <span>Members</span>
          </div>
          <span className="text-[11px] font-mono text-slate-400">
            Code: <span className="text-white font-bold">{referralCode || '—'}</span>
          </span>
        </div>
      </section>

      {/* Invite Code Glass Box */}
      <section className="glass-card rounded-2xl p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-slate-300">Invite Code</span>
          <span className="text-[11px] font-semibold text-emerald-400">
            Earn 0.5% commission on referrals
          </span>
        </div>

        <div className="rounded-xl glass-inset px-3 py-2.5 flex items-center justify-between gap-2.5">
          <p className="text-xs font-mono text-slate-200 truncate">{inviteLink}</p>
          <button
            type="button"
            onClick={handleCopyLink}
            className="min-h-[34px] px-3 rounded-lg gold-btn text-xs font-extrabold inline-flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap"
          >
            {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedLink ? 'Copied' : 'Copy'}
          </button>
        </div>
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
              Share your invite link above to earn 0.5% commission when your referrals complete Buy orders.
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
                      className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        member.level === 'A'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-[#D4AF37]/15 text-[#F3E5AB]'
                      }`}
                    >
                      Level {member.level} ({member.level === 'A' ? '0.5%' : '0.25%'})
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
}
