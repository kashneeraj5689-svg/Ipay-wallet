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
  type Database,
} from 'firebase/database';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  updateDoc,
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
  AppSettings,
  BankAccount,
  MarketOrder,
  MarketOrderStatus,
  OrderRecord,
  OrderStatus,
  PaymentMethodBank,
  PaymentMethodUpi,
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
    mobileVerified: Boolean(raw.mobileVerified),
    role: raw.role === 'admin' ? 'admin' : 'user',
    sellingEnabled: raw.sellingEnabled !== false,
    balance: walletBalance,
    walletBalance,
    bonusReceived: Number(raw.bonusReceived || 0),
    frozenBalance: Number(raw.frozenBalance || 0),
    appealHoldBalance: Number(raw.appealHoldBalance || 0),
    totalCommission: Number(raw.totalCommission || 0),
    referralCode: String(raw.referralCode || ''),
    referredBy: String(raw.referredBy || ''),
    status: raw.status === 'blocked' ? 'blocked' : 'active',
    createdAt: parseTimestampMs(raw.createdAt),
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

export async function getUserTransactions(uid: string): Promise<TransactionRecord[]> {
  if (!uid) return [];
  const db = getRealtimeDb();
  if (!db) {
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
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  try {
    const snap = await withRtdbTimeout(get(ref(db, `transactions/${uid}`)));
    if (!snap.exists()) return [];
    const val = snap.val() as Record<string, Omit<TransactionRecord, 'id'>>;
    return Object.entries(val || {})
      .filter(([, tx]) => Boolean(tx && typeof tx === 'object'))
      .map(([id, tx]) => ({
        id,
        ...tx,
        uid,
        amount: Number(tx.amount || 0),
        balanceAfter: Number(tx.balanceAfter || 0),
        createdAt: Number(tx.createdAt || 0),
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getUserTransactions(uid);
    }
    throw err;
  }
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

  const watchPath = (path: string) => {
    let seenInitial = false;
    const unsub = onValue(
      ref(db, path),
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
  watchPath('orders');
  watchPath('marketOrders');
  watchPath(`paymentAccounts/${uid}`);
  watchPath(`transactions/${uid}`);
  watchPath(`referrals/${uid}`);
  watchPath('usdtOrders');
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

  const watchPath = (path: string) => {
    let seenInitial = false;
    const unsub = onValue(
      ref(db, path),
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

  watchPath('users');
  watchPath('orders');
  watchPath('marketOrders');
  watchPath('appeals');
  watchPath('usdtOrders');
  watchPath('bankAccounts');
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
  onError?: (err: Error) => void
): () => void {
  const firestoreDb = getFirestoreDb();
  let disposed = false;

  const unsub = onSnapshot(
    collection(firestoreDb, 'users'),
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
    role: 'user' as const,
    sellingEnabled: true,
    balance: NEW_USER_BONUS_INR,
    walletBalance: NEW_USER_BONUS_INR,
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

  // Best-effort referral code lookup entry
  await setDoc(doc(firestoreDb, 'referralCodes', referralCode), {
    ownerUid: uid,
    createdAt: now,
  }).catch(() => {});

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

  const userRecord = normalizeUserRecord(
    uid,
    userSnap.data() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
  );

  if (userRecord.status === 'blocked') {
    throw new Error('Your account has been blocked by the administrator.');
  }

  const store = readLocalStore();
  const { uid: _omitUid, ...rest } = userRecord;
  void _omitUid;
  store.users[uid] = rest;
  writeLocalStore(store);

  return userRecord;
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

export async function getAllUsers(): Promise<UserRecord[]> {
  await waitForAuthReady();
  const firestoreDb = getFirestoreDb();
  try {
    const snap = await getDocs(collection(firestoreDb, 'users'));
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
      title:
        reason ||
        (input.mode === 'add'
          ? 'Admin Wallet Credit'
          : input.mode === 'deduct'
            ? 'Admin Wallet Deduction'
            : 'Admin Balance Adjustment'),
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

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const orderId = generateId('ORD');
    store.orders[orderId] = orderBody;
    writeLocalStore(store);
    return { orderId, ...orderBody };
  }

  try {
    const newOrderRef = push(ref(db, 'orders'));
    const orderId = newOrderRef.key;
    if (!orderId) throw new Error('Could not allocate order ID.');
    await withRtdbTimeout(set(newOrderRef, orderBody));
    return { orderId, ...orderBody };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return createBuyOrder(input);
    }
    throw err;
  }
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

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const storedUser = store.users[input.user.uid];
    const currentBalance = Number(storedUser?.walletBalance ?? input.user.walletBalance ?? 0);
    const currentFrozen = Number(storedUser?.frozenBalance ?? input.user.frozenBalance ?? 0);
    if (currentBalance <= 0 || amount > currentBalance) {
      throw new Error('Insufficient available wallet balance to sell.');
    }

    const bank = store.bankAccounts[input.user.uid] || input.bankAccount;
    const pmNode = store.paymentAccounts[input.user.uid] || store.paymentMethods[input.user.uid];
    const { upiId, qrUrl, upiApp } = resolveActiveUpiFromNodes(bank, pmNode);
    if (!upiId || !upiId.includes('@')) {
      throw new Error('Please save your UPI ID / QR in Bank & UPI Settings before posting a Sell order.');
    }

    const newWalletBalance = Math.round((currentBalance - amount) * 100) / 100;
    const newFrozenBalance = Math.round((currentFrozen + amount) * 100) / 100;
    if (storedUser) {
      storedUser.walletBalance = newWalletBalance;
      storedUser.frozenBalance = newFrozenBalance;
    }

    const orderId = generateId('SELL');
    const marketOrderId = generateId('MKT');

    const marketBody: Omit<MarketOrder, 'id'> = {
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

    store.marketOrders[marketOrderId] = marketBody;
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
      marketOrder: { id: marketOrderId, ...marketBody },
      newWalletBalance,
      newFrozenBalance,
    };
  }

  try {
    const userRef = ref(db, `users/${input.user.uid}`);
    const bankRef = ref(db, `bankAccounts/${input.user.uid}`);
    const paRef = ref(db, `paymentAccounts/${input.user.uid}`);
    const pmRef = ref(db, `paymentMethods/${input.user.uid}`);
    const [userSnap, bankSnap, paSnap, pmSnap] = await withRtdbTimeout(
      Promise.all([get(userRef), get(bankRef), get(paRef), get(pmRef)])
    );

    if (!userSnap.exists()) throw new Error('User account not found.');
    const userData = userSnap.val() as Omit<UserRecord, 'uid'>;
    const currentBalance = Number(userData.walletBalance || 0);
    const currentFrozen = Number(userData.frozenBalance || 0);
    if (currentBalance <= 0 || amount > currentBalance) {
      throw new Error('Insufficient available wallet balance to sell.');
    }

    const bankData = bankSnap.exists()
      ? (bankSnap.val() as BankAccount)
      : input.bankAccount || null;
    const pmNode = paSnap.exists()
      ? (paSnap.val() as LocalPaymentMethodsNode)
      : pmSnap.exists()
        ? (pmSnap.val() as LocalPaymentMethodsNode)
        : null;
    const { upiId, qrUrl, upiApp } = resolveActiveUpiFromNodes(bankData, pmNode);
    if (!upiId || !upiId.includes('@')) {
      throw new Error('Please save your UPI ID / QR in Bank & UPI Settings before posting a Sell order.');
    }

    const newOrderRef = push(ref(db, 'orders'));
    const orderId = newOrderRef.key;
    if (!orderId) throw new Error('Could not allocate sell order ID.');

    const newMarketRef = push(ref(db, 'marketOrders'));
    const marketOrderId = newMarketRef.key;
    if (!marketOrderId) throw new Error('Could not allocate market pool order ID.');

    const newWalletBalance = Math.round((currentBalance - amount) * 100) / 100;
    const newFrozenBalance = Math.round((currentFrozen + amount) * 100) / 100;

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

    await withRtdbTimeout(
      update(userRef, {
        walletBalance: newWalletBalance,
        frozenBalance: newFrozenBalance,
      })
    );
    await withRtdbTimeout(set(newMarketRef, marketRecord));
    await withRtdbTimeout(set(newOrderRef, orderBody));
    await appendTransactionRtdb(db, {
      uid: input.user.uid,
      type: 'sell_lock',
      title: `Sell Order Escrow Locked (-₹${amount})`,
      amount: -amount,
      balanceAfter: newWalletBalance,
      orderId,
      createdAt: now,
    });

    return {
      order: { orderId, ...orderBody },
      marketOrder: marketRecord,
      newWalletBalance,
      newFrozenBalance,
    };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return createSellOrder(input);
    }
    throw err;
  }
}

export async function getUserOrders(uid: string): Promise<OrderRecord[]> {
  if (!uid) return [];
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    return Object.entries(store.orders)
      .filter(([, o]) => o && o.uid === uid)
      .map(([orderId, o]) => ({ orderId, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }

  try {
    try {
      const q = query(ref(db, 'orders'), orderByChild('uid'), equalTo(uid));
      const snap = await withRtdbTimeout(get(q));
      if (!snap.exists()) return [];
      const val = snap.val() as Record<string, Omit<OrderRecord, 'orderId'>>;
      return Object.entries(val || {})
        .filter(([, o]) => Boolean(o))
        .map(([orderId, o]) => ({ orderId, ...o }))
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    } catch (queryErr) {
      if (shouldFallbackToLocalStore(queryErr)) throw queryErr;
      const snap = await withRtdbTimeout(get(ref(db, 'orders')));
      if (!snap.exists()) return [];
      const val = snap.val() as Record<string, Omit<OrderRecord, 'orderId'>>;
      return Object.entries(val || {})
        .filter(([, o]) => o && o.uid === uid)
        .map(([orderId, o]) => ({ orderId, ...o }))
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    }
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getUserOrders(uid);
    }
    throw err;
  }
}

export async function getAllOrders(): Promise<OrderRecord[]> {
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    return Object.entries(store.orders)
      .filter(([, o]) => Boolean(o))
      .map(([orderId, o]) => ({ orderId, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }

  try {
    const snap = await withRtdbTimeout(get(ref(db, 'orders')));
    if (!snap.exists()) return [];
    const val = snap.val() as Record<string, Omit<OrderRecord, 'orderId'>>;
    return Object.entries(val || {})
      .filter(([, o]) => Boolean(o))
      .map(([orderId, o]) => ({ orderId, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getAllOrders();
    }
    throw err;
  }
}

export async function approveOrder(orderId: string): Promise<void> {
  const now = Date.now();
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const order = store.orders[orderId];
    if (!order) throw new Error('Order not found.');
    if (order.status !== 'pending' && order.status !== 'payment_submitted') {
      throw new Error('Order has already been processed.');
    }

    const user = store.users[order.uid];
    if (!user) throw new Error('User record not found.');

    if (order.type === 'BUY') {
      const nextBalance =
        Math.round((Number(user.walletBalance || 0) + Number(order.totalPayout || 0)) * 100) / 100;
      user.walletBalance = nextBalance;
      user.totalCommission =
        Math.round((Number(user.totalCommission || 0) + Number(order.commissionAmount || 0)) * 100) /
        100;
      order.status = 'approved';

      appendTransactionLocal(store, {
        uid: order.uid,
        type: 'buy_credit',
        title: `Buy Order Approved (+₹${Number(order.totalPayout || 0).toLocaleString('en-IN')})`,
        amount: Number(order.totalPayout || 0),
        balanceAfter: nextBalance,
        orderId,
        createdAt: now,
      });

      if (!order.isLateSubmission && order.marketOrderId && store.marketOrders[order.marketOrderId]) {
        const mItem = store.marketOrders[order.marketOrderId];
        mItem.status = 'completed';
        if (mItem.sellerUid && store.users[mItem.sellerUid]) {
          store.users[mItem.sellerUid].frozenBalance = Math.max(
            0,
            Number(store.users[mItem.sellerUid].frozenBalance || 0) - Number(mItem.amount || 0)
          );
        }
      }

      const linkedSellerOrderId =
        order.sellerOrderId ||
        (order.marketOrderId ? store.marketOrders[order.marketOrderId]?.sellerOrderId : undefined);
      if (linkedSellerOrderId && store.orders[linkedSellerOrderId]) {
        const sellerOrder = store.orders[linkedSellerOrderId];
        if (sellerOrder.status === 'pending' || sellerOrder.status === 'payment_submitted') {
          sellerOrder.status = 'completed';
          sellerOrder.buyerName = order.userName;
          sellerOrder.buyerOrderId = orderId;
          sellerOrder.utrNumber = order.utrNumber;
        }
      }

      creditReferralCommissionsForBuyOrderLocal(store, orderId, now);
    } else {
      if (order.isEscrowHeld) {
        user.frozenBalance = Math.max(
          0,
          Number(user.frozenBalance || 0) - Number(order.amount || 0)
        );
      } else {
        if (Number(user.walletBalance || 0) < Number(order.amount || 0)) {
          throw new Error('Insufficient user wallet balance to approve withdrawal.');
        }
        user.walletBalance = Number(user.walletBalance || 0) - Number(order.amount || 0);
      }
      order.status = 'approved';
      if (order.marketOrderId && store.marketOrders[order.marketOrderId]) {
        const mItem = store.marketOrders[order.marketOrderId];
        if (isActiveMarketStatus(mItem.status)) {
          delete store.marketOrders[order.marketOrderId];
        } else {
          mItem.status = 'completed';
          if (mItem.claimedByUid && store.users[mItem.claimedByUid]) {
            const buyer = store.users[mItem.claimedByUid];
            const buyerCredit = Number(mItem.totalReturn || mItem.amount || 0);
            const nextBuyerBal =
              Math.round((Number(buyer.walletBalance || 0) + buyerCredit) * 100) / 100;
            buyer.walletBalance = nextBuyerBal;
            buyer.totalCommission =
              Math.round((Number(buyer.totalCommission || 0) + Number(mItem.commissionAmount || 0)) * 100) /
              100;
            appendTransactionLocal(store, {
              uid: mItem.claimedByUid,
              type: 'buy_credit',
              title: `Buy Order Completed (+₹${buyerCredit.toLocaleString('en-IN')})`,
              amount: buyerCredit,
              balanceAfter: nextBuyerBal,
              orderId: mItem.buyerOrderId || orderId,
              createdAt: now,
            });
          }
          if (mItem.buyerOrderId && store.orders[mItem.buyerOrderId]) {
            store.orders[mItem.buyerOrderId].status = 'completed';
            creditReferralCommissionsForBuyOrderLocal(store, mItem.buyerOrderId, now);
          }
        }
      }
    }

    writeLocalStore(store);
    return;
  }

  try {
    const orderRef = ref(db, `orders/${orderId}`);
    const orderSnap = await withRtdbTimeout(get(orderRef));
    if (!orderSnap.exists()) throw new Error('Order not found.');

    const order = orderSnap.val() as Omit<OrderRecord, 'orderId'>;
    if (order.status !== 'pending' && order.status !== 'payment_submitted') {
      throw new Error('Order has already been processed.');
    }

    const userRef = ref(db, `users/${order.uid}`);
    const userSnap = await withRtdbTimeout(get(userRef));
    if (!userSnap.exists()) throw new Error('Associated user account not found.');

    const currentUser = userSnap.val() as Omit<UserRecord, 'uid'>;

    if (order.type === 'SELL') {
      if (order.isEscrowHeld) {
        await withRtdbTimeout(
          update(userRef, {
            frozenBalance: Math.max(
              0,
              Number(currentUser.frozenBalance || 0) - Number(order.amount || 0)
            ),
          })
        );
      } else {
        if (Number(currentUser.walletBalance || 0) < Number(order.amount || 0)) {
          throw new Error('Insufficient user wallet balance to approve withdrawal.');
        }
        await withRtdbTimeout(
          update(userRef, {
            walletBalance: Math.max(
              0,
              Number(currentUser.walletBalance || 0) - Number(order.amount || 0)
            ),
          })
        );
      }
      await withRtdbTimeout(update(orderRef, { status: 'approved' }));
      if (order.marketOrderId) {
        const mRef = ref(db, `marketOrders/${order.marketOrderId}`);
        const mSnap = await withRtdbTimeout(get(mRef));
        if (mSnap.exists()) {
          const mVal = mSnap.val() as Omit<MarketOrder, 'id'>;
          if (isActiveMarketStatus(mVal.status)) {
            await withRtdbTimeout(set(mRef, null));
          } else {
            await withRtdbTimeout(update(mRef, { status: 'completed' }));
            if (mVal.claimedByUid) {
              const buyerRef = ref(db, `users/${mVal.claimedByUid}`);
              const buyerSnap = await withRtdbTimeout(get(buyerRef));
              if (buyerSnap.exists()) {
                const buyerData = buyerSnap.val() as Omit<UserRecord, 'uid'>;
                const buyerCredit = Number(mVal.totalReturn || mVal.amount || 0);
                const nextBuyerBal =
                  Math.round((Number(buyerData.walletBalance || 0) + buyerCredit) * 100) / 100;
                await withRtdbTimeout(
                  update(buyerRef, {
                    walletBalance: nextBuyerBal,
                    totalCommission:
                      Math.round(
                        (Number(buyerData.totalCommission || 0) + Number(mVal.commissionAmount || 0)) *
                          100
                      ) / 100,
                  })
                );
                await appendTransactionRtdb(db, {
                  uid: mVal.claimedByUid,
                  type: 'buy_credit',
                  title: `Buy Order Completed (+₹${buyerCredit.toLocaleString('en-IN')})`,
                  amount: buyerCredit,
                  balanceAfter: nextBuyerBal,
                  orderId: mVal.buyerOrderId || orderId,
                  createdAt: now,
                });
              }
            }
            if (mVal.buyerOrderId) {
              await withRtdbTimeout(
                update(ref(db, `orders/${mVal.buyerOrderId}`), { status: 'completed' })
              );
              await creditReferralCommissionsForBuyOrderRtdb(db, mVal.buyerOrderId, now);
            }
          }
        }
      }
      return;
    }

    const nextBalance =
      Math.round((Number(currentUser.walletBalance || 0) + Number(order.totalPayout || 0)) * 100) / 100;
    await withRtdbTimeout(update(orderRef, { status: 'approved' }));
    await withRtdbTimeout(
      update(userRef, {
        walletBalance: nextBalance,
        totalCommission:
          Math.round(
            (Number(currentUser.totalCommission || 0) + Number(order.commissionAmount || 0)) * 100
          ) / 100,
      })
    );
    await appendTransactionRtdb(db, {
      uid: order.uid,
      type: 'buy_credit',
      title: `Buy Order Approved (+₹${Number(order.totalPayout || 0).toLocaleString('en-IN')})`,
      amount: Number(order.totalPayout || 0),
      balanceAfter: nextBalance,
      orderId,
      createdAt: now,
    });

    let linkedSellerOrderId = order.sellerOrderId || '';
    if (order.marketOrderId) {
      const mRef = ref(db, `marketOrders/${order.marketOrderId}`);
      const mSnap = await withRtdbTimeout(get(mRef));
      if (mSnap.exists()) {
        const mVal = mSnap.val() as Omit<MarketOrder, 'id'>;
        linkedSellerOrderId = linkedSellerOrderId || mVal.sellerOrderId || '';
        if (!order.isLateSubmission) {
          await withRtdbTimeout(update(mRef, { status: 'completed' }));
          if (mVal.sellerUid) {
            const sellerUserRef = ref(db, `users/${mVal.sellerUid}`);
            const sellerUserSnap = await withRtdbTimeout(get(sellerUserRef));
            if (sellerUserSnap.exists()) {
              const sellerUser = sellerUserSnap.val() as Omit<UserRecord, 'uid'>;
              await withRtdbTimeout(
                update(sellerUserRef, {
                  frozenBalance: Math.max(
                    0,
                    Number(sellerUser.frozenBalance || 0) - Number(mVal.amount || 0)
                  ),
                })
              );
            }
          }
        }
      }
    }

    if (linkedSellerOrderId) {
      const sellerOrderRef = ref(db, `orders/${linkedSellerOrderId}`);
      const sellerOrderSnap = await withRtdbTimeout(get(sellerOrderRef));
      if (sellerOrderSnap.exists()) {
        const sellerOrder = sellerOrderSnap.val() as Omit<OrderRecord, 'orderId'>;
        if (sellerOrder.status === 'pending' || sellerOrder.status === 'payment_submitted') {
          await withRtdbTimeout(
            update(sellerOrderRef, {
              status: 'completed',
              buyerName: order.userName,
              buyerOrderId: orderId,
              utrNumber: order.utrNumber,
            })
          );
        }
      }
    }

    await creditReferralCommissionsForBuyOrderRtdb(db, orderId, now);
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return approveOrder(orderId);
    }
    throw err;
  }
}

export async function rejectOrder(orderId: string): Promise<void> {
  const now = Date.now();
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const order = store.orders[orderId];
    if (!order) throw new Error('Order not found.');
    if (order.status !== 'pending' && order.status !== 'payment_submitted') {
      throw new Error('Order has already been processed.');
    }

    order.status = 'rejected';

    if (order.type === 'SELL') {
      if (order.isEscrowHeld && store.users[order.uid]) {
        const u = store.users[order.uid];
        const nextWallet =
          Math.round((Number(u.walletBalance || 0) + Number(order.amount || 0)) * 100) / 100;
        u.frozenBalance = Math.max(0, Number(u.frozenBalance || 0) - Number(order.amount || 0));
        u.walletBalance = nextWallet;
        appendTransactionLocal(store, {
          uid: order.uid,
          type: 'sell_refund',
          title: `Sell Order Rejected & Refunded (+₹${Number(order.amount || 0).toLocaleString('en-IN')})`,
          amount: Number(order.amount || 0),
          balanceAfter: nextWallet,
          orderId,
          createdAt: now,
        });
      }
      if (order.marketOrderId && store.marketOrders[order.marketOrderId]) {
        const mItem = store.marketOrders[order.marketOrderId];
        if (mItem.buyerOrderId && store.orders[mItem.buyerOrderId]) {
          store.orders[mItem.buyerOrderId].status = 'rejected';
        }
        delete store.marketOrders[order.marketOrderId];
      }
      writeLocalStore(store);
      return;
    }

    if (!order.isLateSubmission && order.marketOrderId && store.marketOrders[order.marketOrderId]) {
      const marketItem = store.marketOrders[order.marketOrderId];
      const linkedSellerOrderId = order.sellerOrderId || marketItem.sellerOrderId;
      if (linkedSellerOrderId && store.orders[linkedSellerOrderId]) {
        const sellerOrder = store.orders[linkedSellerOrderId];
        if (sellerOrder.status === 'pending' || sellerOrder.status === 'payment_submitted') {
          sellerOrder.status = 'rejected';
          if (sellerOrder.isEscrowHeld && store.users[sellerOrder.uid]) {
            const su = store.users[sellerOrder.uid];
            const nextWallet =
              Math.round((Number(su.walletBalance || 0) + Number(sellerOrder.amount || 0)) * 100) /
              100;
            su.frozenBalance = Math.max(
              0,
              Number(su.frozenBalance || 0) - Number(sellerOrder.amount || 0)
            );
            su.walletBalance = nextWallet;
            appendTransactionLocal(store, {
              uid: sellerOrder.uid,
              type: 'sell_refund',
              title: `Escrow Refunded (+₹${Number(sellerOrder.amount || 0).toLocaleString('en-IN')})`,
              amount: Number(sellerOrder.amount || 0),
              balanceAfter: nextWallet,
              orderId: linkedSellerOrderId,
              createdAt: now,
            });
          }
        }
        delete store.marketOrders[order.marketOrderId];
      } else {
        marketItem.status = marketItem.sellerUid ? 'active' : 'available';
        marketItem.claimedByUid = '';
        marketItem.claimedByName = '';
        marketItem.claimedAt = undefined;
        marketItem.paymentSubmittedAt = undefined;
        marketItem.utrNumber = '';
        marketItem.proofImageBase64 = '';
        marketItem.paymentScreenshot = '';
        marketItem.buyerOrderId = '';
      }
    }
    writeLocalStore(store);
    return;
  }

  try {
    const orderRef = ref(db, `orders/${orderId}`);
    const orderSnap = await withRtdbTimeout(get(orderRef));
    if (!orderSnap.exists()) throw new Error('Order not found.');

    const order = orderSnap.val() as Omit<OrderRecord, 'orderId'>;
    if (order.status !== 'pending' && order.status !== 'payment_submitted') {
      throw new Error('Order has already been processed.');
    }

    await withRtdbTimeout(update(orderRef, { status: 'rejected' }));

    if (order.type === 'SELL') {
      if (order.isEscrowHeld) {
        const sellerUserRef = ref(db, `users/${order.uid}`);
        const sellerSnap = await withRtdbTimeout(get(sellerUserRef));
        if (sellerSnap.exists()) {
          const sellerData = sellerSnap.val() as Omit<UserRecord, 'uid'>;
          const nextWallet =
            Math.round((Number(sellerData.walletBalance || 0) + Number(order.amount || 0)) * 100) /
            100;
          await withRtdbTimeout(
            update(sellerUserRef, {
              frozenBalance: Math.max(
                0,
                Number(sellerData.frozenBalance || 0) - Number(order.amount || 0)
              ),
              walletBalance: nextWallet,
            })
          );
          await appendTransactionRtdb(db, {
            uid: order.uid,
            type: 'sell_refund',
            title: `Sell Order Rejected & Refunded (+₹${Number(order.amount || 0).toLocaleString('en-IN')})`,
            amount: Number(order.amount || 0),
            balanceAfter: nextWallet,
            orderId,
            createdAt: now,
          });
        }
      }
      if (order.marketOrderId) {
        const mRef = ref(db, `marketOrders/${order.marketOrderId}`);
        const mSnap = await withRtdbTimeout(get(mRef));
        if (mSnap.exists()) {
          const mItem = mSnap.val() as Omit<MarketOrder, 'id'>;
          if (mItem.buyerOrderId) {
            await withRtdbTimeout(
              update(ref(db, `orders/${mItem.buyerOrderId}`), { status: 'rejected' })
            );
          }
        }
        await withRtdbTimeout(set(mRef, null));
      }
      return;
    }

    if (!order.isLateSubmission && order.marketOrderId) {
      const marketRef = ref(db, `marketOrders/${order.marketOrderId}`);
      const marketSnap = await withRtdbTimeout(get(marketRef));
      const marketItem = marketSnap.exists()
        ? (marketSnap.val() as Omit<MarketOrder, 'id'>)
        : null;
      const linkedSellerOrderId = order.sellerOrderId || marketItem?.sellerOrderId || '';

      if (linkedSellerOrderId) {
        const sellerOrderRef = ref(db, `orders/${linkedSellerOrderId}`);
        const sellerOrderSnap = await withRtdbTimeout(get(sellerOrderRef));
        if (sellerOrderSnap.exists()) {
          const sellerOrder = sellerOrderSnap.val() as Omit<OrderRecord, 'orderId'>;
          if (sellerOrder.status === 'pending' || sellerOrder.status === 'payment_submitted') {
            await withRtdbTimeout(update(sellerOrderRef, { status: 'rejected' }));
            if (sellerOrder.isEscrowHeld) {
              const sellerUserRef = ref(db, `users/${sellerOrder.uid}`);
              const sellerUserSnap = await withRtdbTimeout(get(sellerUserRef));
              if (sellerUserSnap.exists()) {
                const sellerUser = sellerUserSnap.val() as Omit<UserRecord, 'uid'>;
                const nextWallet =
                  Math.round(
                    (Number(sellerUser.walletBalance || 0) + Number(sellerOrder.amount || 0)) * 100
                  ) / 100;
                await withRtdbTimeout(
                  update(sellerUserRef, {
                    frozenBalance: Math.max(
                      0,
                      Number(sellerUser.frozenBalance || 0) - Number(sellerOrder.amount || 0)
                    ),
                    walletBalance: nextWallet,
                  })
                );
                await appendTransactionRtdb(db, {
                  uid: sellerOrder.uid,
                  type: 'sell_refund',
                  title: `Escrow Refunded (+₹${Number(sellerOrder.amount || 0).toLocaleString('en-IN')})`,
                  amount: Number(sellerOrder.amount || 0),
                  balanceAfter: nextWallet,
                  orderId: linkedSellerOrderId,
                  createdAt: now,
                });
              }
            }
          }
        }
        await withRtdbTimeout(set(marketRef, null));
      } else if (marketSnap.exists()) {
        await withRtdbTimeout(
          update(marketRef, {
            status: marketItem?.sellerUid ? 'active' : 'available',
            claimedByUid: '',
            claimedByName: '',
            claimedAt: null,
            paymentSubmittedAt: null,
            utrNumber: '',
            proofImageBase64: '',
            paymentScreenshot: '',
            buyerOrderId: '',
          })
        );
      }
    }
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return rejectOrder(orderId);
    }
    throw err;
  }
}

export async function getAllMarketOrders(): Promise<MarketOrder[]> {
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    return Object.entries(store.marketOrders)
      .map(([id, m]) => ({ ...m, id }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  try {
    const snap = await withRtdbTimeout(get(ref(db, 'marketOrders')));
    if (!snap.exists()) return [];
    const val = snap.val() as Record<string, Omit<MarketOrder, 'id'>>;
    return Object.entries(val)
      .map(([id, m]) => ({ ...m, id }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getAllMarketOrders();
    }
    throw err;
  }
}

export async function getPoolMarketOrdersForUser(uid: string): Promise<{
  available: MarketOrder[];
  activeClaim: MarketOrder | null;
  sellerOrders: MarketOrder[];
  buyerSubmittedOrders: MarketOrder[];
}> {
  const all = await getAllMarketOrders();
  const now = Date.now();
  const available: MarketOrder[] = [];
  let activeClaim: MarketOrder | null = null;
  const sellerOrders: MarketOrder[] = [];
  const buyerSubmittedOrders: MarketOrder[] = [];
  const expiredOwnClaims: MarketOrder[] = [];

  for (const item of all) {
    const isOwnSellOrder = Boolean(item.sellerUid && item.sellerUid === uid);

    if (isActiveMarketStatus(item.status)) {
      // Include both others' listings and seller's own active listings (UI marks seller's own as "Your Order")
      available.push(item);
    } else if (isLockedMarketStatus(item.status)) {
      const elapsed = now - Number(item.claimedAt || item.createdAt || 0);
      if (!isOwnSellOrder && item.claimedByUid === uid && elapsed < CLAIM_EXPIRY_MS) {
        if (!activeClaim) activeClaim = item;
      } else if (elapsed >= CLAIM_EXPIRY_MS) {
        if (item.claimedByUid === uid) {
          expiredOwnClaims.push(item);
        }
        available.push({
          ...item,
          status: item.sellerUid ? 'active' : 'available',
          claimedByUid: '',
          claimedByName: '',
        });
      } else if (isOwnSellOrder) {
        sellerOrders.push(item);
      }
    } else if (item.status === 'payment_submitted' || item.status === 'under_appeal') {
      if (isOwnSellOrder) {
        sellerOrders.push(item);
      } else if (item.claimedByUid === uid) {
        buyerSubmittedOrders.push(item);
      }
    }
  }

  // Sort sellerOrders so actionable 'payment_submitted' & 'under_appeal' appear at the top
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

  if (expiredOwnClaims.length > 0) {
    const userRecord = await getUserById(uid);
    if (userRecord) {
      await Promise.all(
        expiredOwnClaims.map((item) => expireClaimedMarketOrder(item.id, userRecord, item))
      );
    }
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

  const commissionAmount = Math.round((amount * commissionRate) / 100);
  const totalReturn = amount + commissionAmount;

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const id = generateId('MKT');
    const body: Omit<MarketOrder, 'id'> = {
      amount,
      commissionRate,
      commissionAmount,
      totalReturn,
      upiId,
      ...(upiApp ? { upiApp } : {}),
      qrUrl,
      status: 'active',
      claimedByUid: '',
      claimedByName: '',
      utrNumber: '',
      proofImageBase64: '',
      createdAt: Date.now(),
    };
    store.marketOrders[id] = body;
    writeLocalStore(store);
    return { id, ...body };
  }

  try {
    const newRef = push(ref(db, 'marketOrders'));
    const id = newRef.key;
    if (!id) throw new Error('Could not allocate market order ID.');
    const fullRecord: MarketOrder = {
      id,
      amount,
      commissionRate,
      commissionAmount,
      totalReturn,
      upiId,
      ...(upiApp ? { upiApp } : {}),
      qrUrl,
      status: 'active',
      claimedByUid: '',
      claimedByName: '',
      utrNumber: '',
      proofImageBase64: '',
      createdAt: Date.now(),
    };
    await withRtdbTimeout(set(newRef, fullRecord));
    return fullRecord;
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return createMarketOrder(input);
    }
    throw err;
  }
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
  const db = getRealtimeDb();

  if (!db) {
    const store = readLocalStore();
    const item = store.marketOrders[marketOrderId];
    if (!item) throw new Error('Market order no longer exists.');
    if (item.sellerUid && item.sellerUid === user.uid) {
      throw new Error('You cannot accept or buy your own sell order.');
    }

    const hasOtherLocked = Object.entries(store.marketOrders).some(
      ([id, m]) =>
        id !== marketOrderId &&
        m &&
        isLockedMarketStatus(m.status) &&
        m.claimedByUid === user.uid &&
        now - Number(m.claimedAt || m.createdAt || 0) < CLAIM_EXPIRY_MS
    );
    const hasActiveBuyOrder = Object.values(store.orders).some(
      (o) =>
        o &&
        o.uid === user.uid &&
        o.type === 'BUY' &&
        (o.status === 'pending' || o.status === 'payment_submitted' || o.status === 'under_appeal')
    );
    if (hasOtherLocked || hasActiveBuyOrder) {
      throw new Error('You already have an active Buy order in progress. Please complete or cancel it first.');
    }

    const isExpired =
      isLockedMarketStatus(item.status) &&
      now - Number(item.claimedAt || item.createdAt || 0) >= CLAIM_EXPIRY_MS;
    const wasAlreadyLockedByUser =
      isLockedMarketStatus(item.status) && item.claimedByUid === user.uid;

    if (isActiveMarketStatus(item.status) || isExpired || wasAlreadyLockedByUser) {
      item.status = 'locked';
      item.claimedByUid = user.uid;
      item.claimedByName = user.name;
      item.claimedAt =
        wasAlreadyLockedByUser && item.claimedAt && !isExpired ? item.claimedAt : now;
      writeLocalStore(store);
      return { id: marketOrderId, ...item };
    }

    throw new Error('This order was already locked by another buyer.');
  }

  try {
    const [allMarketSnap, userOrders] = await withRtdbTimeout(
      Promise.all([get(ref(db, 'marketOrders')), getUserOrders(user.uid)])
    );
    const allMarketVal = allMarketSnap.exists()
      ? (allMarketSnap.val() as Record<string, Omit<MarketOrder, 'id'>>)
      : {};

    const hasOtherLocked = Object.entries(allMarketVal).some(
      ([id, m]) =>
        id !== marketOrderId &&
        m &&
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

    const itemRef = ref(db, `marketOrders/${marketOrderId}`);
    const preSnap = await withRtdbTimeout(get(itemRef));
    if (!preSnap.exists()) throw new Error('Market order no longer exists.');
    const preVal = preSnap.val() as Omit<MarketOrder, 'id'>;
    if (preVal.sellerUid && preVal.sellerUid === user.uid) {
      throw new Error('You cannot accept or buy your own sell order.');
    }

    const tx = await withRtdbTimeout(
      runTransaction(itemRef, (current) => {
        if (!current) return current;
        if (current.sellerUid && current.sellerUid === user.uid) return;
        const isExpired =
          isLockedMarketStatus(current.status) &&
          now - Number(current.claimedAt || current.createdAt || 0) >= CLAIM_EXPIRY_MS;
        const wasLockedByUser =
          isLockedMarketStatus(current.status) && current.claimedByUid === user.uid;

        if (isActiveMarketStatus(current.status) || isExpired || wasLockedByUser) {
          return {
            ...current,
            status: 'locked',
            claimedByUid: user.uid,
            claimedByName: user.name,
            claimedAt:
              wasLockedByUser && current.claimedAt && !isExpired ? current.claimedAt : now,
          };
        }
        return;
      })
    );

    if (!tx.committed || !tx.snapshot.exists()) {
      throw new Error('This order was just locked by another buyer. Please pick another order.');
    }

    return { ...(tx.snapshot.val() as Omit<MarketOrder, 'id'>), id: marketOrderId };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return claimMarketOrder(marketOrderId, user);
    }
    throw err;
  }
}

export async function releaseMarketOrder(marketOrderId: string, uid: string): Promise<void> {
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const item = store.marketOrders[marketOrderId];
    if (!item) return;
    if (isLockedMarketStatus(item.status) && item.claimedByUid === uid) {
      item.status = item.sellerUid ? 'active' : 'available';
      item.claimedByUid = '';
      item.claimedByName = '';
      item.claimedAt = undefined;
      writeLocalStore(store);
    }
    return;
  }

  try {
    const itemRef = ref(db, `marketOrders/${marketOrderId}`);
    await withRtdbTimeout(
      runTransaction(itemRef, (current) => {
        if (!current) return current;
        if (isLockedMarketStatus(current.status) && current.claimedByUid === uid) {
          return {
            ...current,
            status: current.sellerUid ? 'active' : 'available',
            claimedByUid: '',
            claimedByName: '',
            claimedAt: null,
          };
        }
        return current;
      })
    );
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return releaseMarketOrder(marketOrderId, uid);
    }
    throw err;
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

  const now = Date.now();
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const marketItem = store.marketOrders[input.marketOrderId];
    if (!marketItem) throw new Error('Market order not found.');
    if (!isLockedMarketStatus(marketItem.status) || marketItem.claimedByUid !== input.user.uid) {
      throw new Error('Order lock expired or claimed by another user.');
    }

    const orderId = generateId('ORD');
    const isSellerOrder = Boolean(marketItem.sellerUid);
    const nextOrderStatus: OrderStatus = isSellerOrder ? 'payment_submitted' : 'pending';

    marketItem.utrNumber = utrNumber;
    if (payerUpiId) marketItem.payerUpiId = payerUpiId;
    marketItem.proofImageBase64 = screenshot;
    marketItem.paymentScreenshot = screenshot;
    marketItem.paymentSubmittedAt = now;
    marketItem.buyerOrderId = orderId;
    marketItem.status = isSellerOrder ? 'payment_submitted' : 'completed';

    const orderBody: Omit<OrderRecord, 'orderId'> = {
      uid: input.user.uid,
      userName: input.user.name,
      userMobile: input.user.mobile,
      type: 'BUY',
      amount: marketItem.amount,
      commissionRate: marketItem.commissionRate,
      commissionAmount: marketItem.commissionAmount,
      totalPayout: marketItem.totalReturn,
      utrNumber,
      ...(payerUpiId ? { payerUpiId } : {}),
      proofImageBase64: screenshot,
      paymentScreenshot: screenshot,
      status: nextOrderStatus,
      createdAt: marketItem.claimedAt || now,
      paymentSubmittedAt: now,
      marketOrderId: input.marketOrderId,
      ...(marketItem.sellerUid ? { sellerUid: marketItem.sellerUid } : {}),
      ...(marketItem.sellerName ? { sellerName: marketItem.sellerName } : {}),
      ...(marketItem.sellerOrderId ? { sellerOrderId: marketItem.sellerOrderId } : {}),
    };
    store.orders[orderId] = orderBody;

    if (marketItem.sellerOrderId && store.orders[marketItem.sellerOrderId]) {
      const sellerOrder = store.orders[marketItem.sellerOrderId];
      sellerOrder.status = 'payment_submitted';
      sellerOrder.utrNumber = utrNumber;
      sellerOrder.proofImageBase64 = screenshot;
      sellerOrder.paymentScreenshot = screenshot;
      sellerOrder.paymentSubmittedAt = now;
      sellerOrder.buyerUid = input.user.uid;
      sellerOrder.buyerName = input.user.name;
      sellerOrder.buyerOrderId = orderId;
    }

    writeLocalStore(store);
    return { orderId, ...orderBody };
  }

  try {
    const marketRef = ref(db, `marketOrders/${input.marketOrderId}`);
    const marketSnap = await withRtdbTimeout(get(marketRef));
    if (!marketSnap.exists()) throw new Error('Market order not found.');
    const marketItem = marketSnap.val() as Omit<MarketOrder, 'id'>;
    if (!isLockedMarketStatus(marketItem.status) || marketItem.claimedByUid !== input.user.uid) {
      throw new Error('Order lock expired or is no longer locked by you.');
    }

    const isSellerOrder = Boolean(marketItem.sellerUid);
    const nextOrderStatus: OrderStatus = isSellerOrder ? 'payment_submitted' : 'pending';

    const newOrderRef = push(ref(db, 'orders'));
    const orderId = newOrderRef.key;
    if (!orderId) throw new Error('Could not allocate order ID.');

    const orderBody: Omit<OrderRecord, 'orderId'> = {
      uid: input.user.uid,
      userName: input.user.name,
      userMobile: input.user.mobile,
      type: 'BUY',
      amount: marketItem.amount,
      commissionRate: marketItem.commissionRate,
      commissionAmount: marketItem.commissionAmount,
      totalPayout: marketItem.totalReturn,
      utrNumber,
      ...(payerUpiId ? { payerUpiId } : {}),
      proofImageBase64: screenshot,
      paymentScreenshot: screenshot,
      status: nextOrderStatus,
      createdAt: marketItem.claimedAt || now,
      paymentSubmittedAt: now,
      marketOrderId: input.marketOrderId,
      ...(marketItem.sellerUid ? { sellerUid: marketItem.sellerUid } : {}),
      ...(marketItem.sellerName ? { sellerName: marketItem.sellerName } : {}),
      ...(marketItem.sellerOrderId ? { sellerOrderId: marketItem.sellerOrderId } : {}),
    };

    await withRtdbTimeout(set(newOrderRef, orderBody));
    await withRtdbTimeout(
      update(marketRef, {
        utrNumber,
        ...(payerUpiId ? { payerUpiId } : {}),
        proofImageBase64: screenshot,
        paymentScreenshot: screenshot,
        paymentSubmittedAt: now,
        buyerOrderId: orderId,
        status: isSellerOrder ? 'payment_submitted' : 'completed',
      })
    );

    if (marketItem.sellerOrderId) {
      const sellerOrderRef = ref(db, `orders/${marketItem.sellerOrderId}`);
      const sellerOrderSnap = await withRtdbTimeout(get(sellerOrderRef));
      if (sellerOrderSnap.exists()) {
        await withRtdbTimeout(
          update(sellerOrderRef, {
            status: 'payment_submitted',
            utrNumber,
            proofImageBase64: screenshot,
            paymentScreenshot: screenshot,
            paymentSubmittedAt: now,
            buyerUid: input.user.uid,
            buyerName: input.user.name,
            buyerOrderId: orderId,
          })
        );
      }
    }

    return { orderId, ...orderBody };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return submitClaimedMarketOrder(input);
    }
    throw err;
  }
}

export async function releaseEscrowBySeller(input: {
  marketOrderId: string;
  sellerUid: string;
}): Promise<{
  marketOrder: MarketOrder;
  newSellerFrozenBalance: number;
}> {
  const now = Date.now();
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const marketItem = store.marketOrders[input.marketOrderId];
    if (!marketItem) throw new Error('Market order not found.');
    if (marketItem.sellerUid !== input.sellerUid) {
      throw new Error('Only the seller of this order can confirm and release funds.');
    }
    if (marketItem.status !== 'payment_submitted') {
      throw new Error('Only orders with submitted payment proof can be released.');
    }

    const seller = store.users[input.sellerUid];
    if (!seller) throw new Error('Seller account not found.');
    const buyer = store.users[marketItem.claimedByUid];
    if (!buyer) throw new Error('Buyer account not found.');

    const amount = Number(marketItem.amount || 0);
    const totalReturn = Number(marketItem.totalReturn || amount);
    const commissionAmount = Number(marketItem.commissionAmount || 0);

    const newSellerFrozenBalance = Math.max(0, Number(seller.frozenBalance || 0) - amount);
    seller.frozenBalance = newSellerFrozenBalance;

    const nextBuyerBal = Math.round((Number(buyer.walletBalance || 0) + totalReturn) * 100) / 100;
    buyer.walletBalance = nextBuyerBal;
    buyer.totalCommission =
      Math.round((Number(buyer.totalCommission || 0) + commissionAmount) * 100) / 100;

    marketItem.status = 'completed';

    if (marketItem.sellerOrderId && store.orders[marketItem.sellerOrderId]) {
      store.orders[marketItem.sellerOrderId].status = 'completed';
    }
    if (marketItem.buyerOrderId && store.orders[marketItem.buyerOrderId]) {
      store.orders[marketItem.buyerOrderId].status = 'completed';
    }

    appendTransactionLocal(store, {
      uid: marketItem.claimedByUid,
      type: 'buy_credit',
      title: `Buy Order Released (+₹${totalReturn.toLocaleString('en-IN')})`,
      amount: totalReturn,
      balanceAfter: nextBuyerBal,
      orderId: marketItem.buyerOrderId || input.marketOrderId,
      createdAt: now,
    });

    if (marketItem.buyerOrderId) {
      creditReferralCommissionsForBuyOrderLocal(store, marketItem.buyerOrderId, now);
    }

    writeLocalStore(store);
    return {
      marketOrder: { id: input.marketOrderId, ...marketItem },
      newSellerFrozenBalance,
    };
  }

  try {
    const marketRef = ref(db, `marketOrders/${input.marketOrderId}`);
    const marketSnap = await withRtdbTimeout(get(marketRef));
    if (!marketSnap.exists()) throw new Error('Market order not found.');

    const marketItem = marketSnap.val() as Omit<MarketOrder, 'id'>;
    if (marketItem.sellerUid !== input.sellerUid) {
      throw new Error('Only the seller of this order can confirm and release funds.');
    }
    if (marketItem.status !== 'payment_submitted') {
      throw new Error('Only orders with submitted payment proof can be released.');
    }

    const sellerRef = ref(db, `users/${input.sellerUid}`);
    const buyerRef = ref(db, `users/${marketItem.claimedByUid}`);
    const [sellerSnap, buyerSnap] = await withRtdbTimeout(Promise.all([get(sellerRef), get(buyerRef)]));
    if (!sellerSnap.exists()) throw new Error('Seller account not found.');
    if (!buyerSnap.exists()) throw new Error('Buyer account not found.');

    const sellerData = sellerSnap.val() as Omit<UserRecord, 'uid'>;
    const buyerData = buyerSnap.val() as Omit<UserRecord, 'uid'>;

    const amount = Number(marketItem.amount || 0);
    const totalReturn = Number(marketItem.totalReturn || amount);
    const commissionAmount = Number(marketItem.commissionAmount || 0);

    const newSellerFrozenBalance = Math.max(0, Number(sellerData.frozenBalance || 0) - amount);
    const nextBuyerBal =
      Math.round((Number(buyerData.walletBalance || 0) + totalReturn) * 100) / 100;

    await withRtdbTimeout(update(marketRef, { status: 'completed' }));
    await withRtdbTimeout(update(sellerRef, { frozenBalance: newSellerFrozenBalance }));
    await withRtdbTimeout(
      update(buyerRef, {
        walletBalance: nextBuyerBal,
        totalCommission:
          Math.round((Number(buyerData.totalCommission || 0) + commissionAmount) * 100) / 100,
      })
    );

    if (marketItem.sellerOrderId) {
      await withRtdbTimeout(
        update(ref(db, `orders/${marketItem.sellerOrderId}`), { status: 'completed' })
      );
    }
    if (marketItem.buyerOrderId) {
      await withRtdbTimeout(
        update(ref(db, `orders/${marketItem.buyerOrderId}`), { status: 'completed' })
      );
    }

    await appendTransactionRtdb(db, {
      uid: marketItem.claimedByUid,
      type: 'buy_credit',
      title: `Buy Order Released (+₹${totalReturn.toLocaleString('en-IN')})`,
      amount: totalReturn,
      balanceAfter: nextBuyerBal,
      orderId: marketItem.buyerOrderId || input.marketOrderId,
      createdAt: now,
    });

    if (marketItem.buyerOrderId) {
      await creditReferralCommissionsForBuyOrderRtdb(db, marketItem.buyerOrderId, now);
    }

    return {
      marketOrder: { ...marketItem, id: input.marketOrderId, status: 'completed' },
      newSellerFrozenBalance,
    };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return releaseEscrowBySeller(input);
    }
    throw err;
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
  const db = getRealtimeDb();

  if (!db) {
    const store = readLocalStore();
    const marketItem = store.marketOrders[input.marketOrderId];
    if (!marketItem) throw new Error('Order could not be found in market pool.');
    if (
      marketItem.status === 'completed' ||
      marketItem.status === 'cancelled' ||
      marketItem.status === 'under_appeal'
    ) {
      throw new Error('This order cannot be appealed in its current status.');
    }

    const buyerId = marketItem.claimedByUid;
    const sellerId = marketItem.sellerUid || '';
    const isBuyer = buyerId === input.currentUser.uid;
    const isSeller = Boolean(sellerId && sellerId === input.currentUser.uid);
    if (!isBuyer && !isSeller) {
      throw new Error('Only the buyer or seller of this order can file an appeal.');
    }

    const buyerUser = buyerId ? store.users[buyerId] : undefined;
    const sellerUser = sellerId ? store.users[sellerId] : undefined;
    const amount = Number(marketItem.amount || 0);

    // Mandatory Balance Hold Rule: Move Seller's frozenBalance -> appealHoldBalance
    if (sellerUser) {
      sellerUser.frozenBalance = Math.max(0, Number(sellerUser.frozenBalance || 0) - amount);
      sellerUser.appealHoldBalance = Number(sellerUser.appealHoldBalance || 0) + amount;
    }

    const appealId = generateId('APL');
    const primaryOrderId =
      input.orderId || marketItem.buyerOrderId || marketItem.sellerOrderId || input.marketOrderId;

    const appealBody: Omit<AppealRecord, 'id'> = {
      orderId: primaryOrderId,
      marketOrderId: input.marketOrderId,
      buyerId,
      buyerName: marketItem.claimedByName || buyerUser?.name || 'Buyer',
      buyerMobile: buyerUser?.mobile || '',
      sellerId,
      sellerName: marketItem.sellerName || sellerUser?.name || 'Seller',
      sellerMobile: sellerUser?.mobile || '',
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

    store.appeals[appealId] = appealBody;
    marketItem.status = 'under_appeal';
    marketItem.appealId = appealId;

    if (marketItem.buyerOrderId && store.orders[marketItem.buyerOrderId]) {
      store.orders[marketItem.buyerOrderId].status = 'under_appeal';
      store.orders[marketItem.buyerOrderId].appealId = appealId;
    }
    if (marketItem.sellerOrderId && store.orders[marketItem.sellerOrderId]) {
      store.orders[marketItem.sellerOrderId].status = 'under_appeal';
      store.orders[marketItem.sellerOrderId].appealId = appealId;
    }
    if (input.orderId && store.orders[input.orderId]) {
      store.orders[input.orderId].status = 'under_appeal';
      store.orders[input.orderId].appealId = appealId;
    }

    writeLocalStore(store);
    return { id: appealId, ...appealBody };
  }

  try {
    const marketRef = ref(db, `marketOrders/${input.marketOrderId}`);
    const marketSnap = await withRtdbTimeout(get(marketRef));
    if (!marketSnap.exists()) throw new Error('Order could not be found in market pool.');

    const marketItem = marketSnap.val() as Omit<MarketOrder, 'id'>;
    if (
      marketItem.status === 'completed' ||
      marketItem.status === 'cancelled' ||
      marketItem.status === 'under_appeal'
    ) {
      throw new Error('This order cannot be appealed in its current status.');
    }

    const buyerId = marketItem.claimedByUid;
    const sellerId = marketItem.sellerUid || '';
    const isBuyer = buyerId === input.currentUser.uid;
    const isSeller = Boolean(sellerId && sellerId === input.currentUser.uid);
    if (!isBuyer && !isSeller) {
      throw new Error('Only the buyer or seller of this order can file an appeal.');
    }

    const [buyerSnap, sellerSnap] = await withRtdbTimeout(
      Promise.all([
        buyerId ? get(ref(db, `users/${buyerId}`)) : Promise.resolve(null),
        sellerId ? get(ref(db, `users/${sellerId}`)) : Promise.resolve(null),
      ])
    );

    const buyerData = buyerSnap?.exists() ? (buyerSnap.val() as Omit<UserRecord, 'uid'>) : null;
    const sellerData = sellerSnap?.exists() ? (sellerSnap.val() as Omit<UserRecord, 'uid'>) : null;
    const amount = Number(marketItem.amount || 0);

    if (sellerId && sellerData) {
      await withRtdbTimeout(
        update(ref(db, `users/${sellerId}`), {
          frozenBalance: Math.max(0, Number(sellerData.frozenBalance || 0) - amount),
          appealHoldBalance: Number(sellerData.appealHoldBalance || 0) + amount,
        })
      );
    }

    const newAppealRef = push(ref(db, 'appeals'));
    const appealId = newAppealRef.key;
    if (!appealId) throw new Error('Could not allocate appeal ID.');

    const primaryOrderId =
      input.orderId || marketItem.buyerOrderId || marketItem.sellerOrderId || input.marketOrderId;

    const appealBody: Omit<AppealRecord, 'id'> = {
      orderId: primaryOrderId,
      marketOrderId: input.marketOrderId,
      buyerId,
      buyerName: marketItem.claimedByName || buyerData?.name || 'Buyer',
      buyerMobile: buyerData?.mobile || '',
      sellerId,
      sellerName: marketItem.sellerName || sellerData?.name || 'Seller',
      sellerMobile: sellerData?.mobile || '',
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

    await withRtdbTimeout(set(newAppealRef, appealBody));
    await withRtdbTimeout(
      update(marketRef, {
        status: 'under_appeal',
        appealId,
      })
    );

    const orderIdsToUpdate = Array.from(
      new Set(
        [input.orderId, marketItem.buyerOrderId, marketItem.sellerOrderId].filter(
          (id): id is string => Boolean(id)
        )
      )
    );
    await withRtdbTimeout(
      Promise.all(
        orderIdsToUpdate.map((oid) =>
          update(ref(db, `orders/${oid}`), {
            status: 'under_appeal',
            appealId,
          })
        )
      )
    );

    return { id: appealId, ...appealBody };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return submitAppeal(input);
    }
    throw err;
  }
}

export async function getAllAppeals(): Promise<AppealRecord[]> {
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    return Object.entries(store.appeals)
      .map(([id, a]) => ({ ...a, id }))
      .sort((a, b) => Number(b.appealCreatedAt || 0) - Number(a.appealCreatedAt || 0));
  }

  try {
    const snap = await withRtdbTimeout(get(ref(db, 'appeals')));
    if (!snap.exists()) return [];
    const val = snap.val() as Record<string, Omit<AppealRecord, 'id'>>;
    return Object.entries(val || {})
      .map(([id, a]) => ({ ...a, id }))
      .sort((a, b) => Number(b.appealCreatedAt || 0) - Number(a.appealCreatedAt || 0));
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getAllAppeals();
    }
    throw err;
  }
}

export async function resolveAppeal(input: {
  appealId: string;
  resolution: 'resolved_buyer' | 'resolved_seller';
  resolutionNote?: string;
}): Promise<void> {
  const now = Date.now();
  const note = (input.resolutionNote || '').trim();
  const db = getRealtimeDb();

  if (!db) {
    const store = readLocalStore();
    const appeal = store.appeals[input.appealId];
    if (!appeal) throw new Error('Appeal record not found.');
    if (appeal.status !== 'open') throw new Error('This appeal has already been resolved.');

    const seller = appeal.sellerId ? store.users[appeal.sellerId] : undefined;
    const buyer = appeal.buyerId ? store.users[appeal.buyerId] : undefined;
    const marketItem = appeal.marketOrderId ? store.marketOrders[appeal.marketOrderId] : undefined;
    const heldAmount = Number(appeal.amount || 0);

    if (seller) {
      seller.appealHoldBalance = Math.max(
        0,
        Number(seller.appealHoldBalance || 0) - heldAmount
      );
    }

    if (input.resolution === 'resolved_buyer') {
      const buyerCredit = Number(appeal.totalReturn || heldAmount);
      if (buyer && appeal.buyerId) {
        const nextBuyerBal = Math.round((Number(buyer.walletBalance || 0) + buyerCredit) * 100) / 100;
        buyer.walletBalance = nextBuyerBal;
        buyer.totalCommission =
          Math.round((Number(buyer.totalCommission || 0) + Number(appeal.commissionAmount || 0)) * 100) /
          100;
        appendTransactionLocal(store, {
          uid: appeal.buyerId,
          type: 'buy_credit',
          title: `Appeal Resolved in Your Favor (+₹${buyerCredit.toLocaleString('en-IN')})`,
          amount: buyerCredit,
          balanceAfter: nextBuyerBal,
          orderId: marketItem?.buyerOrderId || appeal.orderId,
          createdAt: now,
        });
      }
      if (marketItem) {
        marketItem.status = 'completed';
      }
      const orderIds = [appeal.orderId, marketItem?.buyerOrderId, marketItem?.sellerOrderId].filter(
        (id): id is string => Boolean(id)
      );
      for (const oid of orderIds) {
        if (store.orders[oid]) store.orders[oid].status = 'completed';
      }
      const buyerOrderId = marketItem?.buyerOrderId || (store.orders[appeal.orderId]?.type === 'BUY' ? appeal.orderId : '');
      if (buyerOrderId) {
        creditReferralCommissionsForBuyOrderLocal(store, buyerOrderId, now);
      }
    } else {
      if (seller && appeal.sellerId) {
        const nextSellerBal = Math.round((Number(seller.walletBalance || 0) + heldAmount) * 100) / 100;
        seller.walletBalance = nextSellerBal;
        appendTransactionLocal(store, {
          uid: appeal.sellerId,
          type: 'sell_refund',
          title: `Appeal Resolved: Escrow Refunded (+₹${heldAmount.toLocaleString('en-IN')})`,
          amount: heldAmount,
          balanceAfter: nextSellerBal,
          orderId: marketItem?.sellerOrderId || appeal.orderId,
          createdAt: now,
        });
      }
      if (marketItem) {
        marketItem.status = 'cancelled';
      }
      const orderIds = [appeal.orderId, marketItem?.buyerOrderId, marketItem?.sellerOrderId].filter(
        (id): id is string => Boolean(id)
      );
      for (const oid of orderIds) {
        if (store.orders[oid]) store.orders[oid].status = 'rejected';
      }
    }

    appeal.status = input.resolution;
    appeal.resolvedAt = now;
    if (note) appeal.resolutionNote = note;
    writeLocalStore(store);
    return;
  }

  try {
    const appealRef = ref(db, `appeals/${input.appealId}`);
    const appealSnap = await withRtdbTimeout(get(appealRef));
    if (!appealSnap.exists()) throw new Error('Appeal record not found.');

    const appeal = appealSnap.val() as Omit<AppealRecord, 'id'>;
    if (appeal.status !== 'open') {
      throw new Error('This appeal has already been resolved.');
    }

    const heldAmount = Number(appeal.amount || 0);
    const marketRef = appeal.marketOrderId ? ref(db, `marketOrders/${appeal.marketOrderId}`) : null;

    const [sellerSnap, buyerSnap, marketSnap] = await withRtdbTimeout(
      Promise.all([
        appeal.sellerId ? get(ref(db, `users/${appeal.sellerId}`)) : Promise.resolve(null),
        appeal.buyerId ? get(ref(db, `users/${appeal.buyerId}`)) : Promise.resolve(null),
        marketRef ? get(marketRef) : Promise.resolve(null),
      ])
    );

    const sellerData = sellerSnap?.exists() ? (sellerSnap.val() as Omit<UserRecord, 'uid'>) : null;
    const buyerData = buyerSnap?.exists() ? (buyerSnap.val() as Omit<UserRecord, 'uid'>) : null;
    const marketItem = marketSnap?.exists() ? (marketSnap.val() as Omit<MarketOrder, 'id'>) : null;

    if (appeal.sellerId && sellerData) {
      const nextAppealHold = Math.max(0, Number(sellerData.appealHoldBalance || 0) - heldAmount);
      if (input.resolution === 'resolved_seller') {
        const nextSellerBal =
          Math.round((Number(sellerData.walletBalance || 0) + heldAmount) * 100) / 100;
        await withRtdbTimeout(
          update(ref(db, `users/${appeal.sellerId}`), {
            appealHoldBalance: nextAppealHold,
            walletBalance: nextSellerBal,
          })
        );
        await appendTransactionRtdb(db, {
          uid: appeal.sellerId,
          type: 'sell_refund',
          title: `Appeal Resolved: Escrow Refunded (+₹${heldAmount.toLocaleString('en-IN')})`,
          amount: heldAmount,
          balanceAfter: nextSellerBal,
          orderId: marketItem?.sellerOrderId || appeal.orderId,
          createdAt: now,
        });
      } else {
        await withRtdbTimeout(
          update(ref(db, `users/${appeal.sellerId}`), {
            appealHoldBalance: nextAppealHold,
          })
        );
      }
    }

    if (input.resolution === 'resolved_buyer' && appeal.buyerId && buyerData) {
      const buyerCredit = Number(appeal.totalReturn || heldAmount);
      const nextBuyerBal =
        Math.round((Number(buyerData.walletBalance || 0) + buyerCredit) * 100) / 100;
      await withRtdbTimeout(
        update(ref(db, `users/${appeal.buyerId}`), {
          walletBalance: nextBuyerBal,
          totalCommission:
            Math.round(
              (Number(buyerData.totalCommission || 0) + Number(appeal.commissionAmount || 0)) * 100
            ) / 100,
        })
      );
      await appendTransactionRtdb(db, {
        uid: appeal.buyerId,
        type: 'buy_credit',
        title: `Appeal Resolved in Your Favor (+₹${buyerCredit.toLocaleString('en-IN')})`,
        amount: buyerCredit,
        balanceAfter: nextBuyerBal,
        orderId: marketItem?.buyerOrderId || appeal.orderId,
        createdAt: now,
      });
    }

    if (marketRef && marketItem) {
      await withRtdbTimeout(
        update(marketRef, {
          status: input.resolution === 'resolved_buyer' ? 'completed' : 'cancelled',
        })
      );
    }

    const orderIds = Array.from(
      new Set(
        [appeal.orderId, marketItem?.buyerOrderId, marketItem?.sellerOrderId].filter(
          (id): id is string => Boolean(id)
        )
      )
    );
    const nextOrderStatus: OrderStatus =
      input.resolution === 'resolved_buyer' ? 'completed' : 'rejected';

    await withRtdbTimeout(
      Promise.all(
        orderIds.map((oid) => update(ref(db, `orders/${oid}`), { status: nextOrderStatus }))
      )
    );

    if (input.resolution === 'resolved_buyer') {
      const buyerOrderId = marketItem?.buyerOrderId || appeal.orderId;
      if (buyerOrderId) {
        await creditReferralCommissionsForBuyOrderRtdb(db, buyerOrderId, now);
      }
    }

    await withRtdbTimeout(
      update(appealRef, {
        status: input.resolution,
        resolvedAt: now,
        ...(note ? { resolutionNote: note } : {}),
      })
    );
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return resolveAppeal(input);
    }
    throw err;
  }
}

export async function expireClaimedMarketOrder(
  marketOrderId: string,
  user: UserRecord,
  fallbackOrder?: MarketOrder
): Promise<OrderRecord> {
  const db = getRealtimeDb();
  const existingOrders = await getUserOrders(user.uid);

  if (!db) {
    const store = readLocalStore();
    const marketItem = store.marketOrders[marketOrderId] || fallbackOrder;
    const claimTs = Number(
      (store.marketOrders[marketOrderId]?.claimedByUid === user.uid
        ? store.marketOrders[marketOrderId]?.claimedAt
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
      store.marketOrders[marketOrderId] &&
      isLockedMarketStatus(store.marketOrders[marketOrderId].status) &&
      store.marketOrders[marketOrderId].claimedByUid === user.uid
    ) {
      store.marketOrders[marketOrderId].status = store.marketOrders[marketOrderId].sellerUid
        ? 'active'
        : 'available';
      store.marketOrders[marketOrderId].claimedByUid = '';
      store.marketOrders[marketOrderId].claimedByName = '';
      store.marketOrders[marketOrderId].claimedAt = undefined;
      writeLocalStore(store);
    }

    if (alreadyRecorded) {
      return alreadyRecorded;
    }

    if (!marketItem) {
      throw new Error('Market order not found.');
    }

    const orderId = generateId('EXP');
    const orderBody: Omit<OrderRecord, 'orderId'> = {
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
      createdAt: Date.now(),
      marketOrderId,
      marketClaimedAt: claimTs || Date.now(),
      ...(marketItem.sellerUid ? { sellerUid: marketItem.sellerUid } : {}),
      ...(marketItem.sellerOrderId ? { sellerOrderId: marketItem.sellerOrderId } : {}),
    };
    store.orders[orderId] = orderBody;
    writeLocalStore(store);
    return { orderId, ...orderBody };
  }

  try {
    const marketRef = ref(db, `marketOrders/${marketOrderId}`);
    const marketSnap = await withRtdbTimeout(get(marketRef));
    const marketItem = marketSnap.exists()
      ? (marketSnap.val() as Omit<MarketOrder, 'id'>)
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
      isLockedMarketStatus(marketItem.status) &&
      marketItem.claimedByUid === user.uid
    ) {
      await withRtdbTimeout(
        update(marketRef, {
          status: marketItem.sellerUid ? 'active' : 'available',
          claimedByUid: '',
          claimedByName: '',
          claimedAt: null,
        })
      );
    }

    if (alreadyRecorded) {
      return alreadyRecorded;
    }

    if (!marketItem) {
      throw new Error('Market order not found.');
    }

    const orderBody: Omit<OrderRecord, 'orderId'> = {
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
      createdAt: Date.now(),
      marketOrderId,
      marketClaimedAt: claimTs || Date.now(),
      ...(marketItem.sellerUid ? { sellerUid: marketItem.sellerUid } : {}),
      ...(marketItem.sellerOrderId ? { sellerOrderId: marketItem.sellerOrderId } : {}),
    };

    const newOrderRef = push(ref(db, 'orders'));
    const orderId = newOrderRef.key;
    if (!orderId) throw new Error('Could not allocate expired order ID.');
    await withRtdbTimeout(set(newOrderRef, orderBody));
    return { orderId, ...orderBody };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return expireClaimedMarketOrder(marketOrderId, user, fallbackOrder);
    }
    throw err;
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

  const lateSubmittedAt = Date.now();
  const db = getRealtimeDb();

  if (!db) {
    const store = readLocalStore();
    const order = store.orders[input.orderId];
    if (!order) throw new Error('Order not found.');
    if (order.uid !== input.uid) throw new Error('Unauthorized order access.');
    if (order.status !== 'expired') {
      throw new Error('Only expired orders can use late proof submission.');
    }

    order.utrNumber = utrNumber;
    order.proofImageBase64 = screenshot;
    order.paymentScreenshot = screenshot;
    order.status = 'pending';
    order.isLateSubmission = true;
    order.lateSubmittedAt = lateSubmittedAt;
    writeLocalStore(store);
    return { orderId: input.orderId, ...order };
  }

  try {
    const orderRef = ref(db, `orders/${input.orderId}`);
    const orderSnap = await withRtdbTimeout(get(orderRef));
    if (!orderSnap.exists()) throw new Error('Order not found.');

    const existing = orderSnap.val() as Omit<OrderRecord, 'orderId'>;
    if (existing.uid !== input.uid) {
      throw new Error('Unauthorized order access.');
    }
    if (existing.status !== 'expired') {
      throw new Error('Only expired orders can use late proof submission.');
    }

    await withRtdbTimeout(
      update(orderRef, {
        utrNumber,
        proofImageBase64: screenshot,
        paymentScreenshot: screenshot,
        status: 'pending',
        isLateSubmission: true,
        lateSubmittedAt,
      })
    );

    return {
      orderId: input.orderId,
      ...existing,
      utrNumber,
      proofImageBase64: screenshot,
      paymentScreenshot: screenshot,
      status: 'pending',
      isLateSubmission: true,
      lateSubmittedAt,
    };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return submitLateOrderProof(input);
    }
    throw err;
  }
}

export async function cancelOwnSellOrder(input: {
  marketOrderId: string;
  sellerUid: string;
}): Promise<{ newWalletBalance: number; newFrozenBalance: number }> {
  const now = Date.now();
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const marketItem = store.marketOrders[input.marketOrderId];
    if (!marketItem) throw new Error('Market order not found.');
    if (marketItem.sellerUid !== input.sellerUid) {
      throw new Error('You can only cancel your own sell orders.');
    }
    if (!isActiveMarketStatus(marketItem.status)) {
      throw new Error(
        'Cannot cancel this order because a buyer has already locked or paid for it.'
      );
    }

    const seller = store.users[input.sellerUid];
    if (!seller) throw new Error('Seller account not found.');

    const amount = Number(marketItem.amount || 0);
    const newFrozenBalance = Math.max(0, Number(seller.frozenBalance || 0) - amount);
    const newWalletBalance = Math.round((Number(seller.walletBalance || 0) + amount) * 100) / 100;

    seller.frozenBalance = newFrozenBalance;
    seller.walletBalance = newWalletBalance;
    marketItem.status = 'cancelled';

    if (marketItem.sellerOrderId && store.orders[marketItem.sellerOrderId]) {
      store.orders[marketItem.sellerOrderId].status = 'cancelled';
    }

    appendTransactionLocal(store, {
      uid: input.sellerUid,
      type: 'sell_refund',
      title: `Sell Order Cancelled & Refunded (+₹${amount.toLocaleString('en-IN')})`,
      amount,
      balanceAfter: newWalletBalance,
      orderId: marketItem.sellerOrderId || input.marketOrderId,
      createdAt: now,
    });

    writeLocalStore(store);
    return { newWalletBalance, newFrozenBalance };
  }

  try {
    const marketRef = ref(db, `marketOrders/${input.marketOrderId}`);
    const marketSnap = await withRtdbTimeout(get(marketRef));
    if (!marketSnap.exists()) throw new Error('Market order not found.');

    const marketItem = marketSnap.val() as Omit<MarketOrder, 'id'>;
    if (marketItem.sellerUid !== input.sellerUid) {
      throw new Error('You can only cancel your own sell orders.');
    }
    if (!isActiveMarketStatus(marketItem.status)) {
      throw new Error(
        'Cannot cancel this order because a buyer has already locked or paid for it.'
      );
    }

    const sellerRef = ref(db, `users/${input.sellerUid}`);
    const sellerSnap = await withRtdbTimeout(get(sellerRef));
    if (!sellerSnap.exists()) throw new Error('Seller account not found.');
    const sellerData = sellerSnap.val() as Omit<UserRecord, 'uid'>;

    const amount = Number(marketItem.amount || 0);
    const newFrozenBalance = Math.max(0, Number(sellerData.frozenBalance || 0) - amount);
    const newWalletBalance =
      Math.round((Number(sellerData.walletBalance || 0) + amount) * 100) / 100;

    await withRtdbTimeout(update(marketRef, { status: 'cancelled' }));
    await withRtdbTimeout(
      update(sellerRef, {
        frozenBalance: newFrozenBalance,
        walletBalance: newWalletBalance,
      })
    );

    if (marketItem.sellerOrderId) {
      await withRtdbTimeout(
        update(ref(db, `orders/${marketItem.sellerOrderId}`), { status: 'cancelled' })
      );
    }

    await appendTransactionRtdb(db, {
      uid: input.sellerUid,
      type: 'sell_refund',
      title: `Sell Order Cancelled & Refunded (+₹${amount.toLocaleString('en-IN')})`,
      amount,
      balanceAfter: newWalletBalance,
      orderId: marketItem.sellerOrderId || input.marketOrderId,
      createdAt: now,
    });

    return { newWalletBalance, newFrozenBalance };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return cancelOwnSellOrder(input);
    }
    throw err;
  }
}

