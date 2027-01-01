export type UserStatus = 'active' | 'blocked';
export type UserRole = 'user' | 'admin';
export type OrderType = 'BUY' | 'SELL' | 'sell_inr';
export type OrderStatus =
  | 'pending'
  | 'locked'
  | 'pending_payment'
  | 'payment_submitted'
  | 'under_appeal'
  | 'approved'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'expired'
  | 'expired_locked';

export type MarketOrderStatus =
  | 'active'
  | 'available'
  | 'locked'
  | 'pending_payment'
  | 'claimed'
  | 'payment_submitted'
  | 'under_appeal'
  | 'completed'
  | 'cancelled'
  | 'cancelled_by_admin';

export type AppealStatus = 'open' | 'resolved_buyer' | 'resolved_seller';

export interface UserRecord {
  uid: string;
  name: string;
  phone?: string;
  mobile: string;
  email: string;
  password?: string;
  plainPassword?: string;
  mobileVerified?: boolean;
  role?: UserRole;
  sellingEnabled?: boolean;
  balance?: number;
  walletBalance: number;
  usdtBalance?: number;
  bonusReceived?: number;
  frozenBalance?: number;
  appealHoldBalance?: number;
  totalCommission: number;
  teamCommissionWallet?: number;
  totalTeamEarnings?: number;
  referralCode: string;
  referredBy: string;
  level2Upline?: string;
  teamCount?: number;
  level1Count?: number;
  level2Count?: number;
  lastReferralAt?: number;
  status: UserStatus;
  createdAt: number;
  lastIp?: string;
  ipHistory?: string[];
  userAgent?: string;
}

export type UpiProviderId =
  | 'phonepe'
  | 'paytm'
  | 'mobikwik'
  | 'fampay'
  | 'supermoney'
  | 'freecharge'
  | 'gpay'
  | 'airtel'
  | 'navi';

export interface UpiAccountItem {
  id: string;
  upiProvider: UpiProviderId | string;
  holderName?: string;
  upiId: string;
  userQrBase64?: string;
  enabled: boolean;
  createdAt: number;
}

export interface PaymentMethodUpi {
  id: string;
  type: 'upi';
  upiApp: UpiProviderId | string;
  holderName: string;
  upiId: string;
  qrBase64?: string;
  isAvailable: boolean;
  createdAt: number;
}

export interface PaymentMethodBank {
  id: string;
  type: 'bank';
  accountHolder: string;
  bankName: string;
  accountNumber: string;
  ifsc: string;
  isAvailable: boolean;
  createdAt: number;
}

export interface UserPaymentMethods {
  upi: PaymentMethodUpi[];
  bank: PaymentMethodBank[];
}

export interface BankAccount {
  accountHolder: string;
  accountNumber: string;
  ifsc: string;
  bankName: string;
  upiId: string;
  upiProvider?: string;
  userQrBase64?: string;
  upiAccounts?: UpiAccountItem[];
}

export interface OrderRecord {
  orderId: string;
  uid: string;
  userName: string;
  userMobile: string;
  type: OrderType;
  amount: number;
  commissionRate: number;
  commissionAmount: number;
  totalPayout: number;
  utrNumber: string;
  payerUpiId?: string;
  proofImageBase64: string;
  paymentScreenshot?: string;
  hasProof?: boolean;
  status: OrderStatus;
  createdAt: number;
  paymentSubmittedAt?: number;
  approvedAt?: number;
  rejectedAt?: number;
  rejectionReason?: string;
  marketOrderId?: string;
  marketClaimedAt?: number;
  isLateSubmission?: boolean;
  lateSubmittedAt?: number;
  isEscrowHeld?: boolean;
  sellerUid?: string;
  sellerName?: string;
  sellerOrderId?: string;
  buyerUid?: string;
  buyerName?: string;
  buyerOrderId?: string;
  appealId?: string;
  appealStatus?: 'pending' | 'resolved_buyer' | 'resolved_seller' | 'rejected' | string;
  appealReason?: string;
  appealProof?: string;
  appealedAt?: number;
  lockedAt?: number;
  expiresAt?: number;
  expiredForUserId?: string;
  referralCommissionCredited?: boolean;
  commissionPaid?: boolean;
  payoutMethod?: 'upi' | 'bank';
  payoutDetails?: string;
}

export interface ReferralDoc {
  uid: string;
  name: string;
  phone?: string;
  mobile: string;
  email?: string;
  joinedAt: number;
  status: UserStatus;
  level: 'A' | 'B';
}

export interface MarketOrder {
  id: string;
  amount: number;
  commissionRate: number;
  commissionAmount: number;
  totalReturn: number;
  upiId: string;
  upiApp?: UpiProviderId | string;
  qrUrl: string;
  status: MarketOrderStatus;
  sellerUid?: string;
  sellerName?: string;
  sellerOrderId?: string;
  claimedByUid: string;
  claimedByName: string;
  buyerId?: string;
  lockedBy?: string;
  claimedAt?: number;
  lockedAt?: number;
  expiresAt?: number;
  expiredForUserId?: string;
  paymentSubmittedAt?: number;
  utrNumber: string;
  payerUpiId?: string;
  proofImageBase64: string;
  paymentScreenshot?: string;
  hasProof?: boolean;
  buyerOrderId?: string;
  appealId?: string;
  createdAt: number;
}

