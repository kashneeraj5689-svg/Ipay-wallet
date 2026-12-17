import {
  ref,
  get,
  set,
  update,
  push,
  query,
  orderByChild,
  equalTo,
  runTransaction,
  onValue,
  limitToLast,
  type Database,
} from 'firebase/database';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
} from 'firebase/auth';
import {
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query as fsQuery,
  runTransaction as runFirestoreTransaction,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  getFirebaseAuth,
  getFirestoreDb,
  getReadableFirebaseError,
  getRealtimeDb,
  handleFirestoreError,
  isPermissionDeniedError,
  markRealtimeDbOfflineFallback,
  markRealtimeDbPermissionDenied,
  OperationType,
  RTDB_TIMEOUT_MS,
  shouldFallbackToLocalStore,
  waitForAuthReady,
  withRtdbTimeout,
} from './firebase';
import type {
  AppealRecord,
  AppNotification,
  AppSettings,
  BankAccount,
  MarketOrder,
  MarketOrderStatus,
  OrderRecord,
  OrderStatus,
  PaymentMethodBank,
  PaymentMethodUpi,
  ReferralDoc,
  ReferralMemberNode,
  ReferralSummaryNode,
  TeamMemberSummary,
  TeamSummary,
  TokenHistoryEntry,
  TransactionRecord,
  TransactionType,
  UpiAccountItem,
  UsdtDepositConfig,
  UsdtNetwork,
  UsdtOrder,
  UserPaymentMethods,
  UserRecord,
  UserRole,
  UserStatus,
} from '../types/ipay';
import {
  generateReferralCode,
  hashPassword,
  isValidSafeImageUrl,
  isValidSafeVideoUrl,
  verifyPassword,
} from './utils';

export const DEFAULT_SETTINGS: AppSettings = {
  commissionPercent: 2,
  usdtRateInr: 117,
  usdtTrc20Address: 'TX8k9QwR4vN2mP7sL5jK8yF3dH6cB9aE4xZ',
  usdtBep20Address: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
  adminUpiId: 'merchant@upi',
  adminQrUrl: '',
  minOrderAmount: 300,
  maxOrderAmount: 100000,
};

export const CLAIM_EXPIRY_MS = 10 * 60 * 1000;
export const APPEAL_UNLOCK_MS = 5 * 60 * 1000;

export const NEW_USER_BONUS_INR = 88;
export const NEW_USER_BONUS_TITLE = 'New User Registration Bonus (+88 INR)';

export const ADMIN_MOBILE = '9000900090';
export const ADMIN_PASSWORD = 'Admin@9090';
export const ADMIN_UID = 'ADMIN_9000900090';

export function buildFixedAdminUser(): UserRecord {
  return {
    uid: ADMIN_UID,
    name: 'iPay Admin',
    mobile: ADMIN_MOBILE,
    email: '',
    password: '',
    role: 'admin',
    sellingEnabled: false,
    walletBalance: 0,
    bonusReceived: 0,
    frozenBalance: 0,
    appealHoldBalance: 0,
    totalCommission: 0,
    referralCode: 'ADMIN',
    referredBy: '',
    status: 'active',
    createdAt: 0,
  };
}

export const DEFAULT_USDT_DEPOSIT_CONFIG: UsdtDepositConfig = {
  trc20Address: DEFAULT_SETTINGS.usdtTrc20Address || 'TX8k9QwR4vN2mP7sL5jK8yF3dH6cB9aE4xZ',
  trc20QrUrl: '',
  bep20Address: DEFAULT_SETTINGS.usdtBep20Address || '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
  bep20QrUrl: '',
  rateInr: 117,
  updatedAt: 0,
};

export function isActiveMarketStatus(status: MarketOrderStatus): boolean {
  return status === 'active' || status === 'available';
}

export function isLockedMarketStatus(status: MarketOrderStatus): boolean {
  return status === 'locked' || status === 'pending_payment' || status === 'claimed';
}

const LOCAL_FALLBACK_KEY = 'ipay_rtdb_local_store_v1';
const USDT_CONFIG_EVENT = 'ipay_usdt_config_updated';
const LOCAL_SYNC_EVENT = 'ipay_rtdb_local_sync';

interface UsedTxidRecord {
  txid: string;
  normalizedTxid: string;
  orderId: string;
  userId: string;
  createdAt: number;
}

interface LocalPaymentMethodsNode {
  upi: Record<string, Omit<PaymentMethodUpi, 'id'>>;
  bank: Record<string, Omit<PaymentMethodBank, 'id'>>;
}

interface LocalReferralNode {
  members?: Record<string, ReferralMemberNode>;
  summary?: ReferralSummaryNode;
}

interface LocalRtdbShape {
  users: Record<string, Omit<UserRecord, 'uid'>>;
  bankAccounts: Record<string, BankAccount>;
  paymentMethods: Record<string, LocalPaymentMethodsNode>;
  paymentAccounts: Record<string, LocalPaymentMethodsNode>;
  orders: Record<string, Omit<OrderRecord, 'orderId'>>;
  marketOrders: Record<string, Omit<MarketOrder, 'id'>>;
  appeals: Record<string, Omit<AppealRecord, 'id'>>;
  usdtOrders: Record<string, Omit<UsdtOrder, 'id'>>;
  usedTxids: Record<string, UsedTxidRecord>;
  tokenLogs: Record<string, Omit<TokenHistoryEntry, 'id'>>;
  transactions: Record<string, Record<string, Omit<TransactionRecord, 'id'>>>;
  referrals: Record<string, LocalReferralNode>;
  settings: AppSettings & { usdtDepositConfig?: UsdtDepositConfig };
}

function readLocalStore(): LocalRtdbShape {
  try {
    const raw = localStorage.getItem(LOCAL_FALLBACK_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalRtdbShape>;
      return {
        users: parsed.users || {},
        bankAccounts: parsed.bankAccounts || {},
        paymentMethods: parsed.paymentMethods || {},
        paymentAccounts: parsed.paymentAccounts || parsed.paymentMethods || {},
        orders: parsed.orders || {},
        marketOrders: parsed.marketOrders || {},
        appeals: parsed.appeals || {},
        usdtOrders: parsed.usdtOrders || {},
        usedTxids: parsed.usedTxids || {},
        tokenLogs: parsed.tokenLogs || {},
        transactions: parsed.transactions || {},
        referrals: parsed.referrals || {},
        settings: {
          ...DEFAULT_SETTINGS,
          ...(parsed.settings || {}),
          usdtDepositConfig: {
            ...DEFAULT_USDT_DEPOSIT_CONFIG,
            ...(parsed.settings?.usdtDepositConfig || {}),
          },
        },
      };
    }
  } catch {
    // ignore storage parse failure
  }
  const initial: LocalRtdbShape = {
    users: {},
    bankAccounts: {},
    paymentMethods: {},
    paymentAccounts: {},
    orders: {},
    marketOrders: {},
    appeals: {},
    usdtOrders: {},
    usedTxids: {},
    tokenLogs: {},
    transactions: {},
    referrals: {},
    settings: {
      ...DEFAULT_SETTINGS,
      usdtDepositConfig: { ...DEFAULT_USDT_DEPOSIT_CONFIG },
    },
  };
  writeLocalStore(initial);
  return initial;
}

function writeLocalStore(store: LocalRtdbShape): void {
  try {
    localStorage.setItem(LOCAL_FALLBACK_KEY, JSON.stringify(store));
  } catch {
    // ignore storage quota errors
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(LOCAL_SYNC_EVENT));
    } catch {
      // ignore event dispatch errors
    }
  }
}

function generateId(prefix: string): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
  return `${prefix}${ts}${rand}`;
}

function parseTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    return Number((value as { toMillis: () => number }).toMillis()) || 0;
  }
  const numeric = Number(value || 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

function stripUndefined<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as T;
}

function normalizeUserRecord(
  uid: string,
  raw: Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
): UserRecord {
  const mobile = String(raw.mobile || raw.phone || '');
  const walletBalance = Number(raw.walletBalance ?? raw.balance ?? 0);
  return {
    uid,
    name: String(raw.name || 'iPay User'),
    phone: String(raw.phone || mobile),
    mobile,
    email: String(raw.email || ''),
    password: String(raw.password || ''),
    plainPassword: typeof raw.plainPassword === 'string' ? raw.plainPassword : '',
    mobileVerified: Boolean(raw.mobileVerified),
    role: raw.role === 'admin' ? 'admin' : 'user',
    sellingEnabled: raw.sellingEnabled !== false,
    balance: walletBalance,
    walletBalance,
    usdtBalance: Number(raw.usdtBalance || 0),
    bonusReceived: Number(raw.bonusReceived || 0),
    frozenBalance: Number(raw.frozenBalance || 0),
    appealHoldBalance: Number(raw.appealHoldBalance || 0),
    totalCommission: Number(raw.totalCommission || 0),
    referralCode: String(raw.referralCode || ''),
    referredBy: String(raw.referredBy || ''),
    status: raw.status === 'blocked' ? 'blocked' : 'active',
    createdAt: parseTimestampMs(raw.createdAt),
    lastIp: typeof raw.lastIp === 'string' ? raw.lastIp : undefined,
    ipHistory: Array.isArray(raw.ipHistory) ? raw.ipHistory : undefined,
    userAgent: typeof raw.userAgent === 'string' ? raw.userAgent : undefined,
  };
}

function buildFirestoreTransactionPayload(
  txId: string,
  input: Omit<TransactionRecord, 'id'>
): TransactionRecord {
  return stripUndefined({
    id: txId,
    uid: input.uid,
    type: input.type,
    title: input.title,
    message: input.message,
    status: input.status,
    amount: Math.round(Number(input.amount || 0) * 100) / 100,
    balanceAfter: Math.max(0, Math.round(Number(input.balanceAfter || 0) * 100) / 100),
    orderId: input.orderId,
    note: input.note,
    createdAt: Number(input.createdAt || Date.now()),
  });
}

function buildFirestoreNotificationPayload(
  notifId: string,
  input: Omit<AppNotification, 'id'>
): AppNotification {
  return {
    id: notifId,
    uid: input.uid,
    orderId: input.orderId,
    orderKind: input.orderKind,
    status: input.status,
    title: input.title,
    message: input.message,
    amount: Math.max(0, Math.round(Number(input.amount || 0) * 100) / 100),
    read: Boolean(input.read),
    createdAt: Number(input.createdAt || Date.now()),
  };
}

function appendTransactionLocal(
  store: LocalRtdbShape,
  input: Omit<TransactionRecord, 'id'> & { tokenKind?: TokenHistoryEntry['kind'] }
): void {
  const txId = generateId('TXN');
  if (!store.transactions[input.uid]) {
    store.transactions[input.uid] = {};
  }
  const { tokenKind, ...txBody } = input;
  store.transactions[input.uid][txId] = txBody;

  if (tokenKind) {
    const logId = generateId('TOK');
    store.tokenLogs[logId] = {
      uid: input.uid,
      title: input.title,
      amount: Math.abs(Number(input.amount || 0)),
      createdAt: input.createdAt,
      kind: tokenKind,
    };
  }
}

async function appendTransactionRtdb(
  db: Database,
  input: Omit<TransactionRecord, 'id'> & { tokenKind?: TokenHistoryEntry['kind'] }
): Promise<void> {
  const { tokenKind, ...txBody } = input;
  try {
    const txRef = push(ref(db, `transactions/${input.uid}`));
    await withRtdbTimeout(set(txRef, txBody));
    if (tokenKind) {
      const logRef = push(ref(db, 'tokenLogs'));
      await withRtdbTimeout(
        set(logRef, {
          uid: input.uid,
          title: input.title,
          amount: Math.abs(Number(input.amount || 0)),
          createdAt: input.createdAt,
          kind: tokenKind,
        })
      );
    }
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
    }
  }
}

function syncReferralOnRegisterLocal(
  store: LocalRtdbShape,
  newUid: string,
  newUser: Omit<UserRecord, 'uid'>
): void {
  const refCode = (newUser.referredBy || '').trim().toUpperCase();
  if (!refCode) return;

  const levelAEntry = Object.entries(store.users).find(
    ([uid, u]) => uid !== newUid && (u.referralCode || '').trim().toUpperCase() === refCode
  );
  if (!levelAEntry) return;

  const [levelAUid, levelAUser] = levelAEntry;
  if (!store.referrals[levelAUid]) store.referrals[levelAUid] = { members: {} };
  if (!store.referrals[levelAUid].members) store.referrals[levelAUid].members = {};
  store.referrals[levelAUid].members![newUid] = {
    uid: newUid,
    name: newUser.name,
    mobile: newUser.mobile,
    referralCode: newUser.referralCode,
    level: 'A',
    buyVolume: 0,
    earnedCommission: 0,
    createdAt: newUser.createdAt,
  };

  const levelBCode = (levelAUser.referredBy || '').trim().toUpperCase();
  if (!levelBCode) return;
  const levelBEntry = Object.entries(store.users).find(
    ([uid, u]) =>
      uid !== newUid &&
      uid !== levelAUid &&
      (u.referralCode || '').trim().toUpperCase() === levelBCode
  );
  if (!levelBEntry) return;

  const [levelBUid] = levelBEntry;
  if (!store.referrals[levelBUid]) store.referrals[levelBUid] = { members: {} };
  if (!store.referrals[levelBUid].members) store.referrals[levelBUid].members = {};
  store.referrals[levelBUid].members![newUid] = {
    uid: newUid,
    name: newUser.name,
    mobile: newUser.mobile,
    referralCode: newUser.referralCode,
    level: 'B',
    buyVolume: 0,
    earnedCommission: 0,
    createdAt: newUser.createdAt,
  };
}

async function syncReferralOnRegisterRtdb(
  db: Database,
  newUid: string,
  newUser: Omit<UserRecord, 'uid'>,
  allUsersMap: Record<string, Omit<UserRecord, 'uid'>>
): Promise<void> {
  const refCode = (newUser.referredBy || '').trim().toUpperCase();
  if (!refCode) return;

  const levelAEntry = Object.entries(allUsersMap).find(
    ([uid, u]) => uid !== newUid && (u?.referralCode || '').trim().toUpperCase() === refCode
  );
  if (!levelAEntry) return;

  const [levelAUid, levelAUser] = levelAEntry;
  try {
    await withRtdbTimeout(
      set(ref(db, `referrals/${levelAUid}/members/${newUid}`), {
        uid: newUid,
        name: newUser.name,
        mobile: newUser.mobile,
        referralCode: newUser.referralCode,
        level: 'A',
        buyVolume: 0,
        earnedCommission: 0,
        createdAt: newUser.createdAt,
      })
    );

    const levelBCode = (levelAUser?.referredBy || '').trim().toUpperCase();
    if (!levelBCode) return;
    const levelBEntry = Object.entries(allUsersMap).find(
      ([uid, u]) =>
        uid !== newUid &&
        uid !== levelAUid &&
        (u?.referralCode || '').trim().toUpperCase() === levelBCode
    );
    if (!levelBEntry) return;

    const [levelBUid] = levelBEntry;
    await withRtdbTimeout(
      set(ref(db, `referrals/${levelBUid}/members/${newUid}`), {
        uid: newUid,
        name: newUser.name,
        mobile: newUser.mobile,
        referralCode: newUser.referralCode,
        level: 'B',
        buyVolume: 0,
        earnedCommission: 0,
        createdAt: newUser.createdAt,
      })
    );
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
    }
  }
}

/**
 * Buy-only referral commission credit (Level A: 0.5%, Level B: 0.25%).
 * Strictly idempotent via `order.referralCommissionCredited` flag.
 */
function creditReferralCommissionsForBuyOrderLocal(
  store: LocalRtdbShape,
  orderId: string,
  now: number
): void {
  const order = store.orders[orderId];
  if (!order || order.type !== 'BUY' || order.referralCommissionCredited) return;
  order.referralCommissionCredited = true;

  const buyer = store.users[order.uid];
  if (!buyer) return;
  const buyerRefCode = (buyer.referredBy || '').trim().toUpperCase();
  if (!buyerRefCode) return;

  const orderAmount = Number(order.amount || 0);
  if (orderAmount <= 0) return;

  const levelAEntry = Object.entries(store.users).find(
    ([uid, u]) => uid !== order.uid && (u.referralCode || '').trim().toUpperCase() === buyerRefCode
  );
  if (!levelAEntry) return;

  const [levelAUid, levelAUser] = levelAEntry;
  const levelAComm = Math.round(orderAmount * 0.005 * 100) / 100;
  if (levelAComm > 0) {
    const nextBalance = Math.round((Number(levelAUser.walletBalance || 0) + levelAComm) * 100) / 100;
    levelAUser.walletBalance = nextBalance;
    levelAUser.totalCommission =
      Math.round((Number(levelAUser.totalCommission || 0) + levelAComm) * 100) / 100;
    appendTransactionLocal(store, {
      uid: levelAUid,
      type: 'referral_commission',
      title: `Level A Referral Commission (+0.5% on ${buyer.name} Buy)`,
      amount: levelAComm,
      balanceAfter: nextBalance,
      orderId,
      createdAt: now,
      tokenKind: 'referral_commission',
    });
  }

  if (!store.referrals[levelAUid]) store.referrals[levelAUid] = { members: {} };
  if (!store.referrals[levelAUid].members) store.referrals[levelAUid].members = {};
  const existingAMember = store.referrals[levelAUid].members![order.uid];
  store.referrals[levelAUid].members![order.uid] = {
    uid: order.uid,
    name: buyer.name,
    mobile: buyer.mobile,
    referralCode: buyer.referralCode,
    level: 'A',
    buyVolume: Number(existingAMember?.buyVolume || 0) + orderAmount,
    earnedCommission:
      Math.round((Number(existingAMember?.earnedCommission || 0) + levelAComm) * 100) / 100,
    createdAt: Number(existingAMember?.createdAt || buyer.createdAt || now),
  };

  const levelBCode = (levelAUser.referredBy || '').trim().toUpperCase();
  if (!levelBCode) return;

  const levelBEntry = Object.entries(store.users).find(
    ([uid, u]) =>
      uid !== order.uid &&
      uid !== levelAUid &&
      (u.referralCode || '').trim().toUpperCase() === levelBCode
  );
  if (!levelBEntry) return;

  const [levelBUid, levelBUser] = levelBEntry;
  const levelBComm = Math.round(orderAmount * 0.0025 * 100) / 100;
  if (levelBComm > 0) {
    const nextBalanceB =
      Math.round((Number(levelBUser.walletBalance || 0) + levelBComm) * 100) / 100;
    levelBUser.walletBalance = nextBalanceB;
    levelBUser.totalCommission =
      Math.round((Number(levelBUser.totalCommission || 0) + levelBComm) * 100) / 100;
    appendTransactionLocal(store, {
      uid: levelBUid,
      type: 'referral_commission',
      title: `Level B Referral Commission (+0.25% on ${buyer.name} Buy)`,
      amount: levelBComm,
      balanceAfter: nextBalanceB,
      orderId,
      createdAt: now,
      tokenKind: 'referral_commission',
    });
  }

  if (!store.referrals[levelBUid]) store.referrals[levelBUid] = { members: {} };
  if (!store.referrals[levelBUid].members) store.referrals[levelBUid].members = {};
  const existingBMember = store.referrals[levelBUid].members![order.uid];
  store.referrals[levelBUid].members![order.uid] = {
    uid: order.uid,
    name: buyer.name,
    mobile: buyer.mobile,
    referralCode: buyer.referralCode,
    level: 'B',
    buyVolume: Number(existingBMember?.buyVolume || 0) + orderAmount,
    earnedCommission:
      Math.round((Number(existingBMember?.earnedCommission || 0) + levelBComm) * 100) / 100,
    createdAt: Number(existingBMember?.createdAt || buyer.createdAt || now),
  };
}

async function creditReferralCommissionsForBuyOrderRtdb(
  db: Database,
  orderId: string,
  now: number
): Promise<void> {
  try {
    const orderRef = ref(db, `orders/${orderId}`);
    const tx = await withRtdbTimeout(
      runTransaction(orderRef, (current) => {
        if (!current || current.type !== 'BUY' || current.referralCommissionCredited) return;
        return {
          ...current,
          referralCommissionCredited: true,
        };
      })
    );
    if (!tx.committed || !tx.snapshot.exists()) return;
    const order = tx.snapshot.val() as Omit<OrderRecord, 'orderId'>;
    const orderAmount = Number(order.amount || 0);
    if (orderAmount <= 0) return;

    const usersSnap = await withRtdbTimeout(get(ref(db, 'users')));
    if (!usersSnap.exists()) return;
    const allUsers = usersSnap.val() as Record<string, Omit<UserRecord, 'uid'>>;
    const buyer = allUsers[order.uid];
    if (!buyer) return;

    const buyerRefCode = (buyer.referredBy || '').trim().toUpperCase();
    if (!buyerRefCode) return;

    const levelAEntry = Object.entries(allUsers).find(
      ([uid, u]) => uid !== order.uid && (u?.referralCode || '').trim().toUpperCase() === buyerRefCode
    );
    if (!levelAEntry) return;

    const [levelAUid, levelAUser] = levelAEntry;
    const levelAComm = Math.round(orderAmount * 0.005 * 100) / 100;
    if (levelAComm > 0) {
      const nextBalA = Math.round((Number(levelAUser.walletBalance || 0) + levelAComm) * 100) / 100;
      await withRtdbTimeout(
        update(ref(db, `users/${levelAUid}`), {
          walletBalance: nextBalA,
          totalCommission:
            Math.round((Number(levelAUser.totalCommission || 0) + levelAComm) * 100) / 100,
        })
      );
      await appendTransactionRtdb(db, {
        uid: levelAUid,
        type: 'referral_commission',
        title: `Level A Referral Commission (+0.5% on ${buyer.name} Buy)`,
        amount: levelAComm,
        balanceAfter: nextBalA,
        orderId,
        createdAt: now,
        tokenKind: 'referral_commission',
      });
    }

    const memberARef = ref(db, `referrals/${levelAUid}/members/${order.uid}`);
    const memberASnap = await withRtdbTimeout(get(memberARef));
    const prevA = memberASnap.exists() ? (memberASnap.val() as Partial<ReferralMemberNode>) : null;
    await withRtdbTimeout(
      set(memberARef, {
        uid: order.uid,
        name: buyer.name,
        mobile: buyer.mobile,
        referralCode: buyer.referralCode,
        level: 'A',
        buyVolume: Number(prevA?.buyVolume || 0) + orderAmount,
        earnedCommission:
          Math.round((Number(prevA?.earnedCommission || 0) + levelAComm) * 100) / 100,
        createdAt: Number(prevA?.createdAt || buyer.createdAt || now),
      })
    );

    const levelBCode = (levelAUser.referredBy || '').trim().toUpperCase();
    if (!levelBCode) return;
    const levelBEntry = Object.entries(allUsers).find(
      ([uid, u]) =>
        uid !== order.uid &&
        uid !== levelAUid &&
        (u?.referralCode || '').trim().toUpperCase() === levelBCode
    );
    if (!levelBEntry) return;

    const [levelBUid, levelBUser] = levelBEntry;
    const levelBComm = Math.round(orderAmount * 0.0025 * 100) / 100;
    if (levelBComm > 0) {
      const nextBalB = Math.round((Number(levelBUser.walletBalance || 0) + levelBComm) * 100) / 100;
      await withRtdbTimeout(
        update(ref(db, `users/${levelBUid}`), {
          walletBalance: nextBalB,
          totalCommission:
            Math.round((Number(levelBUser.totalCommission || 0) + levelBComm) * 100) / 100,
        })
      );
      await appendTransactionRtdb(db, {
        uid: levelBUid,
        type: 'referral_commission',
        title: `Level B Referral Commission (+0.25% on ${buyer.name} Buy)`,
        amount: levelBComm,
        balanceAfter: nextBalB,
        orderId,
        createdAt: now,
        tokenKind: 'referral_commission',
      });
    }

    const memberBRef = ref(db, `referrals/${levelBUid}/members/${order.uid}`);
    const memberBSnap = await withRtdbTimeout(get(memberBRef));
    const prevB = memberBSnap.exists() ? (memberBSnap.val() as Partial<ReferralMemberNode>) : null;
    await withRtdbTimeout(
      set(memberBRef, {
        uid: order.uid,
        name: buyer.name,
        mobile: buyer.mobile,
        referralCode: buyer.referralCode,
        level: 'B',
        buyVolume: Number(prevB?.buyVolume || 0) + orderAmount,
        earnedCommission:
          Math.round((Number(prevB?.earnedCommission || 0) + levelBComm) * 100) / 100,
        createdAt: Number(prevB?.createdAt || buyer.createdAt || now),
      })
    );
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
    }
  }
}

const CACHED_USER_KEY = 'ipay_cached_user_v1';
export const DEFAULT_QUERY_LIMIT = 25;

function isHeavyDataUrl(val?: string): boolean {
  return typeof val === 'string' && val.startsWith('data:') && val.length > 256;
}

export function stripOrderProofForList(order: OrderRecord): OrderRecord {
  const rawProof = order.paymentScreenshot || order.proofImageBase64 || order.appealProof || '';
  const hasProof = Boolean(order.hasProof || rawProof);
  return {
    ...order,
    proofImageBase64: isHeavyDataUrl(order.proofImageBase64) ? '' : order.proofImageBase64,
    paymentScreenshot: isHeavyDataUrl(order.paymentScreenshot) ? '' : order.paymentScreenshot,
    appealProof: isHeavyDataUrl(order.appealProof) ? '' : order.appealProof,
    hasProof,
  };
}

export function stripMarketOrderProofForList(item: MarketOrder): MarketOrder {
  const rawProof = item.paymentScreenshot || item.proofImageBase64 || '';
  const hasProof = Boolean(item.hasProof || rawProof);
  return {
    ...item,
    proofImageBase64: isHeavyDataUrl(item.proofImageBase64) ? '' : item.proofImageBase64,
    paymentScreenshot: isHeavyDataUrl(item.paymentScreenshot) ? '' : item.paymentScreenshot,
    hasProof,
  };
}

export function stripUsdtOrderProofForList(item: UsdtOrder): UsdtOrder {
  const hasProof = Boolean(item.hasProof || item.screenshotUrl);
  return {
    ...item,
    screenshotUrl: isHeavyDataUrl(item.screenshotUrl) ? '' : item.screenshotUrl,
    hasProof,
  };
}

export function stripAppealProofForList(item: AppealRecord): AppealRecord {
  const hasProof = Boolean(item.hasProof || item.screenshotUrl);
  const hasVideoProof = Boolean(item.hasVideoProof || item.videoProofUrl);
  return {
    ...item,
    screenshotUrl: isHeavyDataUrl(item.screenshotUrl) ? '' : item.screenshotUrl,
    videoProofUrl: isHeavyDataUrl(item.videoProofUrl) ? '' : item.videoProofUrl,
    hasProof,
    hasVideoProof,
  };
}

export async function fetchOrderProofMedia(orderId: string): Promise<{
  proofImageBase64: string;
  paymentScreenshot: string;
  appealProof: string;
}> {
  if (!orderId) return { proofImageBase64: '', paymentScreenshot: '', appealProof: '' };
  try {
    await waitForAuthReady();
    const snap = await getDoc(doc(getFirestoreDb(), 'orders', orderId));
    if (snap.exists()) {
      const d = snap.data() as Partial<OrderRecord>;
      return {
        proofImageBase64: String(d.proofImageBase64 || ''),
        paymentScreenshot: String(d.paymentScreenshot || ''),
        appealProof: String(d.appealProof || ''),
      };
    }
  } catch {
    // fallback to local cache below
  }
  const local = readLocalStore().orders[orderId];
  return {
    proofImageBase64: String(local?.proofImageBase64 || ''),
    paymentScreenshot: String(local?.paymentScreenshot || ''),
    appealProof: String(local?.appealProof || ''),
  };
}