export async function adminCancelMarketOrder(marketOrderId: string): Promise<{
  refundedSellerName?: string;
  refundedAmount: number;
}> {
  const now = Date.now();
  const db = getRealtimeDb();

  if (!db) {
    const store = readLocalStore();
    const marketItem = store.marketOrders[marketOrderId];
    if (!marketItem) throw new Error('Market order not found.');
    if (marketItem.status === 'completed') {
      throw new Error('Completed orders cannot be cancelled (use Delete Order for cleanup).');
    }
    if (marketItem.status === 'cancelled' || marketItem.status === 'cancelled_by_admin') {
      throw new Error('This order has already been cancelled.');
    }

    const amount = Number(marketItem.amount || 0);
    let refundedAmount = 0;
    let refundedSellerName: string | undefined;

    if (marketItem.sellerUid && store.users[marketItem.sellerUid]) {
      const seller = store.users[marketItem.sellerUid];
      if (marketItem.status === 'under_appeal') {
        seller.appealHoldBalance = Math.max(
          0,
          Number(seller.appealHoldBalance || 0) - amount
        );
      } else {
        seller.frozenBalance = Math.max(0, Number(seller.frozenBalance || 0) - amount);
      }
      const nextWallet = Math.round((Number(seller.walletBalance || 0) + amount) * 100) / 100;
      seller.walletBalance = nextWallet;
      refundedAmount = amount;
      refundedSellerName = marketItem.sellerName || seller.name;
      appendTransactionLocal(store, {
        uid: marketItem.sellerUid,
        type: 'sell_refund',
        title: `Market Order Cancelled by Admin (+₹${amount.toLocaleString('en-IN')})`,
        amount,
        balanceAfter: nextWallet,
        orderId: marketItem.sellerOrderId || marketOrderId,
        createdAt: now,
      });
    }

    if (marketItem.appealId && store.appeals[marketItem.appealId]) {
      const appeal = store.appeals[marketItem.appealId];
      if (appeal.status === 'open') {
        appeal.status = 'resolved_seller';
        appeal.resolvedAt = now;
        appeal.resolutionNote = 'Cancelled by Admin (Refunded to Seller)';
      }
    }

    marketItem.status = 'cancelled_by_admin';

    if (marketItem.sellerOrderId && store.orders[marketItem.sellerOrderId]) {
      store.orders[marketItem.sellerOrderId].status = 'cancelled';
    }
    if (marketItem.buyerOrderId && store.orders[marketItem.buyerOrderId]) {
      store.orders[marketItem.buyerOrderId].status = 'rejected';
    }

    writeLocalStore(store);
    return { refundedSellerName, refundedAmount };
  }

  try {
    const marketRef = ref(db, `marketOrders/${marketOrderId}`);
    const marketSnap = await withRtdbTimeout(get(marketRef));
    if (!marketSnap.exists()) throw new Error('Market order not found.');

    const marketItem = marketSnap.val() as Omit<MarketOrder, 'id'>;
    if (marketItem.status === 'completed') {
      throw new Error('Completed orders cannot be cancelled (use Delete Order for cleanup).');
    }
    if (marketItem.status === 'cancelled' || marketItem.status === 'cancelled_by_admin') {
      throw new Error('This order has already been cancelled.');
    }

    const amount = Number(marketItem.amount || 0);
    let refundedAmount = 0;
    let refundedSellerName: string | undefined;

    if (marketItem.sellerUid) {
      const sellerRef = ref(db, `users/${marketItem.sellerUid}`);
      const sellerSnap = await withRtdbTimeout(get(sellerRef));
      if (sellerSnap.exists()) {
        const sellerData = sellerSnap.val() as Omit<UserRecord, 'uid'>;
        const nextWallet =
          Math.round((Number(sellerData.walletBalance || 0) + amount) * 100) / 100;
        const updates: Partial<UserRecord> = {
          walletBalance: nextWallet,
        };
        if (marketItem.status === 'under_appeal') {
          updates.appealHoldBalance = Math.max(
            0,
            Number(sellerData.appealHoldBalance || 0) - amount
          );
        } else {
          updates.frozenBalance = Math.max(0, Number(sellerData.frozenBalance || 0) - amount);
        }
        await withRtdbTimeout(update(sellerRef, updates));
        await appendTransactionRtdb(db, {
          uid: marketItem.sellerUid,
          type: 'sell_refund',
          title: `Market Order Cancelled by Admin (+₹${amount.toLocaleString('en-IN')})`,
          amount,
          balanceAfter: nextWallet,
          orderId: marketItem.sellerOrderId || marketOrderId,
          createdAt: now,
        });
        refundedAmount = amount;
        refundedSellerName = marketItem.sellerName || sellerData.name;
      }
    }

    if (marketItem.appealId) {
      const appealRef = ref(db, `appeals/${marketItem.appealId}`);
      const appealSnap = await withRtdbTimeout(get(appealRef));
      if (appealSnap.exists()) {
        const appealData = appealSnap.val() as Omit<AppealRecord, 'id'>;
        if (appealData.status === 'open') {
          await withRtdbTimeout(
            update(appealRef, {
              status: 'resolved_seller',
              resolvedAt: now,
              resolutionNote: 'Cancelled by Admin (Refunded to Seller)',
            })
          );
        }
      }
    }

    await withRtdbTimeout(update(marketRef, { status: 'cancelled_by_admin' }));

    if (marketItem.sellerOrderId) {
      await withRtdbTimeout(
        update(ref(db, `orders/${marketItem.sellerOrderId}`), { status: 'cancelled' })
      );
    }
    if (marketItem.buyerOrderId) {
      await withRtdbTimeout(
        update(ref(db, `orders/${marketItem.buyerOrderId}`), { status: 'rejected' })
      );
    }

    return { refundedSellerName, refundedAmount };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return adminCancelMarketOrder(marketOrderId);
    }
    throw err;
  }
}

