import {
  Clock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ShieldAlert,
  Lock,
  Send,
} from 'lucide-react';
import type { OrderStatus } from '../types/ipay';

export function StatusBadge({ status }: { status: OrderStatus }) {
  if (status === 'approved' || status === 'completed') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-500/12 text-emerald-400 border border-emerald-400/35 whitespace-nowrap shrink-0">
        <CheckCircle2 className="w-3 h-3" />
        {status === 'completed' ? 'Completed' : 'Approved'}
      </span>
    );
  }
  if (status === 'under_appeal') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-400/12 text-rose-400 border border-rose-400/35 whitespace-nowrap shrink-0">
        <ShieldAlert className="w-3 h-3" />
        Under Review (Held)
      </span>
    );
  }
  if (status === 'payment_submitted') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#D4AF37]/14 text-[#F3E5AB] border border-[#D4AF37]/40 whitespace-nowrap shrink-0">
        <Send className="w-3 h-3" />
        Payment Submitted
      </span>
    );
  }
  if (status === 'locked' || status === 'pending_payment') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#D4AF37]/14 text-[#F3E5AB] border border-[#D4AF37]/40 whitespace-nowrap shrink-0">
        <Lock className="w-3 h-3" />
        In Progress
      </span>
    );
  }
  if (status === 'rejected' || status === 'cancelled') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-400/12 text-rose-400 border border-rose-400/35 whitespace-nowrap shrink-0">
        <XCircle className="w-3 h-3" />
        {status === 'cancelled' ? 'Cancelled' : 'Rejected'}
      </span>
    );
  }
  if (status === 'expired') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-400/12 text-rose-400 border border-rose-400/35 whitespace-nowrap shrink-0">
        <AlertTriangle className="w-3 h-3" />
        Expired
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#D4AF37]/12 text-[#F3E5AB] border border-[#D4AF37]/35 whitespace-nowrap shrink-0">
      <Clock className="w-3 h-3" />
      Pending
    </span>
  );
}

export function LateSubmissionBadge() {
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#D4AF37]/12 text-[#F3E5AB] border border-[#D4AF37]/35 whitespace-nowrap shrink-0">
      Late Proof
    </span>
  );
}