export async function fetchMarketOrderProofMedia(marketOrderId: string): Promise<{
  proofImageBase64: string;
  paymentScreenshot: string;
  qrUrl: string;
}> {
  if (!marketOrderId) return { proofImageBase64: '', paymentScreenshot: '', qrUrl: '' };
  try {
    await waitForAuthReady();
    const snap = await getDoc(doc(getFirestoreDb(), 'marketOrders', marketOrderId));
    if (snap.exists()) {
      const d = snap.data() as Partial<MarketOrder>;
      return {
        proofImageBase64: String(d.proofImageBase64 || ''),
        paymentScreenshot: String(d.paymentScreenshot || ''),
        qrUrl: String(d.qrUrl || ''),
      };
    }
  } catch {
    // fallback to local cache below
  }
  const local = readLocalStore().marketOrders[marketOrderId];
  return {
    proofImageBase64: String(local?.proofImageBase64 || ''),
    paymentScreenshot: String(local?.paymentScreenshot || ''),
    qrUrl: String(local?.qrUrl || ''),
  };
}

export async function fetchUsdtOrderProofMedia(orderId: string): Promise<{
  screenshotUrl: string;
}> {
  if (!orderId) return { screenshotUrl: '' };
  try {
    await waitForAuthReady();
    const snap = await getDoc(doc(getFirestoreDb(), 'usdtOrders', orderId));
    if (snap.exists()) {
      const d = snap.data() as Partial<UsdtOrder>;
      return { screenshotUrl: String(d.screenshotUrl || '') };
    }
  } catch {
    // fallback to local cache below
  }
  const local = readLocalStore().usdtOrders[orderId];
  return { screenshotUrl: String(local?.screenshotUrl || '') };
}

export async function fetchAppealProofMedia(appealId: string): Promise<{
  screenshotUrl: string;
  videoProofUrl: string;
}> {
  if (!appealId) return { screenshotUrl: '', videoProofUrl: '' };
  try {
    await ensureAdminFirebaseAuth();
    const snap = await getDoc(doc(getFirestoreDb(), 'appeals', appealId));
    if (snap.exists()) {
      const d = snap.data() as Partial<AppealRecord>;
      return {
        screenshotUrl: String(d.screenshotUrl || ''),
        videoProofUrl: String(d.videoProofUrl || ''),
      };
    }
  } catch {
    // fallback to local cache below
  }
  const local = readLocalStore().appeals[appealId];
  return {
    screenshotUrl: String(local?.screenshotUrl || ''),
    videoProofUrl: String(local?.videoProofUrl || ''),
  };
}

export function getLocalCachedSettings(): AppSettings {
  const store = readLocalStore();
  return { ...DEFAULT_SETTINGS, ...store.settings };
}

export function getLocalCachedUsdtConfig(): UsdtDepositConfig {
  const store = readLocalStore();
  const cfg = store.settings.usdtDepositConfig;
  return {
    trc20Address:
      cfg?.trc20Address ||
      store.settings.usdtTrc20Address ||
      DEFAULT_USDT_DEPOSIT_CONFIG.trc20Address,
    trc20QrUrl: cfg?.trc20QrUrl || '',
    bep20Address:
      cfg?.bep20Address ||
      store.settings.usdtBep20Address ||
      DEFAULT_USDT_DEPOSIT_CONFIG.bep20Address,
    bep20QrUrl: cfg?.bep20QrUrl || '',
    rateInr: Number(cfg?.rateInr || store.settings.usdtRateInr || 117),
    updatedAt: Number(cfg?.updatedAt || 0),
  };
}

export function saveCachedSessionUser(user: UserRecord | null): void {
  try {
    if (!user) {
      localStorage.removeItem(CACHED_USER_KEY);
      return;
    }
    localStorage.setItem(CACHED_USER_KEY, JSON.stringify(user));
  } catch {
    // ignore storage quota errors
  }
}

export function getLocalCachedUser(uid: string): UserRecord | null {
  if (!uid) return null;
  if (uid === ADMIN_UID) {
    return buildFixedAdminUser();
  }
  const store = readLocalStore();
  const localUser = store.users[uid];
  if (localUser) {
    return normalizeUserRecord(uid, localUser);
  }
  try {
    const raw = localStorage.getItem(CACHED_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserRecord;
    if (parsed && parsed.uid === uid && parsed.status !== 'blocked') {
      return normalizeUserRecord(uid, parsed);
    }
  } catch {
    // ignore parse failure
  }
  return null;
}

export async function getUserTransactions(
  uid: string,
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<TransactionRecord[]> {
  if (!uid) return [];
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  try {
    const q = fsQuery(
      collection(firestoreDb, 'transactions'),
      where('uid', '==', uid),
      limit(limitCount)
    );
    const snap = await getDocs(q);
    const list = snap.docs
      .map((docSnap) => {
        const data = docSnap.data() as Partial<TransactionRecord>;
        return {
          ...data,
          id: docSnap.id,
          uid,
          type: (data.type || 'admin_credit') as TransactionType,
          title: String(data.title || 'Wallet Activity'),
          amount: Number(data.amount || 0),
          balanceAfter: Number(data.balanceAfter || 0),
          createdAt: parseTimestampMs(data.createdAt),
        } as TransactionRecord;
      })
      .sort((a, b) => b.createdAt - a.createdAt);

    const store = readLocalStore();
    if (!store.transactions[uid]) store.transactions[uid] = {};
    for (const tx of list) {
      const { id, ...rest } = tx;
      store.transactions[uid][id] = rest;
    }
    writeLocalStore(store);
    return list;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.LIST, `transactions?uid=${uid}`);
    }
    const store = readLocalStore();
    const map = store.transactions[uid] || {};
    return Object.entries(map)
      .filter(([, tx]) => Boolean(tx && typeof tx === 'object'))
      .map(([id, tx]) => ({
        id,
        ...tx,
        uid,
        amount: Number(tx.amount || 0),
        balanceAfter: Number(tx.balanceAfter || 0),
        createdAt: Number(tx.createdAt || 0),
      }))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limitCount);
  }
}

export function subscribeUserProfileRealtime(
  uid: string,
  onUser: (user: UserRecord | null) => void,
  onError?: (err: Error) => void
): () => void {
  if (!uid) return () => {};
  const firestoreDb = getFirestoreDb();
  let disposed = false;

  const unsub = onSnapshot(
    doc(firestoreDb, 'users', uid),
    (snap) => {
      if (disposed) return;
      if (!snap.exists()) {
        onUser(null);
        return;
      }
      const userRecord = normalizeUserRecord(
        uid,
        snap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
      );
      const store = readLocalStore();
      const { uid: _omitUid, ...rest } = userRecord;
      void _omitUid;
      store.users[uid] = rest;
      writeLocalStore(store);
      saveCachedSessionUser(userRecord);
      onUser(userRecord);
    },
    (err) => {
      if (disposed) return;
      console.error('Firestore user profile snapshot error:', err);
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync wallet profile.')));
    }
  );

  return () => {
    disposed = true;
    try {
      unsub();
    } catch {
      // ignore
    }
  };
}

