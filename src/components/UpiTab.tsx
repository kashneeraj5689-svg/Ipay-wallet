import { memo, useMemo, useRef, useState } from 'react';
import { Lock, X } from 'lucide-react';
import type {
  AppSettings,
  BankAccount,
  MarketOrder,
  OrderRecord,
  UserPaymentMethods,
  UserRecord,
} from '../types/ipay';
import { AddPaymentMethodTabs } from './AddPaymentMethodTabs';
import { PaymentMethodCardsList } from './PaymentMethodCardsList';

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

export const UpiTab = memo(function UpiTab({
  user,
  paymentMethods,
  onUserUpdated,
  onBankUpdated,
  onPaymentMethodsUpdated,
  onPreviewScreenshot,
}: UpiTabProps) {
  const safePaymentMethods = useMemo<UserPaymentMethods>(
    () => ({
      upi: Array.isArray(paymentMethods?.upi) ? paymentMethods.upi : [],
      bank: Array.isArray(paymentMethods?.bank) ? paymentMethods.bank : [],
    }),
    [paymentMethods]
  );

  const [selectedAddTab, setSelectedAddTab] = useState<'upi' | 'bank'>('upi');
  const [formFocusKey, setFormFocusKey] = useState(0);
  const [showBindGuide, setShowBindGuide] = useState(false);
  const addSectionRef = useRef<HTMLElement | null>(null);

  const { availableCount, unavailableCount } = useMemo(() => {
    const avail =
      safePaymentMethods.upi.filter((u) => u.isAvailable).length +
      safePaymentMethods.bank.filter((b) => b.isAvailable).length;
    const unavail =
      safePaymentMethods.upi.filter((u) => !u.isAvailable).length +
      safePaymentMethods.bank.filter((b) => !b.isAvailable).length;
    return { availableCount: avail, unavailableCount: unavail };
  }, [safePaymentMethods]);

  const jumpToAddForm = (tab: 'upi' | 'bank') => {
    setSelectedAddTab(tab);
    setFormFocusKey((prev) => prev + 1);
    addSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="space-y-4 pb-10">
      {/* Notice Banner */}
      <div className="pt-1">
        <div className="rounded-xl glass-card px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Lock className="w-4 h-4 text-[#F3E5AB] shrink-0" />
            <span className="text-slate-200 font-medium truncate">
              Please keep your account available
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowBindGuide(true)}
            className="text-[#F3E5AB] font-bold hover:underline inline-flex items-center gap-0.5 shrink-0 cursor-pointer whitespace-nowrap"
          >
            How to bind UPI? &rarr;
          </button>
        </div>
      </div>

      {/* Saved Payment Methods List */}
      <section className="glass-card rounded-2xl overflow-hidden">
        <div className="px-4 py-3.5 border-b border-[#D4AF37]/15 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold text-white">Saved Payment Accounts</h2>
            <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/30 text-emerald-400 text-[11px] font-mono font-bold tabular-nums">
              {availableCount}
            </span>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-bold tabular-nums">
            <span className="text-emerald-400">ON {availableCount}</span>
            <span className="text-white/15">|</span>
            <span className="text-rose-400">OFF {unavailableCount}</span>
          </div>
        </div>

        <div className="p-3.5">
          <PaymentMethodCardsList
            uid={user.uid}
            paymentMethods={safePaymentMethods}
            onUpdated={({ methods, bankAccount: syncedBank, sellingEnabled: nextSell }) => {
              onPaymentMethodsUpdated(methods);
              onBankUpdated(syncedBank);
              onUserUpdated({ sellingEnabled: nextSell });
            }}
            onPreviewQr={onPreviewScreenshot}
            onQuickAdd={jumpToAddForm}
          />
        </div>
      </section>

      {/* Separate Add UPI & Add Bank Sections */}
      <section ref={addSectionRef} className="glass-card-strong rounded-2xl p-5 space-y-3.5">
        <div>
          <h3 className="text-sm font-bold text-white">Add Payment Method</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Switch between Add UPI and Add Bank to submit each account separately
          </p>
        </div>

        <AddPaymentMethodTabs
          key={formFocusKey}
          uid={user.uid}
          defaultHolderName={user.name}
          initialTab={selectedAddTab}
          onAdded={({ methods, bankAccount: syncedBank, sellingEnabled: nextSell }) => {
            onPaymentMethodsUpdated(methods);
            onBankUpdated(syncedBank);
            onUserUpdated({ sellingEnabled: nextSell });
          }}
        />
      </section>

      {/* How to bind UPI Modal */}
      {showBindGuide && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-[460px] glass-modal rounded-t-3xl sm:rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#D4AF37]/20 flex items-center justify-between">
              <h3 className="text-base font-bold text-white">How to Bind UPI &amp; Bank</h3>
              <button
                type="button"
                onClick={() => setShowBindGuide(false)}
                className="min-h-[36px] min-w-[36px] rounded-xl glass-inset text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
                aria-label="Close guide"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-300 leading-relaxed">
              <p>
                1. Choose either the <span className="font-bold text-[#F3E5AB]">Add UPI</span> or{' '}
                <span className="font-bold text-[#F3E5AB]">Add Bank</span> tab below.
              </p>
              <p>
                2. For UPI, select your UPI app from the dropdown (PhonePe, Paytm, MobiKwik,
                FamPay, Super.money, Freecharge, Navi, Airtel Pay, or Google Pay), enter your
                holder name &amp; UPI ID, and submit.
              </p>
              <p>
                3. For Bank Accounts, enter your Account Holder Name, Bank Name, Account Number
                (with confirmation), and 11-character IFSC Code.
              </p>
              <button
                type="button"
                onClick={() => {
                  setShowBindGuide(false);
                  jumpToAddForm('upi');
                }}
                className="w-full min-h-[44px] rounded-full gold-btn font-extrabold cursor-pointer mt-2"
              >
                Got It
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
