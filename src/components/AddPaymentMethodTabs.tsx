import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Landmark,
  Loader2,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  BankAccount,
  UpiProviderId,
  UserPaymentMethods,
} from '../types/ipay';
import { addBankPaymentMethod, addUpiPaymentMethod } from '../lib/database';
import { compressImageToBase64 } from '../lib/utils';
import { useToast } from './Toast';

export const UPI_APP_OPTIONS: {
  id: UpiProviderId;
  name: string;
  shortLabel: string;
  badgeBg: string;
  handle: string;
}[] = [
  { id: 'phonepe', name: 'PhonePe', shortLabel: 'Pe', badgeBg: 'bg-[#5F259F] text-white', handle: '@ybl' },
  { id: 'paytm', name: 'Paytm', shortLabel: 'Py', badgeBg: 'bg-[#002970] text-white', handle: '@ptsbi' },
  { id: 'mobikwik', name: 'MobiKwik', shortLabel: 'MK', badgeBg: 'bg-[#0072BC] text-white', handle: '@ikwik' },
  { id: 'fampay', name: 'FamPay', shortLabel: 'FM', badgeBg: 'bg-[#F59E0B] text-[#0B0D10]', handle: '@fam' },
  { id: 'supermoney', name: 'Super.money', shortLabel: 'SM', badgeBg: 'bg-[#6366F1] text-white', handle: '@supermoney' },
  { id: 'freecharge', name: 'Freecharge', shortLabel: 'FC', badgeBg: 'bg-[#E3682B] text-white', handle: '@freecharge' },
  { id: 'navi', name: 'Navi', shortLabel: 'NV', badgeBg: 'bg-emerald-500 text-[#0B0D10]', handle: '@naviaxis' },
  { id: 'airtel', name: 'Airtel Pay', shortLabel: 'AT', badgeBg: 'bg-[#E40000] text-white', handle: '@airtel' },
  { id: 'gpay', name: 'Google Pay', shortLabel: 'G', badgeBg: 'bg-[#1A73E8] text-white', handle: '@okicici' },
];

const POPULAR_BANKS = [
  'State Bank of India (SBI)',
  'HDFC Bank',
  'ICICI Bank',
  'Axis Bank',
  'Kotak Mahindra Bank',
  'Fino Payments Bank',
  'Airtel Payments Bank',
  'Punjab National Bank (PNB)',
  'Bank of Baroda',
  'Paytm Payments Bank',
];

interface AddPaymentMethodTabsProps {
  uid: string;
  defaultHolderName: string;
  initialTab?: 'upi' | 'bank';
  onAdded: (result: {
    methods: UserPaymentMethods;
    bankAccount: BankAccount;
    sellingEnabled: boolean;
  }) => void;
}