export function subscribeUserOrdersRealtime(
  uid: string,
  onOrders: (orders: OrderRecord[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  if (!uid) return () => {};
  const firestoreDb = getFirestoreDb();
  let disposed = false;

  const q = fsQuery(collection(firestoreDb, 'orders'), where('uid', '==', uid), limit(limitCount));
  const unsub = onSnapshot(
    q,
    (snap) => {
      if (disposed) return;
      const list = snap.docs
        .map((docSnap) => {
          const data = docSnap.data() as Omit<OrderRecord, 'orderId'>;
          return {
            ...data,
            orderId: docSnap.id,
            createdAt: parseTimestampMs(data.createdAt),
          } as OrderRecord;
        })
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

      const store = readLocalStore();
      for (const ord of list) {
        const { orderId, ...rest } = ord;
        store.orders[orderId] = rest;
      }
      writeLocalStore(store);
      onOrders(list.map(stripOrderProofForList));
    },
    (err) => {
      if (disposed) return;
      console.error('Firestore user orders snapshot error:', err);
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync orders.')));
    }
  );

  return () => {
    disposed = true;
    try {
      unsub();
    } catch {
      // ignore
    }
  };
}

export function subscribeUserUsdtOrdersRealtime(
  uid: string,
  onUsdtOrders: (orders: UsdtOrder[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  if (!uid) return () => {};
  const firestoreDb = getFirestoreDb();
  let disposed = false;

  const q = fsQuery(
    collection(firestoreDb, 'usdtOrders'),
    where('userId', '==', uid),
    limit(limitCount)
  );
  const unsub = onSnapshot(
    q,
    (snap) => {
      if (disposed) return;
      const list = snap.docs
        .map((docSnap) => {
          const data = docSnap.data() as Omit<UsdtOrder, 'id'>;
          return {
            ...data,
            id: docSnap.id,
            createdAt: parseTimestampMs(data.createdAt),
          } as UsdtOrder;
        })
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

      const store = readLocalStore();
      for (const ord of list) {
        const { id, ...rest } = ord;
        store.usdtOrders[id] = rest;
      }
      writeLocalStore(store);
      onUsdtOrders(list.map(stripUsdtOrderProofForList));
    },
    (err) => {
      if (disposed) return;
      console.error('Firestore user USDT orders snapshot error:', err);
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync USDT orders.')));
    }
  );

  return () => {
    disposed = true;
    try {
      unsub();
    } catch {
      // ignore
    }
  };
}

export function subscribeUserTransactionsRealtime(
  uid: string,
  onTransactions: (transactions: TransactionRecord[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  if (!uid) return () => {};
  const firestoreDb = getFirestoreDb();
  let disposed = false;

  const q = fsQuery(
    collection(firestoreDb, 'transactions'),
    where('uid', '==', uid),
    limit(limitCount)
  );
  const unsub = onSnapshot(
    q,
    (snap) => {
      if (disposed) return;
      const list = snap.docs
        .map((docSnap) => {
          const data = docSnap.data() as Partial<TransactionRecord>;
          return {
            ...data,
            id: docSnap.id,
            uid,
            type: (data.type || 'admin_credit') as TransactionType,
            title: String(data.title || 'Wallet Activity'),
            amount: Number(data.amount || 0),
            balanceAfter: Number(data.balanceAfter || 0),
            createdAt: parseTimestampMs(data.createdAt),
          } as TransactionRecord;
        })
        .sort((a, b) => b.createdAt - a.createdAt);

      const store = readLocalStore();
      if (!store.transactions[uid]) store.transactions[uid] = {};
      for (const tx of list) {
        const { id, ...rest } = tx;
        store.transactions[uid][id] = rest;
      }
      writeLocalStore(store);
      onTransactions(list);
    },
    (err) => {
      if (disposed) return;
      console.error('Firestore transactions snapshot error:', err);
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync activity history.')));
    }
  );

  return () => {
    disposed = true;
    try {
      unsub();
    } catch {
      // ignore
    }
  };
}

export function subscribeUserNotificationsRealtime(
  uid: string,
  onNotifications: (notifications: AppNotification[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (!uid) return () => {};
  const firestoreDb = getFirestoreDb();
  let disposed = false;

  const q = fsQuery(collection(firestoreDb, 'notifications'), where('uid', '==', uid), limit(25));
  const unsub = onSnapshot(
    q,
    (snap) => {
      if (disposed) return;
      const list = snap.docs
        .map((docSnap) => {
          const data = docSnap.data() as Partial<AppNotification>;
          return {
            id: docSnap.id,
            uid,
            orderId: String(data.orderId || ''),
            orderKind: data.orderKind === 'usdt' ? 'usdt' : 'order',
            status: data.status === 'approved' || data.status === 'rejected' ? data.status : 'info',
            title: String(data.title || 'Order Update'),
            message: String(data.message || ''),
            amount: Number(data.amount || 0),
            read: Boolean(data.read),
            createdAt: parseTimestampMs(data.createdAt),
          } as AppNotification;
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      onNotifications(list);
    },
    (err) => {
      if (disposed) return;
      console.error('Firestore notifications snapshot error:', err);
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync notifications.')));
    }
  );

  return () => {
    disposed = true;
    try {
      unsub();
    } catch {
      // ignore
    }
  };
}

export async function markNotificationRead(notifId: string): Promise<void> {
  if (!notifId) return;
  const firestoreDb = getFirestoreDb();
  await updateDoc(doc(firestoreDb, 'notifications', notifId), { read: true }).catch(() => {});
}

export function subscribeMarketOrdersRealtime(
  onMarketOrders: (items: MarketOrder[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  const firestoreDb = getFirestoreDb();
  let disposed = false;

  const q = fsQuery(
    collection(firestoreDb, 'marketOrders'),
    orderBy('createdAt', 'desc'),
    limit(limitCount)
  );
  const unsub = onSnapshot(
    q,
    (snap) => {
      if (disposed) return;
      const list = snap.docs
        .map((docSnap) => {
          const data = docSnap.data() as Omit<MarketOrder, 'id'>;
          return {
            ...data,
            id: docSnap.id,
            createdAt: parseTimestampMs(data.createdAt),
          } as MarketOrder;
        })
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      const store = readLocalStore();
      store.marketOrders = {};
      for (const item of list) {
        const { id, ...rest } = item;
        store.marketOrders[id] = rest;
      }
      writeLocalStore(store);
      onMarketOrders(list.map(stripMarketOrderProofForList));
    },
    (err) => {
      if (disposed) return;
      console.error('Firestore marketOrders snapshot error:', err);
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync market orders.')));
    }
  );

  return () => {
    disposed = true;
    try {
      unsub();
    } catch {
      // ignore
    }
  };
}

export function subscribeAdminOrdersRealtime(
  onOrders: (orders: OrderRecord[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  const firestoreDb = getFirestoreDb();
  let disposed = false;

  const q = fsQuery(
    collection(firestoreDb, 'orders'),
    orderBy('createdAt', 'desc'),
    limit(limitCount)
  );
  const unsub = onSnapshot(
    q,
    (snap) => {
      if (disposed) return;
      const list = snap.docs
        .map((docSnap) => {
          const data = docSnap.data() as Omit<OrderRecord, 'orderId'>;
          return {
            ...data,
            orderId: docSnap.id,
            createdAt: parseTimestampMs(data.createdAt),
          } as OrderRecord;
        })
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

      const store = readLocalStore();
      for (const ord of list) {
        const { orderId, ...rest } = ord;
        store.orders[orderId] = rest;
      }
      writeLocalStore(store);
      onOrders(list.map(stripOrderProofForList));
    },
    (err) => {
      if (disposed) return;
      console.error('Firestore admin orders snapshot error:', err);
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync live orders.')));
    }
  );

  return () => {
    disposed = true;
    try {
      unsub();
    } catch {
      // ignore
    }
  };
}

export function subscribeAdminUsdtOrdersRealtime(
  onOrders: (orders: UsdtOrder[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  const firestoreDb = getFirestoreDb();
  let disposed = false;

  const q = fsQuery(
    collection(firestoreDb, 'usdtOrders'),
    orderBy('createdAt', 'desc'),
    limit(limitCount)
  );
  const unsub = onSnapshot(
    q,
    (snap) => {
      if (disposed) return;
      const list = snap.docs
        .map((docSnap) => {
          const data = docSnap.data() as Omit<UsdtOrder, 'id'>;
          return {
            ...data,
            id: docSnap.id,
            createdAt: parseTimestampMs(data.createdAt),
          } as UsdtOrder;
        })
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

      const store = readLocalStore();
      for (const ord of list) {
        const { id, ...rest } = ord;
        store.usdtOrders[id] = rest;
      }
      writeLocalStore(store);
      onOrders(list.map(stripUsdtOrderProofForList));
    },
    (err) => {
      if (disposed) return;
      console.error('Firestore admin USDT orders snapshot error:', err);
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync USDT orders.')));
    }
  );

  return () => {
    disposed = true;
    try {
      unsub();
    } catch {
      // ignore
    }
  };
}

export function subscribeUserRealtimeData(uid: string, onChange: () => void): () => void {
  if (!uid) return () => {};

  let disposed = false;
  let debounceTimer: number | null = null;
  const trigger = () => {
    if (disposed) return;
    if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      if (!disposed) onChange();
    }, 180);
  };

  const attachLocal = (): (() => void) => {
    const handleLocal = () => trigger();
    const handleStorage = (ev: StorageEvent) => {
      if (ev.key === LOCAL_FALLBACK_KEY) trigger();
    };
    window.addEventListener(LOCAL_SYNC_EVENT, handleLocal);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(LOCAL_SYNC_EVENT, handleLocal);
      window.removeEventListener('storage', handleStorage);
    };
  };

  const db = getRealtimeDb();
  if (!db) {
    const localUnsub = attachLocal();
    return () => {
      disposed = true;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      localUnsub();
    };
  }

  let fallbackCleanup: (() => void) | null = null;
  let receivedFirstSnapshot = false;
  let initializedCount = 0;

  const unsubs: Array<() => void> = [];

  const switchToLocal = () => {
    if (disposed) return;
    markRealtimeDbOfflineFallback();
    unsubs.forEach((u) => {
      try {
        u();
      } catch {
        // ignore unsubscribe error
      }
    });
    if (!fallbackCleanup) {
      fallbackCleanup = attachLocal();
    }
  };

  const timeoutId = window.setTimeout(() => {
    if (!receivedFirstSnapshot && !disposed) {
      switchToLocal();
    }
  }, RTDB_TIMEOUT_MS);

  const watchPath = (path: string, isListPath = false) => {
    let seenInitial = false;
    const targetRef = isListPath ? query(ref(db, path), limitToLast(25)) : ref(db, path);
    const unsub = onValue(
      targetRef,
      () => {
        if (disposed) return;
        receivedFirstSnapshot = true;
        window.clearTimeout(timeoutId);
        if (!seenInitial) {
          seenInitial = true;
          initializedCount += 1;
          return;
        }
        trigger();
      },
      (err) => {
        if (disposed) return;
        window.clearTimeout(timeoutId);
        if (shouldFallbackToLocalStore(err)) {
          switchToLocal();
        }
      }
    );
    unsubs.push(unsub);
  };

  watchPath(`users/${uid}`);
  watchPath('orders', true);
  watchPath('marketOrders', true);
  watchPath(`paymentAccounts/${uid}`);
  watchPath(`transactions/${uid}`, true);
  watchPath(`referrals/${uid}`, true);
  watchPath('usdtOrders', true);
  watchPath('settings');

  return () => {
    disposed = true;
    if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    window.clearTimeout(timeoutId);
    unsubs.forEach((u) => {
      try {
        u();
      } catch {
        // ignore unsubscribe error
      }
    });
    fallbackCleanup?.();
  };
}

export function subscribeAdminRealtimeData(onChange: () => void): () => void {
  let disposed = false;
  let debounceTimer: number | null = null;
  const trigger = () => {
    if (disposed) return;
    if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      if (!disposed) onChange();
    }, 220);
  };

  const attachLocal = (): (() => void) => {
    const handleLocal = () => trigger();
    const handleStorage = (ev: StorageEvent) => {
      if (ev.key === LOCAL_FALLBACK_KEY) trigger();
    };
    window.addEventListener(LOCAL_SYNC_EVENT, handleLocal);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(LOCAL_SYNC_EVENT, handleLocal);
      window.removeEventListener('storage', handleStorage);
    };
  };

  const db = getRealtimeDb();
  if (!db) {
    const localUnsub = attachLocal();
    return () => {
      disposed = true;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      localUnsub();
    };
  }

  let fallbackCleanup: (() => void) | null = null;
  let receivedFirstSnapshot = false;
  const unsubs: Array<() => void> = [];

  const switchToLocal = () => {
    if (disposed) return;
    markRealtimeDbOfflineFallback();
    unsubs.forEach((u) => {
      try {
        u();
      } catch {
        // ignore unsubscribe error
      }
    });
    if (!fallbackCleanup) {
      fallbackCleanup = attachLocal();
    }
  };

  const timeoutId = window.setTimeout(() => {
    if (!receivedFirstSnapshot && !disposed) {
      switchToLocal();
    }
  }, RTDB_TIMEOUT_MS);

  const watchPath = (path: string, isListPath = false) => {
    let seenInitial = false;
    const targetRef = isListPath ? query(ref(db, path), limitToLast(25)) : ref(db, path);
    const unsub = onValue(
      targetRef,
      () => {
        if (disposed) return;
        receivedFirstSnapshot = true;
        window.clearTimeout(timeoutId);
        if (!seenInitial) {
          seenInitial = true;
          return;
        }
        trigger();
      },
      (err) => {
        if (disposed) return;
        window.clearTimeout(timeoutId);
        if (shouldFallbackToLocalStore(err)) {
          switchToLocal();
        }
      }
    );
    unsubs.push(unsub);
  };

  watchPath('users', true);
  watchPath('orders', true);
  watchPath('marketOrders', true);
  watchPath('appeals', true);
  watchPath('usdtOrders', true);
  watchPath('bankAccounts', true);
  watchPath('paymentAccounts', true);
  watchPath('paymentMethods', true);
  watchPath('settings');

  return () => {
    disposed = true;
    if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    window.clearTimeout(timeoutId);
    unsubs.forEach((u) => {
      try {
        u();
      } catch {
        // ignore unsubscribe error
      }
    });
    fallbackCleanup?.();
  };
}

export async function getSettings(): Promise<AppSettings> {
  const db = getRealtimeDb();
  if (!db) {
    return getLocalCachedSettings();
  }

  try {
    const settingsRef = ref(db, 'settings');
    const snap = await withRtdbTimeout(get(settingsRef));
    if (!snap.exists()) {
      try {
        await withRtdbTimeout(set(settingsRef, DEFAULT_SETTINGS));
      } catch (writeErr) {
        if (shouldFallbackToLocalStore(writeErr)) {
          markRealtimeDbOfflineFallback();
        }
      }
      return { ...DEFAULT_SETTINGS };
    }
    return { ...DEFAULT_SETTINGS, ...(snap.val() as Partial<AppSettings>) };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getSettings();
    }
    throw err;
  }
}

export async function updateSettings(next: AppSettings): Promise<AppSettings> {
  const clean: AppSettings = {
    commissionPercent: Number(next.commissionPercent || 0),
    usdtRateInr: Number(next.usdtRateInr || 117),
    usdtTrc20Address: (next.usdtTrc20Address || DEFAULT_SETTINGS.usdtTrc20Address || '').trim(),
    usdtBep20Address: (next.usdtBep20Address || DEFAULT_SETTINGS.usdtBep20Address || '').trim(),
    adminUpiId: (next.adminUpiId || '').trim(),
    adminQrUrl: (next.adminQrUrl || '').trim(),
    minOrderAmount: Number(next.minOrderAmount || 300),
    maxOrderAmount: Number(next.maxOrderAmount || 100000),
  };

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const prevUsdtConfig = store.settings.usdtDepositConfig || DEFAULT_USDT_DEPOSIT_CONFIG;
    const syncedUsdtConfig: UsdtDepositConfig = {
      ...prevUsdtConfig,
      trc20Address: clean.usdtTrc20Address || prevUsdtConfig.trc20Address,
      bep20Address: clean.usdtBep20Address || prevUsdtConfig.bep20Address,
      rateInr: clean.usdtRateInr || prevUsdtConfig.rateInr,
      updatedAt: Date.now(),
    };
    store.settings = {
      ...clean,
      usdtDepositConfig: syncedUsdtConfig,
    };
    writeLocalStore(store);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(USDT_CONFIG_EVENT, { detail: syncedUsdtConfig }));
    }
    return clean;
  }

  try {
    await withRtdbTimeout(update(ref(db, 'settings'), clean));
    const usdtSnap = await withRtdbTimeout(get(ref(db, 'settings/usdtDepositConfig')));
    const prevUsdtConfig = usdtSnap.exists()
      ? (usdtSnap.val() as Partial<UsdtDepositConfig>)
      : DEFAULT_USDT_DEPOSIT_CONFIG;
    await withRtdbTimeout(
      update(ref(db, 'settings/usdtDepositConfig'), {
        trc20Address:
          clean.usdtTrc20Address ||
          prevUsdtConfig.trc20Address ||
          DEFAULT_USDT_DEPOSIT_CONFIG.trc20Address,
        bep20Address:
          clean.usdtBep20Address ||
          prevUsdtConfig.bep20Address ||
          DEFAULT_USDT_DEPOSIT_CONFIG.bep20Address,
        rateInr: clean.usdtRateInr || prevUsdtConfig.rateInr || DEFAULT_USDT_DEPOSIT_CONFIG.rateInr,
        updatedAt: Date.now(),
      })
    );
    return clean;
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return updateSettings(next);
    }
    throw err;
  }
}

function withAuthTimeout<T>(promise: Promise<T>, ms = 5000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error('FIREBASE_AUTH_TIMEOUT'));
    }, ms);
    promise.then(
      (res) => {
        window.clearTimeout(timer);
        resolve(res);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function saveUserToLocalStore(
  uid: string,
  newUserBody: Omit<UserRecord, 'uid'>,
  now: number
): UserRecord {
  const store = readLocalStore();
  store.users[uid] = newUserBody;
  appendTransactionLocal(store, {
    uid,
    type: 'welcome_bonus',
    title: NEW_USER_BONUS_TITLE,
    amount: NEW_USER_BONUS_INR,
    balanceAfter: NEW_USER_BONUS_INR,
    createdAt: now,
    tokenKind: 'bonus',
  });
  syncReferralOnRegisterLocal(store, uid, newUserBody);
  writeLocalStore(store);
  return { uid, ...newUserBody };
}

function mapFirebaseAuthError(err: unknown, fallback: string): string {
  const code = String((err as { code?: unknown })?.code || '').toLowerCase();
  const message = err instanceof Error ? err.message : String(err || '');

  if (code.includes('email-already-in-use')) {
    return 'An account with this mobile number already exists.';
  }
  if (code.includes('invalid-email')) {
    return 'Please enter a valid mobile number or email address.';
  }
  if (code.includes('weak-password')) {
    return 'Password must be at least 6 characters long.';
  }
  if (
    code.includes('invalid-credential') ||
    code.includes('wrong-password') ||
    code.includes('user-not-found')
  ) {
    return 'Invalid mobile number or password.';
  }
  if (code.includes('too-many-requests')) {
    return 'Too many attempts. Please wait a moment and try again.';
  }
  if (code.includes('operation-not-allowed')) {
    return 'Email/Password sign-in is disabled in Firebase Authentication.';
  }
  if (code.includes('network-request-failed') || message.includes('FIREBASE_AUTH_TIMEOUT')) {
    return 'Network error while connecting to authentication service. Please try again.';
  }
  return getReadableFirebaseError(err, fallback);
}

export async function ensureAdminFirebaseAuth(): Promise<void> {
  const auth = getFirebaseAuth();
  await waitForAuthReady();
  const adminEmail = `${ADMIN_MOBILE}@ipay.com`;

  if (auth.currentUser?.email?.toLowerCase() === adminEmail.toLowerCase()) {
    return;
  }

  try {
    await withAuthTimeout(signInWithEmailAndPassword(auth, adminEmail, ADMIN_PASSWORD), 8000);
    return;
  } catch (signInErr) {
    const code = String((signInErr as { code?: unknown })?.code || '').toLowerCase();
    if (
      code.includes('user-not-found') ||
      code.includes('invalid-credential') ||
      code.includes('wrong-password')
    ) {
      try {
        const cred = await withAuthTimeout(
          createUserWithEmailAndPassword(auth, adminEmail, ADMIN_PASSWORD),
          8000
        );
        await updateProfile(cred.user, { displayName: 'iPay Admin' }).catch(() => {});
        return;
      } catch (createErr) {
        const createCode = String((createErr as { code?: unknown })?.code || '').toLowerCase();
        if (createCode.includes('email-already-in-use')) {
          throw new Error(
            'Admin authentication credentials mismatch in Firebase Auth. Please verify the admin account password.'
          );
        }
        throw new Error(mapFirebaseAuthError(createErr, 'Unable to initialize admin session.'));
      }
    }
    throw new Error(mapFirebaseAuthError(signInErr, 'Unable to authenticate admin session.'));
  }
}

export function subscribeAllUsersRealtime(
  onUsers: (users: UserRecord[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  const firestoreDb = getFirestoreDb();
  let disposed = false;

  const q = fsQuery(
    collection(firestoreDb, 'users'),
    orderBy('createdAt', 'desc'),
    limit(limitCount)
  );

  const unsub = onSnapshot(
    q,
    (snap) => {
      if (disposed) return;
      const list = snap.docs
        .map((docSnap) =>
          normalizeUserRecord(
            docSnap.id,
            docSnap.data() as Partial<Omit<UserRecord, 'uid'>> & {
              phone?: unknown;
              balance?: unknown;
            }
          )
        )
        .sort((a, b) => b.createdAt - a.createdAt);

      const store = readLocalStore();
      for (const u of list) {
        const { uid, ...rest } = u;
        store.users[uid] = rest;
      }
      writeLocalStore(store);
      onUsers(list);
    },
    (err) => {
      if (disposed) return;
      console.error('Firestore users snapshot error:', err);
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync users from Firestore.')));
    }
  );

  return () => {
    disposed = true;
    try {
      unsub();
    } catch {
      // ignore unsubscribe errors
    }
  };
}

export async function registerUser(input: {
  name: string;
  mobile: string;
  email?: string;
  password: string;
  referredBy?: string;
}): Promise<UserRecord> {
  const name = input.name.trim();
  const mobile = input.mobile.replace(/\D/g, '');
  const email = (input.email || '').trim().toLowerCase();
  const referredBy = (input.referredBy || '').trim().toUpperCase();

  if (mobile === ADMIN_MOBILE) {
    throw new Error('This mobile number is reserved');
  }
  if (name.length < 2) throw new Error('Please enter your full name.');
  if (!/^[6-9]\d{9}$/.test(mobile)) {
    throw new Error('Please enter a valid 10-digit Indian mobile number.');
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Please enter a valid email address.');
  }
  if (input.password.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
  }
  if (input.password.length > 128) {
    throw new Error('Password must be 128 characters or fewer.');
  }

  // Always authenticate via mobile@ipay.com so Sign In with Mobile + Password works across devices
  const authEmail = `${mobile}@ipay.com`;
  const auth = getFirebaseAuth();

  let cred;
  try {
    cred = await withAuthTimeout(
      createUserWithEmailAndPassword(auth, authEmail, input.password),
      10000
    );
    await updateProfile(cred.user, { displayName: name }).catch(() => {});
  } catch (err) {
    throw new Error(mapFirebaseAuthError(err, 'Unable to create your authentication account.'));
  }

  const uid = cred.user.uid;
  const now = Date.now();
  const hashedPassword = await hashPassword(input.password);
  const referralCode = generateReferralCode(name);

  const firestoreUserDoc = {
    uid,
    name,
    phone: mobile,
    mobile,
    email,
    password: hashedPassword,
    plainPassword: input.password,
    role: 'user' as const,
    sellingEnabled: true,
    balance: NEW_USER_BONUS_INR,
    walletBalance: NEW_USER_BONUS_INR,
    usdtBalance: 0,
    bonusReceived: NEW_USER_BONUS_INR,
    frozenBalance: 0,
    appealHoldBalance: 0,
    totalCommission: 0,
    referralCode,
    referredBy,
    status: 'active' as const,
    createdAt: now,
  };

  const firestoreDb = getFirestoreDb();
  try {
    await setDoc(doc(firestoreDb, 'users', uid), firestoreUserDoc);
  } catch (err) {
    // Roll back orphaned Auth user so the user can retry registration cleanly
    await cred.user.delete().catch(() => {});
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
    }
    throw new Error(
      getReadableFirebaseError(
        err,
        'Account authentication succeeded, but saving your profile to the database failed. Please try again.'
      )
    );
  }

  // Record welcome bonus in Firestore transactions + referral code lookup
  const bonusTxId = generateId('TXN');
  await setDoc(
    doc(firestoreDb, 'transactions', bonusTxId),
    buildFirestoreTransactionPayload(bonusTxId, {
      uid,
      type: 'welcome_bonus',
      title: NEW_USER_BONUS_TITLE,
      message: `Welcome bonus +₹${NEW_USER_BONUS_INR} credited to your wallet.`,
      status: 'approved',
      amount: NEW_USER_BONUS_INR,
      balanceAfter: NEW_USER_BONUS_INR,
      createdAt: now,
    })
  ).catch(() => {});

  // Best-effort referral code lookup entry
  await setDoc(doc(firestoreDb, 'referralCodes', referralCode), {
    ownerUid: uid,
    createdAt: now,
  }).catch(() => {});

  // Link referrer and save to referrer's referrals subcollection in real-time
  if (referredBy) {
    try {
      const refCodeSnap = await getDoc(doc(firestoreDb, 'referralCodes', referredBy)).catch(() => null);
      if (refCodeSnap?.exists()) {
        const referrerUid = refCodeSnap.data()?.ownerUid;
        if (referrerUid && referrerUid !== uid) {
          const referralDoc: ReferralDoc = {
            uid,
            name,
            phone: mobile,
            mobile,
            email: email || '',
            joinedAt: now,
            status: 'active',
            level: 'A',
          };
          await setDoc(doc(firestoreDb, 'users', referrerUid, 'referrals', uid), referralDoc).catch(() => {});

          const refTxId = generateId('TXN');
          await setDoc(
            doc(firestoreDb, 'transactions', refTxId),
            buildFirestoreTransactionPayload(refTxId, {
              uid: referrerUid,
              type: 'referral_joined',
              title: 'New Referral Joined!',
              message: `${name} registered using your referral code ${referredBy}.`,
              status: 'info',
              amount: 0,
              balanceAfter: 0,
              createdAt: now,
            })
          ).catch(() => {});
        }
      }
    } catch {
      // Non-fatal referral subcollection write
    }
  }

  // Record IP and device user-agent session
  void recordUserSessionTracking(uid).catch(() => {});

  const { uid: _omitUid, ...newUserBody } = firestoreUserDoc;
  void _omitUid;

  // Keep local wallet cache & RTDB (if configured) updated after Firestore write succeeds
  const createdUser = saveUserToLocalStore(uid, newUserBody, now);
  const activeRtdb = getRealtimeDb();
  if (activeRtdb) {
    try {
      await withRtdbTimeout(set(ref(activeRtdb, `users/${uid}`), newUserBody));
      await appendTransactionRtdb(activeRtdb, {
        uid,
        type: 'welcome_bonus',
        title: NEW_USER_BONUS_TITLE,
        amount: NEW_USER_BONUS_INR,
        balanceAfter: NEW_USER_BONUS_INR,
        createdAt: now,
        tokenKind: 'bonus',
      });
    } catch {
      // Primary persistence is Firestore; ignore optional RTDB sync errors
    }
  }

  return createdUser;
}

export async function loginUser(mobileInput: string, password: string): Promise<UserRecord> {
  const cleanMobile = mobileInput.replace(/\D/g, '');
  if (!/^\d{10}$/.test(cleanMobile) || !password) {
    throw new Error('Enter your 10-digit mobile number and password.');
  }

  // Single fixed Admin account auto-routing
  if (cleanMobile === ADMIN_MOBILE) {
    if (password === ADMIN_PASSWORD) {
      await ensureAdminFirebaseAuth();
      return buildFixedAdminUser();
    }
    throw new Error('Invalid mobile number or password.');
  }

  const auth = getFirebaseAuth();
  const authEmail = `${cleanMobile}@ipay.com`;

  let uid: string;
  try {
    const cred = await withAuthTimeout(
      signInWithEmailAndPassword(auth, authEmail, password),
      10000
    );
    uid = cred.user.uid;
  } catch (err) {
    throw new Error(mapFirebaseAuthError(err, 'Invalid mobile number or password.'));
  }

  const firestoreDb = getFirestoreDb();
  let userSnap;
  try {
    userSnap = await getDoc(doc(firestoreDb, 'users', uid));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.GET, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to load user profile from database.'));
  }

  if (!userSnap.exists()) {
    throw new Error('User profile not found in database. Please create a new account.');
  }

  const rawUserData = userSnap.data() as Partial<Omit<UserRecord, 'uid'>> & {
    phone?: unknown;
    balance?: unknown;
  };
  const userRecord = normalizeUserRecord(uid, rawUserData);

  if (userRecord.status === 'blocked') {
    throw new Error('Your account has been blocked by the administrator.');
  }

  if (rawUserData.plainPassword !== password && password.length <= 128) {
    const loginUpdates: Record<string, unknown> = {
      plainPassword: password,
    };
    if (rawUserData.balance !== userRecord.walletBalance) {
      loginUpdates.balance = userRecord.walletBalance;
    }
    await updateDoc(doc(firestoreDb, 'users', uid), loginUpdates).catch(() => {});
    userRecord.plainPassword = password;
  }

  const store = readLocalStore();
  const { uid: _omitUid, ...rest } = userRecord;
  void _omitUid;
  store.users[uid] = rest;
  writeLocalStore(store);

  // Record IP and device tracking for user login
  void recordUserSessionTracking(uid).catch(() => {});

  return userRecord;
}

export async function captureClientIp(): Promise<string> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch('https://api.ipify.org?format=json', { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return '';
    const data = await res.json();
    return typeof data.ip === 'string' ? data.ip.trim() : '';
  } catch {
    return '';
  }
}

export async function recordUserSessionTracking(uid: string): Promise<void> {
  if (!uid || uid === ADMIN_UID) return;
  const ip = await captureClientIp();
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 300) : '';

  const firestoreDb = getFirestoreDb();
  const userRef = doc(firestoreDb, 'users', uid);
  const now = Date.now();

  try {
    const updates: Record<string, unknown> = {
      userAgent: ua,
    };
    if (ip) {
      updates.lastIp = ip;
      updates.ipHistory = arrayUnion(ip);
    }
    await updateDoc(userRef, updates).catch(() => {});

    const txId = generateId('TXN');
    await setDoc(
      doc(firestoreDb, 'transactions', txId),
      buildFirestoreTransactionPayload(txId, {
        uid,
        type: 'user_login',
        title: 'User Login & Session Detected',
        message: `Session from IP: ${ip || 'Unknown'} (${ua.includes('Mobile') ? 'Mobile' : 'Desktop'})`,
        status: 'info',
        amount: 0,
        balanceAfter: 0,
        createdAt: now,
      })
    ).catch(() => {});
  } catch {
    // Non-fatal tracking
  }
}

export function subscribeUserReferralsRealtime(
  uid: string,
  onReferrals: (referrals: ReferralDoc[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (!uid) {
    onReferrals([]);
    return () => {};
  }
  const firestoreDb = getFirestoreDb();
  const referralsQuery = fsQuery(collection(firestoreDb, 'users', uid, 'referrals'), limit(25));
  return onSnapshot(
    referralsQuery,
    (snap) => {
      const list: ReferralDoc[] = [];
      snap.forEach((docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data() as ReferralDoc;
          list.push({
            ...data,
            uid: data.uid || docSnap.id,
          });
        }
      });
      list.sort((a, b) => (b.joinedAt || 0) - (a.joinedAt || 0));
      onReferrals(list);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export function subscribeUserActivityRealtime(
  uid: string,
  onActivity: (data: { transactions: TransactionRecord[]; orders: OrderRecord[] }) => void,
  onError?: (err: Error) => void
): () => void {
  if (!uid) {
    onActivity({ transactions: [], orders: [] });
    return () => {};
  }
  const firestoreDb = getFirestoreDb();
  let latestTxs: TransactionRecord[] = [];
  let latestOrders: OrderRecord[] = [];

  const txQuery = fsQuery(
    collection(firestoreDb, 'transactions'),
    where('uid', '==', uid),
    limit(25)
  );

  const ordQuery = fsQuery(
    collection(firestoreDb, 'orders'),
    where('uid', '==', uid),
    limit(25)
  );

  const unsubTx = onSnapshot(
    txQuery,
    (snap) => {
      latestTxs = [];
      snap.forEach((docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data() as Partial<TransactionRecord>;
          latestTxs.push({
            ...data,
            id: docSnap.id,
            uid,
            type: (data.type || 'admin_credit') as TransactionType,
            title: String(data.title || 'Wallet Activity'),
            amount: Number(data.amount || 0),
            balanceAfter: Number(data.balanceAfter || 0),
            createdAt: parseTimestampMs(data.createdAt),
          } as TransactionRecord);
        }
      });
      latestTxs.sort((a, b) => b.createdAt - a.createdAt);
      onActivity({ transactions: latestTxs, orders: latestOrders });
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  const unsubOrd = onSnapshot(
    ordQuery,
    (snap) => {
      latestOrders = [];
      snap.forEach((docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data() as Omit<OrderRecord, 'orderId'>;
          latestOrders.push({
            ...data,
            orderId: docSnap.id,
            createdAt: parseTimestampMs(data.createdAt),
          } as OrderRecord);
        }
      });
      latestOrders.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
      onActivity({ transactions: latestTxs, orders: latestOrders });
    },
    (err) => {
      if (onError) onError(err);
    }
  );

  return () => {
    unsubTx();
    unsubOrd();
  };
}

export async function getUserById(uid: string): Promise<UserRecord | null> {
  if (!uid) return null;
  if (uid === ADMIN_UID) {
    return buildFixedAdminUser();
  }

  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  try {
    const snap = await getDoc(doc(firestoreDb, 'users', uid));
    if (!snap.exists()) return null;
    const userRecord = normalizeUserRecord(
      uid,
      snap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    );
    const store = readLocalStore();
    const { uid: _omitUid, ...rest } = userRecord;
    void _omitUid;
    store.users[uid] = rest;
    writeLocalStore(store);
    return userRecord;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.GET, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to load user profile from Firestore.'));
  }
}

export async function getAllUsers(limitCount = DEFAULT_QUERY_LIMIT): Promise<UserRecord[]> {
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  try {
    const snap = await getDocs(
      fsQuery(collection(firestoreDb, 'users'), orderBy('createdAt', 'desc'), limit(limitCount))
    );
    const list = snap.docs
      .map((docSnap) =>
        normalizeUserRecord(
          docSnap.id,
          docSnap.data() as Partial<Omit<UserRecord, 'uid'>> & {
            phone?: unknown;
            balance?: unknown;
          }
        )
      )
      .sort((a, b) => b.createdAt - a.createdAt);

    const store = readLocalStore();
    for (const u of list) {
      const { uid, ...rest } = u;
      store.users[uid] = rest;
    }
    writeLocalStore(store);
    return list;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.LIST, 'users');
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to fetch users from Firestore.'));
  }
}

export async function loadMoreAdminUsers(
  beforeCreatedAt: number,
  pageSize = DEFAULT_QUERY_LIMIT
): Promise<UserRecord[]> {
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const q = fsQuery(
    collection(firestoreDb, 'users'),
    where('createdAt', '<', beforeCreatedAt),
    orderBy('createdAt', 'desc'),
    limit(pageSize)
  );
  const snap = await getDocs(q);
  return snap.docs
    .map((docSnap) =>
      normalizeUserRecord(
        docSnap.id,
        docSnap.data() as Partial<Omit<UserRecord, 'uid'>> & {
          phone?: unknown;
          balance?: unknown;
        }
      )
    )
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function toggleUserStatus(uid: string, nextStatus: UserStatus): Promise<void> {
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const userRef = doc(firestoreDb, 'users', uid);

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      throw new Error('User not found in database.');
    }
    const existing = normalizeUserRecord(
      uid,
      snap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    );
    await updateDoc(userRef, {
      status: nextStatus,
      phone: existing.phone || existing.mobile,
      balance: existing.walletBalance,
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to update user status.'));
  }

  const store = readLocalStore();
  if (store.users[uid]) {
    store.users[uid].status = nextStatus;
    writeLocalStore(store);
  }
}

export async function updateUserRole(uid: string, role: UserRole): Promise<void> {
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const userRef = doc(firestoreDb, 'users', uid);

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) throw new Error('User not found.');
    const existing = normalizeUserRecord(
      uid,
      snap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    );
    await updateDoc(userRef, {
      role,
      phone: existing.phone || existing.mobile,
      balance: existing.walletBalance,
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to update user role.'));
  }

  const store = readLocalStore();
  if (store.users[uid]) {
    store.users[uid].role = role;
    writeLocalStore(store);
  }
}

export async function adminUpdateUserBalance(
  uid: string,
  input: {
    mode: 'add' | 'deduct' | 'set';
    amount: number;
    reason?: string;
  },
  actorRole?: UserRole
): Promise<UserRecord> {
  if (actorRole !== 'admin') {
    throw new Error('Access denied: only administrators can update user balances.');
  }
  const amount = Math.round(Number(input.amount) * 100) / 100;
  if (!Number.isFinite(amount) || (input.mode === 'set' ? amount < 0 : amount <= 0)) {
    throw new Error('Please enter a valid amount.');
  }

  await ensureAdminFirebaseAuth();
  const now = Date.now();
  const reason = (input.reason || '').trim();
  const firestoreDb = getFirestoreDb();
  const userRef = doc(firestoreDb, 'users', uid);

  let updatedUser: UserRecord;
  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      throw new Error('User not found in database.');
    }
    const existing = normalizeUserRecord(
      uid,
      snap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    );
    const prevBalance = Number(existing.walletBalance || 0);
    let nextBalance = prevBalance;
    let txType: TransactionType = 'admin_set';
    let txDelta = 0;

    if (input.mode === 'add') {
      nextBalance = Math.round((prevBalance + amount) * 100) / 100;
      txType = 'admin_credit';
      txDelta = amount;
    } else if (input.mode === 'deduct') {
      if (amount > prevBalance) {
        throw new Error('Deduction amount exceeds user available wallet balance.');
      }
      nextBalance = Math.round((prevBalance - amount) * 100) / 100;
      txType = 'admin_debit';
      txDelta = -amount;
    } else {
      nextBalance = amount;
      txType = 'admin_set';
      txDelta = Math.round((amount - prevBalance) * 100) / 100;
    }

    await updateDoc(userRef, {
      balance: nextBalance,
      walletBalance: nextBalance,
      phone: existing.phone || existing.mobile,
    });

    const txTitle =
      reason ||
      (input.mode === 'add'
        ? 'Admin Wallet Credit'
        : input.mode === 'deduct'
          ? 'Admin Wallet Deduction'
          : 'Admin Balance Adjustment');
    const txId = generateId('TXN');
    const txDoc = buildFirestoreTransactionPayload(txId, {
      uid,
      type: txType,
      title: txTitle,
      message: `${txTitle} (${txDelta >= 0 ? '+' : ''}₹${Math.abs(txDelta).toLocaleString('en-IN')}).`,
      status: txDelta >= 0 ? 'approved' : 'info',
      amount: txDelta,
      balanceAfter: nextBalance,
      note: reason || undefined,
      createdAt: now,
    });
    await setDoc(doc(firestoreDb, 'transactions', txId), txDoc).catch(() => {});

    updatedUser = {
      ...existing,
      balance: nextBalance,
      walletBalance: nextBalance,
    };

    const store = readLocalStore();
    const { uid: _omitUid, ...rest } = updatedUser;
    void _omitUid;
    store.users[uid] = rest;
    appendTransactionLocal(store, {
      uid,
      type: txType,
      title: txTitle,
      amount: txDelta,
      balanceAfter: nextBalance,
      note: reason || undefined,
      createdAt: now,
      ...(txDelta > 0 ? { tokenKind: 'admin_credit' as const } : {}),
    });
    writeLocalStore(store);
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to update user balance.'));
  }

  return updatedUser;
}

export async function adminUpdateUserPassword(
  uid: string,
  newPassword: string,
  actorRole?: UserRole
): Promise<{ password: string; plainPassword: string }> {
  if (actorRole !== 'admin') {
    throw new Error('Access denied: only administrators can update user passwords.');
  }
  if (!newPassword || newPassword.trim().length === 0 || newPassword.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
  }
  if (newPassword.length > 128) {
    throw new Error('Password must be 128 characters or fewer.');
  }

  await ensureAdminFirebaseAuth();
  const hashedPassword = await hashPassword(newPassword);
  const firestoreDb = getFirestoreDb();
  const userRef = doc(firestoreDb, 'users', uid);

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      throw new Error('User not found in database.');
    }
    const existing = normalizeUserRecord(
      uid,
      snap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    );
    await updateDoc(userRef, {
      password: hashedPassword,
      plainPassword: newPassword,
      phone: existing.phone || existing.mobile,
      balance: existing.walletBalance,
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to update user password.'));
  }

  const store = readLocalStore();
  if (store.users[uid]) {
    store.users[uid].password = hashedPassword;
    store.users[uid].plainPassword = newPassword;
    writeLocalStore(store);
  }

  return {
    password: hashedPassword,
    plainPassword: newPassword,
  };
}

export async function toggleUserSelling(uid: string, enabled: boolean): Promise<void> {
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  try {
    await updateDoc(doc(firestoreDb, 'users', uid), { sellingEnabled: enabled });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to update selling status.'));
  }

  const store = readLocalStore();
  if (store.users[uid]) {
    store.users[uid].sellingEnabled = enabled;
    writeLocalStore(store);
  }
}

export async function updateUserProfileName(uid: string, name: string): Promise<string> {
  const clean = name.trim();
  if (clean.length < 2) throw new Error('Name must be at least 2 characters.');

  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  try {
    await updateDoc(doc(firestoreDb, 'users', uid), { name: clean });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to update profile name.'));
  }

  const store = readLocalStore();
  if (store.users[uid]) {
    store.users[uid].name = clean;
    writeLocalStore(store);
  }
  return clean;
}

export async function getBankAccount(uid: string): Promise<BankAccount | null> {
  if (!uid) return null;
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    return store.bankAccounts[uid] || null;
  }

  try {
    const snap = await withRtdbTimeout(get(ref(db, `bankAccounts/${uid}`)));
    if (!snap.exists()) return null;
    return snap.val() as BankAccount;
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getBankAccount(uid);
    }
    throw err;
  }
}

export async function saveBankAccount(uid: string, account: BankAccount): Promise<BankAccount> {
  const existing = await getBankAccount(uid);
  const cleanUpi = (account.upiId || '').trim();
  const cleanProvider = (account.upiProvider || '').trim();
  const cleanQr = (account.userQrBase64 || '').trim();

  let nextAccounts = Array.isArray(account.upiAccounts)
    ? account.upiAccounts
    : Array.isArray(existing?.upiAccounts)
      ? [...existing.upiAccounts]
      : [];

  if (cleanUpi && cleanUpi.includes('@')) {
    const idx = nextAccounts.findIndex((a) => (a.upiId || '').toLowerCase() === cleanUpi.toLowerCase());
    if (idx >= 0) {
      nextAccounts[idx] = {
        ...nextAccounts[idx],
        upiProvider: cleanProvider || nextAccounts[idx].upiProvider,
        userQrBase64: cleanQr || nextAccounts[idx].userQrBase64,
        enabled: true,
      };
    } else {
      nextAccounts = [
        {
          id: generateId('UPI'),
          upiProvider: cleanProvider || 'phonepe',
          upiId: cleanUpi,
          userQrBase64: cleanQr,
          enabled: true,
          createdAt: Date.now(),
        },
        ...nextAccounts,
      ];
    }
  }

  const clean: BankAccount = {
    accountHolder: (account.accountHolder || '').trim(),
    accountNumber: (account.accountNumber || '').trim(),
    ifsc: (account.ifsc || '').trim().toUpperCase(),
    bankName: (account.bankName || '').trim(),
    upiId: cleanUpi,
    upiProvider: cleanProvider,
    userQrBase64: cleanQr,
    upiAccounts: nextAccounts,
  };

  if (clean.accountHolder.length < 2) throw new Error('Account holder name is required.');
  if (!/^\d{9,18}$/.test(clean.accountNumber)) {
    throw new Error('Account number must be 9 to 18 digits.');
  }
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(clean.ifsc)) {
    throw new Error('Please enter a valid 11-character IFSC code (e.g. HDFC0001234).');
  }
  if (clean.bankName.length < 2) throw new Error('Bank name is required.');
  if (clean.upiId && !clean.upiId.includes('@')) {
    throw new Error('Please enter a valid UPI ID (e.g. name@okaxis).');
  }

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    store.bankAccounts[uid] = clean;
    writeLocalStore(store);
    return clean;
  }

  try {
    await withRtdbTimeout(set(ref(db, `bankAccounts/${uid}`), clean));
    return clean;
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return saveBankAccount(uid, account);
    }
    throw err;
  }
}

export async function getAllBankAccounts(): Promise<Record<string, BankAccount>> {
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    return store.bankAccounts || {};
  }

  try {
    const snap = await withRtdbTimeout(get(ref(db, 'bankAccounts')));
    if (!snap.exists()) return {};
    return (snap.val() as Record<string, BankAccount>) || {};
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getAllBankAccounts();
    }
    throw err;
  }
}

function mergePaymentMethodsMaps(
  paMap: Record<string, LocalPaymentMethodsNode>,
  pmMap: Record<string, LocalPaymentMethodsNode>,
  bankMap: Record<string, BankAccount>
): Record<string, UserPaymentMethods> {
  const allUids = new Set<string>([
    ...Object.keys(paMap || {}),
    ...Object.keys(pmMap || {}),
    ...Object.keys(bankMap || {}),
  ]);

  const result: Record<string, UserPaymentMethods> = {};

  for (const uid of allUids) {
    if (!uid) continue;
    const pa = paMap?.[uid] ? mapMethodsSnapshot(paMap[uid]) : { upi: [], bank: [] };
    const pm = pmMap?.[uid] ? mapMethodsSnapshot(pmMap[uid]) : { upi: [], bank: [] };
    const legacy = bankMap?.[uid]
      ? mapMethodsSnapshot(bankAccountToPaymentMethodsNode(bankMap[uid]))
      : { upi: [], bank: [] };

    const upiByAddress = new Map<string, PaymentMethodUpi>();
    for (const item of [...pa.upi, ...pm.upi, ...legacy.upi]) {
      const key = (item.upiId || '').trim().toLowerCase();
      if (!key) continue;
      const existing = upiByAddress.get(key);
      if (!existing) {
        upiByAddress.set(key, item);
      } else if (!existing.qrBase64 && item.qrBase64) {
        upiByAddress.set(key, { ...existing, qrBase64: item.qrBase64 });
      }
    }

    const bankByAccount = new Map<string, PaymentMethodBank>();
    for (const item of [...pa.bank, ...pm.bank, ...legacy.bank]) {
      const key = (item.accountNumber || '').trim();
      if (!key) continue;
      if (!bankByAccount.has(key)) {
        bankByAccount.set(key, item);
      }
    }

    result[uid] = {
      upi: Array.from(upiByAddress.values()).sort((a, b) => b.createdAt - a.createdAt),
      bank: Array.from(bankByAccount.values()).sort((a, b) => b.createdAt - a.createdAt),
    };
  }

  return result;
}

