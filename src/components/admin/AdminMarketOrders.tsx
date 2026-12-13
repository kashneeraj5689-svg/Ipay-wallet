import React, { useEffect, useState } from 'react';
import {
  PlusCircle,
  Loader2,
  Upload,
  QrCode,
  Trash2,
  Layers,
  CheckCircle2,
  Clock,
  Store,
  XCircle,
} from 'lucide-react';
import type { AppSettings, MarketOrder, MarketOrderStatus } from '../../types/ipay';
import {
  adminCancelMarketOrder,
  adminDeleteMarketOrder,
  createMarketOrder,
  seedDemoMarketOrders,
} from '../../lib/database';
import {
  compressImageToBase64,
  formatDateTime,
  formatINR,
  isValidSafeImageUrl,
} from '../../lib/utils';
import { useToast } from '../Toast';

interface AdminMarketOrdersProps {
  marketOrders: MarketOrder[];
  settings: AppSettings;
  onUpdated: () => Promise<void>;
}

const PRESET_AMOUNTS = [2000, 5000, 10000, 25000, 50000];

export function AdminMarketOrders({
  marketOrders = [],
  settings,
  onUpdated,
}: AdminMarketOrdersProps) {
  const { showToast } = useToast();
  const safeMarketOrders = Array.isArray(marketOrders) ? marketOrders : [];
  const [amountStr, setAmountStr] = useState('10000');
  const [upiApp, setUpiApp] = useState('mobikwik');
  const [upiId, setUpiId] = useState(settings?.adminUpiId || '');
  const [qrUrl, setQrUrl] = useState(settings?.adminQrUrl || '');
  const [useDefaultPayment, setUseDefaultPayment] = useState(true);
  const [posting, setPosting] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | MarketOrderStatus>('all');
  const [busyCancelId, setBusyCancelId] = useState<string | null>(null);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (useDefaultPayment) {
      setUpiId(settings?.adminUpiId || '');
      setQrUrl(settings?.adminQrUrl || '');
    }
  }, [settings, useDefaultPayment]);

  const amount = Math.max(0, Number(amountStr) || 0);
  const commissionRate = Number(settings.commissionPercent || 4);
  const commissionAmount = Math.round((amount * commissionRate) / 100);
  const totalReturn = amount + commissionAmount;

  const handleQrUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const base64 = await compressImageToBase64(file, 600, 0.75);
      setUseDefaultPayment(false);
      setQrUrl(base64);
      showToast('Custom QR image attached', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to process QR image.', 'error');
    }
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setPosting(true);
    try {
      const created = await createMarketOrder({
        amount,
        commissionRate,
        upiId: useDefaultPayment ? settings.adminUpiId : upiId,
        upiApp,
        qrUrl: useDefaultPayment ? settings.adminQrUrl : qrUrl,
      });
      showToast(
        `Published ${formatINR(created.amount)} order (${created.id}) to Market Pool!`,
        'success'
      );
      await onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not post market order.', 'error');
    } finally {
      setPosting(false);
    }
  };

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      const seeded = await seedDemoMarketOrders(settings);
      showToast(`Published ${seeded.length} sample market orders to pool!`, 'success');
      await onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to seed demo orders.', 'error');
    } finally {
      setSeeding(false);
    }
  };

  const handleCancelOrder = async (item: MarketOrder) => {
    setBusyCancelId(item.id);
    setConfirmDeleteId(null);
    try {
      const res = await adminCancelMarketOrder(item.id);
      if (res.refundedAmount > 0) {
        showToast(
          `Order ${item.id} cancelled & ${formatINR(res.refundedAmount)} refunded to ${
            res.refundedSellerName || 'Seller'
          }.`,
          'success'
        );
      } else {
        showToast(`Order ${item.id} cancelled and removed from Market Pool.`, 'success');
      }
      await onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to cancel market order.', 'error');
    } finally {
      setBusyCancelId(null);
    }
  };

  const handleDeleteOrder = async (item: MarketOrder) => {
    setBusyDeleteId(item.id);
    try {
      await adminDeleteMarketOrder(item.id);
      setConfirmDeleteId(null);
      showToast(`Order ${item.id} deleted from Market Pool (balances unchanged).`, 'success');
      await onUpdated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete market order.', 'error');
    } finally {
      setBusyDeleteId(null);
    }
  };

  const filtered =
    statusFilter === 'all'
      ? safeMarketOrders
      : statusFilter === 'active'
        ? safeMarketOrders.filter((m) => m.status === 'active' || m.status === 'available')
        : statusFilter === 'locked'
          ? safeMarketOrders.filter(
              (m) =>
                m.status === 'locked' ||
                m.status === 'pending_payment' ||
                m.status === 'claimed'
            )
          : statusFilter === 'cancelled'
            ? safeMarketOrders.filter(
                (m) => m.status === 'cancelled' || m.status === 'cancelled_by_admin'
              )
            : safeMarketOrders.filter((m) => m.status === statusFilter);

  const effectiveQr = useDefaultPayment ? settings?.adminQrUrl || '' : qrUrl || '';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#0F172A]">All Market Orders</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Publish pool orders or cancel/delete any user or demo order with safe balance handling
          </p>
        </div>

        <button
          type="button"
          disabled={seeding}
          onClick={handleSeedDemo}
          className="min-h-[42px] px-4 rounded-xl bg-[#0F172A] hover:bg-[#1E293B] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
        >
          {seeding ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Seeding 5 Orders...
            </>
          ) : (
            <>
              <Layers className="w-4 h-4 text-emerald-400" />
              Quick Seed 5 Demo Orders
            </>
          )}
        </button>
      </div>

      {/* Create Market Order Card */}
      <form
        onSubmit={handlePublish}
        className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-5"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Amount & Presets */}
          <div className="lg:col-span-7 space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Order Amount (INR)
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-base font-bold text-slate-500">
                  ₹
                </span>
                <input
                  type="number"
                  min={100}
                  required
                  value={amountStr}
                  onChange={(e) => setAmountStr(e.target.value)}
                  className="w-full min-h-[46px] pl-9 pr-4 rounded-xl border border-slate-200 bg-[#F8FAFC] text-lg font-bold font-mono tabular-nums text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
                />
              </div>

              <div className="flex flex-wrap gap-2 mt-2.5">
                {PRESET_AMOUNTS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setAmountStr(String(preset))}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold tabular-nums cursor-pointer transition-colors ${
                      amount === preset
                        ? 'bg-[#1E40AF] text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {formatINR(preset)}
                  </button>
                ))}
              </div>
            </div>

            {/* Payment Destination Choice */}
            <div className="pt-2 border-t border-slate-100 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold text-slate-700">
                  Payment Destination (UPI / QR)
                </span>
                <div className="inline-flex p-0.5 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setUseDefaultPayment(true)}
                    className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      useDefaultPayment
                        ? 'bg-white text-[#0F172A] shadow-2xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Default Settings
                  </button>
                  <button
                    type="button"
                    onClick={() => setUseDefaultPayment(false)}
                    className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      !useDefaultPayment
                        ? 'bg-white text-[#0F172A] shadow-2xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Custom UPI / QR
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  UPI Platform (Buy UPI / Sell UPI Filter)
                </label>
                <select
                  value={upiApp}
                  onChange={(e) => setUpiApp(e.target.value)}
                  className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-sm font-semibold text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white cursor-pointer"
                >
                  <optgroup label="Buy UPI">
                    <option value="mobikwik">MobiKwik</option>
                    <option value="fampay">FamPay</option>
                    <option value="supermoney">Super.money</option>
                    <option value="freecharge">Freecharge</option>
                  </optgroup>
                  <optgroup label="Sell UPI">
                    <option value="phonepe">PhonePe</option>
                    <option value="paytm">Paytm</option>
                    <option value="supermoney">Super.money</option>
                    <option value="navi">Navi</option>
                    <option value="airtel">Airtel Pay</option>
                  </optgroup>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  UPI ID
                </label>
                <input
                  type="text"
                  required
                  disabled={useDefaultPayment}
                  value={useDefaultPayment ? settings.adminUpiId : upiId}
                  onChange={(e) => setUpiId(e.target.value)}
                  placeholder="merchant@upi"
                  className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] disabled:opacity-70 text-sm font-mono text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
                />
              </div>

              {!useDefaultPayment && (
                <div className="flex flex-col sm:flex-row gap-3 items-start">
                  <div className="w-24 h-24 rounded-xl border border-slate-200 bg-[#F8FAFC] flex items-center justify-center shrink-0 overflow-hidden p-1.5">
                    {isValidSafeImageUrl(effectiveQr) ? (
                      <img
                        src={effectiveQr}
                        alt="Custom order QR"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <QrCode className="w-7 h-7 text-slate-400" />
                    )}
                  </div>
                  <div className="flex-1 w-full space-y-2">
                    <input
                      type="text"
                      value={(qrUrl || '').startsWith('data:') ? '' : qrUrl || ''}
                      onChange={(e) => setQrUrl(e.target.value)}
                      placeholder="Custom QR Image URL (optional)"
                      className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs font-mono text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
                    />
                    <div className="flex items-center gap-2">
                      <label className="min-h-[36px] px-3 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        Upload QR
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleQrUpload}
                          className="sr-only"
                        />
                      </label>
                      {qrUrl && (
                        <button
                          type="button"
                          onClick={() => setQrUrl('')}
                          className="min-h-[36px] px-2.5 rounded-lg bg-red-50 text-red-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Payout Preview & Publish CTA */}
          <div className="lg:col-span-5 flex flex-col justify-between rounded-2xl bg-[#0F172A] text-white p-5 space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-blue-200">
                <span>Order Pool Preview</span>
                <span className="px-2 py-0.5 rounded bg-[#10B981]/20 border border-[#10B981]/40 text-emerald-300 font-semibold tabular-nums">
                  {commissionRate}% Commission
                </span>
              </div>

              <div className="space-y-2 pt-2 border-t border-white/10 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Order Amount</span>
                  <span className="font-mono font-bold tabular-nums">{formatINR(amount)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Commission Profit</span>
                  <span className="font-mono font-bold tabular-nums text-[#10B981]">
                    +{formatINR(commissionAmount)}
                  </span>
                </div>
                <div className="pt-2 border-t border-white/10 flex items-center justify-between text-base font-bold">
                  <span>Total Return</span>
                  <span className="font-mono tabular-nums text-emerald-300">
                    {formatINR(totalReturn)}
                  </span>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={posting}
              className="w-full min-h-[48px] rounded-xl bg-[#1E40AF] hover:bg-blue-600 disabled:opacity-60 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {posting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Publishing Order...
                </>
              ) : (
                <>
                  <PlusCircle className="w-4 h-4" />
                  Publish to Market Pool
                </>
              )}
            </button>
          </div>
        </div>
      </form>

      {/* Market Orders Pool Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#0F172A]">
              All Market Orders (Live, Locked &amp; Past)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {
                safeMarketOrders.filter((m) => m.status === 'active' || m.status === 'available')
                  .length
              }{' '}
              active ·{' '}
              {
                safeMarketOrders.filter(
                  (m) =>
                    m.status === 'locked' ||
                    m.status === 'pending_payment' ||
                    m.status === 'claimed'
                ).length
              }{' '}
              locked ·{' '}
              {safeMarketOrders.filter((m) => m.status === 'payment_submitted').length} paid ·{' '}
              {safeMarketOrders.filter((m) => m.status === 'under_appeal').length} under appeal ·{' '}
              {safeMarketOrders.filter((m) => m.status === 'completed').length} completed ·{' '}
              {
                safeMarketOrders.filter(
                  (m) => m.status === 'cancelled' || m.status === 'cancelled_by_admin'
                ).length
              }{' '}
              cancelled
            </p>
          </div>

          <div className="inline-flex flex-wrap p-1 bg-slate-100 rounded-xl">
            {(
              [
                'all',
                'active',
                'locked',
                'payment_submitted',
                'under_appeal',
                'completed',
                'cancelled',
              ] as const
            ).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold capitalize transition-colors cursor-pointer whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-white text-[#0F172A] shadow-2xs'
                    : 'text-slate-600 hover:text-[#0F172A]'
                }`}
              >
                {st.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="px-5 py-12 text-center text-sm text-slate-500">
            No market orders in this state. Use the form above or Quick Seed 5 Demo Orders to
            populate the pool.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3 px-4">Order ID &amp; Created</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4 text-right">Commission</th>
                  <th className="py-3 px-4 text-right">Total Return</th>
                  <th className="py-3 px-4">UPI / Seller</th>
                  <th className="py-3 px-4">Claimed By</th>
                  <th className="py-3 px-4 text-right">Pool Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((item) => {
                  const isCancelling = busyCancelId === item.id;
                  const isDeleting = busyDeleteId === item.id;
                  const isConfirmingDelete = confirmDeleteId === item.id;
                  const canCancel =
                    item.status !== 'completed' &&
                    item.status !== 'cancelled' &&
                    item.status !== 'cancelled_by_admin';

                  return (
                    <tr key={item.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <p className="font-mono text-xs font-semibold text-[#0F172A]">{item.id}</p>
                        <p className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                          {formatDateTime(item.createdAt)}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-right font-bold font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
                        {formatINR(item.amount)}
                      </td>
                      <td className="py-3 px-4 text-right font-semibold font-mono tabular-nums text-[#10B981] whitespace-nowrap">
                        +{formatINR(item.commissionAmount)} ({item.commissionRate}%)
                      </td>
                      <td className="py-3 px-4 text-right font-bold font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
                        {formatINR(item.totalReturn)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <p className="font-mono text-xs text-slate-700">{item.upiId}</p>
                        {item.sellerName ? (
                          <p className="text-[11px] font-medium text-[#1E40AF] mt-0.5">
                            Seller: {item.sellerName}
                          </p>
                        ) : (
                          <p className="text-[11px] text-slate-400 mt-0.5">Admin / Demo Order</p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        {item.claimedByName ? (
                          <div>
                            <p className="font-semibold text-[#0F172A]">{item.claimedByName}</p>
                            {item.utrNumber && (
                              <p className="font-mono text-[11px] text-slate-500">
                                UTR: {item.utrNumber}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">Open in pool</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {(item.status === 'active' || item.status === 'available') && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-[#1E40AF] border border-blue-200">
                            <Store className="w-3 h-3" />
                            Active
                          </span>
                        )}
                        {(item.status === 'locked' ||
                          item.status === 'pending_payment' ||
                          item.status === 'claimed') && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                            <Clock className="w-3 h-3 text-amber-600" />
                            Locked
                          </span>
                        )}
                        {item.status === 'payment_submitted' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-[#1E40AF] border border-indigo-200">
                            <Clock className="w-3 h-3 text-[#1E40AF]" />
                            Payment Submitted
                          </span>
                        )}
                        {item.status === 'under_appeal' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                            Under Appeal
                          </span>
                        )}
                        {item.status === 'completed' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3 text-[#10B981]" />
                            Completed
                          </span>
                        )}
                        {item.status === 'cancelled' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                            Cancelled
                          </span>
                        )}
                        {item.status === 'cancelled_by_admin' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                            Cancelled by Admin
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={!canCancel || isCancelling || isDeleting}
                            onClick={() => handleCancelOrder(item)}
                            title={
                              canCancel
                                ? item.sellerUid
                                  ? 'Cancel order and refund held balance back to Seller'
                                  : 'Cancel demo/admin order and remove from pool'
                                : 'Only open, locked, paid, or appealed orders can be cancelled'
                            }
                            className="min-h-[34px] px-2.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-40 disabled:cursor-not-allowed text-amber-900 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                          >
                            {isCancelling ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                Cancelling...
                              </>
                            ) : (
                              <>
                                <XCircle className="w-3.5 h-3.5" />
                                Cancel Order (Refund Balance)
                              </>
                            )}
                          </button>

                          {isConfirmingDelete ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => handleDeleteOrder(item)}
                                className="min-h-[34px] px-2.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              >
                                {isDeleting ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    Deleting...
                                  </>
                                ) : (
                                  'Confirm Delete'
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => setConfirmDeleteId(null)}
                                className="min-h-[34px] px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                              >
                                Keep
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isCancelling || isDeleting}
                              onClick={() => setConfirmDeleteId(item.id)}
                              title="Permanently delete order record without modifying balances"
                              className="min-h-[34px] px-2.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 disabled:opacity-40 text-red-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Delete Order (Demo Cleanup)
                            </button>
                          )}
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
    </div>
  );
}
