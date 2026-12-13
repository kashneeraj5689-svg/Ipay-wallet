import React, { useEffect, useState } from 'react';
import { Loader2, QrCode, Save, ShieldAlert, Trash2, Upload } from 'lucide-react';
import type { UsdtDepositConfig, UserRole } from '../../types/ipay';
import { updateUsdtDepositConfig } from '../../lib/database';
import { compressImageToBase64, isValidSafeImageUrl } from '../../lib/utils';
import { useToast } from '../Toast';

interface AdminUsdtSettingsProps {
  config: UsdtDepositConfig;
  actorRole?: UserRole;
  onUpdated: (next: UsdtDepositConfig) => void;
}

export function AdminUsdtSettings({
  config,
  actorRole,
  onUpdated,
}: AdminUsdtSettingsProps) {
  const { showToast } = useToast();
  const [trc20Address, setTrc20Address] = useState(config.trc20Address);
  const [trc20QrUrl, setTrc20QrUrl] = useState(config.trc20QrUrl);
  const [bep20Address, setBep20Address] = useState(config.bep20Address);
  const [bep20QrUrl, setBep20QrUrl] = useState(config.bep20QrUrl);
  const [rateInr, setRateInr] = useState(String(config.rateInr || 117));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setTrc20Address(config.trc20Address);
    setTrc20QrUrl(config.trc20QrUrl);
    setBep20Address(config.bep20Address);
    setBep20QrUrl(config.bep20QrUrl);
    setRateInr(String(config.rateInr || 117));
  }, [config]);

  if (actorRole !== 'admin') {
    return (
      <div className="bg-white rounded-2xl border border-red-200 p-8 text-center space-y-2 max-w-xl">
        <ShieldAlert className="w-8 h-8 text-red-600 mx-auto" />
        <h2 className="text-base font-bold text-[#0F172A]">Admin Access Required</h2>
        <p className="text-xs text-slate-500">
          USDT wallet addresses and QR settings can only be modified by an administrator.
        </p>
      </div>
    );
  }

  const handleQrUpload =
    (target: 'trc20' | 'bep20') => async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const base64 = await compressImageToBase64(file, 640, 0.78);
        if (target === 'trc20') {
          setTrc20QrUrl(base64);
        } else {
          setBep20QrUrl(base64);
        }
        showToast(`${target.toUpperCase()} QR image ready to save`, 'info');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to load QR image.', 'error');
      }
    };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedRate = Number(rateInr);

    if (trc20Address.trim().length < 10) {
      showToast('Please enter a valid TRON (TRC20) wallet address.', 'error');
      return;
    }
    if (bep20Address.trim().length < 10) {
      showToast('Please enter a valid BNB Smart Chain (BEP20) wallet address.', 'error');
      return;
    }
    if (!Number.isFinite(parsedRate) || parsedRate < 50 || parsedRate > 500) {
      showToast('USDT conversion rate must be between ₹50 and ₹500.', 'error');
      return;
    }

    setSaving(true);
    try {
      const updated = await updateUsdtDepositConfig(
        {
          trc20Address: trc20Address.trim(),
          trc20QrUrl: trc20QrUrl.trim(),
          bep20Address: bep20Address.trim(),
          bep20QrUrl: bep20QrUrl.trim(),
          rateInr: parsedRate,
        },
        actorRole
      );
      onUpdated(updated);
      showToast('USDT deposit addresses, QR codes, and live rate updated!', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save USDT settings.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 max-w-4xl">
      <div>
        <h1 className="text-xl font-bold text-[#0F172A]">USDT Settings</h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Manage TRC20 &amp; BEP20 receiving wallet addresses, QR codes, and live INR conversion rate.
          Changes reflect immediately for all users on Deposit &rarr; USDT.
        </p>
      </div>

      <form onSubmit={handleSave} className="space-y-5">
        {/* Conversion Rate Card */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[#0F172A]">USDT Conversion Rate</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live rate used to calculate INR balance credited on USDT deposits (default 117 INR)
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs font-semibold text-slate-600">1 USDT =</span>
              <input
                type="number"
                step="0.01"
                min="50"
                max="500"
                required
                value={rateInr}
                onChange={(e) => setRateInr(e.target.value)}
                className="w-28 min-h-[42px] px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-sm font-mono font-bold text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
              />
              <span className="text-xs font-bold text-slate-700">INR</span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* TRON TRC20 Card */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#0F172A]">TRON (TRC20) Deposit Wallet</h2>
              <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
                TRC20
              </span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                TRC20 Wallet Address
              </label>
              <input
                type="text"
                required
                value={trc20Address}
                onChange={(e) => setTrc20Address(e.target.value)}
                placeholder="T..."
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs font-mono text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
              />
            </div>

            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <label className="block text-xs font-semibold text-slate-700">
                TRC20 QR Code Image
              </label>
              <div className="flex items-start gap-4">
                <div className="w-28 h-28 rounded-xl border border-slate-200 bg-[#F8FAFC] flex items-center justify-center shrink-0 overflow-hidden p-1.5">
                  {isValidSafeImageUrl(trc20QrUrl) ? (
                    <img
                      src={trc20QrUrl}
                      alt="TRC20 QR preview"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="text-center text-slate-400">
                      <QrCode className="w-6 h-6 mx-auto mb-1" />
                      <span className="text-[10px]">Auto QR</span>
                    </div>
                  )}
                </div>

                <div className="flex-1 space-y-2 min-w-0">
                  <input
                    type="text"
                    value={trc20QrUrl.startsWith('data:') ? '' : trc20QrUrl}
                    onChange={(e) => setTrc20QrUrl(e.target.value)}
                    placeholder="https://... or upload QR"
                    className="w-full min-h-[38px] px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs font-mono text-[#0F172A] focus:outline-none focus:border-[#1E40AF]"
                  />
                  <div className="flex flex-wrap gap-2">
                    <label className="min-h-[36px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#0F172A] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      Upload QR
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleQrUpload('trc20')}
                        className="sr-only"
                      />
                    </label>
                    {trc20QrUrl && (
                      <button
                        type="button"
                        onClick={() => setTrc20QrUrl('')}
                        className="min-h-[36px] px-3 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* BNB Smart Chain BEP20 Card */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#0F172A]">BNB Smart Chain (BEP20) Wallet</h2>
              <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-[#1E40AF] text-[11px] font-bold">
                BEP20
              </span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                BEP20 Wallet Address
              </label>
              <input
                type="text"
                required
                value={bep20Address}
                onChange={(e) => setBep20Address(e.target.value)}
                placeholder="0x..."
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs font-mono text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 focus:border-[#1E40AF] focus:bg-white"
              />
            </div>

            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <label className="block text-xs font-semibold text-slate-700">
                BEP20 QR Code Image
              </label>
              <div className="flex items-start gap-4">
                <div className="w-28 h-28 rounded-xl border border-slate-200 bg-[#F8FAFC] flex items-center justify-center shrink-0 overflow-hidden p-1.5">
                  {isValidSafeImageUrl(bep20QrUrl) ? (
                    <img
                      src={bep20QrUrl}
                      alt="BEP20 QR preview"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="text-center text-slate-400">
                      <QrCode className="w-6 h-6 mx-auto mb-1" />
                      <span className="text-[10px]">Auto QR</span>
                    </div>
                  )}
                </div>

                <div className="flex-1 space-y-2 min-w-0">
                  <input
                    type="text"
                    value={bep20QrUrl.startsWith('data:') ? '' : bep20QrUrl}
                    onChange={(e) => setBep20QrUrl(e.target.value)}
                    placeholder="https://... or upload QR"
                    className="w-full min-h-[38px] px-3 rounded-xl border border-slate-200 bg-[#F8FAFC] text-xs font-mono text-[#0F172A] focus:outline-none focus:border-[#1E40AF]"
                  />
                  <div className="flex flex-wrap gap-2">
                    <label className="min-h-[36px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#0F172A] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      Upload QR
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleQrUpload('bep20')}
                        className="sr-only"
                      />
                    </label>
                    {bep20QrUrl && (
                      <button
                        type="button"
                        onClick={() => setBep20QrUrl('')}
                        className="min-h-[36px] px-3 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="min-h-[46px] px-6 rounded-xl bg-[#1E40AF] hover:bg-[#1E3A8A] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            {saving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Saving USDT Settings...
              </>
            ) : (
              <>
                <Save className="w-4 h-4" />
                Save USDT Settings
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