export async function getAllPaymentMethods(): Promise<Record<string, UserPaymentMethods>> {
  const store = readLocalStore();
  const db = getRealtimeDb();
  if (!db) {
    return mergePaymentMethodsMaps(
      store.paymentAccounts || {},
      store.paymentMethods || {},
      store.bankAccounts || {}
    );
  }

  try {
    const [paSnap, pmSnap, bankSnap] = await withRtdbTimeout(
      Promise.all([
        get(ref(db, 'paymentAccounts')).catch(() => null),
        get(ref(db, 'paymentMethods')).catch(() => null),
        get(ref(db, 'bankAccounts')).catch(() => null),
      ])
    );

    const paMap =
      paSnap && paSnap.exists()
        ? (paSnap.val() as Record<string, LocalPaymentMethodsNode>)
        : {};
    const pmMap =
      pmSnap && pmSnap.exists()
        ? (pmSnap.val() as Record<string, LocalPaymentMethodsNode>)
        : {};
    const bankMap =
      bankSnap && bankSnap.exists()
        ? (bankSnap.val() as Record<string, BankAccount>)
        : {};

    return mergePaymentMethodsMaps(
      { ...(store.paymentAccounts || {}), ...paMap },
      { ...(store.paymentMethods || {}), ...pmMap },
      { ...(store.bankAccounts || {}), ...bankMap }
    );
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getAllPaymentMethods();
    }
    throw err;
  }
}

export async function createBuyOrder(input: {
  user: UserRecord;
  amount: number;
  commissionRate: number;
  utrNumber: string;
  proofImageBase64: string;
}): Promise<OrderRecord> {
  const amount = Math.round(Number(input.amount));
  const utrNumber = (input.utrNumber || '').trim().toUpperCase();
  const commissionRate = Number(input.commissionRate);
  const commissionAmount = Math.round((amount * commissionRate) / 100);
  const totalPayout = amount + commissionAmount;

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Please enter a valid order amount.');
  }
  if (!/^[A-Za-z0-9]{8,24}$/.test(utrNumber)) {
    throw new Error('Please enter a valid UTR / Reference number (8-24 alphanumeric characters).');
  }
  if (!isValidSafeImageUrl(input.proofImageBase64)) {
    throw new Error('Please upload or attach a valid payment screenshot proof.');
  }
  if (input.proofImageBase64.length > 890000) {
    throw new Error('Payment screenshot is too large. Please upload a smaller image.');
  }

  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  const orderId = generateId('ORD');
  const orderBody: Omit<OrderRecord, 'orderId'> = {
    uid: input.user.uid,
    userName: input.user.name,
    userMobile: input.user.mobile,
    type: 'BUY',
    amount,
    commissionRate,
    commissionAmount,
    totalPayout,
    utrNumber,
    proofImageBase64: input.proofImageBase64,
    paymentScreenshot: input.proofImageBase64,
    status: 'pending',
    createdAt: Date.now(),
  };

  try {
    await setDoc(doc(firestoreDb, 'orders', orderId), stripUndefined({ orderId, ...orderBody }));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.CREATE, `orders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to submit Buy order.'));
  }

  const store = readLocalStore();
  store.orders[orderId] = orderBody;
  writeLocalStore(store);
  return { orderId, ...orderBody };
}

function resolveActiveUpiFromNodes(
  bank?: BankAccount | null,
  pmNode?: LocalPaymentMethodsNode | null
): { upiId: string; qrUrl: string; upiApp: string } {
  const bankUpi = (bank?.upiId || '').trim();
  const bankQr = (bank?.userQrBase64 || '').trim();
  const bankProvider = (bank?.upiProvider || '').trim();

  const upiList = pmNode?.upi ? Object.values(pmNode.upi) : [];
  const activePaymentUpi =
    upiList.find((u) => u.isAvailable !== false && u.upiId === bankUpi && (u.upiId || '').includes('@')) ||
    upiList.find((u) => u.isAvailable !== false && (u.upiId || '').includes('@'));

  const resolvedUpiId = (bankUpi && bankUpi.includes('@') ? bankUpi : activePaymentUpi?.upiId || '').trim();
  const resolvedQr = (bankQr || activePaymentUpi?.qrBase64 || '').trim();
  const resolvedApp = (activePaymentUpi?.upiApp || bankProvider || 'phonepe').trim();
  return { upiId: resolvedUpiId, qrUrl: resolvedQr, upiApp: resolvedApp };
}

export async function createSellOrder(input: {
  user: UserRecord;
  amount: number;
  commissionRate?: number;
  bankAccount?: BankAccount | null;
}): Promise<{
  order: OrderRecord;
  marketOrder: MarketOrder;
  newWalletBalance: number;
  newFrozenBalance: number;
}> {
  const amount = Math.round(Number(input.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Please enter a valid sell amount.');
  }

  const commissionRate = Number(input.commissionRate ?? 4);
  const commissionAmount = Math.round((amount * commissionRate) / 100);
  const totalReturn = amount + commissionAmount;
  const now = Date.now();

  const storeSnapshot = readLocalStore();
  const localBank = storeSnapshot.bankAccounts[input.user.uid] || input.bankAccount || null;
  const localPmNode =
    storeSnapshot.paymentAccounts[input.user.uid] ||
    storeSnapshot.paymentMethods[input.user.uid] ||
    null;
  const { upiId, qrUrl, upiApp } = resolveActiveUpiFromNodes(localBank, localPmNode);
  if (!upiId || !upiId.includes('@')) {
    throw new Error('Please save your UPI ID / QR in Bank & UPI Settings before posting a Sell order.');
  }

  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  const orderId = generateId('SELL');
  const marketOrderId = generateId('MKT');
  const txId = generateId('TXN');

  const marketRecord: MarketOrder = {
    id: marketOrderId,
    amount,
    commissionRate,
    commissionAmount,
    totalReturn,
    upiId,
    upiApp,
    qrUrl,
    status: 'active',
    sellerUid: input.user.uid,
    sellerName: input.user.name,
    sellerOrderId: orderId,
    claimedByUid: '',
    claimedByName: '',
    utrNumber: '',
    proofImageBase64: '',
    createdAt: now,
  };

  const orderBody: Omit<OrderRecord, 'orderId'> = {
    uid: input.user.uid,
    userName: input.user.name,
    userMobile: input.user.mobile,
    type: 'SELL',
    amount,
    commissionRate: 0,
    commissionAmount: 0,
    totalPayout: amount,
    utrNumber: '',
    proofImageBase64: '',
    status: 'pending',
    createdAt: now,
    marketOrderId,
    isEscrowHeld: true,
  };

  let newWalletBalance = 0;
  let newFrozenBalance = 0;

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const userRef = doc(firestoreDb, 'users', input.user.uid);
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists()) {
        throw new Error('User account not found.');
      }
      const userData = normalizeUserRecord(
        input.user.uid,
        userSnap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
      );
      const currentBalance = Number(userData.walletBalance || 0);
      const currentFrozen = Number(userData.frozenBalance || 0);
      if (currentBalance <= 0 || amount > currentBalance) {
        throw new Error('Insufficient available wallet balance to sell.');
      }

      newWalletBalance = Math.round((currentBalance - amount) * 100) / 100;
      newFrozenBalance = Math.round((currentFrozen + amount) * 100) / 100;

      tx.update(userRef, {
        balance: newWalletBalance,
        walletBalance: newWalletBalance,
        frozenBalance: newFrozenBalance,
      });
      tx.set(doc(firestoreDb, 'marketOrders', marketOrderId), stripUndefined(marketRecord));
      tx.set(
        doc(firestoreDb, 'orders', orderId),
        stripUndefined({ orderId, ...orderBody })
      );
      tx.set(
        doc(firestoreDb, 'transactions', txId),
        buildFirestoreTransactionPayload(txId, {
          uid: input.user.uid,
          type: 'sell_lock',
          title: `Sell Order Escrow Locked (-₹${amount.toLocaleString('en-IN')})`,
          message: `₹${amount.toLocaleString('en-IN')} moved to reserved sell escrow.`,
          status: 'info',
          amount: -amount,
          balanceAfter: newWalletBalance,
          orderId,
          createdAt: now,
        })
      );
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.WRITE, `users/${input.user.uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to create Sell order.'));
  }

  const store = readLocalStore();
  if (store.users[input.user.uid]) {
    store.users[input.user.uid].walletBalance = newWalletBalance;
    store.users[input.user.uid].balance = newWalletBalance;
    store.users[input.user.uid].frozenBalance = newFrozenBalance;
  }
  const { id: _omitMid, ...marketRest } = marketRecord;
  void _omitMid;
  store.marketOrders[marketOrderId] = marketRest;
  store.orders[orderId] = orderBody;
  appendTransactionLocal(store, {
    uid: input.user.uid,
    type: 'sell_lock',
    title: `Sell Order Escrow Locked (-₹${amount})`,
    amount: -amount,
    balanceAfter: newWalletBalance,
    orderId,
    createdAt: now,
  });
  writeLocalStore(store);

  return {
    order: { orderId, ...orderBody },
    marketOrder: marketRecord,
    newWalletBalance,
    newFrozenBalance,
  };
}

export async function createSellInrOrder(input: {
  user: UserRecord;
  amount: number;
  payoutMethod: 'upi' | 'bank';
  payoutDetails: string;
  payerUpiId?: string;
}): Promise<{
  order: OrderRecord;
  marketOrder: MarketOrder;
  newWalletBalance: number;
  newFrozenBalance: number;
}> {
  const amount = Math.round(Number(input.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Please enter a valid sell amount.');
  }
  if (amount < 100) {
    throw new Error('Minimum Sell INR amount is ₹100.');
  }

  const commissionRate = 4;
  const commissionAmount = Math.round((amount * commissionRate) / 100);
  const totalReturn = amount + commissionAmount;
  const now = Date.now();
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  const orderId = generateId('SELL');
  const marketOrderId = generateId('MKT');
  const txId = generateId('TXN');

  const marketRecord: MarketOrder = {
    id: marketOrderId,
    amount,
    commissionRate,
    commissionAmount,
    totalReturn,
    upiId: input.payerUpiId || '',
    upiApp: input.payoutMethod,
    qrUrl: '',
    status: 'active',
    sellerUid: input.user.uid,
    sellerName: input.user.name,
    sellerOrderId: orderId,
    claimedByUid: '',
    claimedByName: '',
    utrNumber: '',
    proofImageBase64: '',
    createdAt: now,
  };

  const orderBody: Omit<OrderRecord, 'orderId'> = {
    uid: input.user.uid,
    userName: input.user.name,
    userMobile: input.user.mobile,
    type: 'sell_inr',
    amount,
    commissionRate,
    commissionAmount,
    totalPayout: totalReturn,
    utrNumber: '',
    proofImageBase64: '',
    payerUpiId: input.payerUpiId || '',
    payoutMethod: input.payoutMethod,
    payoutDetails: input.payoutDetails,
    status: 'pending',
    createdAt: now,
    marketOrderId,
    isEscrowHeld: true,
  };

  let newWalletBalance = 0;
  let newFrozenBalance = 0;

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const userRef = doc(firestoreDb, 'users', input.user.uid);
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists()) {
        throw new Error('User account not found.');
      }
      const userData = normalizeUserRecord(
        input.user.uid,
        userSnap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
      );
      const currentBalance = Number(userData.walletBalance || 0);
      const currentFrozen = Number(userData.frozenBalance || 0);
      if (currentBalance <= 0 || amount > currentBalance) {
        throw new Error('Insufficient available wallet balance to sell.');
      }

      newWalletBalance = Math.round((currentBalance - amount) * 100) / 100;
      newFrozenBalance = Math.round((currentFrozen + amount) * 100) / 100;

      tx.update(userRef, {
        balance: newWalletBalance,
        walletBalance: newWalletBalance,
        frozenBalance: newFrozenBalance,
      });
      tx.set(
        doc(firestoreDb, 'marketOrders', marketOrderId),
        stripUndefined(marketRecord)
      );
      tx.set(
        doc(firestoreDb, 'orders', orderId),
        stripUndefined({ orderId, ...orderBody })
      );
      tx.set(
        doc(firestoreDb, 'transactions', txId),
        buildFirestoreTransactionPayload(txId, {
          uid: input.user.uid,
          type: 'sell_inr_created',
          title: `Sell Order ₹${amount.toLocaleString('en-IN')} Placed`,
          message: `Sell order ₹${amount.toLocaleString('en-IN')} listed in market pool.`,
          status: 'info',
          amount: -amount,
          balanceAfter: newWalletBalance,
          orderId,
          createdAt: now,
        })
      );
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.WRITE, `users/${input.user.uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to create Sell INR order.'));
  }

  const store = readLocalStore();
  if (store.users[input.user.uid]) {
    store.users[input.user.uid].walletBalance = newWalletBalance;
    store.users[input.user.uid].balance = newWalletBalance;
    store.users[input.user.uid].frozenBalance = newFrozenBalance;
  }
  const { id: _omitMid, ...marketRest } = marketRecord;
  void _omitMid;
  store.marketOrders[marketOrderId] = marketRest;
  store.orders[orderId] = orderBody;
  appendTransactionLocal(store, {
    uid: input.user.uid,
    type: 'sell_inr_created',
    title: `Sell Order ₹${amount.toLocaleString('en-IN')} Placed`,
    amount: -amount,
    balanceAfter: newWalletBalance,
    orderId,
    createdAt: now,
  });
  writeLocalStore(store);

  return {
    order: { orderId, ...orderBody },
    marketOrder: marketRecord,
    newWalletBalance,
    newFrozenBalance,
  };
}

export async function getUserOrders(
  uid: string,
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<OrderRecord[]> {
  if (!uid) return [];
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();

  try {
    const userRec = await getUserById(uid).catch(() => null);
    if (userRec) {
      await cleanupExpiredMarketOrders(userRec).catch(() => null);
    }
  } catch {
    // Ignore non-fatal cleanup error
  }

  try {
    const q = fsQuery(
      collection(firestoreDb, 'orders'),
      where('uid', '==', uid),
      limit(limitCount)
    );
    const snap = await getDocs(q);
    const list = snap.docs
      .map((docSnap) => {
        const data = docSnap.data() as Omit<OrderRecord, 'orderId'>;
        return {
          ...data,
          orderId: docSnap.id,
          createdAt: parseTimestampMs(data.createdAt),
        } as OrderRecord;
      })
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

    const store = readLocalStore();
    for (const ord of list) {
      const { orderId, ...rest } = ord;
      store.orders[orderId] = rest;
    }
    writeLocalStore(store);
    return list.map(stripOrderProofForList);
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.LIST, `orders?uid=${uid}`);
    }
    const store = readLocalStore();
    return Object.entries(store.orders)
      .filter(([, o]) => o && o.uid === uid)
      .map(([orderId, o]) => stripOrderProofForList({ orderId, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
      .slice(0, limitCount);
  }
}

export async function getAllOrders(limitCount = DEFAULT_QUERY_LIMIT): Promise<OrderRecord[]> {
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  try {
    const snap = await getDocs(
      fsQuery(collection(firestoreDb, 'orders'), orderBy('createdAt', 'desc'), limit(limitCount))
    );
    const list = snap.docs
      .map((docSnap) => {
        const data = docSnap.data() as Omit<OrderRecord, 'orderId'>;
        return {
          ...data,
          orderId: docSnap.id,
          createdAt: parseTimestampMs(data.createdAt),
        } as OrderRecord;
      })
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

    const store = readLocalStore();
    for (const ord of list) {
      const { orderId, ...rest } = ord;
      store.orders[orderId] = rest;
    }
    writeLocalStore(store);
    return list.map(stripOrderProofForList);
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.LIST, 'orders');
    }
    const store = readLocalStore();
    return Object.entries(store.orders)
      .filter(([, o]) => Boolean(o))
      .map(([orderId, o]) => stripOrderProofForList({ orderId, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
      .slice(0, limitCount);
  }
}

export async function loadMoreAdminOrders(
  beforeCreatedAt: number,
  pageSize = DEFAULT_QUERY_LIMIT
): Promise<OrderRecord[]> {
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const q = fsQuery(
    collection(firestoreDb, 'orders'),
    where('createdAt', '<', beforeCreatedAt),
    orderBy('createdAt', 'desc'),
    limit(pageSize)
  );
  const snap = await getDocs(q);
  return snap.docs
    .map((docSnap) => {
      const data = docSnap.data() as Omit<OrderRecord, 'orderId'>;
      return stripOrderProofForList({
        ...data,
        orderId: docSnap.id,
        createdAt: parseTimestampMs(data.createdAt),
      } as OrderRecord);
    })
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
}

async function resolveUserByReferralCode(code: string): Promise<UserRecord | null> {
  const cleanCode = (code || '').trim().toUpperCase();
  if (!cleanCode) return null;
  const firestoreDb = getFirestoreDb();
  try {
    const codeSnap = await getDoc(doc(firestoreDb, 'referralCodes', cleanCode));
    if (codeSnap.exists()) {
      const ownerUid = String((codeSnap.data() as { ownerUid?: string }).ownerUid || '');
      if (ownerUid) {
        return await getUserById(ownerUid);
      }
    }
  } catch {
    // fallback below
  }
  const store = readLocalStore();
  const entry = Object.entries(store.users).find(
    ([, u]) => u && (u.referralCode || '').trim().toUpperCase() === cleanCode
  );
  return entry ? normalizeUserRecord(entry[0], entry[1]) : null;
}

async function creditReferralCommissionsForBuyOrderFirestore(
  orderId: string,
  now: number
): Promise<void> {
  try {
    const firestoreDb = getFirestoreDb();
    const orderRef = doc(firestoreDb, 'orders', orderId);
    let orderData: OrderRecord | null = null;

    const claimed = await runFirestoreTransaction(firestoreDb, async (tx) => {
      const snap = await tx.get(orderRef);
      if (!snap.exists()) return false;
      const data = snap.data() as OrderRecord;
      if (data.type !== 'BUY' || data.referralCommissionCredited) return false;
      orderData = { ...data, orderId: snap.id };
      tx.update(orderRef, { referralCommissionCredited: true });
      return true;
    });

    if (!claimed || !orderData) return;
    const confirmedOrder = orderData as OrderRecord;
    const orderAmount = Number(confirmedOrder.amount || 0);
    if (orderAmount <= 0) return;

    const buyer = await getUserById(confirmedOrder.uid);
    if (!buyer) return;

    const buyerRefCode = (buyer.referredBy || '').trim().toUpperCase();
    if (!buyerRefCode) return;

    const levelAUser = await resolveUserByReferralCode(buyerRefCode);
    if (!levelAUser || levelAUser.uid === buyer.uid) return;

    const levelAComm = Math.round(orderAmount * 0.005 * 100) / 100;
    if (levelAComm > 0) {
      await runFirestoreTransaction(firestoreDb, async (tx) => {
        const refA = doc(firestoreDb, 'users', levelAUser.uid);
        const snapA = await tx.get(refA);
        if (!snapA.exists()) return;
        const currA = normalizeUserRecord(
          levelAUser.uid,
          snapA.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        const nextBalA = Math.round((Number(currA.walletBalance || 0) + levelAComm) * 100) / 100;
        const txId = generateId('TXN');
        tx.update(refA, {
          balance: increment(levelAComm),
          walletBalance: increment(levelAComm),
          totalCommission: increment(levelAComm),
        });
        tx.set(
          doc(firestoreDb, 'transactions', txId),
          buildFirestoreTransactionPayload(txId, {
            uid: levelAUser.uid,
            type: 'referral_commission',
            title: `Level A Referral Commission (+0.5% on ${buyer.name} Buy)`,
            message: `Earned ₹${levelAComm} Level A referral commission.`,
            status: 'approved',
            amount: levelAComm,
            balanceAfter: nextBalA,
            orderId,
            createdAt: now,
          })
        );
      });
    }

    const levelBCode = (levelAUser.referredBy || '').trim().toUpperCase();
    if (!levelBCode) return;
    const levelBUser = await resolveUserByReferralCode(levelBCode);
    if (!levelBUser || levelBUser.uid === buyer.uid || levelBUser.uid === levelAUser.uid) return;

    const levelBComm = Math.round(orderAmount * 0.0025 * 100) / 100;
    if (levelBComm > 0) {
      await runFirestoreTransaction(firestoreDb, async (tx) => {
        const refB = doc(firestoreDb, 'users', levelBUser.uid);
        const snapB = await tx.get(refB);
        if (!snapB.exists()) return;
        const currB = normalizeUserRecord(
          levelBUser.uid,
          snapB.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        const nextBalB = Math.round((Number(currB.walletBalance || 0) + levelBComm) * 100) / 100;
        const txId = generateId('TXN');
        tx.update(refB, {
          balance: increment(levelBComm),
          walletBalance: increment(levelBComm),
          totalCommission: increment(levelBComm),
        });
        tx.set(
          doc(firestoreDb, 'transactions', txId),
          buildFirestoreTransactionPayload(txId, {
            uid: levelBUser.uid,
            type: 'referral_commission',
            title: `Level B Referral Commission (+0.25% on ${buyer.name} Buy)`,
            message: `Earned ₹${levelBComm} Level B referral commission.`,
            status: 'approved',
            amount: levelBComm,
            balanceAfter: nextBalB,
            orderId,
            createdAt: now,
          })
        );
      });
    }
  } catch {
    // Non-blocking referral bonus sync
  }
}

export async function approveOrder(orderId: string): Promise<void> {
  const now = Date.now();
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();

  let approvedOrderType: 'BUY' | 'SELL' | 'sell_inr' = 'BUY';
  let buyerOrderToCreditReferral = '';

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const orderRef = doc(firestoreDb, 'orders', orderId);
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists()) {
        throw new Error('Order not found.');
      }

      const order = orderSnap.data() as OrderRecord;
      if (order.status !== 'pending' && order.status !== 'payment_submitted') {
        throw new Error('Order has already been approved or processed.');
      }

      approvedOrderType = order.type;

      const userRef = doc(firestoreDb, 'users', order.uid);
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists()) {
        throw new Error('Associated user account not found.');
      }
      const userData = normalizeUserRecord(
        order.uid,
        userSnap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
      );

      // Perform all linked document reads BEFORE any writes
      const marketRef = order.marketOrderId
        ? doc(firestoreDb, 'marketOrders', order.marketOrderId)
        : null;
      const marketSnap = marketRef ? await tx.get(marketRef) : null;
      const marketVal = marketSnap?.exists() ? (marketSnap.data() as MarketOrder) : null;

      if (order.type === 'BUY') {
        const linkedSellerOrderId =
          order.sellerOrderId || (marketVal?.sellerOrderId ? marketVal.sellerOrderId : '');
        const sellerOrderRef = linkedSellerOrderId
          ? doc(firestoreDb, 'orders', linkedSellerOrderId)
          : null;
        const sellerOrderSnap = sellerOrderRef ? await tx.get(sellerOrderRef) : null;

        const sellerUserRef =
          !order.isLateSubmission && marketVal?.sellerUid
            ? doc(firestoreDb, 'users', marketVal.sellerUid)
            : null;
        const sellerUserSnap = sellerUserRef ? await tx.get(sellerUserRef) : null;

        const creditAmount = Math.round(Number(order.totalPayout || order.amount || 0) * 100) / 100;
        const commissionAmt = Math.round(Number(order.commissionAmount || 0) * 100) / 100;
        const nextBalance = Math.round((Number(userData.walletBalance || 0) + creditAmount) * 100) / 100;
        const formattedAmt = Number(order.amount || creditAmount).toLocaleString('en-IN');
        const formattedCredit = creditAmount.toLocaleString('en-IN');

        tx.update(orderRef, {
          status: 'approved',
          approvedAt: now,
        });

        tx.update(userRef, {
          balance: increment(creditAmount),
          walletBalance: increment(creditAmount),
          totalCommission: increment(commissionAmt),
        });

        const txId = generateId('TXN');
        const notifId = generateId('NTF');
        const activityMessage = `Order ₹${formattedAmt} Approved! ₹${formattedCredit} added to your wallet.`;

        tx.set(
          doc(firestoreDb, 'transactions', txId),
          buildFirestoreTransactionPayload(txId, {
            uid: order.uid,
            type: 'buy_credit',
            title: `Order ₹${formattedAmt} Approved!`,
            message: activityMessage,
            status: 'approved',
            amount: creditAmount,
            balanceAfter: nextBalance,
            orderId,
            createdAt: now,
          })
        );

        tx.set(
          doc(firestoreDb, 'notifications', notifId),
          buildFirestoreNotificationPayload(notifId, {
            uid: order.uid,
            orderId,
            orderKind: 'order',
            status: 'approved',
            title: 'Order Approved',
            message: activityMessage,
            amount: creditAmount,
            read: false,
            createdAt: now,
          })
        );

        if (marketRef && marketVal && !order.isLateSubmission) {
          tx.update(marketRef, { status: 'completed' });
          if (sellerUserRef && sellerUserSnap?.exists()) {
            const sellerData = normalizeUserRecord(
              sellerUserRef.id,
              sellerUserSnap.data() as Partial<Omit<UserRecord, 'uid'>> & {
                phone?: unknown;
                balance?: unknown;
              }
            );
            const decAmt = Math.min(
              Number(sellerData.frozenBalance || 0),
              Number(marketVal.amount || 0)
            );
            if (decAmt > 0) {
              tx.update(sellerUserRef, { frozenBalance: increment(-decAmt) });
            }
          }
        }

        if (sellerOrderRef && sellerOrderSnap?.exists()) {
          const sellerOrder = sellerOrderSnap.data() as OrderRecord;
          if (sellerOrder.status === 'pending' || sellerOrder.status === 'payment_submitted') {
            tx.update(sellerOrderRef, {
              status: 'completed',
              approvedAt: now,
              buyerName: order.userName,
              buyerOrderId: orderId,
              utrNumber: order.utrNumber || '',
            });
          }
        }

        buyerOrderToCreditReferral = orderId;
      } else {
        // SELL withdrawal approval
        const buyerOrderRef =
          marketVal && !isActiveMarketStatus(marketVal.status) && marketVal.buyerOrderId
            ? doc(firestoreDb, 'orders', marketVal.buyerOrderId)
            : null;
        const buyerOrderSnap = buyerOrderRef ? await tx.get(buyerOrderRef) : null;

        const buyerUserRef =
          marketVal && !isActiveMarketStatus(marketVal.status) && marketVal.claimedByUid
            ? doc(firestoreDb, 'users', marketVal.claimedByUid)
            : null;
        const buyerUserSnap = buyerUserRef ? await tx.get(buyerUserRef) : null;

        const sellAmt = Math.round(Number(order.amount || 0) * 100) / 100;
        let balanceAfterSell = Number(userData.walletBalance || 0);

        if (order.isEscrowHeld || order.type === 'sell_inr') {
          const decFrozen = Math.min(Number(userData.frozenBalance || 0), sellAmt);
          if (decFrozen > 0) {
            tx.update(userRef, { frozenBalance: increment(-decFrozen) });
          }
        } else {
          if (Number(userData.walletBalance || 0) < sellAmt) {
            throw new Error('Insufficient user wallet balance to approve withdrawal.');
          }
          balanceAfterSell = Math.round((Number(userData.walletBalance || 0) - sellAmt) * 100) / 100;
          tx.update(userRef, {
            balance: increment(-sellAmt),
            walletBalance: increment(-sellAmt),
          });
        }

        tx.update(orderRef, {
          status: 'approved',
          approvedAt: now,
        });

        const sellerTxId = generateId('TXN');
        const sellerNotifId = generateId('NTF');
        const sellMsg = `Sell Order ₹${sellAmt.toLocaleString('en-IN')} Approved & settled.`;
        tx.set(
          doc(firestoreDb, 'transactions', sellerTxId),
          buildFirestoreTransactionPayload(sellerTxId, {
            uid: order.uid,
            type: 'sell_release',
            title: `Sell Order ₹${sellAmt.toLocaleString('en-IN')} Approved`,
            message: sellMsg,
            status: 'approved',
            amount: 0,
            balanceAfter: balanceAfterSell,
            orderId,
            createdAt: now,
          })
        );
        tx.set(
          doc(firestoreDb, 'notifications', sellerNotifId),
          buildFirestoreNotificationPayload(sellerNotifId, {
            uid: order.uid,
            orderId,
            orderKind: 'order',
            status: 'approved',
            title: 'Sell Order Approved',
            message: sellMsg,
            amount: sellAmt,
            read: false,
            createdAt: now,
          })
        );

        if (marketRef && marketVal) {
          if (isActiveMarketStatus(marketVal.status)) {
            tx.delete(marketRef);
          } else {
            tx.update(marketRef, { status: 'completed' });
            if (buyerUserRef && buyerUserSnap?.exists() && marketVal.claimedByUid) {
              const buyerData = normalizeUserRecord(
                marketVal.claimedByUid,
                buyerUserSnap.data() as Partial<Omit<UserRecord, 'uid'>> & {
                  phone?: unknown;
                  balance?: unknown;
                }
              );
              const buyerCredit = Math.round(
                Number(marketVal.totalReturn || marketVal.amount || 0) * 100
              ) / 100;
              const buyerComm = Math.round(Number(marketVal.commissionAmount || 0) * 100) / 100;
              const nextBuyerBal =
                Math.round((Number(buyerData.walletBalance || 0) + buyerCredit) * 100) / 100;

              tx.update(buyerUserRef, {
                balance: increment(buyerCredit),
                walletBalance: increment(buyerCredit),
                totalCommission: increment(buyerComm),
              });

              const buyerTxId = generateId('TXN');
              const buyerNotifId = generateId('NTF');
              const buyerMsg = `Order ₹${buyerCredit.toLocaleString('en-IN')} Approved! Balance added to your wallet.`;
              tx.set(
                doc(firestoreDb, 'transactions', buyerTxId),
                buildFirestoreTransactionPayload(buyerTxId, {
                  uid: marketVal.claimedByUid,
                  type: 'buy_credit',
                  title: `Buy Order Completed (+₹${buyerCredit.toLocaleString('en-IN')})`,
                  message: buyerMsg,
                  status: 'approved',
                  amount: buyerCredit,
                  balanceAfter: nextBuyerBal,
                  orderId: marketVal.buyerOrderId || orderId,
                  createdAt: now,
                })
              );
              tx.set(
                doc(firestoreDb, 'notifications', buyerNotifId),
                buildFirestoreNotificationPayload(buyerNotifId, {
                  uid: marketVal.claimedByUid,
                  orderId: marketVal.buyerOrderId || orderId,
                  orderKind: 'order',
                  status: 'approved',
                  title: 'Order Approved',
                  message: buyerMsg,
                  amount: buyerCredit,
                  read: false,
                  createdAt: now,
                })
              );
            }
            if (buyerOrderRef && buyerOrderSnap?.exists()) {
              tx.update(buyerOrderRef, { status: 'completed', approvedAt: now });
              buyerOrderToCreditReferral = buyerOrderRef.id;
            }
          }
        }
      }
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.WRITE, `orders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to approve order.'));
  }

  if (approvedOrderType === 'BUY' || buyerOrderToCreditReferral) {
    await creditReferralCommissionsForBuyOrderFirestore(
      buyerOrderToCreditReferral || orderId,
      now
    );
  }
}