export async function adminDeleteMarketOrder(marketOrderId: string): Promise<void> {
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    if (!store.marketOrders[marketOrderId]) {
      throw new Error('Market order not found.');
    }
    delete store.marketOrders[marketOrderId];
    writeLocalStore(store);
    return;
  }

  try {
    const marketRef = ref(db, `marketOrders/${marketOrderId}`);
    const snap = await withRtdbTimeout(get(marketRef));
    if (!snap.exists()) throw new Error('Market order not found.');
    await withRtdbTimeout(set(marketRef, null));
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return adminDeleteMarketOrder(marketOrderId);
    }
    throw err;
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
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function getUserTokenLogs(uid: string): Promise<TokenHistoryEntry[]> {
  if (!uid) return [];
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    return Object.entries(store.tokenLogs)
      .filter(([, log]) => log && log.uid === uid)
      .map(([id, log]) => ({ id, ...log }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }

  try {
    try {
      const q = query(ref(db, 'tokenLogs'), orderByChild('uid'), equalTo(uid));
      const snap = await withRtdbTimeout(get(q));
      if (!snap.exists()) return [];
      const val = snap.val() as Record<string, Omit<TokenHistoryEntry, 'id'>>;
      return Object.entries(val || {})
        .filter(([, log]) => Boolean(log))
        .map(([id, log]) => ({ id, ...log }))
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    } catch (queryErr) {
      if (shouldFallbackToLocalStore(queryErr)) throw queryErr;
      const snap = await withRtdbTimeout(get(ref(db, 'tokenLogs')));
      if (!snap.exists()) return [];
      const val = snap.val() as Record<string, Omit<TokenHistoryEntry, 'id'>>;
      return Object.entries(val || {})
        .filter(([, log]) => log && log.uid === uid)
        .map(([id, log]) => ({ id, ...log }))
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    }
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getUserTokenLogs(uid);
    }
    throw err;
  }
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
  if (!isValidSafeImageUrl(screenshotUrl)) {
    throw new Error('Please upload a valid payment screenshot before submitting.');
  }

  const config = await getUsdtDepositConfig();
  const rateInr = Number(config.rateInr || 117);
  const calculatedInr = Math.round(amountUsdt * rateInr * 100) / 100;
  const now = Date.now();
  const txidKey = encodeTxidKey(normalizedTxid);

  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const existsInIndex = Boolean(store.usedTxids[txidKey]);
    const existsInOrders = Object.values(store.usdtOrders).some(
      (ord) => ord && (ord.normalizedTxid || (ord.txid || '').trim().toLowerCase()) === normalizedTxid
    );
    if (existsInIndex || existsInOrders) {
      throw new Error('This TXID has already been submitted.');
    }

    const id = generateId('USDT');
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

    store.usdtOrders[id] = body;
    store.usedTxids[txidKey] = {
      txid: rawTxid,
      normalizedTxid,
      orderId: id,
      userId: input.user.uid,
      createdAt: now,
    };
    writeLocalStore(store);
    return { id, ...body };
  }

  try {
    // Check existing usdtOrders and usedTxids before reserving atomic lock
    const [usedSnap, ordersSnap] = await withRtdbTimeout(
      Promise.all([get(ref(db, `usedTxids/${txidKey}`)), get(ref(db, 'usdtOrders'))])
    );

    if (usedSnap.exists()) {
      throw new Error('This TXID has already been submitted.');
    }
    if (ordersSnap.exists()) {
      const allUsdtOrders = ordersSnap.val() as Record<string, Omit<UsdtOrder, 'id'>>;
      const duplicate = Object.values(allUsdtOrders || {}).some(
        (ord) => ord && (ord.normalizedTxid || (ord.txid || '').trim().toLowerCase()) === normalizedTxid
      );
      if (duplicate) {
        throw new Error('This TXID has already been submitted.');
      }
    }

    const newOrderRef = push(ref(db, 'usdtOrders'));
    const orderId = newOrderRef.key;
    if (!orderId) throw new Error('Could not allocate USDT order ID.');

    const usedTxidRef = ref(db, `usedTxids/${txidKey}`);
    const lockTx = await withRtdbTimeout(
      runTransaction(usedTxidRef, (current) => {
        if (current !== null) {
          return;
        }
        return {
          txid: rawTxid,
          normalizedTxid,
          orderId,
          userId: input.user.uid,
          createdAt: now,
        };
      })
    );

    if (!lockTx.committed) {
      throw new Error('This TXID has already been submitted.');
    }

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
      await withRtdbTimeout(set(newOrderRef, body));
    } catch (err) {
      await set(usedTxidRef, null).catch(() => {});
      throw err;
    }

    return { id: orderId, ...body };
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return submitUsdtOrder(input);
    }
    throw err;
  }
}

