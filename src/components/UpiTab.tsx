import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Landmark,
  Loader2,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AppSettings,
  BankAccount,
  MarketOrder,
  OrderRecord,
  UpiProviderId,
  UserPaymentMethods,
  UserRecord,
} from '../types/ipay';
import { addBankPaymentMethod, addUpiPaymentMethod } from '../lib/database';
import { compressImageToBase64 } from '../lib/utils';
import { PaymentMethodCardsList } from './PaymentMethodCardsList';
import { useToast } from './Toast';

interface UpiTabProps {
  user: UserRecord;
  bankAccount?: BankAccount | null;
  paymentMethods: UserPaymentMethods;
  settings?: AppSettings;
  ownActiveMarketOrders?: MarketOrder[];
  sellerOrders?: MarketOrder[];
  releasingOrderId?: string | null;
  cancellingOrderId?: string | null;
  initialSubMode?: { mode: 'receive' | 'send'; nonce: number } | null;
  onUserUpdated: (patch: Partial<UserRecord>) => void;
  onBankUpdated: (account: BankAccount) => void;
  onPaymentMethodsUpdated: (methods: UserPaymentMethods) => void;
  onOrderCreated?: (result: {
    order: OrderRecord;
    marketOrder: MarketOrder;
    newWalletBalance: number;
    newFrozenBalance: number;
  }) => void;
  onReleaseEscrow?: (order: MarketOrder) => void;
  onOpenAppeal?: (order: MarketOrder) => void;
  onCancelOwnOrder?: (marketOrderId: string) => void;
  onPreviewScreenshot: (url: string, subtitle?: string) => void;
  onGoToFullBank?: () => void;
}

const IFSC_BANK_PREFIX_MAP: Record<string, string> = {
  SBIN: 'State Bank of India (SBI)',
  HDFC: 'HDFC Bank',
  ICIC: 'ICICI Bank',
  UTIB: 'Axis Bank',
  KKBK: 'Kotak Mahindra Bank',
  PUNB: 'Punjab National Bank (PNB)',
  BARB: 'Bank of Baroda',
  CNRB: 'Canara Bank',
  UBIN: 'Union Bank of India',
  IDFB: 'IDFC FIRST Bank',
  YESB: 'Yes Bank',
  INDB: 'IndusInd Bank',
  AIRP: 'Airtel Payments Bank',
  FINO: 'Fino Payments Bank',
  PYTM: 'Paytm Payments Bank',
  JIOP: 'Jio Payments Bank',
};

function inferUpiAppFromId(upiId: string): UpiProviderId {
  const lower = upiId.toLowerCase();
  if (lower.includes('@ikwik') || lower.includes('mobikwik')) return 'mobikwik';
  if (lower.includes('@fam') || lower.includes('fampay')) return 'fampay';
  if (lower.includes('@super') || lower.includes('supermoney')) return 'supermoney';
  if (lower.includes('@freecharge')) return 'freecharge';
  if (lower.includes('@navi')) return 'navi';
  if (lower.includes('@airtel')) return 'airtel';
  if (lower.includes('@pt') || lower.includes('@paytm')) return 'paytm';
  if (lower.includes('@ok')) return 'gpay';
  return 'phonepe';
}

function inferBankNameFromIfsc(ifsc: string): string {
  const prefix = ifsc.slice(0, 4).toUpperCase();
  if (IFSC_BANK_PREFIX_MAP[prefix]) {
    return IFSC_BANK_PREFIX_MAP[prefix];
  }
  return prefix ? `${prefix} Bank` : 'Bank Account';
}