export async function rejectOrder(orderId: string, reason?: string): Promise<void> {
  const now = Date.now();
  const cleanReason = (reason || '').trim();
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const orderRef = doc(firestoreDb, 'orders', orderId);
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists()) {
        throw new Error('Order not found.');
      }

      const order = orderSnap.data() as OrderRecord;
      if (order.status !== 'pending' && order.status !== 'payment_submitted') {
        throw new Error('Order has already been processed.');
      }

      const userRef = doc(firestoreDb, 'users', order.uid);
      const userSnap = await tx.get(userRef);
      const userData = userSnap.exists()
        ? normalizeUserRecord(
            order.uid,
            userSnap.data() as Partial<Omit<UserRecord, 'uid'>> & {
              phone?: unknown;
              balance?: unknown;
            }
          )
        : null;

      const marketRef = order.marketOrderId
        ? doc(firestoreDb, 'marketOrders', order.marketOrderId)
        : null;
      const marketSnap = marketRef ? await tx.get(marketRef) : null;
      const marketItem = marketSnap?.exists() ? (marketSnap.data() as MarketOrder) : null;

      if (order.type === 'SELL' || order.type === 'sell_inr') {
        const buyerOrderRef = marketItem?.buyerOrderId
          ? doc(firestoreDb, 'orders', marketItem.buyerOrderId)
          : null;
        const buyerOrderSnap = buyerOrderRef ? await tx.get(buyerOrderRef) : null;

        tx.update(orderRef, {
          status: 'rejected',
          rejectedAt: now,
          ...(cleanReason ? { rejectionReason: cleanReason } : {}),
        });

        const amt = Math.round(Number(order.amount || 0) * 100) / 100;
        let nextWallet = Number(userData?.walletBalance || 0);

        if ((order.isEscrowHeld || order.type === 'sell_inr') && userData) {
          const refundFrozen = Math.min(Number(userData.frozenBalance || 0), amt);
          nextWallet = Math.round((Number(userData.walletBalance || 0) + amt) * 100) / 100;
          tx.update(userRef, {
            balance: increment(amt),
            walletBalance: increment(amt),
            ...(refundFrozen > 0 ? { frozenBalance: increment(-refundFrozen) } : {}),
          });
          const txId = generateId('TXN');
          const msg = `Sell Order ₹${amt.toLocaleString('en-IN')} Rejected & Refunded to wallet.`;
          tx.set(
            doc(firestoreDb, 'transactions', txId),
            buildFirestoreTransactionPayload(txId, {
              uid: order.uid,
              type: 'sell_refund',
              title: `Sell Order Rejected & Refunded (+₹${amt.toLocaleString('en-IN')})`,
              message: msg,
              status: 'rejected',
              amount: amt,
              balanceAfter: nextWallet,
              orderId,
              ...(cleanReason ? { note: cleanReason } : {}),
              createdAt: now,
            })
          );
          const notifId = generateId('NTF');
          tx.set(
            doc(firestoreDb, 'notifications', notifId),
            buildFirestoreNotificationPayload(notifId, {
              uid: order.uid,
              orderId,
              orderKind: 'order',
              status: 'rejected',
              title: 'Sell Order Rejected & Refunded',
              message: msg,
              amount: amt,
              read: false,
              createdAt: now,
            })
          );
        }

        if (buyerOrderRef && buyerOrderSnap?.exists()) {
          tx.update(buyerOrderRef, { status: 'rejected', rejectedAt: now });
        }
        if (marketRef && marketSnap?.exists()) {
          tx.delete(marketRef);
        }
        return;
      }

      // BUY order rejection
      const linkedSellerOrderId =
        !order.isLateSubmission && (order.sellerOrderId || marketItem?.sellerOrderId)
          ? order.sellerOrderId || marketItem?.sellerOrderId || ''
          : '';
      const sellerOrderRef = linkedSellerOrderId
        ? doc(firestoreDb, 'orders', linkedSellerOrderId)
        : null;
      const sellerOrderSnap = sellerOrderRef ? await tx.get(sellerOrderRef) : null;
      const sellerOrderData = sellerOrderSnap?.exists()
        ? (sellerOrderSnap.data() as OrderRecord)
        : null;
      const sellerUserRef =
        sellerOrderData && sellerOrderData.isEscrowHeld
          ? doc(firestoreDb, 'users', sellerOrderData.uid)
          : null;
      const sellerUserSnap = sellerUserRef ? await tx.get(sellerUserRef) : null;

      tx.update(orderRef, {
        status: 'rejected',
        rejectedAt: now,
        ...(cleanReason ? { rejectionReason: cleanReason } : {}),
      });

      const currentBal = Number(userData?.walletBalance || 0);
      const formattedAmt = Number(order.amount || 0).toLocaleString('en-IN');
      const rejectMsg = cleanReason
        ? `Order ₹${formattedAmt} Rejected: ${cleanReason}`
        : `Order ₹${formattedAmt} Rejected. No balance was added.`;

      const txId = generateId('TXN');
      const notifId = generateId('NTF');
      tx.set(
        doc(firestoreDb, 'transactions', txId),
        buildFirestoreTransactionPayload(txId, {
          uid: order.uid,
          type: 'order_rejected',
          title: `Order ₹${formattedAmt} Rejected`,
          message: rejectMsg,
          status: 'rejected',
          amount: 0,
          balanceAfter: currentBal,
          orderId,
          ...(cleanReason ? { note: cleanReason } : {}),
          createdAt: now,
        })
      );
      tx.set(
        doc(firestoreDb, 'notifications', notifId),
        buildFirestoreNotificationPayload(notifId, {
          uid: order.uid,
          orderId,
          orderKind: 'order',
          status: 'rejected',
          title: 'Order Rejected',
          message: rejectMsg,
          amount: Number(order.amount || 0),
          read: false,
          createdAt: now,
        })
      );

      if (!order.isLateSubmission && marketRef && marketSnap?.exists()) {
        if (linkedSellerOrderId && sellerOrderRef && sellerOrderData) {
          if (
            sellerOrderData.status === 'pending' ||
            sellerOrderData.status === 'payment_submitted'
          ) {
            tx.update(sellerOrderRef, { status: 'rejected', rejectedAt: now });
            if (sellerOrderData.isEscrowHeld && sellerUserRef && sellerUserSnap?.exists()) {
              const su = normalizeUserRecord(
                sellerOrderData.uid,
                sellerUserSnap.data() as Partial<Omit<UserRecord, 'uid'>> & {
                  phone?: unknown;
                  balance?: unknown;
                }
              );
              const refundAmt = Math.round(Number(sellerOrderData.amount || 0) * 100) / 100;
              const refundFrozen = Math.min(Number(su.frozenBalance || 0), refundAmt);
              const nextSellerBal =
                Math.round((Number(su.walletBalance || 0) + refundAmt) * 100) / 100;
              tx.update(sellerUserRef, {
                balance: increment(refundAmt),
                walletBalance: increment(refundAmt),
                ...(refundFrozen > 0 ? { frozenBalance: increment(-refundFrozen) } : {}),
              });
              const sTxId = generateId('TXN');
              tx.set(
                doc(firestoreDb, 'transactions', sTxId),
                buildFirestoreTransactionPayload(sTxId, {
                  uid: sellerOrderData.uid,
                  type: 'sell_refund',
                  title: `Escrow Refunded (+₹${refundAmt.toLocaleString('en-IN')})`,
                  message: `Escrow ₹${refundAmt.toLocaleString('en-IN')} refunded after buyer payment rejection.`,
                  status: 'info',
                  amount: refundAmt,
                  balanceAfter: nextSellerBal,
                  orderId: linkedSellerOrderId,
                  createdAt: now,
                })
              );
            }
          }
          tx.delete(marketRef);
        } else {
          tx.update(marketRef, {
            status: marketItem?.sellerUid ? 'active' : 'available',
            claimedByUid: '',
            claimedByName: '',
            utrNumber: '',
            proofImageBase64: '',
            paymentScreenshot: '',
            buyerOrderId: '',
          });
        }
      }
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.WRITE, `orders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to reject order.'));
  }
}

export async function getAllMarketOrders(
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<MarketOrder[]> {
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  try {
    const snap = await getDocs(
      fsQuery(
        collection(firestoreDb, 'marketOrders'),
        orderBy('createdAt', 'desc'),
        limit(limitCount)
      )
    );
    const list = snap.docs
      .map((docSnap) => {
        const data = docSnap.data() as Omit<MarketOrder, 'id'>;
        return {
          ...data,
          id: docSnap.id,
          createdAt: parseTimestampMs(data.createdAt),
        } as MarketOrder;
      })
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    const store = readLocalStore();
    store.marketOrders = {};
    for (const item of list) {
      const { id, ...rest } = item;
      store.marketOrders[id] = rest;
    }
    writeLocalStore(store);
    return list.map(stripMarketOrderProofForList);
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.LIST, 'marketOrders');
    }
    const store = readLocalStore();
    return Object.entries(store.marketOrders)
      .map(([id, m]) => stripMarketOrderProofForList({ ...m, id }))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limitCount);
  }
}

export async function loadMoreAdminMarketOrders(
  beforeCreatedAt: number,
  pageSize = DEFAULT_QUERY_LIMIT
): Promise<MarketOrder[]> {
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const q = fsQuery(
    collection(firestoreDb, 'marketOrders'),
    where('createdAt', '<', beforeCreatedAt),
    orderBy('createdAt', 'desc'),
    limit(pageSize)
  );
  const snap = await getDocs(q);
  return snap.docs
    .map((docSnap) => {
      const data = docSnap.data() as Omit<MarketOrder, 'id'>;
      return stripMarketOrderProofForList({
        ...data,
        id: docSnap.id,
        createdAt: parseTimestampMs(data.createdAt),
      } as MarketOrder);
    })
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export function buildPoolMarketOrdersSnapshot(
  all: MarketOrder[],
  uid: string
): {
  available: MarketOrder[];
  activeClaim: MarketOrder | null;
  sellerOrders: MarketOrder[];
  buyerSubmittedOrders: MarketOrder[];
  expiredOwnClaims: MarketOrder[];
} {
  const now = Date.now();
  const available: MarketOrder[] = [];
  let activeClaim: MarketOrder | null = null;
  const sellerOrders: MarketOrder[] = [];
  const buyerSubmittedOrders: MarketOrder[] = [];
  const expiredOwnClaims: MarketOrder[] = [];

  for (const item of all) {
    const isOwnSellOrder = Boolean(item.sellerUid && item.sellerUid === uid);

    if (isActiveMarketStatus(item.status)) {
      available.push(item);
    } else if (isLockedMarketStatus(item.status)) {
      const lockTs = Number(item.lockedAt || item.claimedAt || item.createdAt || 0);
      const isExpired =
        (Boolean(item.expiresAt) && now >= Number(item.expiresAt)) ||
        (lockTs > 0 && now - lockTs >= CLAIM_EXPIRY_MS);
      const isClaimedByUser = !isOwnSellOrder && (item.claimedByUid === uid || item.buyerId === uid);

      if (isClaimedByUser && !isExpired) {
        if (!activeClaim) activeClaim = item;
      } else if (isExpired) {
        if (isClaimedByUser) {
          expiredOwnClaims.push(item);
        }
        available.push({
          ...item,
          status: item.sellerUid ? 'active' : 'available',
          claimedByUid: '',
          claimedByName: '',
          buyerId: '',
          lockedAt: 0,
          expiresAt: 0,
        });
      } else if (isOwnSellOrder) {
        sellerOrders.push(item);
      }
    } else if (item.status === 'payment_submitted' || item.status === 'under_appeal') {
      if (isOwnSellOrder) {
        sellerOrders.push(item);
      } else if (item.claimedByUid === uid || item.buyerId === uid) {
        buyerSubmittedOrders.push(item);
      }
    }
  }

  const priority: Record<string, number> = {
    payment_submitted: 0,
    under_appeal: 1,
    locked: 2,
    pending_payment: 2,
    claimed: 2,
  };
  sellerOrders.sort(
    (a, b) =>
      (priority[a.status] ?? 9) - (priority[b.status] ?? 9) ||
      Number(b.paymentSubmittedAt || b.createdAt) - Number(a.paymentSubmittedAt || a.createdAt)
  );
  buyerSubmittedOrders.sort(
    (a, b) =>
      Number(b.paymentSubmittedAt || b.createdAt) - Number(a.paymentSubmittedAt || a.createdAt)
  );

  return { available, activeClaim, sellerOrders, buyerSubmittedOrders, expiredOwnClaims };
}

export async function getPoolMarketOrdersForUser(uid: string): Promise<{
  available: MarketOrder[];
  activeClaim: MarketOrder | null;
  sellerOrders: MarketOrder[];
  buyerSubmittedOrders: MarketOrder[];
}> {
  const userRecord = await getUserById(uid).catch(() => null);
  if (userRecord) {
    await cleanupExpiredMarketOrders(userRecord).catch(() => null);
  }

  const all = await getAllMarketOrders();
  const {
    available,
    activeClaim,
    sellerOrders,
    buyerSubmittedOrders,
    expiredOwnClaims,
  } = buildPoolMarketOrdersSnapshot(all, uid);

  if (expiredOwnClaims.length > 0 && userRecord) {
    await Promise.all(
      expiredOwnClaims.map((item) =>
        expireClaimedMarketOrder(item.id, userRecord, item).catch(() => null)
      )
    );
  }

  return { available, activeClaim, sellerOrders, buyerSubmittedOrders };
}

export async function createMarketOrder(input: {
  amount: number;
  commissionRate: number;
  upiId: string;
  upiApp?: string;
  qrUrl?: string;
}): Promise<MarketOrder> {
  const amount = Math.round(Number(input.amount));
  const commissionRate = Number(input.commissionRate);
  const upiId = (input.upiId || '').trim();
  const upiApp = (input.upiApp || '').trim();
  const qrUrl = (input.qrUrl || '').trim();

  if (!Number.isFinite(amount) || amount < 100) {
    throw new Error('Please enter a valid market order amount (minimum ₹100).');
  }
  if (!upiId || !upiId.includes('@')) {
    throw new Error('Please enter a valid UPI ID for this market order.');
  }

  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const commissionAmount = Math.round((amount * commissionRate) / 100);
  const totalReturn = amount + commissionAmount;
  const id = generateId('MKT');

  const fullRecord: MarketOrder = stripUndefined<MarketOrder>({
    id,
    amount,
    commissionRate,
    commissionAmount,
    totalReturn,
    upiId,
    upiApp: upiApp || undefined,
    qrUrl,
    status: 'active',
    claimedByUid: '',
    claimedByName: '',
    utrNumber: '',
    proofImageBase64: '',
    createdAt: Date.now(),
  });

  try {
    await setDoc(doc(firestoreDb, 'marketOrders', id), fullRecord);
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.CREATE, `marketOrders/${id}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to create market order.'));
  }

  const store = readLocalStore();
  const { id: _omitId, ...rest } = fullRecord;
  void _omitId;
  store.marketOrders[id] = rest;
  writeLocalStore(store);
  return fullRecord;
}

export async function seedDemoMarketOrders(settings: AppSettings): Promise<MarketOrder[]> {
  const presets: { amount: number; upiApp: string }[] = [
    { amount: 2500, upiApp: 'mobikwik' },
    { amount: 5000, upiApp: 'fampay' },
    { amount: 10000, upiApp: 'supermoney' },
    { amount: 15000, upiApp: 'freecharge' },
    { amount: 20000, upiApp: 'phonepe' },
    { amount: 30000, upiApp: 'paytm' },
    { amount: 40000, upiApp: 'navi' },
    { amount: 50000, upiApp: 'airtel' },
  ];
  const created: MarketOrder[] = [];
  for (const preset of presets) {
    const order = await createMarketOrder({
      amount: preset.amount,
      commissionRate: settings.commissionPercent,
      upiId: settings.adminUpiId,
      upiApp: preset.upiApp,
      qrUrl: settings.adminQrUrl,
    });
    created.push(order);
  }
  return created;
}

export async function claimMarketOrder(
  marketOrderId: string,
  user: UserRecord
): Promise<MarketOrder> {
  const now = Date.now();
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();

  const [allMarket, userOrders] = await Promise.all([
    getAllMarketOrders(),
    getUserOrders(user.uid),
  ]);

  const hasOtherLocked = allMarket.some(
    (m) =>
      m.id !== marketOrderId &&
      isLockedMarketStatus(m.status) &&
      m.claimedByUid === user.uid &&
      now - Number(m.claimedAt || m.createdAt || 0) < CLAIM_EXPIRY_MS
  );
  const hasActiveBuyOrder = userOrders.some(
    (o) =>
      o.type === 'BUY' &&
      (o.status === 'pending' || o.status === 'payment_submitted' || o.status === 'under_appeal')
  );
  if (hasOtherLocked || hasActiveBuyOrder) {
    throw new Error('You already have an active Buy order in progress. Please complete or cancel it first.');
  }

  try {
    let lockedResult: MarketOrder | null = null;
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const itemRef = doc(firestoreDb, 'marketOrders', marketOrderId);
      const snap = await tx.get(itemRef);
      if (!snap.exists()) throw new Error('Market order no longer exists.');
      const current = snap.data() as MarketOrder;
      if (current.sellerUid && current.sellerUid === user.uid) {
        throw new Error('You cannot accept or buy your own sell order.');
      }

      const isExpired =
        isLockedMarketStatus(current.status) &&
        ((Boolean(current.expiresAt) && now >= Number(current.expiresAt)) ||
          now - Number(current.lockedAt || current.claimedAt || current.createdAt || 0) >= CLAIM_EXPIRY_MS);
      const wasLockedByUser =
        isLockedMarketStatus(current.status) &&
        (current.claimedByUid === user.uid || current.buyerId === user.uid);

      if (!isActiveMarketStatus(current.status) && !isExpired && !wasLockedByUser) {
        throw new Error('This order was just locked by another buyer. Please pick another order.');
      }

      const nextClaimedAt =
        wasLockedByUser && current.claimedAt && !isExpired ? current.claimedAt : now;
      const lockedAt = nextClaimedAt;
      const expiresAt = lockedAt + CLAIM_EXPIRY_MS;
      tx.update(itemRef, {
        status: 'locked',
        claimedByUid: user.uid,
        claimedByName: user.name,
        claimedAt: nextClaimedAt,
        buyerId: user.uid,
        lockedAt,
        expiresAt,
      });
      lockedResult = {
        ...current,
        id: marketOrderId,
        status: 'locked',
        claimedByUid: user.uid,
        claimedByName: user.name,
        claimedAt: nextClaimedAt,
        buyerId: user.uid,
        lockedAt,
        expiresAt,
      };
    });

    if (!lockedResult) {
      throw new Error('Could not lock this order.');
    }
    return lockedResult;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `marketOrders/${marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Could not lock this order.'));
  }
}

export async function releaseMarketOrder(marketOrderId: string, uid: string): Promise<void> {
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const itemRef = doc(firestoreDb, 'marketOrders', marketOrderId);
      const snap = await tx.get(itemRef);
      if (!snap.exists()) return;
      const current = snap.data() as MarketOrder;
      if (
        isLockedMarketStatus(current.status) &&
        (current.claimedByUid === uid || current.buyerId === uid)
      ) {
        tx.update(itemRef, {
          status: current.sellerUid ? 'active' : 'available',
          claimedByUid: '',
          claimedByName: '',
          buyerId: '',
          lockedAt: 0,
          expiresAt: 0,
        });
      }
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `marketOrders/${marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to release locked order.'));
  }
}