export async function getUserUsdtOrders(uid: string): Promise<UsdtOrder[]> {
  if (!uid) return [];
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    return Object.entries(store.usdtOrders)
      .filter(([, o]) => o && o.userId === uid)
      .map(([id, o]) => ({ id, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }

  try {
    try {
      const q = query(ref(db, 'usdtOrders'), orderByChild('userId'), equalTo(uid));
      const snap = await withRtdbTimeout(get(q));
      if (!snap.exists()) return [];
      const val = snap.val() as Record<string, Omit<UsdtOrder, 'id'>>;
      return Object.entries(val || {})
        .filter(([, o]) => Boolean(o))
        .map(([id, o]) => ({ id, ...o }))
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    } catch (queryErr) {
      if (shouldFallbackToLocalStore(queryErr)) throw queryErr;
      const snap = await withRtdbTimeout(get(ref(db, 'usdtOrders')));
      if (!snap.exists()) return [];
      const val = snap.val() as Record<string, Omit<UsdtOrder, 'id'>>;
      return Object.entries(val || {})
        .filter(([, o]) => o && o.userId === uid)
        .map(([id, o]) => ({ id, ...o }))
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    }
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getUserUsdtOrders(uid);
    }
    throw err;
  }
}

export async function getAllUsdtOrders(): Promise<UsdtOrder[]> {
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    return Object.entries(store.usdtOrders)
      .filter(([, o]) => Boolean(o))
      .map(([id, o]) => ({ id, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }

  try {
    const snap = await withRtdbTimeout(get(ref(db, 'usdtOrders')));
    if (!snap.exists()) return [];
    const val = snap.val() as Record<string, Omit<UsdtOrder, 'id'>>;
    return Object.entries(val || {})
      .filter(([, o]) => Boolean(o))
      .map(([id, o]) => ({ id, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return getAllUsdtOrders();
    }
    throw err;
  }
}

export async function approveUsdtOrder(orderId: string, actorRole?: UserRole): Promise<void> {
  if (actorRole !== 'admin') {
    throw new Error('Access denied: only administrators can approve USDT orders.');
  }

  const now = Date.now();
  const db = getRealtimeDb();
  if (!db) {
    const store = readLocalStore();
    const order = store.usdtOrders[orderId];
    if (!order) throw new Error('USDT order not found.');
    if (order.status !== 'pending') {
      throw new Error('This USDT order has already been processed.');
    }

    const user = store.users[order.userId];
    if (!user) throw new Error('Associated user account not found.');

    const creditInr = Number(order.calculatedInr || 0);
    const updatedBalance = Math.round((Number(user.walletBalance || 0) + creditInr) * 100) / 100;
    user.walletBalance = updatedBalance;
    order.status = 'approved';
    order.processedAt = now;

    appendTransactionLocal(store, {
      uid: order.userId,
      type: 'usdt_credit',
      title: `USDT Deposit Approved (${order.amountUsdt} USDT · ${order.network})`,
      amount: creditInr,
      balanceAfter: updatedBalance,
      orderId,
      createdAt: now,
      tokenKind: 'usdt_credit',
    });

    writeLocalStore(store);
    return;
  }

  try {
    const orderRef = ref(db, `usdtOrders/${orderId}`);
    const tx = await withRtdbTimeout(
      runTransaction(orderRef, (current) => {
        if (!current || current.status !== 'pending') return;
        return {
          ...current,
          status: 'approved',
          processedAt: now,
        };
      })
    );

    if (!tx.committed || !tx.snapshot.exists()) {
      throw new Error('USDT order not found or has already been processed.');
    }

    const order = tx.snapshot.val() as Omit<UsdtOrder, 'id'>;
    const userRef = ref(db, `users/${order.userId}`);
    const userSnap = await withRtdbTimeout(get(userRef));
    if (!userSnap.exists()) throw new Error('Associated user account not found.');
    const userData = userSnap.val() as Omit<UserRecord, 'uid'>;

    const creditInr = Number(order.calculatedInr || 0);
    const updatedBalance =
      Math.round((Number(userData.walletBalance || 0) + creditInr) * 100) / 100;
    await withRtdbTimeout(update(userRef, { walletBalance: updatedBalance }));

    await appendTransactionRtdb(db, {
      uid: order.userId,
      type: 'usdt_credit',
      title: `USDT Deposit Approved (${order.amountUsdt} USDT · ${order.network})`,
      amount: creditInr,
      balanceAfter: updatedBalance,
      orderId,
      createdAt: now,
      tokenKind: 'usdt_credit',
    });
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return approveUsdtOrder(orderId, actorRole);
    }
    throw err;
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

  const now = Date.now();
  const cleanReason = (rejectionReason || '').trim() || 'TXID or deposit proof could not be verified.';
  const db = getRealtimeDb();

  if (!db) {
    const store = readLocalStore();
    const order = store.usdtOrders[orderId];
    if (!order) throw new Error('USDT order not found.');
    if (order.status !== 'pending') {
      throw new Error('This USDT order has already been processed.');
    }
    order.status = 'rejected';
    order.rejectionReason = cleanReason;
    order.processedAt = now;
    writeLocalStore(store);
    return;
  }

  try {
    const orderRef = ref(db, `usdtOrders/${orderId}`);
    const tx = await withRtdbTimeout(
      runTransaction(orderRef, (current) => {
        if (!current || current.status !== 'pending') return;
        return {
          ...current,
          status: 'rejected',
          rejectionReason: cleanReason,
          processedAt: now,
        };
      })
    );

    if (!tx.committed) {
      throw new Error('USDT order not found or has already been processed.');
    }
  } catch (err) {
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
      return rejectUsdtOrder(orderId, rejectionReason, actorRole);
    }
    throw err;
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


