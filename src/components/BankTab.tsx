import { AlertTriangle } from 'lucide-react';
import type { BankAccount, UserPaymentMethods } from '../types/ipay';
import { AddPaymentMethodTabs } from './AddPaymentMethodTabs';
import { PaymentMethodCardsList } from './PaymentMethodCardsList';

interface BankTabProps {
  uid: string;
  userName: string;
  paymentMethods: UserPaymentMethods;
  onPaymentMethodsUpdated: (methods: UserPaymentMethods) => void;
  onSaved: (account: BankAccount) => void;
  onSellingEnabledUpdated?: (enabled: boolean) => void;
  onPreviewScreenshot?: (url: string, subtitle?: string) => void;
}

export function BankTab({
  uid,
  userName,
  paymentMethods,
  onPaymentMethodsUpdated,
  onSaved,
  onSellingEnabledUpdated,
  onPreviewScreenshot,
}: BankTabProps) {
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-bold text-white">Bank &amp; UPI Settings</h2>
        <p className="text-xs text-slate-400">
          Add and manage your UPI IDs and Bank Accounts separately for direct payouts
        </p>
      </div>

      {/* Warning Banner */}
      <div className="rounded-2xl bg-[#D4AF37]/10 border border-[#D4AF37]/30 p-3.5 flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 text-[#F3E5AB] shrink-0 mt-0.5" />
        <p className="text-xs text-slate-200 font-medium leading-relaxed">
          Ensure your UPI ID, QR code, and Bank Account details are accurate. Transfers sent to a
          wrong destination cannot be reversed.
        </p>
      </div>

      {/* Linked UPI & Bank Accounts List */}
      <section className="glass-card rounded-2xl p-4">
        <PaymentMethodCardsList
          uid={uid}
          paymentMethods={paymentMethods}
          onUpdated={({ methods, bankAccount, sellingEnabled }) => {
            onPaymentMethodsUpdated(methods);
            onSaved(bankAccount);
            onSellingEnabledUpdated?.(sellingEnabled);
          }}
          onPreviewQr={onPreviewScreenshot}
        />
      </section>

      {/* Separated Add UPI / Add Bank Forms */}
      <section className="glass-card-strong rounded-2xl p-5 space-y-3">
        <div>
          <h3 className="text-sm font-bold text-white">Add New Payment Account</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Switch between Add UPI and Add Bank to submit each payment method independently
          </p>
        </div>

        <AddPaymentMethodTabs
          uid={uid}
          defaultHolderName={userName}
          onAdded={({ methods, bankAccount, sellingEnabled }) => {
            onPaymentMethodsUpdated(methods);
            onSaved(bankAccount);
            onSellingEnabledUpdated?.(sellingEnabled);
          }}
        />
      </section>
    </div>
  );
}