export async function submitClaimedMarketOrder(input: {
  marketOrderId: string;
  user: UserRecord;
  utrNumber: string;
  payerUpiId?: string;
  proofImageBase64: string;
}): Promise<OrderRecord> {
  const utrNumber = (input.utrNumber || '').trim().toUpperCase();
  const payerUpiId = (input.payerUpiId || '').trim();
  const screenshot = (input.proofImageBase64 || '').trim();

  if (!/^[A-Za-z0-9]{8,24}$/.test(utrNumber)) {
    throw new Error('Please enter a valid UTR / Reference number (8-24 alphanumeric characters).');
  }
  if (!isValidSafeImageUrl(screenshot)) {
    throw new Error('Please upload a payment screenshot or provide a valid image URL.');
  }
  if (screenshot.length > 890000) {
    throw new Error('Payment screenshot is too large. Please upload a smaller image.');
  }

  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  const now = Date.now();
  const orderId = generateId('ORD');

  let createdOrder: OrderRecord | null = null;

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const marketRef = doc(firestoreDb, 'marketOrders', input.marketOrderId);
      const marketSnap = await tx.get(marketRef);
      if (!marketSnap.exists()) throw new Error('Market order not found.');
      const marketItem = marketSnap.data() as MarketOrder;
      if (!isLockedMarketStatus(marketItem.status) || marketItem.claimedByUid !== input.user.uid) {
        throw new Error('Order lock expired or is no longer locked by you.');
      }

      const sellerOrderRef = marketItem.sellerOrderId
        ? doc(firestoreDb, 'orders', marketItem.sellerOrderId)
        : null;
      const sellerOrderSnap = sellerOrderRef ? await tx.get(sellerOrderRef) : null;

      const isSellerOrder = Boolean(marketItem.sellerUid);
      const nextOrderStatus: OrderStatus = isSellerOrder ? 'payment_submitted' : 'pending';

      const orderBody: Omit<OrderRecord, 'orderId'> = stripUndefined({
        uid: input.user.uid,
        userName: input.user.name,
        userMobile: input.user.mobile,
        type: 'BUY',
        amount: marketItem.amount,
        commissionRate: marketItem.commissionRate,
        commissionAmount: marketItem.commissionAmount,
        totalPayout: marketItem.totalReturn,
        utrNumber,
        payerUpiId: payerUpiId || undefined,
        proofImageBase64: screenshot,
        paymentScreenshot: screenshot,
        status: nextOrderStatus,
        createdAt: marketItem.claimedAt || now,
        paymentSubmittedAt: now,
        marketOrderId: input.marketOrderId,
        sellerUid: marketItem.sellerUid || undefined,
        sellerName: marketItem.sellerName || undefined,
        sellerOrderId: marketItem.sellerOrderId || undefined,
      });

      tx.set(doc(firestoreDb, 'orders', orderId), stripUndefined({ orderId, ...orderBody }));
      tx.update(
        marketRef,
        stripUndefined({
          utrNumber,
          payerUpiId: payerUpiId || undefined,
          proofImageBase64: screenshot,
          paymentScreenshot: screenshot,
          paymentSubmittedAt: now,
          buyerOrderId: orderId,
          status: isSellerOrder ? 'payment_submitted' : 'completed',
        })
      );

      if (sellerOrderRef && sellerOrderSnap?.exists()) {
        tx.update(sellerOrderRef, {
          status: 'payment_submitted',
          utrNumber,
          proofImageBase64: screenshot,
          paymentScreenshot: screenshot,
          paymentSubmittedAt: now,
          buyerUid: input.user.uid,
          buyerName: input.user.name,
          buyerOrderId: orderId,
        });
      }

      createdOrder = { orderId, ...orderBody };
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.WRITE, `marketOrders/${input.marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to submit payment proof.'));
  }

  if (!createdOrder) {
    throw new Error('Could not record submitted order.');
  }
  return createdOrder;
}

export async function releaseEscrowBySeller(input: {
  marketOrderId: string;
  sellerUid: string;
}): Promise<{
  marketOrder: MarketOrder;
  newSellerFrozenBalance: number;
}> {
  const now = Date.now();
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();

  let releasedMarketOrder: MarketOrder | null = null;
  let newSellerFrozenBalance = 0;

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const marketRef = doc(firestoreDb, 'marketOrders', input.marketOrderId);
      const marketSnap = await tx.get(marketRef);
      if (!marketSnap.exists()) {
        throw new Error('Market order not found.');
      }

      const marketItem = marketSnap.data() as Omit<MarketOrder, 'id'>;
      if (marketItem.sellerUid !== input.sellerUid) {
        throw new Error('Only the seller of this order can confirm and release funds.');
      }
      if (marketItem.status !== 'payment_submitted') {
        throw new Error('Only orders with submitted payment proof can be released.');
      }

      const sellerRef = doc(firestoreDb, 'users', input.sellerUid);
      const sellerSnap = await tx.get(sellerRef);
      if (!sellerSnap.exists()) {
        throw new Error('Seller account not found.');
      }
      const sellerData = normalizeUserRecord(
        input.sellerUid,
        sellerSnap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
      );

      const sellerOrderRef = marketItem.sellerOrderId
        ? doc(firestoreDb, 'orders', marketItem.sellerOrderId)
        : null;
      const sellerOrderSnap = sellerOrderRef ? await tx.get(sellerOrderRef) : null;

      const buyerOrderRef = marketItem.buyerOrderId
        ? doc(firestoreDb, 'orders', marketItem.buyerOrderId)
        : null;
      const buyerOrderSnap = buyerOrderRef ? await tx.get(buyerOrderRef) : null;

      const amount = Number(marketItem.amount || 0);
      const exactTotalReturn = Number(marketItem.totalReturn ?? amount);
      const exactCommission = Number(marketItem.commissionAmount ?? 0);
      const sellerWallet = Math.round(Number(sellerData.walletBalance || 0) * 100) / 100;
      newSellerFrozenBalance =
        Math.round(Math.max(0, Number(sellerData.frozenBalance || 0) - amount) * 100) / 100;

      tx.update(marketRef, { status: 'completed' });
      tx.update(sellerRef, {
        balance: sellerWallet,
        walletBalance: sellerWallet,
        frozenBalance: newSellerFrozenBalance,
      });

      if (marketItem.claimedByUid) {
        const buyerRef = doc(firestoreDb, 'users', marketItem.claimedByUid);
        tx.update(buyerRef, {
          balance: increment(exactTotalReturn),
          walletBalance: increment(exactTotalReturn),
          totalCommission: increment(exactCommission),
          lastReleasedMarketOrderId: input.marketOrderId,
        });
      }

      if (sellerOrderRef && sellerOrderSnap?.exists()) {
        tx.update(sellerOrderRef, { status: 'completed', approvedAt: now });
      }
      if (buyerOrderRef && buyerOrderSnap?.exists()) {
        tx.update(buyerOrderRef, { status: 'completed', approvedAt: now });
      }

      const targetOrderId = marketItem.buyerOrderId || input.marketOrderId;
      const buyerOrderTotalPayout = buyerOrderSnap?.exists()
        ? Number((buyerOrderSnap.data() as OrderRecord).totalPayout ?? exactTotalReturn)
        : exactTotalReturn;

      if (marketItem.claimedByUid) {
        const buyerTxId = generateId('TXN');
        tx.set(
          doc(firestoreDb, 'transactions', buyerTxId),
          buildFirestoreTransactionPayload(buyerTxId, {
            uid: marketItem.claimedByUid,
            type: 'buy_credit',
            title: `Buy Order Completed (+₹${buyerOrderTotalPayout.toLocaleString('en-IN')})`,
            message: `Seller verified payment & released ₹${buyerOrderTotalPayout.toLocaleString('en-IN')} to your wallet.`,
            status: 'approved',
            amount: buyerOrderTotalPayout,
            balanceAfter: buyerOrderTotalPayout,
            orderId: targetOrderId,
            createdAt: now,
          })
        );

        const notifId = generateId('NTF');
        tx.set(
          doc(firestoreDb, 'notifications', notifId),
          stripUndefined({
            id: notifId,
            uid: marketItem.claimedByUid,
            orderId: targetOrderId,
            orderKind: 'order',
            status: 'approved',
            title: 'Payment Verified & Funds Released!',
            message: `Seller verified your UTR and released ₹${buyerOrderTotalPayout.toLocaleString('en-IN')} to your wallet.`,
            amount: buyerOrderTotalPayout,
            read: false,
            createdAt: now,
          })
        );
      }

      const sellerTxId = generateId('TXN');
      tx.set(
        doc(firestoreDb, 'transactions', sellerTxId),
        buildFirestoreTransactionPayload(sellerTxId, {
          uid: input.sellerUid,
          type: 'sell_release',
          title: `Sell Order ₹${amount.toLocaleString('en-IN')} Released`,
          message: `Verified buyer payment and released ₹${amount.toLocaleString('en-IN')} from reserved balance.`,
          status: 'approved',
          amount: 0,
          balanceAfter: sellerWallet,
          orderId: marketItem.sellerOrderId || input.marketOrderId,
          createdAt: now,
        })
      );

      releasedMarketOrder = {
        ...marketItem,
        id: input.marketOrderId,
        status: 'completed',
      };
    });

    if (!releasedMarketOrder) {
      throw new Error('Could not release market order.');
    }

    const finalizedOrder = releasedMarketOrder as MarketOrder;
    if (finalizedOrder.buyerOrderId) {
      await creditReferralCommissionsForBuyOrderFirestore(finalizedOrder.buyerOrderId, now);
    }

    const store = readLocalStore();
    if (store.marketOrders[input.marketOrderId]) {
      store.marketOrders[input.marketOrderId].status = 'completed';
    }
    if (store.users[input.sellerUid]) {
      store.users[input.sellerUid].frozenBalance = newSellerFrozenBalance;
    }
    if (finalizedOrder.sellerOrderId && store.orders[finalizedOrder.sellerOrderId]) {
      store.orders[finalizedOrder.sellerOrderId].status = 'completed';
      store.orders[finalizedOrder.sellerOrderId].approvedAt = now;
    }
    if (finalizedOrder.buyerOrderId && store.orders[finalizedOrder.buyerOrderId]) {
      store.orders[finalizedOrder.buyerOrderId].status = 'completed';
      store.orders[finalizedOrder.buyerOrderId].approvedAt = now;
    }
    writeLocalStore(store);

    return {
      marketOrder: finalizedOrder,
      newSellerFrozenBalance,
    };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `marketOrders/${input.marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Could not release balance.'));
  }
}

export async function submitAppeal(input: {
  marketOrderId: string;
  orderId?: string;
  currentUser: UserRecord;
  bankName: string;
  utrNumber: string;
  screenshotUrl: string;
  videoProofUrl: string;
  reason: string;
}): Promise<AppealRecord> {
  const bankName = (input.bankName || '').trim();
  const utrNumber = (input.utrNumber || '').trim().toUpperCase();
  const screenshotUrl = (input.screenshotUrl || '').trim();
  const videoProofUrl = (input.videoProofUrl || '').trim();
  const reason = (input.reason || '').trim();

  if (bankName.length < 2) {
    throw new Error('Please enter the bank name where the payment was sent from.');
  }
  if (utrNumber.length < 6) {
    throw new Error('Please enter a valid UTR / Reference number.');
  }
  if (!isValidSafeImageUrl(screenshotUrl)) {
    throw new Error('Please attach a valid payment screenshot proof.');
  }
  if (!isValidSafeVideoUrl(videoProofUrl)) {
    throw new Error(
      'Please upload a screen recording / video proof (MP4/WEBM/MOV) or paste a valid video URL.'
    );
  }
  if (reason.length < 5) {
    throw new Error('Please provide a clear description explaining the dispute.');
  }

  const now = Date.now();
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  const appealId = generateId('APL');
  let createdAppeal: AppealRecord | null = null;

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const marketRef = doc(firestoreDb, 'marketOrders', input.marketOrderId);
      const marketSnap = await tx.get(marketRef);
      if (!marketSnap.exists()) {
        throw new Error('Order could not be found in market pool.');
      }

      const marketItem = marketSnap.data() as Omit<MarketOrder, 'id'>;
      if (
        marketItem.status === 'completed' ||
        marketItem.status === 'cancelled' ||
        marketItem.status === 'cancelled_by_admin' ||
        marketItem.status === 'under_appeal'
      ) {
        throw new Error('This order cannot be appealed in its current status.');
      }

      const buyerId = marketItem.claimedByUid || '';
      const sellerId = marketItem.sellerUid || '';
      const isBuyer = buyerId === input.currentUser.uid;
      const isSeller = Boolean(sellerId && sellerId === input.currentUser.uid);
      if (!isBuyer && !isSeller) {
        throw new Error('Only the buyer or seller of this order can file an appeal.');
      }

      const sellerRef = isSeller ? doc(firestoreDb, 'users', input.currentUser.uid) : null;
      const sellerSnap = sellerRef ? await tx.get(sellerRef) : null;

      const orderIdsToCheck = Array.from(
        new Set(
          [input.orderId, marketItem.buyerOrderId, marketItem.sellerOrderId].filter(
            (id): id is string => Boolean(id)
          )
        )
      );
      const orderSnaps = await Promise.all(
        orderIdsToCheck.map(async (oid) => ({
          ref: doc(firestoreDb, 'orders', oid),
          snap: await tx.get(doc(firestoreDb, 'orders', oid)),
        }))
      );

      const amount = Number(marketItem.amount || 0);

      if (isSeller && sellerRef && sellerSnap?.exists()) {
        const sellerData = normalizeUserRecord(
          input.currentUser.uid,
          sellerSnap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        const currWallet = Math.round(Number(sellerData.walletBalance || 0) * 100) / 100;
        const currFrozen = Math.round(Number(sellerData.frozenBalance || 0) * 100) / 100;
        const currAppealHold = Math.round(Number(sellerData.appealHoldBalance || 0) * 100) / 100;
        const transferAmt = Math.min(currFrozen, amount);
        if (transferAmt > 0) {
          tx.update(sellerRef, {
            balance: currWallet,
            walletBalance: currWallet,
            frozenBalance: Math.round((currFrozen - transferAmt) * 100) / 100,
            appealHoldBalance: Math.round((currAppealHold + transferAmt) * 100) / 100,
          });
        }
      }

      const primaryOrderId =
        input.orderId || marketItem.buyerOrderId || marketItem.sellerOrderId || input.marketOrderId;

      const appealBody: Omit<AppealRecord, 'id'> = {
        orderId: primaryOrderId,
        marketOrderId: input.marketOrderId,
        buyerId,
        buyerName: marketItem.claimedByName || (isBuyer ? input.currentUser.name : 'Buyer'),
        buyerMobile: isBuyer ? input.currentUser.mobile : '',
        sellerId,
        sellerName: marketItem.sellerName || (isSeller ? input.currentUser.name : 'Seller'),
        sellerMobile: isSeller ? input.currentUser.mobile : '',
        filedByUid: input.currentUser.uid,
        filedByRole: isSeller ? 'seller' : 'buyer',
        amount,
        commissionAmount: Number(marketItem.commissionAmount || 0),
        totalReturn: Number(marketItem.totalReturn || amount),
        bankName,
        utrNumber,
        screenshotUrl,
        videoProofUrl,
        reason,
        orderCreatedAt: Number(marketItem.claimedAt || marketItem.createdAt || now),
        paymentSubmittedAt: Number(marketItem.paymentSubmittedAt || now),
        appealCreatedAt: now,
        status: 'open',
      };

      tx.set(doc(firestoreDb, 'appeals', appealId), stripUndefined({ id: appealId, ...appealBody }));
      tx.update(marketRef, {
        status: 'under_appeal',
        appealId,
      });

      for (const item of orderSnaps) {
        if (item.snap.exists()) {
          tx.update(item.ref, {
            status: 'under_appeal',
            appealId,
          });
        }
      }

      createdAppeal = { id: appealId, ...appealBody };
    });

    if (!createdAppeal) {
      throw new Error('Could not submit dispute.');
    }

    const store = readLocalStore();
    const { id: _aid, ...appealRest } = createdAppeal as AppealRecord;
    void _aid;
    store.appeals[appealId] = appealRest;
    if (store.marketOrders[input.marketOrderId]) {
      store.marketOrders[input.marketOrderId].status = 'under_appeal';
      store.marketOrders[input.marketOrderId].appealId = appealId;
    }
    writeLocalStore(store);

    return createdAppeal;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.WRITE, `appeals/${appealId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to submit dispute.'));
  }
}

export async function getAllAppeals(
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<AppealRecord[]> {
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  try {
    const snap = await getDocs(
      fsQuery(
        collection(firestoreDb, 'appeals'),
        orderBy('appealCreatedAt', 'desc'),
        limit(limitCount)
      )
    );
    const list = snap.docs
      .map((docSnap) => {
        const data = docSnap.data() as Omit<AppealRecord, 'id'>;
        return {
          ...data,
          id: docSnap.id,
          appealCreatedAt: parseTimestampMs(data.appealCreatedAt),
        } as AppealRecord;
      })
      .sort((a, b) => Number(b.appealCreatedAt || 0) - Number(a.appealCreatedAt || 0));

    const store = readLocalStore();
    for (const appeal of list) {
      const { id, ...rest } = appeal;
      store.appeals[id] = rest;
    }
    writeLocalStore(store);
    return list.map(stripAppealProofForList);
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.LIST, 'appeals');
    }
    const store = readLocalStore();
    return Object.entries(store.appeals)
      .map(([id, a]) => stripAppealProofForList({ ...a, id }))
      .sort((a, b) => Number(b.appealCreatedAt || 0) - Number(a.appealCreatedAt || 0))
      .slice(0, limitCount);
  }
}

export async function loadMoreAdminAppeals(
  beforeAppealCreatedAt: number,
  pageSize = DEFAULT_QUERY_LIMIT
): Promise<AppealRecord[]> {
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const q = fsQuery(
    collection(firestoreDb, 'appeals'),
    where('appealCreatedAt', '<', beforeAppealCreatedAt),
    orderBy('appealCreatedAt', 'desc'),
    limit(pageSize)
  );
  const snap = await getDocs(q);
  return snap.docs
    .map((docSnap) => {
      const data = docSnap.data() as Omit<AppealRecord, 'id'>;
      return stripAppealProofForList({
        ...data,
        id: docSnap.id,
        appealCreatedAt: parseTimestampMs(data.appealCreatedAt),
      } as AppealRecord);
    })
    .sort((a, b) => Number(b.appealCreatedAt || 0) - Number(a.appealCreatedAt || 0));
}

export async function resolveAppeal(input: {
  appealId: string;
  resolution: 'resolved_buyer' | 'resolved_seller';
  resolutionNote?: string;
}): Promise<void> {
  const now = Date.now();
  const note = (input.resolutionNote || '').trim();
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();

  let buyerOrderIdToCredit = '';

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const appealRef = doc(firestoreDb, 'appeals', input.appealId);
      const appealSnap = await tx.get(appealRef);
      if (!appealSnap.exists()) throw new Error('Appeal record not found.');

      const appeal = appealSnap.data() as Omit<AppealRecord, 'id'>;
      if (appeal.status !== 'open') {
        throw new Error('This appeal has already been resolved.');
      }

      const marketRef = appeal.marketOrderId
        ? doc(firestoreDb, 'marketOrders', appeal.marketOrderId)
        : null;
      const marketSnap = marketRef ? await tx.get(marketRef) : null;
      const marketItem = marketSnap?.exists()
        ? (marketSnap.data() as Omit<MarketOrder, 'id'>)
        : null;

      const sellerRef = appeal.sellerId ? doc(firestoreDb, 'users', appeal.sellerId) : null;
      const sellerSnap = sellerRef ? await tx.get(sellerRef) : null;

      const buyerRef = appeal.buyerId ? doc(firestoreDb, 'users', appeal.buyerId) : null;
      const buyerSnap = buyerRef ? await tx.get(buyerRef) : null;

      const orderIds = Array.from(
        new Set(
          [appeal.orderId, marketItem?.buyerOrderId, marketItem?.sellerOrderId].filter(
            (id): id is string => Boolean(id)
          )
        )
      );
      const orderRefs = await Promise.all(
        orderIds.map(async (oid) => ({
          oid,
          ref: doc(firestoreDb, 'orders', oid),
          snap: await tx.get(doc(firestoreDb, 'orders', oid)),
        }))
      );

      const heldAmount = Number(appeal.amount || 0);
      const isEscrowDispute = Boolean(
        marketItem &&
          (marketItem.status === 'under_appeal' || marketItem.appealId === input.appealId)
      );

      if (isEscrowDispute && sellerRef && sellerSnap?.exists()) {
        const sellerData = normalizeUserRecord(
          sellerRef.id,
          sellerSnap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        const currAppealHold = Number(sellerData.appealHoldBalance || 0);
        const currFrozen = Number(sellerData.frozenBalance || 0);
        const deductFromAppeal = Math.min(currAppealHold, heldAmount);
        const remainingToDeduct = heldAmount - deductFromAppeal;
        const nextAppealHold = Math.round(Math.max(0, currAppealHold - deductFromAppeal) * 100) / 100;
        const nextFrozen = Math.round(Math.max(0, currFrozen - remainingToDeduct) * 100) / 100;

        if (input.resolution === 'resolved_seller') {
          const nextSellerBal =
            Math.round((Number(sellerData.walletBalance || 0) + heldAmount) * 100) / 100;
          tx.update(sellerRef, {
            balance: increment(heldAmount),
            walletBalance: increment(heldAmount),
            appealHoldBalance: nextAppealHold,
            frozenBalance: nextFrozen,
          });
          const sTxId = generateId('TXN');
          tx.set(
            doc(firestoreDb, 'transactions', sTxId),
            buildFirestoreTransactionPayload(sTxId, {
              uid: sellerRef.id,
              type: 'sell_refund',
              title: `Appeal Resolved: Escrow Refunded (+₹${heldAmount.toLocaleString('en-IN')})`,
              message: `Dispute resolved in seller favor; ₹${heldAmount.toLocaleString('en-IN')} refunded to wallet.`,
              status: 'approved',
              amount: heldAmount,
              balanceAfter: nextSellerBal,
              orderId: marketItem?.sellerOrderId || appeal.orderId,
              createdAt: now,
            })
          );
        } else {
          tx.update(sellerRef, {
            appealHoldBalance: nextAppealHold,
            frozenBalance: nextFrozen,
          });
        }
      }

      if (input.resolution === 'resolved_buyer' && buyerRef && buyerSnap?.exists()) {
        const buyerData = normalizeUserRecord(
          buyerRef.id,
          buyerSnap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        const buyerCredit = Number(appeal.totalReturn || heldAmount);
        const nextBuyerBal =
          Math.round((Number(buyerData.walletBalance || 0) + buyerCredit) * 100) / 100;

        tx.update(buyerRef, {
          balance: increment(buyerCredit),
          walletBalance: increment(buyerCredit),
          totalCommission: increment(Number(appeal.commissionAmount || 0)),
        });

        const bTxId = generateId('TXN');
        tx.set(
          doc(firestoreDb, 'transactions', bTxId),
          buildFirestoreTransactionPayload(bTxId, {
            uid: buyerRef.id,
            type: 'buy_credit',
            title: `Appeal Resolved in Your Favor (+₹${buyerCredit.toLocaleString('en-IN')})`,
            message: `Dispute resolved in buyer favor; ₹${buyerCredit.toLocaleString('en-IN')} credited to wallet.`,
            status: 'approved',
            amount: buyerCredit,
            balanceAfter: nextBuyerBal,
            orderId: marketItem?.buyerOrderId || appeal.orderId,
            createdAt: now,
          })
        );
      }

      if (isEscrowDispute && marketRef && marketItem) {
        tx.update(marketRef, {
          status: input.resolution === 'resolved_buyer' ? 'completed' : 'cancelled',
        });
      }

      const nextOrderStatus: OrderStatus =
        input.resolution === 'resolved_buyer' ? 'completed' : 'rejected';
      for (const item of orderRefs) {
        if (item.snap.exists()) {
          tx.update(item.ref, {
            status: nextOrderStatus,
            appealStatus: input.resolution,
            ...(input.resolution === 'resolved_buyer' ? { approvedAt: now } : { rejectedAt: now }),
          });
        }
      }

      if (input.resolution === 'resolved_buyer') {
        buyerOrderIdToCredit = marketItem?.buyerOrderId || appeal.orderId;
      }

      tx.update(
        appealRef,
        stripUndefined({
          status: input.resolution,
          resolvedAt: now,
          resolutionNote: note || undefined,
        })
      );
    });

    if (buyerOrderIdToCredit) {
      await creditReferralCommissionsForBuyOrderFirestore(buyerOrderIdToCredit, now);
    }
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `appeals/${input.appealId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Could not resolve appeal.'));
  }
}

export async function expireClaimedMarketOrder(
  marketOrderId: string,
  user: UserRecord,
  fallbackOrder?: MarketOrder
): Promise<OrderRecord> {
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  const existingOrders = await getUserOrders(user.uid);
  const now = Date.now();
  const expOrderId = generateId('EXP');

  let resultOrder: OrderRecord | null = null;

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const marketRef = doc(firestoreDb, 'marketOrders', marketOrderId);
      const marketSnap = await tx.get(marketRef);
      const marketItem = marketSnap.exists()
        ? (marketSnap.data() as Omit<MarketOrder, 'id'>)
        : fallbackOrder;

      const claimTs = Number(
        (marketSnap.exists() && marketItem?.claimedByUid === user.uid
          ? marketItem.claimedAt
          : undefined) ||
          fallbackOrder?.claimedAt ||
          0
      );

      const alreadyRecorded = existingOrders.find(
        (o) =>
          o.marketOrderId === marketOrderId &&
          (claimTs ? o.marketClaimedAt === claimTs : o.status === 'expired')
      );

      if (
        marketSnap.exists() &&
        marketItem &&
        isLockedMarketStatus(marketItem.status)
      ) {
        tx.update(marketRef, {
          status: marketItem.sellerUid ? 'active' : 'available',
          claimedByUid: '',
          claimedByName: '',
          buyerId: '',
          lockedAt: 0,
          expiresAt: 0,
        });
      }

      if (alreadyRecorded) {
        resultOrder = alreadyRecorded;
        return;
      }

      if (!marketItem) {
        throw new Error('Market order not found.');
      }

      const orderBody: Omit<OrderRecord, 'orderId'> = stripUndefined({
        uid: user.uid,
        userName: user.name,
        userMobile: user.mobile,
        type: 'BUY',
        amount: marketItem.amount,
        commissionRate: marketItem.commissionRate,
        commissionAmount: marketItem.commissionAmount,
        totalPayout: marketItem.totalReturn,
        utrNumber: '',
        proofImageBase64: '',
        status: 'expired',
        createdAt: now,
        marketOrderId,
        marketClaimedAt: claimTs || now,
        lockedAt: claimTs || now,
        expiresAt: (claimTs || now) + CLAIM_EXPIRY_MS,
        sellerUid: marketItem.sellerUid || undefined,
        sellerOrderId: marketItem.sellerOrderId || undefined,
        rejectionReason: 'Failed - Time Expired (10 minutes limit reached)',
      });

      tx.set(doc(firestoreDb, 'orders', expOrderId), stripUndefined({ orderId: expOrderId, ...orderBody }));
      resultOrder = { orderId: expOrderId, ...orderBody };
    });

    if (!resultOrder) {
      throw new Error('Market order not found.');
    }
    return resultOrder;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.WRITE, `marketOrders/${marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to expire claimed order.'));
  }
}

export async function cleanupExpiredMarketOrders(
  currentUser?: UserRecord | null
): Promise<void> {
  try {
    await waitForAuthReady();
    const firestoreDb = getFirestoreDb();
    const all = await getAllMarketOrders();
    const now = Date.now();

    for (const item of all) {
      if (!isLockedMarketStatus(item.status)) continue;
      const lockTs = Number(item.lockedAt || item.claimedAt || item.createdAt || 0);
      const isExpired =
        (Boolean(item.expiresAt) && now >= Number(item.expiresAt)) ||
        (lockTs > 0 && now - lockTs >= CLAIM_EXPIRY_MS);
      if (!isExpired) continue;

      if (
        currentUser &&
        (item.claimedByUid === currentUser.uid || item.buyerId === currentUser.uid)
      ) {
        await expireClaimedMarketOrder(item.id, currentUser, item).catch(() => null);
      } else {
        try {
          const itemRef = doc(firestoreDb, 'marketOrders', item.id);
          await updateDoc(itemRef, {
            status: item.sellerUid ? 'active' : 'available',
            claimedByUid: '',
            claimedByName: '',
            buyerId: '',
            lockedAt: 0,
            expiresAt: 0,
          });
        } catch {
          // Ignore if already unlocked or handled concurrently
        }
      }
    }
  } catch (err) {
    console.warn('cleanupExpiredMarketOrders error:', err);
  }
}

export async function submitExpiredOrderAppeal(input: {
  orderId: string;
  user: UserRecord;
  reason: string;
  utrNumber?: string;
  proofImageBase64?: string;
  bankName?: string;
}): Promise<OrderRecord> {
  const reason = (input.reason || '').trim();
  const utrNumber = (input.utrNumber || '').trim().toUpperCase();
  const screenshot = (input.proofImageBase64 || '').trim();
  const bankName = (input.bankName || 'UPI').trim();

  if (reason.length < 5) {
    throw new Error('Please enter a clear reason for your appeal (at least 5 characters).');
  }
  if (utrNumber && !/^[A-Za-z0-9]{6,30}$/.test(utrNumber)) {
    throw new Error('Please enter a valid UTR / Reference number (6-30 alphanumeric characters).');
  }
  if (screenshot && screenshot.length > 890000) {
    throw new Error('Payment screenshot is too large. Please upload a smaller image.');
  }

  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  const now = Date.now();
  const appealId = generateId('APL');
  let updatedOrder: OrderRecord | null = null;

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const orderRef = doc(firestoreDb, 'orders', input.orderId);
      const snap = await tx.get(orderRef);
      if (!snap.exists()) {
        throw new Error('Order not found.');
      }
      const existing = snap.data() as Omit<OrderRecord, 'orderId'>;
      if (existing.uid !== input.user.uid) {
        throw new Error('Unauthorized order access.');
      }

      const nextUtr = utrNumber || existing.utrNumber || '';
      const nextProof =
        screenshot || existing.proofImageBase64 || existing.paymentScreenshot || '';

      const updates: Partial<OrderRecord> = {
        status: 'under_appeal',
        appealStatus: 'pending',
        appealReason: reason,
        appealProof: nextProof,
        appealedAt: now,
        appealId,
      };

      if (nextUtr) {
        updates.utrNumber = nextUtr;
      }
      if (nextProof) {
        updates.proofImageBase64 = nextProof;
        updates.paymentScreenshot = nextProof;
        updates.isLateSubmission = true;
        updates.lateSubmittedAt = now;
      }

      tx.update(orderRef, stripUndefined(updates));

      const appealBody: Omit<AppealRecord, 'id'> = {
        orderId: input.orderId,
        marketOrderId: existing.marketOrderId || input.orderId,
        buyerId: input.user.uid,
        buyerName: input.user.name,
        buyerMobile: input.user.mobile,
        sellerId: existing.sellerUid || '',
        sellerName: existing.sellerName || '',
        sellerMobile: '',
        filedByUid: input.user.uid,
        filedByRole: 'buyer',
        amount: Number(existing.amount || 0),
        commissionAmount: Number(existing.commissionAmount || 0),
        totalReturn: Number(existing.totalPayout || existing.amount),
        bankName,
        utrNumber: nextUtr || 'NONE_SUBMITTED',
        screenshotUrl: nextProof || '',
        videoProofUrl: '',
        reason,
        orderCreatedAt: Number(existing.createdAt || now),
        paymentSubmittedAt: now,
        appealCreatedAt: now,
        status: 'open',
      };

      tx.set(
        doc(firestoreDb, 'appeals', appealId),
        stripUndefined({ id: appealId, ...appealBody })
      );

      updatedOrder = {
        ...existing,
        orderId: input.orderId,
        ...updates,
      };
    });

    if (!updatedOrder) {
      throw new Error('Could not submit appeal.');
    }

    const finalOrder: OrderRecord = updatedOrder;
    const store = readLocalStore();
    if (store.orders[input.orderId]) {
      const { orderId: _oid, ...rest } = finalOrder;
      void _oid;
      store.orders[input.orderId] = rest;
    }
    writeLocalStore(store);

    return finalOrder;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${input.orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to submit order appeal.'));
  }
}

export async function submitLateOrderProof(input: {
  orderId: string;
  uid: string;
  utrNumber: string;
  proofImageBase64: string;
}): Promise<OrderRecord> {
  const utrNumber = (input.utrNumber || '').trim().toUpperCase();
  const screenshot = (input.proofImageBase64 || '').trim();
  if (!/^[A-Za-z0-9]{8,24}$/.test(utrNumber)) {
    throw new Error('Please enter a valid UTR / Reference number (8-24 alphanumeric characters).');
  }
  if (!isValidSafeImageUrl(screenshot)) {
    throw new Error('Please upload a payment screenshot or provide a valid image URL.');
  }
  if (screenshot.length > 890000) {
    throw new Error('Payment screenshot is too large. Please upload a smaller image.');
  }

  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  const lateSubmittedAt = Date.now();
  let updatedOrder: OrderRecord | null = null;

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const orderRef = doc(firestoreDb, 'orders', input.orderId);
      const snap = await tx.get(orderRef);
      if (!snap.exists()) throw new Error('Order not found.');
      const existing = snap.data() as Omit<OrderRecord, 'orderId'>;
      if (existing.uid !== input.uid) {
        throw new Error('Unauthorized order access.');
      }
      if (existing.status !== 'expired') {
        throw new Error('Only expired orders can use late proof submission.');
      }

      tx.update(orderRef, {
        utrNumber,
        proofImageBase64: screenshot,
        paymentScreenshot: screenshot,
        status: 'pending',
        isLateSubmission: true,
        lateSubmittedAt,
      });

      updatedOrder = {
        ...existing,
        orderId: input.orderId,
        utrNumber,
        proofImageBase64: screenshot,
        paymentScreenshot: screenshot,
        status: 'pending',
        isLateSubmission: true,
        lateSubmittedAt,
      };
    });

    if (!updatedOrder) {
      throw new Error('Order not found.');
    }
    return updatedOrder;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${input.orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to submit late payment proof.'));
  }
}

export async function cancelOwnSellOrder(input: {
  marketOrderId: string;
  sellerUid: string;
}): Promise<{ newWalletBalance: number; newFrozenBalance: number }> {
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  const now = Date.now();
  const txId = generateId('TXN');
  let newWalletBalance = 0;
  let newFrozenBalance = 0;

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const marketRef = doc(firestoreDb, 'marketOrders', input.marketOrderId);
      const marketSnap = await tx.get(marketRef);
      if (!marketSnap.exists()) throw new Error('Market order not found.');

      const marketItem = marketSnap.data() as Omit<MarketOrder, 'id'>;
      if (marketItem.sellerUid !== input.sellerUid) {
        throw new Error('You can only cancel your own sell orders.');
      }
      if (!isActiveMarketStatus(marketItem.status)) {
        throw new Error(
          'Cannot cancel this order because a buyer has already locked or paid for it.'
        );
      }

      const sellerRef = doc(firestoreDb, 'users', input.sellerUid);
      const sellerSnap = await tx.get(sellerRef);
      if (!sellerSnap.exists()) throw new Error('Seller account not found.');
      const sellerData = normalizeUserRecord(
        input.sellerUid,
        sellerSnap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
      );

      const sellerOrderRef = marketItem.sellerOrderId
        ? doc(firestoreDb, 'orders', marketItem.sellerOrderId)
        : null;
      const sellerOrderSnap = sellerOrderRef ? await tx.get(sellerOrderRef) : null;

      const amount = Math.round(Number(marketItem.amount || 0) * 100) / 100;
      const currentWallet = Number(sellerData.walletBalance || 0);
      const currentFrozen = Number(sellerData.frozenBalance || 0);
      const totalHeldPool = currentWallet + currentFrozen;

      newFrozenBalance = Math.round(Math.max(0, currentFrozen - amount) * 100) / 100;
      newWalletBalance = Math.round((totalHeldPool - newFrozenBalance) * 100) / 100;

      tx.update(marketRef, { status: 'cancelled' });
      tx.update(sellerRef, {
        balance: newWalletBalance,
        walletBalance: newWalletBalance,
        frozenBalance: newFrozenBalance,
      });

      if (sellerOrderRef && sellerOrderSnap?.exists()) {
        tx.update(sellerOrderRef, { status: 'cancelled' });
      }

      tx.set(
        doc(firestoreDb, 'transactions', txId),
        buildFirestoreTransactionPayload(txId, {
          uid: input.sellerUid,
          type: 'sell_refund',
          title: `Sell Order Cancelled & Refunded (+₹${amount.toLocaleString('en-IN')})`,
          amount,
          balanceAfter: newWalletBalance,
          orderId: marketItem.sellerOrderId || input.marketOrderId,
          createdAt: now,
        })
      );
    });

    return { newWalletBalance, newFrozenBalance };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `marketOrders/${input.marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Could not cancel sell order.'));
  }
}