export function UpiTab({
  user,
  paymentMethods,
  onUserUpdated,
  onBankUpdated,
  onPaymentMethodsUpdated,
  onPreviewScreenshot,
}: UpiTabProps) {
  const { showToast } = useToast();

  const safePaymentMethods: UserPaymentMethods = useMemo(
    () => ({
      upi: Array.isArray(paymentMethods?.upi) ? paymentMethods.upi : [],
      bank: Array.isArray(paymentMethods?.bank) ? paymentMethods.bank : [],
    }),
    [paymentMethods]
  );

  const [accountHolder, setAccountHolder] = useState(user?.name || '');
  const [bankName, setBankName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [upiId, setUpiId] = useState('');
  const [qrBase64, setQrBase64] = useState('');
  const [compressingQr, setCompressingQr] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  const totalSavedCount = safePaymentMethods.upi.length + safePaymentMethods.bank.length;

  const handleQrUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCompressingQr(true);
    setFormError('');
    try {
      const compressed = await compressImageToBase64(file, 600, 0.7);
      setQrBase64(compressed);
      showToast('UPI QR image attached.', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to process QR image.';
      setFormError(msg);
      showToast(msg, 'error');
    } finally {
      setCompressingQr(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    const cleanHolder = accountHolder.trim();
    const cleanBankNameInput = bankName.trim();
    const cleanAccountNumber = accountNumber.replace(/\D/g, '');
    const cleanIfsc = ifsc.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const cleanUpi = upiId.trim();

    const hasBankInput = Boolean(cleanAccountNumber || cleanIfsc || cleanBankNameInput);
    const hasUpiInput = Boolean(cleanUpi);

    if (cleanHolder.length < 2) {
      setFormError('Please enter the Account Holder Name.');
      return;
    }

    if (!hasBankInput && !hasUpiInput) {
      setFormError('Please enter your UPI ID and/or Bank Account details to save.');
      return;
    }

    if (hasBankInput) {
      if (!/^\d{9,18}$/.test(cleanAccountNumber)) {
        setFormError('Account Number must be 9 to 18 digits.');
        return;
      }
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(cleanIfsc)) {
        setFormError('IFSC Code must be 11 characters (e.g. HDFC0001234).');
        return;
      }
    }

    if (hasUpiInput && (!cleanUpi.includes('@') || /\s/.test(cleanUpi))) {
      setFormError('Please enter a valid UPI ID containing "@" (e.g. name@ybl).');
      return;
    }

    setSubmitting(true);
    let savedAny = false;

    try {
      let latestMethods = safePaymentMethods;
      let latestBankAccount: BankAccount | null = null;

      if (hasBankInput) {
        const resolvedBankName =
          cleanBankNameInput.length >= 2
            ? cleanBankNameInput
            : inferBankNameFromIfsc(cleanIfsc);

        const bankRes = await addBankPaymentMethod(user.uid, {
          accountHolder: cleanHolder,
          bankName: resolvedBankName,
          accountNumber: cleanAccountNumber,
          confirmAccountNumber: cleanAccountNumber,
          ifsc: cleanIfsc,
        });
        latestMethods = bankRes.methods;
        latestBankAccount = bankRes.bankAccount;
        savedAny = true;
      }

      if (hasUpiInput) {
        const upiRes = await addUpiPaymentMethod(user.uid, {
          upiApp: inferUpiAppFromId(cleanUpi),
          holderName: cleanHolder,
          upiId: cleanUpi,
          qrBase64,
        });
        latestMethods = upiRes.methods;
        latestBankAccount = upiRes.bankAccount;
        savedAny = true;
      }

      if (savedAny) {
        onPaymentMethodsUpdated(latestMethods);
        if (latestBankAccount) {
          onBankUpdated(latestBankAccount);
        }
        onUserUpdated({ sellingEnabled: true });

        setBankName('');
        setAccountNumber('');
        setIfsc('');
        setUpiId('');
        setQrBase64('');

        const successLabel =
          hasBankInput && hasUpiInput
            ? 'UPI ID and Bank Account saved!'
            : hasUpiInput
              ? `UPI ID ${cleanUpi} saved!`
              : 'Bank Account details saved!';
        showToast(successLabel, 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save payment details.';
      setFormError(msg);
      showToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4 pb-10">
      {/* Screen Header */}
      <div className="pt-1 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-extrabold tracking-tight text-white">Add UPI and Bank</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Add and view your UPI ID and Bank Account details
          </p>
        </div>
        <span className="px-2.5 py-1 rounded-full bg-[#D4AF37]/15 border border-[#D4AF37]/35 text-[#F3E5AB] text-[11px] font-mono font-bold tabular-nums shrink-0">
          {totalSavedCount} saved
        </span>
      </div>

      {/* Security Notice Banner */}
      <div className="rounded-xl glass-card px-3.5 py-2.5 flex items-center gap-2.5 text-xs">
        <ShieldCheck className="w-4 h-4 text-[#F3E5AB] shrink-0" />
        <span className="text-slate-200 font-medium">
          Verify your Account Holder Name, Account Number, IFSC Code, and UPI ID before saving.
        </span>
      </div>

      {/* Single Unified "Add UPI and Bank" Form Card */}
      <section className="glass-card-strong rounded-2xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl gold-logo-badge flex items-center justify-center shrink-0">
            <Landmark className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-extrabold text-white">Add UPI and Bank</h2>
            <p className="text-[11px] text-slate-400">
              Save your UPI ID, Bank Account, or both together
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label
              htmlFor="unified-holder-name"
              className="block text-xs font-semibold text-slate-300 mb-1.5"
            >
              Account Holder Name
            </label>
            <input
              id="unified-holder-name"
              type="text"
              required
              value={accountHolder}
              onChange={(e) => {
                setAccountHolder(e.target.value);
                if (formError) setFormError('');
              }}
              placeholder="e.g. Rahul Sharma"
              className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
            />
          </div>

          <div className="pt-1 border-t border-white/10 space-y-3">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#F3E5AB]">
              <Landmark className="w-3.5 h-3.5" />
              <span>Bank Account Details</span>
            </div>

            <div>
              <label
                htmlFor="unified-bank-name"
                className="block text-xs font-semibold text-slate-300 mb-1.5"
              >
                Bank Name <span className="text-slate-500 font-normal">(optional)</span>
              </label>
              <input
                id="unified-bank-name"
                type="text"
                list="ipay-popular-banks"
                value={bankName}
                onChange={(e) => {
                  setBankName(e.target.value);
                  if (formError) setFormError('');
                }}
                placeholder="e.g. State Bank of India, HDFC Bank"
                className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
              />
              <datalist id="ipay-popular-banks">
                <option value="State Bank of India (SBI)" />
                <option value="HDFC Bank" />
                <option value="ICICI Bank" />
                <option value="Axis Bank" />
                <option value="Kotak Mahindra Bank" />
                <option value="Punjab National Bank (PNB)" />
                <option value="Bank of Baroda" />
                <option value="Airtel Payments Bank" />
                <option value="Fino Payments Bank" />
              </datalist>
            </div>

            <div>
              <label
                htmlFor="unified-account-number"
                className="block text-xs font-semibold text-slate-300 mb-1.5"
              >
                Account Number
              </label>
              <input
                id="unified-account-number"
                type="text"
                inputMode="numeric"
                maxLength={18}
                value={accountNumber}
                onChange={(e) => {
                  setAccountNumber(e.target.value.replace(/\D/g, ''));
                  if (formError) setFormError('');
                }}
                placeholder="Enter 9 to 18 digit account number"
                className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm font-mono text-white placeholder:font-sans placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            <div>
              <label
                htmlFor="unified-ifsc-code"
                className="block text-xs font-semibold text-slate-300 mb-1.5"
              >
                IFSC Code
              </label>
              <input
                id="unified-ifsc-code"
                type="text"
                maxLength={11}
                value={ifsc}
                onChange={(e) => {
                  setIfsc(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''));
                  if (formError) setFormError('');
                }}
                placeholder="e.g. HDFC0001234"
                className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm font-mono uppercase text-white placeholder:normal-case placeholder:font-sans placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
              />
            </div>
          </div>

          <div className="pt-1 border-t border-white/10 space-y-3">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#F3E5AB]">
              <Smartphone className="w-3.5 h-3.5" />
              <span>UPI Details</span>
            </div>

            <div>
              <label
                htmlFor="unified-upi-id"
                className="block text-xs font-semibold text-slate-300 mb-1.5"
              >
                UPI ID
              </label>
              <input
                id="unified-upi-id"
                type="text"
                value={upiId}
                onChange={(e) => {
                  setUpiId(e.target.value.trimStart());
                  if (formError) setFormError('');
                }}
                placeholder="e.g. rahul@ybl or 9876543210@paytm"
                className="w-full min-h-[44px] px-3.5 rounded-xl glass-inset text-sm font-mono text-white placeholder:font-sans placeholder:text-slate-500 focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                UPI QR Code <span className="text-slate-500 font-normal">(optional)</span>
              </label>
              {qrBase64 ? (
                <div className="rounded-xl glass-inset p-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src={qrBase64}
                      alt="UPI QR preview"
                      className="w-12 h-12 rounded-lg object-contain bg-white border border-[#D4AF37]/30 shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-emerald-400 flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        QR Code Attached
                      </p>
                      <p className="text-[11px] text-slate-400">Ready to save with UPI ID</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setQrBase64('')}
                    className="min-h-[34px] px-2.5 rounded-lg bg-rose-500/15 border border-rose-400/35 text-rose-400 text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove
                  </button>
                </div>
              ) : (
                <label className="w-full min-h-[46px] rounded-xl border border-dashed border-[#D4AF37]/30 hover:border-[#D4AF37]/65 glass-inset px-3.5 py-2.5 flex items-center justify-center gap-2 text-xs font-bold text-slate-300 hover:text-white cursor-pointer transition-colors">
                  {compressingQr ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-[#F3E5AB]" />
                      <span>Compressing QR...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4 text-[#F3E5AB]" />
                      <span>Upload UPI QR Image</span>
                    </>
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleQrUpload}
                    className="sr-only"
                  />
                </label>
              )}
            </div>
          </div>

          {formError && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-400/40 px-3.5 py-2.5 flex items-start gap-2 text-xs font-semibold text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{formError}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || compressingQr}
            className="w-full min-h-[46px] rounded-full gold-btn disabled:opacity-60 text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Saving Details...
              </>
            ) : (
              'Save UPI and Bank'
            )}
          </button>
        </form>
      </section>

      {/* Saved UPI IDs & Bank Accounts View */}
      <section className="glass-card rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-white">Saved UPI &amp; Bank Details</h3>
            <p className="text-[11px] text-slate-400">
              View, toggle availability, or remove your saved accounts
            </p>
          </div>
          <span className="text-[11px] font-mono font-bold text-[#F3E5AB] tabular-nums">
            {safePaymentMethods.upi.length} UPI · {safePaymentMethods.bank.length} Bank
          </span>
        </div>

        <PaymentMethodCardsList
          uid={user.uid}
          paymentMethods={safePaymentMethods}
          onUpdated={({ methods, bankAccount: syncedBank, sellingEnabled: nextSell }) => {
            onPaymentMethodsUpdated(methods);
            onBankUpdated(syncedBank);
            onUserUpdated({ sellingEnabled: nextSell });
          }}
          onPreviewQr={onPreviewScreenshot}
        />
      </section>
    </div>
  );
}