export function AddPaymentMethodTabs({
  uid,
  defaultHolderName,
  initialTab = 'upi',
  onAdded,
}: AddPaymentMethodTabsProps) {
  const { showToast } = useToast();
  const [activeFormTab, setActiveFormTab] = useState<'upi' | 'bank'>(initialTab);

  // ==================== Form 1: Add UPI State ====================
  const [upiApp, setUpiApp] = useState<UpiProviderId>('phonepe');
  const [upiDropdownOpen, setUpiDropdownOpen] = useState(false);
  const upiDropdownRef = useRef<HTMLDivElement | null>(null);
  const [upiHolderName, setUpiHolderName] = useState(defaultHolderName);
  const [upiId, setUpiId] = useState('');
  const [qrBase64, setQrBase64] = useState('');
  const [compressingQr, setCompressingQr] = useState(false);
  const [submittingUpi, setSubmittingUpi] = useState(false);
  const [upiError, setUpiError] = useState('');

  useEffect(() => {
    if (!upiDropdownOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (upiDropdownRef.current && !upiDropdownRef.current.contains(e.target as Node)) {
        setUpiDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [upiDropdownOpen]);

  const selectedUpiOption =
    UPI_APP_OPTIONS.find((opt) => opt.id === upiApp) || UPI_APP_OPTIONS[0];

  // ==================== Form 2: Add Bank State ====================
  const [bankHolderName, setBankHolderName] = useState(defaultHolderName);
  const [bankPreset, setBankPreset] = useState<string>('State Bank of India (SBI)');
  const [customBankName, setCustomBankName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [confirmAccountNumber, setConfirmAccountNumber] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [submittingBank, setSubmittingBank] = useState(false);
  const [bankError, setBankError] = useState('');

  const handleQrUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCompressingQr(true);
    setUpiError('');
    try {
      const compressed = await compressImageToBase64(file, 600, 0.7);
      setQrBase64(compressed);
      showToast('UPI QR image attached', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to compress QR image.';
      setUpiError(msg);
      showToast(msg, 'error');
    } finally {
      setCompressingQr(false);
    }
  };

  const handleSubmitUpi = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpiError('');
    const cleanUpi = upiId.trim();
    const cleanHolder = upiHolderName.trim();

    if (cleanHolder.length < 2) {
      setUpiError('Please enter a valid UPI Holder Name.');
      return;
    }
    if (!cleanUpi || !cleanUpi.includes('@') || /\s/.test(cleanUpi)) {
      setUpiError('Please enter a valid UPI ID containing "@" (e.g. name@ybl or number@paytm).');
      return;
    }

    setSubmittingUpi(true);
    try {
      const res = await addUpiPaymentMethod(uid, {
        upiApp,
        holderName: cleanHolder,
        upiId: cleanUpi,
        qrBase64,
      });
      onAdded({
        methods: res.methods,
        bankAccount: res.bankAccount,
        sellingEnabled: true,
      });
      setUpiId('');
      setQrBase64('');
      showToast(`UPI ID ${cleanUpi} added successfully!`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save UPI details.';
      setUpiError(msg);
      showToast(msg, 'error');
    } finally {
      setSubmittingUpi(false);
    }
  };

  const resolvedBankName = bankPreset === 'OTHER' ? customBankName.trim() : bankPreset;
  const accountMismatch =
    accountNumber.length > 0 &&
    confirmAccountNumber.length > 0 &&
    accountNumber !== confirmAccountNumber;
  const accountsMatched =
    accountNumber.length >= 9 &&
    confirmAccountNumber.length >= 9 &&
    accountNumber === confirmAccountNumber;
  const ifscValid = /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc);

  const handleSubmitBank = async (e: React.FormEvent) => {
    e.preventDefault();
    setBankError('');

    if (bankHolderName.trim().length < 2) {
      setBankError('Please enter the Account Holder Name.');
      return;
    }
    if (resolvedBankName.length < 2) {
      setBankError('Please select or enter a Bank Name.');
      return;
    }
    if (!/^\d{9,18}$/.test(accountNumber)) {
      setBankError('Bank Account Number must be 9 to 18 digits.');
      return;
    }
    if (accountNumber !== confirmAccountNumber) {
      setBankError('Bank Account Number and Confirm Account Number must match.');
      return;
    }
    if (!ifscValid) {
      setBankError('IFSC Code must be 11 characters (e.g. HDFC0001234).');
      return;
    }

    setSubmittingBank(true);
    try {
      const res = await addBankPaymentMethod(uid, {
        accountHolder: bankHolderName.trim(),
        bankName: resolvedBankName,
        accountNumber,
        confirmAccountNumber,
        ifsc,
      });
      onAdded({
        methods: res.methods,
        bankAccount: res.bankAccount,
        sellingEnabled: true,
      });
      setAccountNumber('');
      setConfirmAccountNumber('');
      setIfsc('');
      showToast(`Bank account (${resolvedBankName}) added successfully!`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save bank details.';
      setBankError(msg);
      showToast(msg, 'error');
    } finally {
      setSubmittingBank(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top 2 Toggle Tabs: [ Add UPI ] | [ Add Bank ] */}
      <div className="grid grid-cols-2 gap-1 p-1 rounded-full glass-inset">
        <button
          type="button"
          onClick={() => {
            setActiveFormTab('upi');
            setUpiError('');
          }}
          className={`min-h-[40px] rounded-full text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
            activeFormTab === 'upi'
              ? 'gold-pill-active'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Smartphone className="w-3.5 h-3.5" />
          Add UPI
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveFormTab('bank');
            setBankError('');
          }}
          className={`min-h-[40px] rounded-full text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
            activeFormTab === 'bank'
              ? 'gold-pill-active'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Landmark className="w-3.5 h-3.5" />
          Add Bank
        </button>
      </div>

      {activeFormTab === 'upi' ? (
        /* ==================== FORM 1: ADD UPI ==================== */
        <form onSubmit={handleSubmitUpi} className="space-y-3.5">
          <div ref={upiDropdownRef} className="relative">
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Select UPI App
            </label>
            <button
              type="button"
              onClick={() => setUpiDropdownOpen((prev) => !prev)}
              aria-haspopup="listbox"
              aria-expanded={upiDropdownOpen}
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-[#D4AF37]/25 bg-[#0B0D10]/85 hover:border-[#D4AF37]/60 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-sm font-bold text-white truncate">
                  {selectedUpiOption.name}
                </span>
                <span className="text-xs font-mono text-[#F3E5AB]/80 shrink-0">
                  {selectedUpiOption.handle}
                </span>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-[#F3E5AB] shrink-0 transition-transform ${
                  upiDropdownOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {upiDropdownOpen && (
              <div
                role="listbox"
                aria-label="UPI Platforms"
                className="absolute left-0 right-0 mt-1.5 z-30 rounded-2xl border border-[#D4AF37]/35 bg-[#101319]/95 backdrop-blur-xl shadow-[0_14px_34px_rgba(0,0,0,0.75)] max-h-52 overflow-y-auto py-1.5 divide-y divide-white/5"
              >
                {UPI_APP_OPTIONS.map((app) => {
                  const selected = upiApp === app.id;
                  return (
                    <button
                      key={app.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        setUpiApp(app.id);
                        setUpiDropdownOpen(false);
                      }}
                      className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[#D4AF37]/15 text-[#F3E5AB]'
                          : 'text-slate-200 hover:bg-white/5'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0 flex-1">
                        <span className="text-sm font-semibold truncate">{app.name}</span>
                        <span className="text-[11px] font-mono text-slate-400 shrink-0">
                          {app.handle}
                        </span>
                      </div>
                      {selected && <Check className="w-4 h-4 text-[#D4AF37] shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              UPI Holder Name
            </label>
            <input
              type="text"
              required
              value={upiHolderName}
              onChange={(e) => setUpiHolderName(e.target.value)}
              placeholder="e.g. Rahul Sharma"
              className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">UPI ID</label>
            <input
              type="text"
              required
              value={upiId}
              onChange={(e) => {
                setUpiId(e.target.value.trim());
                if (upiError) setUpiError('');
              }}
              placeholder="name@ybl or 9876543210@paytm"
              className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm font-mono text-white placeholder:font-sans placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Upload UPI QR Code <span className="font-normal text-slate-400">(Optional)</span>
            </label>
            {qrBase64 ? (
              <div className="rounded-xl glass-inset p-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <img
                    src={qrBase64}
                    alt="Uploaded UPI QR"
                    className="w-12 h-12 rounded-lg bg-white object-contain p-0.5"
                  />
                  <span className="text-xs font-semibold text-emerald-400">QR Code Attached</span>
                </div>
                <button
                  type="button"
                  onClick={() => setQrBase64('')}
                  className="text-xs font-semibold text-rose-400 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove
                </button>
              </div>
            ) : (
              <label className="flex items-center justify-center gap-2 min-h-[46px] rounded-xl border border-dashed border-[#D4AF37]/30 glass-inset hover:border-[#D4AF37] text-xs font-semibold text-slate-300 cursor-pointer px-3">
                {compressingQr ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#F3E5AB]" />
                ) : (
                  <Upload className="w-4 h-4 text-[#F3E5AB]" />
                )}
                <span>{compressingQr ? 'Compressing QR...' : 'Upload UPI QR Code Image'}</span>
                <input type="file" accept="image/*" onChange={handleQrUpload} className="sr-only" />
              </label>
            )}
          </div>

          {upiError && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-400/40 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-300 font-semibold">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{upiError}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submittingUpi || compressingQr}
            className="w-full min-h-[46px] rounded-full gold-btn disabled:opacity-50 text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer"
          >
            {submittingUpi ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Submitting UPI...
              </>
            ) : (
              'Submit UPI Details'
            )}
          </button>
        </form>
      ) : (
        /* ==================== FORM 2: ADD BANK ACCOUNT ==================== */
        <form onSubmit={handleSubmitBank} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Account Holder Name
            </label>
            <input
              type="text"
              required
              value={bankHolderName}
              onChange={(e) => setBankHolderName(e.target.value)}
              placeholder="As per bank passbook"
              className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">Bank Name</label>
            <select
              value={bankPreset}
              onChange={(e) => setBankPreset(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm text-white focus:outline-none focus:border-[#D4AF37] cursor-pointer"
            >
              {POPULAR_BANKS.map((bank) => (
                <option key={bank} value={bank}>
                  {bank}
                </option>
              ))}
              <option value="OTHER">Other (Enter Bank Name)</option>
            </select>
            {bankPreset === 'OTHER' && (
              <input
                type="text"
                required
                value={customBankName}
                onChange={(e) => setCustomBankName(e.target.value)}
                placeholder="Enter bank name (e.g. IndusInd Bank)"
                className="mt-2 w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
              />
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Bank Account Number
            </label>
            <input
              type="text"
              inputMode="numeric"
              required
              maxLength={18}
              value={accountNumber}
              onChange={(e) => {
                setAccountNumber(e.target.value.replace(/\D/g, ''));
                if (bankError) setBankError('');
              }}
              placeholder="Enter 9 to 18 digit account number"
              className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm font-mono text-white placeholder:font-sans placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Confirm Account Number
            </label>
            <input
              type="text"
              inputMode="numeric"
              required
              maxLength={18}
              value={confirmAccountNumber}
              onChange={(e) => {
                setConfirmAccountNumber(e.target.value.replace(/\D/g, ''));
                if (bankError) setBankError('');
              }}
              onPaste={(e) => {
                e.preventDefault();
                showToast('Paste is disabled. Re-type account number to confirm.', 'info');
              }}
              placeholder="Re-enter account number carefully"
              className={`w-full min-h-[44px] px-3.5 rounded-xl border text-sm font-mono text-white glass-inset placeholder:font-sans placeholder:text-slate-500 focus:outline-none ${
                accountMismatch
                  ? 'border-rose-400'
                  : accountsMatched
                    ? 'border-emerald-400'
                    : 'focus:border-[#D4AF37]'
              }`}
            />
            {accountMismatch && (
              <p className="text-[11px] font-semibold text-rose-400 mt-1">
                Account numbers do not match.
              </p>
            )}
            {accountsMatched && (
              <p className="text-[11px] font-semibold text-emerald-400 mt-1 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Account numbers match
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">IFSC Code</label>
            <input
              type="text"
              required
              maxLength={11}
              value={ifsc}
              onChange={(e) => {
                setIfsc(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''));
                if (bankError) setBankError('');
              }}
              placeholder="HDFC0001234 (11 characters)"
              className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm font-mono uppercase text-white placeholder:font-sans placeholder:normal-case placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
            />
            {ifsc.length > 0 && !ifscValid && (
              <p className="text-[11px] text-slate-400 mt-1 tabular-nums">
                {ifsc.length}/11 characters (e.g. SBIN0001234)
              </p>
            )}
          </div>

          {bankError && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-400/40 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-300 font-semibold">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{bankError}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submittingBank || accountMismatch}
            className="w-full min-h-[46px] rounded-full gold-btn disabled:opacity-50 text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer"
          >
            {submittingBank ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Submitting Bank Details...
              </>
            ) : (
              'Submit Bank Details'
            )}
          </button>
        </form>
      )}
    </div>
  );
}
