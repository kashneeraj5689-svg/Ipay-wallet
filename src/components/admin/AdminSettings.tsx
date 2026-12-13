import React, { useEffect, useState } from 'react';
import { Save, Upload, Loader2, QrCode, Trash2 } from 'lucide-react';
import type { AppSettings } from '../../types/ipay';
import { updateSettings } from '../../lib/database';
import { compressImageToBase64, isValidSafeImageUrl } from '../../lib/utils';
import { useToast } from '../Toast';

interface AdminSettingsProps {
  settings: AppSettings;
  onUpdated: (next: AppSettings) => void;
}

export function AdminSettings({ settings, onUpdated }: AdminSettingsProps) {
  const { showToast } = useToast();
  const [commissionPercent, setCommissionPercent] = useState(
    String(settings?.commissionPercent ?? 2)
  );
  const [usdtRateInr, setUsdtRateInr] = useState(
    String(settings?.usdtRateInr ?? 117)
  );
  const [usdtTrc20Address, setUsdtTrc20Address] = useState(
    settings?.usdtTrc20Address || 'TX8k9QwR4vN2mP7sL5jK8yF3dH6cB9aE4xZ'
  );
  const [usdtBep20Address, setUsdtBep20Address] = useState(
    settings?.usdtBep20Address || '0x742d35Cc6634C0532925a3b844Bc454e4438f44e'
  );
  const [adminUpiId, setAdminUpiId] = useState(settings?.adminUpiId || '');
  const [minOrderAmount, setMinOrderAmount] = useState(String(settings?.minOrderAmount ?? 300));
  const [maxOrderAmount, setMaxOrderAmount] = useState(String(settings?.maxOrderAmount ?? 100000));
  const [adminQrUrl, setAdminQrUrl] = useState(settings?.adminQrUrl || '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setCommissionPercent(String(settings?.commissionPercent ?? 2));
    setUsdtRateInr(String(settings?.usdtRateInr ?? 117));
    setUsdtTrc20Address(settings?.usdtTrc20Address || 'TX8k9QwR4vN2mP7sL5jK8yF3dH6cB9aE4xZ');
    setUsdtBep20Address(
      settings?.usdtBep20Address || '0x742d35Cc6634C0532925a3b844Bc454e4438f44e'
    );
    setAdminUpiId(settings?.adminUpiId || '');
    setMinOrderAmount(String(settings?.minOrderAmount ?? 300));
    setMaxOrderAmount(String(settings?.maxOrderAmount ?? 100000));
    setAdminQrUrl(settings?.adminQrUrl || '');
  }, [settings]);

  const handleQrUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const base64 = await compressImageToBase64(file, 600, 0.75);
      setAdminQrUrl(base64);
      showToast('QR code image ready to save', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load QR image.', 'error');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const rate = Number(commissionPercent);
    const usdtRate = Number(usdtRateInr);
    const min = Number(minOrderAmount);
    const max = Number(maxOrderAmount);

    if (!Number.isFinite(rate) || rate < 0 || rate > 50) {
      showToast('Commission percentage must be between 0 and 50%.', 'error');
      return;
    }
    if (!Number.isFinite(usdtRate) || usdtRate < 50 || usdtRate > 500) {
      showToast('USDT / INR rate must be between ₹50 and ₹500.', 'error');
      return;
    }
    if (!adminUpiId.trim() || !adminUpiId.includes('@')) {
      showToast('Please enter a valid Admin UPI ID.', 'error');
      return;
    }
    if (!Number.isFinite(min) || min < 100 || !Number.isFinite(max) || max <= min) {
      showToast('Max order amount must be greater than min order amount.', 'error');
      return;
    }

    setSaving(true);
    try {
      const updated = await updateSettings({
        commissionPercent: rate,
        usdtRateInr: usdtRate,
        usdtTrc20Address: usdtTrc20Address.trim(),
        usdtBep20Address: usdtBep20Address.trim(),
        adminUpiId: adminUpiId.trim(),
        adminQrUrl: adminQrUrl.trim(),
        minOrderAmount: min,
        maxOrderAmount: max,
      });
      onUpdated(updated);
      showToast('Application settings updated!', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save settings.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 max-w-3xl">
      <div>
        <h1 className="text-xl font-bold text-[#0F172A]">App Settings</h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Configure commission rate, merchant UPI settlement ID, order limits, and QR code
        </p>
      </div>

      <form
        onSubmit={handleSave}
        className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Commission Percentage (%)
            </label>
            <input
              type="number"
              step="0.1"
              min="0"
              max="50"
              required
              value={commissionPercent}
              onChange={(e) => setCommissionPercent(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-sm font-mono font-bold text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Live USDT / INR Rate (₹)
            </label>
            <input
              type="number"
              step="0.01"
              min="50"
              max="500"
              required
              value={usdtRateInr}
              onChange={(e) => setUsdtRateInr(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-sm font-mono font-bold text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Admin UPI ID
            </label>
            <input
              type="text"
              required
              value={adminUpiId}
              onChange={(e) => setAdminUpiId(e.target.value)}
              placeholder="merchant@upi"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-sm font-mono text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Minimum Order Amount (INR)
            </label>
            <input
              type="number"
              min="100"
              required
              value={minOrderAmount}
              onChange={(e) => setMinOrderAmount(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Maximum Order Amount (INR)
            </label>
            <input
              type="number"
              min="500"
              required
              value={maxOrderAmount}
              onChange={(e) => setMaxOrderAmount(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              USDT TRC-20 Deposit Address
            </label>
            <input
              type="text"
              required
              value={usdtTrc20Address}
              onChange={(e) => setUsdtTrc20Address(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs font-mono text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              USDT BEP-20 Deposit Address
            </label>
            <input
              type="text"
              required
              value={usdtBep20Address}
              onChange={(e) => setUsdtBep20Address(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs font-mono text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
            />
          </div>
        </div>

        {/* Admin QR Code */}
        <div className="pt-2 border-t border-slate-100 space-y-3">
          <label className="block text-xs font-semibold text-slate-700">
            Admin QR Code Image (Upload or Paste Image URL)
          </label>
          <div className="flex flex-col sm:flex-row gap-4 items-start">
            <div className="w-36 h-36 rounded-2xl border border-slate-200 bg-[#F8FAFC] flex items-center justify-center shrink-0 overflow-hidden p-2">
              {isValidSafeImageUrl(adminQrUrl) ? (
                <img
                  src={adminQrUrl}
                  alt="Admin UPI QR preview"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="text-center text-slate-400">
                  <QrCode className="w-8 h-8 mx-auto mb-1" />
                  <span className="text-[11px]">No QR Set</span>
                </div>
              )}
            </div>

            <div className="flex-1 w-full space-y-3">
              <input
                type="text"
                value={(adminQrUrl || '').startsWith('data:') ? '' : adminQrUrl || ''}
                onChange={(e) => setAdminQrUrl(e.target.value)}
                placeholder="https://... or upload QR image below"
                className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs font-mono text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
              />

              <div className="flex flex-wrap items-center gap-2">
                <label className="min-h-[40px] px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#0F172A] text-xs font-semibold inline-flex items-center gap-2 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  Upload QR Image
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleQrUpload}
                    className="sr-only"
                  />
                </label>

                {adminQrUrl && (
                  <button
                    type="button"
                    onClick={() => setAdminQrUrl('')}
                    className="min-h-[40px] px-3 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear QR
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="pt-2 flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="min-h-[46px] px-6 rounded-xl bg-[#1E40AF] hover:bg-[#1E3A8A] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            {saving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Saving Settings...
              </>
            ) : (
              <>
                <Save className="w-4 h-4" />
                Save Changes
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