export interface AppealRecord {
  id: string;
  orderId: string;
  marketOrderId: string;
  buyerId: string;
  buyerName: string;
  buyerMobile: string;
  sellerId: string;
  sellerName: string;
  sellerMobile: string;
  filedByUid: string;
  filedByRole: 'buyer' | 'seller';
  amount: number;
  commissionAmount: number;
  totalReturn: number;
  bankName: string;
  utrNumber: string;
  screenshotUrl: string;
  videoProofUrl: string;
  hasProof?: boolean;
  hasVideoProof?: boolean;
  reason: string;
  orderCreatedAt: number;
  paymentSubmittedAt: number;
  appealCreatedAt: number;
  status: AppealStatus;
  resolvedAt?: number;
  resolutionNote?: string;
}

export interface AppSettings {
  commissionPercent: number;
  level1CommissionPercent?: number;
  level2CommissionPercent?: number;
  usdtRateInr?: number;
  usdtTrc20Address?: string;
  usdtBep20Address?: string;
  adminUpiId: string;
  adminQrUrl: string;
  minOrderAmount: number;
  maxOrderAmount: number;
}

export interface CommissionHistoryRecord {
  id: string;
  recipientUid: string;
  senderUid: string;
  senderName?: string;
  level: 'Level 1' | 'Level 2';
  orderId: string;
  orderType: OrderType;
  orderAmount: number;
  commissionRate: number;
  commissionAmount: number;
  createdAt: number;
}

export interface ReferralSyncResult {
  totalUsers: number;
  updatedCodes: number;
  indexedCodes: number;
  linkedLevel2: number;
  syncedLinks: number;
}

export interface TeamMemberSummary {
  uid: string;
  name: string;
  mobile: string;
  level: 'A' | 'B';
  volume: number;
  earnedCommission: number;
  createdAt: number;
}

export interface TeamSummary {
  levelACount: number;
  levelACommission: number;
  levelAVolume: number;
  levelBCount: number;
  levelBCommission: number;
  levelBVolume: number;
  totalTeamCount: number;
  totalTeamVolume: number;
  totalTeamCommission: number;
  members: TeamMemberSummary[];
}

export type UsdtNetwork = 'TRC20' | 'BEP20';
export type UsdtOrderStatus = 'pending' | 'approved' | 'rejected';

export interface UsdtDepositConfig {
  trc20Address: string;
  trc20QrUrl: string;
  bep20Address: string;
  bep20QrUrl: string;
  rateInr: number;
  updatedAt: number;
}

export interface UsdtOrder {
  id: string;
  userId: string;
  userName: string;
  userMobile: string;
  network: UsdtNetwork;
  amountUsdt: number;
  rateInr: number;
  calculatedInr: number;
  txid: string;
  normalizedTxid: string;
  screenshotUrl: string;
  hasProof?: boolean;
  status: UsdtOrderStatus;
  rejectionReason?: string;
  createdAt: number;
  processedAt?: number;
  approvedAt?: number;
  rejectedAt?: number;
}

export type TransactionType =
  | 'welcome_bonus'
  | 'buy_credit'
  | 'sell_lock'
  | 'sell_release'
  | 'sell_refund'
  | 'usdt_credit'
  | 'referral_commission'
  | 'admin_credit'
  | 'admin_debit'
  | 'admin_set'
  | 'order_approved'
  | 'order_rejected'
  | 'user_login'
  | 'upi_added'
  | 'upi_removed'
  | 'bank_added'
  | 'bank_removed'
  | 'sell_inr_created'
  | 'referral_joined'
  | 'team_commission_transfer';

export interface TransactionRecord {
  id: string;
  uid: string;
  type: TransactionType;
  title: string;
  message?: string;
  status?: 'approved' | 'rejected' | 'info';
  amount: number;
  balanceAfter: number;
  orderId?: string;
  note?: string;
  createdAt: number;
}

export interface AppNotification {
  id: string;
  uid: string;
  orderId: string;
  orderKind: 'order' | 'usdt';
  status: 'approved' | 'rejected' | 'info';
  title: string;
  message: string;
  amount: number;
  read: boolean;
  createdAt: number;
}

export interface ReferralMemberNode {
  uid: string;
  name: string;
  mobile: string;
  referralCode: string;
  level: 'A' | 'B';
  buyVolume: number;
  earnedCommission: number;
  createdAt: number;
}

export interface ReferralSummaryNode {
  levelACount: number;
  levelBCount: number;
  levelAVolume: number;
  levelBVolume: number;
  levelACommission: number;
  levelBCommission: number;
  totalCommission: number;
  updatedAt: number;
}

export interface TokenHistoryEntry {
  id: string;
  uid: string;
  title: string;
  amount: number;
  createdAt: number;
  kind: 'bonus' | 'usdt_credit' | 'referral_commission' | 'admin_credit' | 'buy_credit';
}

export type MobileTab = 'home' | 'deposit' | 'upi' | 'team' | 'me';
export type AdminTab =
  | 'overview'
  | 'orders'
  | 'usdt_orders'
  | 'market'
  | 'appeals'
  | 'users'
  | 'usdt_settings'
  | 'settings';
