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
          sub: `${safeUsers.filter((u) => u.status === 'active').length} active accounts`,
          icon: Users,
          accent: 'text-[#1E40AF] bg-blue-50',
        },
        {
          label: 'Total Order Volume',
          value: formatINR(totalOrderVolume),
          sub: `${approved.length} approved orders`,
          icon: IndianRupee,
          accent: 'text-[#0F172A] bg-slate-100',
        },
        {
          label: 'Pending Orders',
          value: String(pending.length),
          sub: pending.length > 0 ? 'Requires verification' : 'All caught up',
          icon: Clock,
          accent: 'text-amber-700 bg-amber-50',
        },
        {
          label: `Total ${settings?.commissionPercent ?? 2}% Commission Distributed`,
          value: formatINR(totalCommissionDistributed),
          sub: 'Credited on approved buys',
          icon: TrendingUp,
          accent: 'text-[#10B981] bg-emerald-50',
        },
      ],
    };
  }, [users, orders, settings?.commissionPercent]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#0F172A]">Dashboard Overview</h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Real-time snapshot of platform volume, pending approvals, and distributed rewards
        </p>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {metrics.map((m) => {
          const Icon = m.icon;
          return (
            <div
              key={m.label}
              className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col justify-between"
            >
              <div className="flex items-start justify-between gap-3">
                <span className="text-xs font-semibold text-slate-500">{m.label}</span>
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${m.accent}`}>
                  <Icon className="w-4 h-4" />
                </div>
              </div>
              <div className="mt-3">
                <p className="text-2xl font-extrabold text-[#0F172A] tabular-nums">{m.value}</p>
                <p className="text-xs text-slate-500 mt-1">{m.sub}</p>
              </div>
            </div>
          );
        })}
      </div>

      {/* Pending Queue Preview */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#0F172A]">Pending Verification Queue</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Orders waiting for admin approval or rejection
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToOrders}
            className="min-h-[38px] px-3.5 rounded-xl bg-[#1E40AF] hover:bg-[#1E3A8A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            Manage Orders
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {pendingOrders.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-slate-500">
            No pending orders right now.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3 px-5">User</th>
                  <th className="py-3 px-4">Type</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4 text-right">Commission</th>
                  <th className="py-3 px-4">UTR</th>
                  <th className="py-3 px-4">Submitted</th>
                  <th className="py-3 px-5 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {pendingOrders.slice(0, 6).map((order) => (
                  <tr key={order.orderId} className="hover:bg-slate-50/70">
                    <td className="py-3 px-5">
                      <p className="font-semibold text-[#0F172A]">{order.userName}</p>
                      <p className="text-xs font-mono text-slate-500">{order.userMobile}</p>
                    </td>
                    <td className="py-3 px-4 font-semibold text-xs">
                      <span
                        className={
                          order.type === 'BUY' ? 'text-[#1E40AF]' : 'text-[#0F172A]'
                        }
                      >
                        {order.type}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-bold font-mono tabular-nums text-[#0F172A]">
                      {formatINR(order.amount)}
                    </td>
                    <td className="py-3 px-4 text-right font-semibold font-mono tabular-nums text-[#10B981]">
                      {order.type === 'BUY' ? `+${formatINR(order.commissionAmount)}` : '—'}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700">
                      {order.utrNumber || '—'}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {formatDateTime(order.createdAt)}
                    </td>
                    <td className="py-3 px-5 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <StatusBadge status={order.status} />
                        {order.isLateSubmission && <LateSubmissionBadge />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
});
