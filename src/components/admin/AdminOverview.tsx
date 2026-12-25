import { memo, useMemo } from 'react';
import { Users, IndianRupee, Clock, TrendingUp, ArrowRight } from 'lucide-react';
import type { AppSettings, OrderRecord, UserRecord } from '../../types/ipay';
import { formatDateTime, formatINR } from '../../lib/utils';
import { LateSubmissionBadge, StatusBadge } from '../StatusBadge';

interface AdminOverviewProps {
  users: UserRecord[];
  orders: OrderRecord[];
  settings: AppSettings;
  onGoToOrders: () => void;
}

export const AdminOverview = memo(function AdminOverview({
  users = [],
  orders = [],
  settings,
  onGoToOrders,
}: AdminOverviewProps) {
  const { pendingOrders, metrics } = useMemo(() => {
    const safeUsers = Array.isArray(users) ? users : [];
    const safeOrders = Array.isArray(orders) ? orders : [];
    const totalUsers = safeUsers.length;
    const pending = safeOrders.filter(
      (o) => o.status === 'pending' || o.status === 'payment_submitted'
    );
    const approved = safeOrders.filter(
      (o) => o.status === 'approved' || o.status === 'completed'
    );
    const totalOrderVolume = approved.reduce((sum, o) => sum + Number(o.amount || 0), 0);
    const totalCommissionDistributed = approved
      .filter((o) => o.type === 'BUY')
      .reduce((sum, o) => sum + Number(o.commissionAmount || 0), 0);

    return {
      pendingOrders: pending,
      metrics: [
        {
          label: 'Total Users',
          value: String(totalUsers),
          sub: `${safeUsers.filter((u) => u.status === 'active').length} active`,
          icon: Users,
          accent: 'text-[#E5C158] bg-[#D4AF37]/15 border-[#D4AF37]/30',
        },
        {
          label: 'Order Volume',
          value: formatINR(totalOrderVolume),
          sub: `${approved.length} approved`,
          icon: IndianRupee,
          accent: 'text-emerald-400 bg-emerald-500/12 border-emerald-400/25',
        },
        {
          label: 'Pending Orders',
          value: String(pending.length),
          sub: pending.length > 0 ? 'Needs review' : 'All caught up',
          icon: Clock,
          accent: 'text-amber-300 bg-amber-500/12 border-amber-400/30',
        },
        {
          label: `${settings?.commissionPercent ?? 2}% Rewards Paid`,
          value: formatINR(totalCommissionDistributed),
          sub: 'On approved buys',
          icon: TrendingUp,
          accent: 'text-emerald-400 bg-emerald-500/12 border-emerald-400/25',
        },
      ],
    };
  }, [users, orders, settings?.commissionPercent]);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
          Dashboard Overview
        </h1>
        <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
          Real-time snapshot of volume, pending approvals, and rewards
        </p>
      </div>

      {/* 2-Column Mobile KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {metrics.map((m) => {
          const Icon = m.icon;
          return (
            <div
              key={m.label}
              className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/20 p-3.5 sm:p-4 flex flex-col justify-between gap-3"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-400 leading-tight">
                  {m.label}
                </span>
                <div
                  className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${m.accent}`}
                >
                  <Icon className="w-4 h-4" />
                </div>
              </div>
              <div className="min-w-0">
                <p className="text-lg sm:text-xl font-extrabold font-mono text-white tabular-nums truncate">
                  {m.value}
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5 truncate">{m.sub}</p>
              </div>
            </div>
          );
        })}
      </div>

      {/* Pending Verification Queue Cards */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-white">Pending Verification</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Orders waiting for approval or rejection
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToOrders}
            className="min-h-[38px] px-3.5 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#E5C158] hover:brightness-110 text-[#0B0D12] text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            Manage
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {pendingOrders.length === 0 ? (
          <div className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/15 px-5 py-10 text-center text-xs sm:text-sm text-slate-400">
            No pending orders right now.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {pendingOrders.slice(0, 6).map((order) => (
              <div
                key={order.orderId}
                className="bg-[#12151E] rounded-2xl border border-[#D4AF37]/20 p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-white truncate">
                        {order.userName}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase border ${
                          order.type === 'BUY'
                            ? 'bg-[#D4AF37]/15 text-[#F3E5AB] border-[#D4AF37]/35'
                            : 'bg-sky-500/12 text-sky-300 border-sky-400/30'
                        }`}
                      >
                        {order.type === 'sell_inr' ? 'SELL INR' : order.type}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-slate-400 mt-0.5">
                      {order.userMobile}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <StatusBadge status={order.status} />
                    {order.isLateSubmission && <LateSubmissionBadge />}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 rounded-xl bg-[#0B0D12]/80 border border-white/6 p-3">
                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                      Amount
                    </p>
                    <p className="text-sm font-extrabold font-mono text-white tabular-nums mt-0.5">
                      {formatINR(order.amount)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                      Commission
                    </p>
                    <p className="text-sm font-bold font-mono text-emerald-400 tabular-nums mt-0.5">
                      {order.type === 'BUY' ? `+${formatINR(order.commissionAmount)}` : '—'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-mono text-slate-300 truncate">
                    UTR: <strong className="text-white">{order.utrNumber || '—'}</strong>
                  </span>
                  <span className="text-slate-400 font-mono tabular-nums whitespace-nowrap shrink-0">
                    {formatDateTime(order.createdAt)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