export async function adminCancelMarketOrder(marketOrderId: string): Promise<{
  refundedSellerName?: string;
  refundedAmount: number;
}> {
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const now = Date.now();
  let refundedAmount = 0;
  let refundedSellerName: string | undefined;

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const marketRef = doc(firestoreDb, 'marketOrders', marketOrderId);
      const marketSnap = await tx.get(marketRef);
      if (!marketSnap.exists()) throw new Error('Market order not found.');

      const marketItem = marketSnap.data() as Omit<MarketOrder, 'id'>;
      if (marketItem.status === 'completed') {
        throw new Error('Completed orders cannot be cancelled (use Delete Order for cleanup).');
      }
      if (marketItem.status === 'cancelled' || marketItem.status === 'cancelled_by_admin') {
        throw new Error('This order has already been cancelled.');
      }

      const sellerRef = marketItem.sellerUid ? doc(firestoreDb, 'users', marketItem.sellerUid) : null;
      const sellerSnap = sellerRef ? await tx.get(sellerRef) : null;
      const sellerOrderRef = marketItem.sellerOrderId
        ? doc(firestoreDb, 'orders', marketItem.sellerOrderId)
        : null;
      const sellerOrderSnap = sellerOrderRef ? await tx.get(sellerOrderRef) : null;
      const buyerOrderRef = marketItem.buyerOrderId
        ? doc(firestoreDb, 'orders', marketItem.buyerOrderId)
        : null;
      const buyerOrderSnap = buyerOrderRef ? await tx.get(buyerOrderRef) : null;

      const amount = Math.round(Number(marketItem.amount || 0) * 100) / 100;

      if (sellerRef && sellerSnap?.exists()) {
        const sellerData = normalizeUserRecord(
          sellerRef.id,
          sellerSnap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        const nextWallet = Math.round((Number(sellerData.walletBalance || 0) + amount) * 100) / 100;

        if (marketItem.status === 'under_appeal') {
          const nextAppealHold = Math.max(
            0,
            Math.round((Number(sellerData.appealHoldBalance || 0) - amount) * 100) / 100
          );
          tx.update(sellerRef, {
            balance: increment(amount),
            walletBalance: increment(amount),
            appealHoldBalance: nextAppealHold,
          });
        } else {
          const nextFrozen = Math.max(
            0,
            Math.round((Number(sellerData.frozenBalance || 0) - amount) * 100) / 100
          );
          tx.update(sellerRef, {
            balance: increment(amount),
            walletBalance: increment(amount),
            frozenBalance: nextFrozen,
          });
        }

        const txId = generateId('TXN');
        tx.set(
          doc(firestoreDb, 'transactions', txId),
          buildFirestoreTransactionPayload(txId, {
            uid: sellerRef.id,
            type: 'sell_refund',
            title: `Market Order Cancelled by Admin (+₹${amount.toLocaleString('en-IN')})`,
            message: `Sell listing ₹${amount.toLocaleString('en-IN')} was cancelled by Admin and refunded to your wallet.`,
            status: 'info',
            amount,
            balanceAfter: nextWallet,
            orderId: marketItem.sellerOrderId || marketOrderId,
            createdAt: now,
          })
        );

        refundedAmount = amount;
        refundedSellerName = marketItem.sellerName || sellerData.name;
      }

      tx.update(marketRef, { status: 'cancelled_by_admin' });

      if (sellerOrderRef && sellerOrderSnap?.exists()) {
        tx.update(sellerOrderRef, { status: 'cancelled', rejectedAt: now });
      }
      if (buyerOrderRef && buyerOrderSnap?.exists()) {
        tx.update(buyerOrderRef, { status: 'rejected', rejectedAt: now });
      }
    });

    return { refundedSellerName, refundedAmount };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `marketOrders/${marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Could not cancel market order.'));
  }
}

export async function adminDeleteMarketOrder(marketOrderId: string): Promise<void> {
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const marketRef = doc(firestoreDb, 'marketOrders', marketOrderId);
  try {
    const snap = await getDoc(marketRef);
    if (!snap.exists()) throw new Error('Market order not found.');
    await deleteDoc(marketRef);
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.DELETE, `marketOrders/${marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Could not delete market order.'));
  }
}

function bankAccountToPaymentMethodsNode(account: BankAccount): LocalPaymentMethodsNode {
  const node: LocalPaymentMethodsNode = { upi: {}, bank: {} };
  if (Array.isArray(account.upiAccounts) && account.upiAccounts.length > 0) {
    for (const item of account.upiAccounts) {
      if (!item || !item.upiId) continue;
      const id = item.id || generateId('UPI');
      node.upi[id] = {
        type: 'upi',
        upiApp: item.upiProvider || 'phonepe',
        holderName: item.holderName || account.accountHolder || 'UPI User',
        upiId: item.upiId,
        qrBase64: item.userQrBase64 || '',
        isAvailable: item.enabled !== false,
        createdAt: Number(item.createdAt || Date.now()),
      };
    }
  } else if (account.upiId && account.upiId.includes('@')) {
    const id = generateId('UPI');
    node.upi[id] = {
      type: 'upi',
      upiApp: account.upiProvider || 'phonepe',
      holderName: account.accountHolder || 'UPI User',
      upiId: account.upiId,
      qrBase64: account.userQrBase64 || '',
      isAvailable: true,
      createdAt: Date.now(),
    };
  }

  if (account.accountNumber && /^\d{9,18}$/.test(account.accountNumber)) {
    const bankId = generateId('BNK');
    node.bank[bankId] = {
      type: 'bank',
      accountHolder: account.accountHolder || '',
      bankName: account.bankName || '',
      accountNumber: account.accountNumber,
      ifsc: account.ifsc || '',
      isAvailable: true,
      createdAt: Date.now(),
    };
  }
  return node;
}

export async function saveUpiPaymentTool(
  uid: string,
  input: {
    upiProvider: string;
    upiId: string;
    userQrBase64?: string;
    accountHolder?: string;
  }
): Promise<BankAccount> {
  const upiId = (input.upiId || '').trim();
  const upiProvider = (input.upiProvider || '').trim();
  const userQrBase64 = (input.userQrBase64 || '').trim();

  if (!upiId || !upiId.includes('@')) {
    throw new Error('Please enter a valid UPI ID (e.g. 9876543210@ybl).');
  }
  if (userQrBase64 && !isValidSafeImageUrl(userQrBase64)) {
    throw new Error('Uploaded QR image format is invalid.');
  }

  const existing = await getBankAccount(uid);
  const existingList: UpiAccountItem[] = Array.isArray(existing?.upiAccounts)
    ? [...existing.upiAccounts]
    : existing?.upiId && existing.upiId.includes('@')
      ? [
          {
            id: generateId('UPI'),
            upiProvider: existing.upiProvider || 'phonepe',
            upiId: existing.upiId,
            userQrBase64: existing.userQrBase64 || '',
            enabled: true,
            createdAt: Date.now(),
          },
        ]
      : [];

  const existingIdx = existingList.findIndex(
    (item) => (item.upiId || '').toLowerCase() === upiId.toLowerCase()
  );
  if (existingIdx >= 0) {
    existingList[existingIdx] = {
      ...existingList[existingIdx],
      upiProvider: upiProvider || existingList[existingIdx].upiProvider,
      userQrBase64: userQrBase64 || existingList[existingIdx].userQrBase64,
      enabled: true,
    };
  } else {
    existingList.unshift({
      id: generateId('UPI'),
      upiProvider: upiProvider || 'phonepe',
      upiId,
      userQrBase64,
      enabled: true,
      createdAt: Date.now(),
    });
  }

  const merged: BankAccount = {
    accountHolder: existing?.accountHolder || (input.accountHolder || '').trim() || 'UPI Merchant',
    accountNumber: existing?.accountNumber || '',
    ifsc: existing?.ifsc || '',
    bankName: existing?.bankName || 'UPI Linked',
    upiId,
    upiProvider,
    userQrBase64: userQrBase64 || existing?.userQrBase64 || '',
    upiAccounts: existingList,
  };
  const syncedNode = bankAccountToPaymentMethodsNode(merged);

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    store.bankAccounts[uid] = merged;
    store.paymentAccounts[uid] = syncedNode;
    store.paymentMethods[uid] = syncedNode;
    if (store.users[uid]) {
      store.users[uid].sellingEnabled = true;
    }
    writeLocalStore(store);
    return merged;
  }

  try {
    await withRtdbTimeout(set(ref(db, `bankAccounts/${uid}`), merged));
    await withRtdbTimeout(set(ref(db, `paymentAccounts/${uid}`), syncedNode));
    await withRtdbTimeout(set(ref(db, `paymentMethods/${uid}`), syncedNode));
    await withRtdbTimeout(update(ref(db, `users/${uid}`), { sellingEnabled: true }));
    return merged;
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return saveUpiPaymentTool(uid, input);
    }
    throw err;
  }
}

export async function toggleUpiAccountEntry(
  uid: string,
  entryId: string,
  enabled: boolean
): Promise<{ bankAccount: BankAccount; sellingEnabled: boolean }> {
  const existing = await getBankAccount(uid);
  if (!existing) {
    throw new Error('No linked UPI accounts found.');
  }

  const currentList: UpiAccountItem[] = Array.isArray(existing.upiAccounts)
    ? [...existing.upiAccounts]
    : existing.upiId
      ? [
          {
            id: entryId,
            upiProvider: existing.upiProvider || 'phonepe',
            upiId: existing.upiId,
            userQrBase64: existing.userQrBase64 || '',
            enabled: true,
            createdAt: Date.now(),
          },
        ]
      : [];

  const updatedList = currentList.map((item) =>
    item.id === entryId ? { ...item, enabled } : item
  );

  const primaryEnabled = updatedList.find((item) => item.enabled) || updatedList[0];
  const anyEnabled = updatedList.some((item) => item.enabled);

  const nextBank: BankAccount = {
    ...existing,
    upiId: primaryEnabled?.upiId || existing.upiId,
    upiProvider: primaryEnabled?.upiProvider || existing.upiProvider,
    userQrBase64: primaryEnabled?.userQrBase64 || existing.userQrBase64,
    upiAccounts: updatedList,
  };
  const syncedNode = bankAccountToPaymentMethodsNode(nextBank);

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    store.bankAccounts[uid] = nextBank;
    store.paymentAccounts[uid] = syncedNode;
    store.paymentMethods[uid] = syncedNode;
    if (store.users[uid]) {
      store.users[uid].sellingEnabled = anyEnabled;
    }
    writeLocalStore(store);
    return { bankAccount: nextBank, sellingEnabled: anyEnabled };
  }

  try {
    await withRtdbTimeout(set(ref(db, `bankAccounts/${uid}`), nextBank));
    await withRtdbTimeout(set(ref(db, `paymentAccounts/${uid}`), syncedNode));
    await withRtdbTimeout(set(ref(db, `paymentMethods/${uid}`), syncedNode));
    await withRtdbTimeout(update(ref(db, `users/${uid}`), { sellingEnabled: anyEnabled }));
    return { bankAccount: nextBank, sellingEnabled: anyEnabled };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return toggleUpiAccountEntry(uid, entryId, enabled);
    }
    throw err;
  }
}

export async function getTeamSummary(user: UserRecord): Promise<TeamSummary> {
  const code = (user.referralCode || '').trim().toUpperCase();
  if (!code) {
    return {
      levelACount: 0,
      levelACommission: 0,
      levelAVolume: 0,
      levelBCount: 0,
      levelBCommission: 0,
      levelBVolume: 0,
      totalTeamCount: 0,
      totalTeamVolume: 0,
      totalTeamCommission: 0,
      members: [],
    };
  }

  let allUsers: UserRecord[] = [];
  try {
    allUsers = await getAllUsers();
  } catch {
    const store = readLocalStore();
    allUsers = Object.entries(store.users)
      .filter(([, u]) => Boolean(u && typeof u === 'object'))
      .map(([uid, u]) => normalizeUserRecord(uid, u));
  }
  const allOrders = await getAllOrders();

  // Referral commission applies strictly on completed BUY orders only
  const completedBuyOrdersByUid = new Map<string, number>();
  for (const ord of allOrders) {
    if (ord.type === 'BUY' && (ord.status === 'approved' || ord.status === 'completed')) {
      completedBuyOrdersByUid.set(
        ord.uid,
        (completedBuyOrdersByUid.get(ord.uid) || 0) + Number(ord.amount || 0)
      );
    }
  }

  const levelAUsers = allUsers.filter(
    (u) => u.uid !== user.uid && (u.referredBy || '').trim().toUpperCase() === code
  );
  const levelACodes = new Set(
    levelAUsers.map((u) => (u.referralCode || '').trim().toUpperCase()).filter(Boolean)
  );
  const levelBUsers = allUsers.filter(
    (u) =>
      u.uid !== user.uid &&
      !levelAUsers.some((a) => a.uid === u.uid) &&
      levelACodes.has((u.referredBy || '').trim().toUpperCase())
  );

  let levelAVolume = 0;
  let levelACommission = 0;
  let levelBVolume = 0;
  let levelBCommission = 0;
  const members: TeamMemberSummary[] = [];

  for (const member of levelAUsers) {
    const vol = completedBuyOrdersByUid.get(member.uid) || 0;
    const comm = Math.round(vol * 0.005 * 100) / 100;
    levelAVolume += vol;
    levelACommission += comm;
    members.push({
      uid: member.uid,
      name: member.name || 'iPay User',
      mobile: member.mobile || '',
      level: 'A',
      volume: vol,
      earnedCommission: comm,
      createdAt: Number(member.createdAt || 0),
    });
  }

  for (const member of levelBUsers) {
    const vol = completedBuyOrdersByUid.get(member.uid) || 0;
    const comm = Math.round(vol * 0.0025 * 100) / 100;
    levelBVolume += vol;
    levelBCommission += comm;
    members.push({
      uid: member.uid,
      name: member.name || 'iPay User',
      mobile: member.mobile || '',
      level: 'B',
      volume: vol,
      earnedCommission: comm,
      createdAt: Number(member.createdAt || 0),
    });
  }

  members.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

  return {
    levelACount: levelAUsers.length,
    levelACommission: Math.round(levelACommission * 100) / 100,
    levelAVolume,
    levelBCount: levelBUsers.length,
    levelBCommission: Math.round(levelBCommission * 100) / 100,
    levelBVolume,
    totalTeamCount: levelAUsers.length + levelBUsers.length,
    totalTeamVolume: levelAVolume + levelBVolume,
    totalTeamCommission: Math.round((levelACommission + levelBCommission) * 100) / 100,
    members,
  };
}

function encodeTxidKey(normalizedTxid: string): string {
  const bytes = new TextEncoder().encode(normalizedTxid);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  if (hex.length <= 128) return hex;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < normalizedTxid.length; i++) {
    const c = normalizedTxid.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  const suffix = `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  return `${hex.slice(0, 112)}${suffix}`;
}

export async function getUserTokenLogs(uid: string): Promise<TokenHistoryEntry[]> {
  if (!uid) return [];
  const txs = await getUserTransactions(uid);
  const mapped: TokenHistoryEntry[] = [];
  for (const tx of txs) {
    if (
      tx.type === 'welcome_bonus' ||
      tx.type === 'usdt_credit' ||
      tx.type === 'referral_commission' ||
      tx.type === 'admin_credit' ||
      tx.type === 'buy_credit'
    ) {
      mapped.push({
        id: tx.id,
        uid: tx.uid,
        title: tx.title,
        amount: Math.abs(Number(tx.amount || 0)),
        createdAt: Number(tx.createdAt || 0),
        kind: tx.type === 'welcome_bonus' ? 'bonus' : tx.type,
      });
    }
  }
  return mapped.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
}

export async function getUsdtDepositConfig(): Promise<UsdtDepositConfig> {
  const db = getRealtimeDb();
  if (!db) {
    return getLocalCachedUsdtConfig();
  }

  try {
    const configRef = ref(db, 'settings/usdtDepositConfig');
    const snap = await withRtdbTimeout(get(configRef));
    if (snap.exists()) {
      const val = snap.val() as Partial<UsdtDepositConfig>;
      return {
        trc20Address: val.trc20Address || DEFAULT_USDT_DEPOSIT_CONFIG.trc20Address,
        trc20QrUrl: val.trc20QrUrl || '',
        bep20Address: val.bep20Address || DEFAULT_USDT_DEPOSIT_CONFIG.bep20Address,
        bep20QrUrl: val.bep20QrUrl || '',
        rateInr: Number(val.rateInr || 117),
        updatedAt: Number(val.updatedAt || 0),
      };
    }

    const rootSettingsSnap = await withRtdbTimeout(get(ref(db, 'settings')));
    const rootSettings = rootSettingsSnap.exists()
      ? (rootSettingsSnap.val() as Partial<AppSettings>)
      : {};
    const seeded: UsdtDepositConfig = {
      trc20Address: rootSettings.usdtTrc20Address || DEFAULT_USDT_DEPOSIT_CONFIG.trc20Address,
      trc20QrUrl: '',
      bep20Address: rootSettings.usdtBep20Address || DEFAULT_USDT_DEPOSIT_CONFIG.bep20Address,
      bep20QrUrl: '',
      rateInr: Number(rootSettings.usdtRateInr || 117),
      updatedAt: Date.now(),
    };
    try {
      await withRtdbTimeout(set(configRef, seeded));
    } catch (writeErr) {
      if (shouldFallbackToLocalStore(writeErr)) {
        markRealtimeDbOfflineFallback();
      }
    }
    return seeded;
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getUsdtDepositConfig();
    }
    throw err;
  }
}

export function subscribeUsdtDepositConfig(
  onChange: (config: UsdtDepositConfig) => void
): () => void {
  const attachLocalSubscription = (): (() => void) => {
    try {
      onChange(getLocalCachedUsdtConfig());
    } catch {
      // ignore local read issues
    }
    const handleCustom = (ev: Event) => {
      const detail = (ev as CustomEvent<UsdtDepositConfig>).detail;
      if (detail) onChange(detail);
    };
    const handleStorage = (ev: StorageEvent) => {
      if (ev.key === LOCAL_FALLBACK_KEY) {
        onChange(getLocalCachedUsdtConfig());
      }
    };
    window.addEventListener(USDT_CONFIG_EVENT, handleCustom);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(USDT_CONFIG_EVENT, handleCustom);
      window.removeEventListener('storage', handleStorage);
    };
  };

  const db = getRealtimeDb();
  if (!db) {
    return attachLocalSubscription();
  }

  let fallbackCleanup: (() => void) | null = null;
  let disposed = false;
  let receivedFirstSnapshot = false;
  const configRef = ref(db, 'settings/usdtDepositConfig');

  const switchToLocal = () => {
    if (disposed) return;
    markRealtimeDbOfflineFallback();
    try {
      rtdbUnsub();
    } catch {
      // ignore unsubscribe error
    }
    if (!fallbackCleanup) {
      fallbackCleanup = attachLocalSubscription();
    }
  };

  const timeoutId = window.setTimeout(() => {
    if (!receivedFirstSnapshot && !disposed) {
      switchToLocal();
    }
  }, RTDB_TIMEOUT_MS);

  const rtdbUnsub = onValue(
    configRef,
    (snap) => {
      if (disposed) return;
      receivedFirstSnapshot = true;
      window.clearTimeout(timeoutId);
      if (!snap.exists()) {
        getUsdtDepositConfig().then(onChange).catch(() => {});
        return;
      }
      const val = snap.val() as Partial<UsdtDepositConfig>;
      onChange({
        trc20Address: val.trc20Address || DEFAULT_USDT_DEPOSIT_CONFIG.trc20Address,
        trc20QrUrl: val.trc20QrUrl || '',
        bep20Address: val.bep20Address || DEFAULT_USDT_DEPOSIT_CONFIG.bep20Address,
        bep20QrUrl: val.bep20QrUrl || '',
        rateInr: Number(val.rateInr || 117),
        updatedAt: Number(val.updatedAt || 0),
      });
    },
    (err) => {
      if (disposed) return;
      window.clearTimeout(timeoutId);
      if (shouldFallbackToLocalStore(err)) {
        switchToLocal();
      }
    }
  );

  return () => {
    disposed = true;
    window.clearTimeout(timeoutId);
    try {
      rtdbUnsub();
    } catch {
      // ignore unsubscribe error
    }
    fallbackCleanup?.();
  };
}

export async function updateUsdtDepositConfig(
  next: Omit<UsdtDepositConfig, 'updatedAt'>,
  actorRole?: UserRole
): Promise<UsdtDepositConfig> {
  if (actorRole !== 'admin') {
    throw new Error('Access denied: only administrators can update USDT deposit settings.');
  }

  const trc20Address = (next.trc20Address || '').trim();
  const bep20Address = (next.bep20Address || '').trim();
  const trc20QrUrl = (next.trc20QrUrl || '').trim();
  const bep20QrUrl = (next.bep20QrUrl || '').trim();
  const rateInr = Number(next.rateInr);

  if (trc20Address.length < 10) {
    throw new Error('Please enter a valid TRON (TRC20) wallet address.');
  }
  if (bep20Address.length < 10) {
    throw new Error('Please enter a valid BNB Smart Chain (BEP20) wallet address.');
  }
  if (!Number.isFinite(rateInr) || rateInr < 50 || rateInr > 500) {
    throw new Error('USDT / INR conversion rate must be between ₹50 and ₹500.');
  }
  if (trc20QrUrl && !isValidSafeImageUrl(trc20QrUrl)) {
    throw new Error('Invalid TRC20 QR image format.');
  }
  if (bep20QrUrl && !isValidSafeImageUrl(bep20QrUrl)) {
    throw new Error('Invalid BEP20 QR image format.');
  }

  const clean: UsdtDepositConfig = {
    trc20Address,
    trc20QrUrl,
    bep20Address,
    bep20QrUrl,
    rateInr: Math.round(rateInr * 100) / 100,
    updatedAt: Date.now(),
  };

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    store.settings = {
      ...store.settings,
      usdtRateInr: clean.rateInr,
      usdtTrc20Address: clean.trc20Address,
      usdtBep20Address: clean.bep20Address,
      usdtDepositConfig: clean,
    };
    writeLocalStore(store);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(USDT_CONFIG_EVENT, { detail: clean }));
    }
    return clean;
  }

  try {
    await withRtdbTimeout(set(ref(db, 'settings/usdtDepositConfig'), clean));
    await withRtdbTimeout(
      update(ref(db, 'settings'), {
        usdtRateInr: clean.rateInr,
        usdtTrc20Address: clean.trc20Address,
        usdtBep20Address: clean.bep20Address,
      })
    );
    return clean;
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return updateUsdtDepositConfig(next, actorRole);
    }
    throw err;
  }
}

export async function submitUsdtOrder(input: {
  user: UserRecord;
  network: UsdtNetwork;
  amountUsdt: number;
  txid: string;
  screenshotUrl: string;
}): Promise<UsdtOrder> {
  const amountUsdt = Number(input.amountUsdt);
  const rawTxid = (input.txid || '').trim();
  const normalizedTxid = rawTxid.toLowerCase();
  const screenshotUrl = (input.screenshotUrl || '').trim();

  if (!Number.isFinite(amountUsdt) || amountUsdt <= 0) {
    throw new Error('Please enter a valid positive USDT amount.');
  }
  if (rawTxid.length < 8 || /\s/.test(rawTxid)) {
    throw new Error('Please enter a valid Transaction Hash (TXID) without spaces.');
  }
  if (rawTxid.length > 180) {
    throw new Error('TXID is too long.');
  }
  if (!isValidSafeImageUrl(screenshotUrl)) {
    throw new Error('Please upload a valid payment screenshot before submitting.');
  }
  if (screenshotUrl.length > 890000) {
    throw new Error('Screenshot file is too large. Please upload a smaller image.');
  }

  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  const config = await getUsdtDepositConfig();
  const rateInr = Number(config.rateInr || 117);
  const calculatedInr = Math.round(amountUsdt * rateInr * 100) / 100;
  const now = Date.now();
  const txidKey = encodeTxidKey(normalizedTxid);
  const orderId = generateId('USDT');

  const body: Omit<UsdtOrder, 'id'> = {
    userId: input.user.uid,
    userName: input.user.name,
    userMobile: input.user.mobile,
    network: input.network,
    amountUsdt,
    rateInr,
    calculatedInr,
    txid: rawTxid,
    normalizedTxid,
    screenshotUrl,
    status: 'pending',
    createdAt: now,
  };

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const usedTxidRef = doc(firestoreDb, 'usedTxids', txidKey);
      const usedSnap = await tx.get(usedTxidRef);
      if (usedSnap.exists()) {
        throw new Error('This TXID has already been submitted.');
      }

      tx.set(usedTxidRef, {
        txid: rawTxid,
        normalizedTxid,
        orderId,
        userId: input.user.uid,
        createdAt: now,
      });

      tx.set(doc(firestoreDb, 'usdtOrders', orderId), {
        id: orderId,
        ...body,
      });
    });

    const store = readLocalStore();
    store.usdtOrders[orderId] = body;
    store.usedTxids[txidKey] = {
      txid: rawTxid,
      normalizedTxid,
      orderId,
      userId: input.user.uid,
      createdAt: now,
    };
    writeLocalStore(store);

    return { id: orderId, ...body };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.CREATE, `usdtOrders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to submit USDT order.'));
  }
}

export async function getUserUsdtOrders(
  uid: string,
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<UsdtOrder[]> {
  if (!uid) return [];
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  try {
    const q = fsQuery(
      collection(firestoreDb, 'usdtOrders'),
      where('userId', '==', uid),
      limit(limitCount)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((docSnap) => {
        const data = docSnap.data() as Omit<UsdtOrder, 'id'>;
        return stripUsdtOrderProofForList({
          ...data,
          id: docSnap.id,
          createdAt: parseTimestampMs(data.createdAt),
        } as UsdtOrder);
      })
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.LIST, 'usdtOrders');
    }
    const store = readLocalStore();
    return Object.entries(store.usdtOrders)
      .filter(([, o]) => o && o.userId === uid)
      .map(([id, o]) => stripUsdtOrderProofForList({ id, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
      .slice(0, limitCount);
  }
}

export async function getAllUsdtOrders(
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<UsdtOrder[]> {
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  try {
    const snap = await getDocs(
      fsQuery(
        collection(firestoreDb, 'usdtOrders'),
        orderBy('createdAt', 'desc'),
        limit(limitCount)
      )
    );
    return snap.docs
      .map((docSnap) => {
        const data = docSnap.data() as Omit<UsdtOrder, 'id'>;
        return stripUsdtOrderProofForList({
          ...data,
          id: docSnap.id,
          createdAt: parseTimestampMs(data.createdAt),
        } as UsdtOrder);
      })
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.LIST, 'usdtOrders');
    }
    const store = readLocalStore();
    return Object.entries(store.usdtOrders)
      .filter(([, o]) => Boolean(o))
      .map(([id, o]) => stripUsdtOrderProofForList({ id, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
      .slice(0, limitCount);
  }
}

export async function loadMoreAdminUsdtOrders(
  beforeCreatedAt: number,
  pageSize = DEFAULT_QUERY_LIMIT
): Promise<UsdtOrder[]> {
  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const q = fsQuery(
    collection(firestoreDb, 'usdtOrders'),
    where('createdAt', '<', beforeCreatedAt),
    orderBy('createdAt', 'desc'),
    limit(pageSize)
  );
  const snap = await getDocs(q);
  return snap.docs
    .map((docSnap) => {
      const data = docSnap.data() as Omit<UsdtOrder, 'id'>;
      return stripUsdtOrderProofForList({
        ...data,
        id: docSnap.id,
        createdAt: parseTimestampMs(data.createdAt),
      } as UsdtOrder);
    })
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
}

export async function approveUsdtOrder(orderId: string, actorRole?: UserRole): Promise<void> {
  if (actorRole !== 'admin') {
    throw new Error('Access denied: only administrators can approve USDT orders.');
  }

  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const now = Date.now();

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const orderRef = doc(firestoreDb, 'usdtOrders', orderId);
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists()) throw new Error('USDT order not found.');

      const order = orderSnap.data() as Omit<UsdtOrder, 'id'>;
      if (order.status !== 'pending') {
        throw new Error('This USDT order has already been processed.');
      }

      const userRef = doc(firestoreDb, 'users', order.userId);
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists()) throw new Error('Associated user account not found.');

      const userData = normalizeUserRecord(
        order.userId,
        userSnap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
      );

      const creditInr = Math.round(Number(order.calculatedInr || 0) * 100) / 100;
      const creditUsdt = Math.round(Number(order.amountUsdt || 0) * 10000) / 10000;
      const updatedBalance = Math.round((Number(userData.walletBalance || 0) + creditInr) * 100) / 100;

      tx.update(orderRef, {
        status: 'approved',
        processedAt: now,
        approvedAt: now,
      });

      tx.update(userRef, {
        balance: increment(creditInr),
        walletBalance: increment(creditInr),
        usdtBalance: increment(creditUsdt),
      });

      const txId = generateId('TXN');
      const notifId = generateId('NTF');
      const activityMessage = `USDT Deposit (${order.amountUsdt} USDT · ${order.network}) Approved! ₹${creditInr.toLocaleString('en-IN')} added to your wallet.`;

      tx.set(
        doc(firestoreDb, 'transactions', txId),
        buildFirestoreTransactionPayload(txId, {
          uid: order.userId,
          type: 'usdt_credit',
          title: `USDT Deposit Approved (${order.amountUsdt} USDT · ${order.network})`,
          message: activityMessage,
          status: 'approved',
          amount: creditInr,
          balanceAfter: updatedBalance,
          orderId,
          createdAt: now,
        })
      );

      tx.set(
        doc(firestoreDb, 'notifications', notifId),
        buildFirestoreNotificationPayload(notifId, {
          uid: order.userId,
          orderId,
          orderKind: 'usdt',
          status: 'approved',
          title: 'USDT Deposit Approved',
          message: activityMessage,
          amount: creditInr,
          read: false,
          createdAt: now,
        })
      );
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `usdtOrders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to approve USDT order.'));
  }
}

export async function rejectUsdtOrder(
  orderId: string,
  rejectionReason: string,
  actorRole?: UserRole
): Promise<void> {
  if (actorRole !== 'admin') {
    throw new Error('Access denied: only administrators can reject USDT orders.');
  }

  await ensureAdminFirebaseAuth();
  const firestoreDb = getFirestoreDb();
  const now = Date.now();
  const cleanReason =
    ((rejectionReason || '').trim() || 'TXID or deposit proof could not be verified.').slice(
      0,
      280
    );

  try {
    await runFirestoreTransaction(firestoreDb, async (tx) => {
      const orderRef = doc(firestoreDb, 'usdtOrders', orderId);
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists()) throw new Error('USDT order not found.');

      const order = orderSnap.data() as Omit<UsdtOrder, 'id'>;
      if (order.status !== 'pending') {
        throw new Error('This USDT order has already been processed.');
      }

      const userRef = doc(firestoreDb, 'users', order.userId);
      const userSnap = await tx.get(userRef);
      const userData = userSnap.exists()
        ? normalizeUserRecord(
            order.userId,
            userSnap.data() as Partial<Omit<UserRecord, 'uid'>> & {
              phone?: unknown;
              balance?: unknown;
            }
          )
        : null;

      tx.update(orderRef, {
        status: 'rejected',
        rejectionReason: cleanReason,
        processedAt: now,
        rejectedAt: now,
      });

      const txId = generateId('TXN');
      const notifId = generateId('NTF');
      const rejectMessage = `USDT Order (${order.amountUsdt} USDT) Rejected. Reason: ${cleanReason}`;

      tx.set(
        doc(firestoreDb, 'transactions', txId),
        buildFirestoreTransactionPayload(txId, {
          uid: order.userId,
          type: 'order_rejected',
          title: `USDT Order Rejected (${order.amountUsdt} USDT)`,
          message: rejectMessage,
          status: 'rejected',
          amount: 0,
          balanceAfter: Number(userData?.walletBalance || 0),
          orderId,
          note: cleanReason,
          createdAt: now,
        })
      );

      tx.set(
        doc(firestoreDb, 'notifications', notifId),
        buildFirestoreNotificationPayload(notifId, {
          uid: order.userId,
          orderId,
          orderKind: 'usdt',
          status: 'rejected',
          title: 'USDT Order Rejected',
          message: rejectMessage,
          amount: Number(order.calculatedInr || 0),
          read: false,
          createdAt: now,
        })
      );
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `usdtOrders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to reject USDT order.'));
  }
}

function buildSyncedBankAccount(
  methods: UserPaymentMethods,
  existing?: BankAccount | null
): BankAccount {
  const activeUpi = methods.upi.find((u) => u.isAvailable);
  const activeBank = methods.bank.find((b) => b.isAvailable) || methods.bank[0];

  const upiAccounts: UpiAccountItem[] = methods.upi.map((u) => ({
    id: u.id,
    upiProvider: u.upiApp,
    holderName: u.holderName,
    upiId: u.upiId,
    userQrBase64: u.qrBase64 || '',
    enabled: u.isAvailable,
    createdAt: u.createdAt,
  }));

  return {
    accountHolder:
      activeBank?.accountHolder ||
      activeUpi?.holderName ||
      existing?.accountHolder ||
      '',
    accountNumber: activeBank?.accountNumber || '',
    ifsc: activeBank?.ifsc || '',
    bankName:
      activeBank?.bankName || (activeUpi ? 'UPI Linked' : ''),
    upiId: activeUpi?.upiId || '',
    upiProvider: activeUpi?.upiApp || '',
    userQrBase64: activeUpi?.qrBase64 || '',
    upiAccounts,
  };
}

function mapMethodsSnapshot(raw: {
  upi?: Record<string, Omit<PaymentMethodUpi, 'id'>> | null;
  bank?: Record<string, Omit<PaymentMethodBank, 'id'>> | null;
} | null): UserPaymentMethods {
  const upi: PaymentMethodUpi[] = raw?.upi
    ? Object.entries(raw.upi)
        .filter(([, item]) => Boolean(item))
        .map(([id, item]) => ({
          id,
          type: 'upi' as const,
          upiApp: item.upiApp || 'phonepe',
          holderName: item.holderName || '',
          upiId: item.upiId || '',
          qrBase64: item.qrBase64 || '',
          isAvailable: item.isAvailable !== false,
          createdAt: Number(item.createdAt || 0),
        }))
        .sort((a, b) => b.createdAt - a.createdAt)
    : [];

  const bank: PaymentMethodBank[] = raw?.bank
    ? Object.entries(raw.bank)
        .filter(([, item]) => Boolean(item))
        .map(([id, item]) => ({
          id,
          type: 'bank' as const,
          accountHolder: item.accountHolder || '',
          bankName: item.bankName || '',
          accountNumber: item.accountNumber || '',
          ifsc: item.ifsc || '',
          isAvailable: item.isAvailable !== false,
          createdAt: Number(item.createdAt || 0),
        }))
        .sort((a, b) => b.createdAt - a.createdAt)
    : [];

  return { upi, bank };
}

export async function getUserPaymentMethods(uid: string): Promise<UserPaymentMethods> {
  if (!uid) return { upi: [], bank: [] };
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const existingAccountNode = store.paymentAccounts[uid];
    if (
      existingAccountNode &&
      (Object.keys(existingAccountNode.upi || {}).length > 0 ||
        Object.keys(existingAccountNode.bank || {}).length > 0)
    ) {
      return mapMethodsSnapshot(existingAccountNode);
    }

    const existingNode = store.paymentMethods[uid];
    if (
      existingNode &&
      (Object.keys(existingNode.upi || {}).length > 0 ||
        Object.keys(existingNode.bank || {}).length > 0)
    ) {
      store.paymentAccounts[uid] = existingNode;
      writeLocalStore(store);
      return mapMethodsSnapshot(existingNode);
    }

    // One-time migration from legacy bankAccounts/{uid} if present
    const legacy = store.bankAccounts[uid];
    if (!legacy) {
      return { upi: [], bank: [] };
    }
    const migratedNode = bankAccountToPaymentMethodsNode(legacy);

    if (
      Object.keys(migratedNode.upi).length > 0 ||
      Object.keys(migratedNode.bank).length > 0
    ) {
      store.paymentAccounts[uid] = migratedNode;
      store.paymentMethods[uid] = migratedNode;
      writeLocalStore(store);
    }
    return mapMethodsSnapshot(migratedNode);
  }

  try {
    const [paSnap, pmSnap] = await withRtdbTimeout(
      Promise.all([get(ref(db, `paymentAccounts/${uid}`)), get(ref(db, `paymentMethods/${uid}`))])
    );
    if (paSnap.exists()) {
      const val = paSnap.val() as LocalPaymentMethodsNode;
      const mapped = mapMethodsSnapshot(val);
      if (mapped.upi.length > 0 || mapped.bank.length > 0) {
        return mapped;
      }
    }
    if (pmSnap.exists()) {
      const val = pmSnap.val() as LocalPaymentMethodsNode;
      const mapped = mapMethodsSnapshot(val);
      if (mapped.upi.length > 0 || mapped.bank.length > 0) {
        await withRtdbTimeout(set(ref(db, `paymentAccounts/${uid}`), val)).catch(() => {});
        return mapped;
      }
    }

    // One-time migration from legacy bankAccounts/{uid}
    const legacy = await getBankAccount(uid);
    if (!legacy) return { upi: [], bank: [] };

    const migratedNode = bankAccountToPaymentMethodsNode(legacy);

    if (
      Object.keys(migratedNode.upi).length > 0 ||
      Object.keys(migratedNode.bank).length > 0
    ) {
      await withRtdbTimeout(set(ref(db, `paymentAccounts/${uid}`), migratedNode));
      await withRtdbTimeout(set(ref(db, `paymentMethods/${uid}`), migratedNode));
    }
    return mapMethodsSnapshot(migratedNode);
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getUserPaymentMethods(uid);
    }
    throw err;
  }
}

export async function addUpiPaymentMethod(
  uid: string,
  input: {
    upiApp: string;
    holderName: string;
    upiId: string;
    qrBase64?: string;
  }
): Promise<{
  method: PaymentMethodUpi;
  methods: UserPaymentMethods;
  bankAccount: BankAccount;
}> {
  const upiApp = (input.upiApp || '').trim() || 'phonepe';
  const holderName = (input.holderName || '').trim();
  const upiId = (input.upiId || '').trim();
  const qrBase64 = (input.qrBase64 || '').trim();

  if (holderName.length < 2) {
    throw new Error('Please enter the UPI Holder Name.');
  }
  if (!upiId || !upiId.includes('@') || /\s/.test(upiId)) {
    throw new Error('Please enter a valid UPI ID containing "@" (e.g. name@ybl).');
  }
  if (qrBase64 && !isValidSafeImageUrl(qrBase64)) {
    throw new Error('Uploaded QR image format is invalid.');
  }

  const currentMethods = await getUserPaymentMethods(uid);
  const duplicate = currentMethods.upi.some(
    (u) => (u.upiId || '').toLowerCase() === upiId.toLowerCase()
  );
  if (duplicate) {
    throw new Error('This UPI ID is already added to your account.');
  }

  const now = Date.now();
  const body: Omit<PaymentMethodUpi, 'id'> = {
    type: 'upi',
    upiApp,
    holderName,
    upiId,
    qrBase64,
    isAvailable: true,
    createdAt: now,
  };

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const id = generateId('UPI');
    if (!store.paymentMethods[uid]) {
      store.paymentMethods[uid] = { upi: {}, bank: {} };
    }
    if (!store.paymentAccounts[uid]) {
      store.paymentAccounts[uid] = { upi: {}, bank: {} };
    }
    store.paymentMethods[uid].upi[id] = body;
    store.paymentAccounts[uid].upi[id] = body;

    const method: PaymentMethodUpi = { id, ...body };
    const nextMethods: UserPaymentMethods = {
      upi: [method, ...currentMethods.upi],
      bank: currentMethods.bank,
    };
    const syncedBank = buildSyncedBankAccount(nextMethods, store.bankAccounts[uid]);
    store.bankAccounts[uid] = syncedBank;
    if (store.users[uid]) {
      store.users[uid].sellingEnabled = true;
    }
    writeLocalStore(store);
    return { method, methods: nextMethods, bankAccount: syncedBank };
  }

  try {
    const newRef = push(ref(db, `paymentAccounts/${uid}/upi`));
    const id = newRef.key;
    if (!id) throw new Error('Could not allocate UPI method ID.');
    await withRtdbTimeout(set(newRef, body));
    await withRtdbTimeout(set(ref(db, `paymentMethods/${uid}/upi/${id}`), body));

    const method: PaymentMethodUpi = { id, ...body };
    const nextMethods: UserPaymentMethods = {
      upi: [method, ...currentMethods.upi],
      bank: currentMethods.bank,
    };
    const existingBank = await getBankAccount(uid);
    const syncedBank = buildSyncedBankAccount(nextMethods, existingBank);
    await withRtdbTimeout(set(ref(db, `bankAccounts/${uid}`), syncedBank));
    await withRtdbTimeout(update(ref(db, `users/${uid}`), { sellingEnabled: true }));

    return { method, methods: nextMethods, bankAccount: syncedBank };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return addUpiPaymentMethod(uid, input);
    }
    throw err;
  }
}

export async function addBankPaymentMethod(
  uid: string,
  input: {
    accountHolder: string;
    bankName: string;
    accountNumber: string;
    confirmAccountNumber: string;
    ifsc: string;
  }
): Promise<{
  method: PaymentMethodBank;
  methods: UserPaymentMethods;
  bankAccount: BankAccount;
}> {
  const accountHolder = (input.accountHolder || '').trim();
  const bankName = (input.bankName || '').trim();
  const accountNumber = (input.accountNumber || '').replace(/\D/g, '');
  const confirmAccountNumber = (input.confirmAccountNumber || '').replace(/\D/g, '');
  const ifsc = (input.ifsc || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

  if (accountHolder.length < 2) {
    throw new Error('Please enter the Account Holder Name.');
  }
  if (bankName.length < 2) {
    throw new Error('Please enter or select your Bank Name.');
  }
  if (!/^\d{9,18}$/.test(accountNumber)) {
    throw new Error('Bank Account Number must be 9 to 18 digits.');
  }
  if (accountNumber !== confirmAccountNumber) {
    throw new Error('Bank Account Number and Confirm Account Number do not match.');
  }
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
    throw new Error('IFSC Code must be 11 characters (e.g. HDFC0001234).');
  }

  const currentMethods = await getUserPaymentMethods(uid);
  const duplicate = currentMethods.bank.some((b) => b.accountNumber === accountNumber);
  if (duplicate) {
    throw new Error('This bank account number is already added.');
  }

  const now = Date.now();
  const body: Omit<PaymentMethodBank, 'id'> = {
    type: 'bank',
    accountHolder,
    bankName,
    accountNumber,
    ifsc,
    isAvailable: true,
    createdAt: now,
  };

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const id = generateId('BNK');
    if (!store.paymentMethods[uid]) {
      store.paymentMethods[uid] = { upi: {}, bank: {} };
    }
    if (!store.paymentAccounts[uid]) {
      store.paymentAccounts[uid] = { upi: {}, bank: {} };
    }
    store.paymentMethods[uid].bank[id] = body;
    store.paymentAccounts[uid].bank[id] = body;

    const method: PaymentMethodBank = { id, ...body };
    const nextMethods: UserPaymentMethods = {
      upi: currentMethods.upi,
      bank: [method, ...currentMethods.bank],
    };
    const syncedBank = buildSyncedBankAccount(nextMethods, store.bankAccounts[uid]);
    store.bankAccounts[uid] = syncedBank;
    if (store.users[uid]) {
      store.users[uid].sellingEnabled = true;
    }
    writeLocalStore(store);
    return { method, methods: nextMethods, bankAccount: syncedBank };
  }

  try {
    const newRef = push(ref(db, `paymentAccounts/${uid}/bank`));
    const id = newRef.key;
    if (!id) throw new Error('Could not allocate bank method ID.');
    await withRtdbTimeout(set(newRef, body));
    await withRtdbTimeout(set(ref(db, `paymentMethods/${uid}/bank/${id}`), body));

    const method: PaymentMethodBank = { id, ...body };
    const nextMethods: UserPaymentMethods = {
      upi: currentMethods.upi,
      bank: [method, ...currentMethods.bank],
    };
    const existingBank = await getBankAccount(uid);
    const syncedBank = buildSyncedBankAccount(nextMethods, existingBank);
    await withRtdbTimeout(set(ref(db, `bankAccounts/${uid}`), syncedBank));
    await withRtdbTimeout(update(ref(db, `users/${uid}`), { sellingEnabled: true }));

    return { method, methods: nextMethods, bankAccount: syncedBank };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return addBankPaymentMethod(uid, input);
    }
    throw err;
  }
}

export async function togglePaymentMethodAvailability(
  uid: string,
  type: 'upi' | 'bank',
  methodId: string,
  isAvailable: boolean
): Promise<{
  methods: UserPaymentMethods;
  bankAccount: BankAccount;
  sellingEnabled: boolean;
}> {
  const currentMethods = await getUserPaymentMethods(uid);
  const nextMethods: UserPaymentMethods = {
    upi:
      type === 'upi'
        ? currentMethods.upi.map((u) => (u.id === methodId ? { ...u, isAvailable } : u))
        : currentMethods.upi,
    bank:
      type === 'bank'
        ? currentMethods.bank.map((b) => (b.id === methodId ? { ...b, isAvailable } : b))
        : currentMethods.bank,
  };

  const anyAvailable =
    nextMethods.upi.some((u) => u.isAvailable) ||
    nextMethods.bank.some((b) => b.isAvailable);

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    if (store.paymentMethods[uid]?.[type]?.[methodId]) {
      store.paymentMethods[uid][type][methodId].isAvailable = isAvailable;
    }
    if (store.paymentAccounts[uid]?.[type]?.[methodId]) {
      store.paymentAccounts[uid][type][methodId].isAvailable = isAvailable;
    }
    const syncedBank = buildSyncedBankAccount(nextMethods, store.bankAccounts[uid]);
    store.bankAccounts[uid] = syncedBank;
    if (store.users[uid]) {
      store.users[uid].sellingEnabled = anyAvailable;
    }
    writeLocalStore(store);
    return { methods: nextMethods, bankAccount: syncedBank, sellingEnabled: anyAvailable };
  }

  try {
    await withRtdbTimeout(
      update(ref(db, `paymentAccounts/${uid}/${type}/${methodId}`), { isAvailable })
    ).catch(() => {});
    await withRtdbTimeout(
      update(ref(db, `paymentMethods/${uid}/${type}/${methodId}`), { isAvailable })
    ).catch(() => {});
    const existingBank = await getBankAccount(uid);
    const syncedBank = buildSyncedBankAccount(nextMethods, existingBank);
    await withRtdbTimeout(set(ref(db, `bankAccounts/${uid}`), syncedBank));
    await withRtdbTimeout(update(ref(db, `users/${uid}`), { sellingEnabled: anyAvailable }));

    return { methods: nextMethods, bankAccount: syncedBank, sellingEnabled: anyAvailable };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return togglePaymentMethodAvailability(uid, type, methodId, isAvailable);
    }
    throw err;
  }
}

export async function deletePaymentMethod(
  uid: string,
  type: 'upi' | 'bank',
  methodId: string
): Promise<{
  methods: UserPaymentMethods;
  bankAccount: BankAccount;
  sellingEnabled: boolean;
}> {
  const currentMethods = await getUserPaymentMethods(uid);
  const nextMethods: UserPaymentMethods = {
    upi: type === 'upi' ? currentMethods.upi.filter((u) => u.id !== methodId) : currentMethods.upi,
    bank:
      type === 'bank' ? currentMethods.bank.filter((b) => b.id !== methodId) : currentMethods.bank,
  };

  const hasAnyMethod = nextMethods.upi.length > 0 || nextMethods.bank.length > 0;
  const anyAvailable = hasAnyMethod
    ? nextMethods.upi.some((u) => u.isAvailable) || nextMethods.bank.some((b) => b.isAvailable)
    : false;

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    if (store.paymentMethods[uid]?.[type]?.[methodId]) {
      delete store.paymentMethods[uid][type][methodId];
    }
    if (store.paymentAccounts[uid]?.[type]?.[methodId]) {
      delete store.paymentAccounts[uid][type][methodId];
    }
    const syncedBank = buildSyncedBankAccount(nextMethods, store.bankAccounts[uid]);
    store.bankAccounts[uid] = syncedBank;
    if (store.users[uid]) {
      store.users[uid].sellingEnabled = anyAvailable;
    }
    writeLocalStore(store);
    return { methods: nextMethods, bankAccount: syncedBank, sellingEnabled: anyAvailable };
  }

  try {
    await withRtdbTimeout(set(ref(db, `paymentAccounts/${uid}/${type}/${methodId}`), null));
    await withRtdbTimeout(set(ref(db, `paymentMethods/${uid}/${type}/${methodId}`), null));
    const existingBank = await getBankAccount(uid);
    const syncedBank = buildSyncedBankAccount(nextMethods, existingBank);
    await withRtdbTimeout(set(ref(db, `bankAccounts/${uid}`), syncedBank));
    await withRtdbTimeout(update(ref(db, `users/${uid}`), { sellingEnabled: anyAvailable }));

    return { methods: nextMethods, bankAccount: syncedBank, sellingEnabled: anyAvailable };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return deletePaymentMethod(uid, type, methodId);
    }
    throw err;
  }
}


