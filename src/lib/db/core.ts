import {
  get,
  limitToLast,
  onValue,
  orderByChild,
  push,
  query,
  ref,
  set,
  update,
  type DataSnapshot,
  type Database,
} from 'firebase/database';
import {
  getFirebaseAuth,
  getReadableFirebaseError,
  getRealtimeDb,
  handleDatabaseError,
  isPermissionDeniedError,
  markRealtimeDbOfflineFallback,
  OperationType,
  RTDB_TIMEOUT_MS,
  shouldFallbackToLocalStore,
  waitForAuthReady,
  withRtdbTimeout,
} from '../firebase';
import type {
  AppealRecord,
  AppNotification,
  AppSettings,
  BankAccount,
  CommissionHistoryRecord,
  MarketOrder,
  MarketOrderStatus,
  OrderRecord,
  PaymentMethodBank,
  PaymentMethodUpi,
  ReferralMemberNode,
  ReferralSummaryNode,
  TokenHistoryEntry,
  TransactionRecord,
  TransactionType,
  UsdtDepositConfig,
  UsdtOrder,
  UserRecord,
} from '../../types/ipay';
import { isValidSafeImageUrl } from '../utils';

export const DEFAULT_SETTINGS: AppSettings = {
  commissionPercent: 2,
  level1CommissionPercent: 0.9,
  level2CommissionPercent: 0.45,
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

export const DEFAULT_USDT_DEPOSIT_CONFIG: UsdtDepositConfig = {
  trc20Address: DEFAULT_SETTINGS.usdtTrc20Address || 'TX8k9QwR4vN2mP7sL5jK8yF3dH6cB9aE4xZ',
  trc20QrUrl: '',
  bep20Address: DEFAULT_SETTINGS.usdtBep20Address || '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
  bep20QrUrl: '',
  rateInr: 117,
  updatedAt: 0,
};

export const DEFAULT_QUERY_LIMIT = 25;
export const LOCAL_FALLBACK_KEY = 'ipay_rtdb_local_store_v1';
export const USDT_CONFIG_EVENT = 'ipay_usdt_config_updated';
export const LOCAL_SYNC_EVENT = 'ipay_rtdb_local_sync';
export const CACHED_USER_KEY = 'ipay_cached_user_v1';

export interface UsedTxidRecord {
  txid: string;
  normalizedTxid: string;
  orderId: string;
  userId: string;
  createdAt: number;
}

export interface LocalPaymentMethodsNode {
  upi: Record<string, Omit<PaymentMethodUpi, 'id'>>;
  bank: Record<string, Omit<PaymentMethodBank, 'id'>>;
}

export interface LocalReferralNode {
  members?: Record<string, ReferralMemberNode>;
  summary?: ReferralSummaryNode;
}

export interface LocalRtdbShape {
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
  recentActivity: Record<string, Omit<TransactionRecord, 'id'>>;
  referrals: Record<string, LocalReferralNode>;
  commissionHistory: Record<string, Record<string, Omit<CommissionHistoryRecord, 'id'>>>;
  settings: AppSettings & { usdtDepositConfig?: UsdtDepositConfig };
}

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
    teamCommissionWallet: 0,
    totalTeamEarnings: 0,
    referralCode: 'ADMIN',
    referredBy: '',
    level2Upline: '',
    status: 'active',
    createdAt: 0,
  };
}

export function isActiveMarketStatus(status: MarketOrderStatus): boolean {
  return status === 'active' || status === 'available';
}

export function isLockedMarketStatus(status: MarketOrderStatus): boolean {
  return status === 'locked' || status === 'pending_payment' || status === 'claimed';
}

export function isExpiredOrderStatus(status?: string): boolean {
  return status === 'expired' || status === 'expired_locked';
}

export function readLocalStore(): LocalRtdbShape {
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
        recentActivity: parsed.recentActivity || {},
        referrals: parsed.referrals || {},
        commissionHistory: parsed.commissionHistory || {},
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
    recentActivity: {},
    referrals: {},
    commissionHistory: {},
    settings: {
      ...DEFAULT_SETTINGS,
      usdtDepositConfig: { ...DEFAULT_USDT_DEPOSIT_CONFIG },
    },
  };
  writeLocalStore(initial);
  return initial;
}

export function writeLocalStore(store: LocalRtdbShape): void {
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

export function generateId(prefix: string): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
  return `${prefix}${ts}${rand}`;
}

export function parseTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    return Number((value as { toMillis: () => number }).toMillis()) || 0;
  }
  const numeric = Number(value || 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

export function makeCompositeSortKey(ownerId: string, createdAt: number): string {
  const safeTs = Math.max(0, Math.floor(Number(createdAt || Date.now())));
  return `${ownerId}_${String(safeTs).padStart(15, '0')}`;
}

export function stripUndefined<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as T;
}

export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function snapshotEntries<T>(snap: DataSnapshot): Array<{ id: string; data: T }> {
  const out: Array<{ id: string; data: T }> = [];
  if (!snap.exists()) return out;
  snap.forEach((child) => {
    if (child.key && child.exists()) {
      out.push({ id: child.key, data: child.val() as T });
    }
  });
  return out;
}

export function normalizeUserRecord(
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
    teamCommissionWallet: Number(raw.teamCommissionWallet ?? 0),
    totalTeamEarnings: Number(raw.totalTeamEarnings ?? raw.totalCommission ?? 0),
    referralCode: String(raw.referralCode || ''),
    referredBy: String(raw.referredBy || ''),
    level2Upline: String(raw.level2Upline || ''),
    teamCount: typeof raw.teamCount === 'number' ? raw.teamCount : Number(raw.teamCount || 0),
    level1Count: typeof raw.level1Count === 'number' ? raw.level1Count : Number(raw.level1Count || 0),
    level2Count: typeof raw.level2Count === 'number' ? raw.level2Count : Number(raw.level2Count || 0),
    lastReferralAt: raw.lastReferralAt ? parseTimestampMs(raw.lastReferralAt) : undefined,
    status: raw.status === 'blocked' ? 'blocked' : 'active',
    createdAt: parseTimestampMs(raw.createdAt),
    lastIp: typeof raw.lastIp === 'string' ? raw.lastIp : undefined,
    ipHistory: Array.isArray(raw.ipHistory) ? raw.ipHistory : undefined,
    userAgent: typeof raw.userAgent === 'string' ? raw.userAgent : undefined,
  };
}

export function buildTransactionPayload(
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

export function buildNotificationPayload(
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

export function appendTransactionLocal(
  store: LocalRtdbShape,
  input: Omit<TransactionRecord, 'id'> & { tokenKind?: TokenHistoryEntry['kind'] }
): void {
  const txId = generateId('TXN');
  if (!store.transactions[input.uid]) {
    store.transactions[input.uid] = {};
  }
  const { tokenKind, ...txBody } = input;
  const cleanBody = stripUndefined(txBody);
  store.transactions[input.uid][txId] = cleanBody;
  store.recentActivity[txId] = cleanBody;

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

export async function appendTransactionRtdb(
  db: Database,
  input: Omit<TransactionRecord, 'id'> & { tokenKind?: TokenHistoryEntry['kind'] }
): Promise<string> {
  const { tokenKind, ...txBody } = input;
  const txId = generateId('TXN');
  const payload = buildTransactionPayload(txId, txBody);
  const updates: Record<string, unknown> = {
    [`transactions/${input.uid}/${txId}`]: payload,
    [`recentActivity/${txId}`]: payload,
  };
  if (tokenKind) {
    const logId = generateId('TOK');
    updates[`tokenLogs/${logId}`] = {
      id: logId,
      uid: input.uid,
      title: input.title,
      amount: Math.abs(Number(input.amount || 0)),
      createdAt: payload.createdAt,
      kind: tokenKind,
    };
  }
  try {
    await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));
  } catch (err) {
    console.error(`RTDB appendTransactionRtdb failed for transactions/${input.uid}/${txId}:`, err);
    if (shouldFallbackToLocalStore(err)) {
      markRealtimeDbOfflineFallback();
    }
    throw err;
  }
  return txId;
}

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
    const db = getRealtimeDb();
    const snap = await withRtdbTimeout(get(ref(db, `orders/${orderId}`)));
    if (snap.exists()) {
      const d = snap.val() as Partial<OrderRecord>;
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
    const db = getRealtimeDb();
    const snap = await withRtdbTimeout(get(ref(db, `marketOrders/${marketOrderId}`)));
    if (snap.exists()) {
      const d = snap.val() as Partial<MarketOrder>;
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
    const db = getRealtimeDb();
    const snap = await withRtdbTimeout(get(ref(db, `usdtOrders/${orderId}`)));
    if (snap.exists()) {
      const d = snap.val() as Partial<UsdtOrder>;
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
    await waitForAuthReady();
    const db = getRealtimeDb();
    const snap = await withRtdbTimeout(get(ref(db, `appeals/${appealId}`)));
    if (snap.exists()) {
      const d = snap.val() as Partial<AppealRecord>;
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

export async function getRecentActivity(
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<TransactionRecord[]> {
  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const q = query(ref(db, 'recentActivity'), orderByChild('createdAt'), limitToLast(limitCount));
    const snap = await withRtdbTimeout(get(q));
    const list = snapshotEntries<Partial<TransactionRecord>>(snap)
      .map(({ id, data }) => ({
        ...data,
        id,
        uid: String(data.uid || ''),
        type: (data.type || 'admin_credit') as TransactionType,
        title: String(data.title || 'Wallet Activity'),
        amount: Number(data.amount || 0),
        balanceAfter: Number(data.balanceAfter || 0),
        createdAt: parseTimestampMs(data.createdAt),
      }))
      .sort((a, b) => b.createdAt - a.createdAt);

    const store = readLocalStore();
    for (const item of list) {
      const { id, ...rest } = item;
      store.recentActivity[id] = rest;
    }
    writeLocalStore(store);
    return list;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      console.warn('Optional RTDB node "recentActivity" is not readable; returning cached/empty list.');
    }
    const store = readLocalStore();
    return Object.entries(store.recentActivity || {})
      .filter(([, tx]) => Boolean(tx && typeof tx === 'object'))
      .map(([id, tx]) => ({
        id,
        ...tx,
        uid: String(tx.uid || ''),
        amount: Number(tx.amount || 0),
        balanceAfter: Number(tx.balanceAfter || 0),
        createdAt: Number(tx.createdAt || 0),
      }))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limitCount);
  }
}

export function subscribeRecentActivityRealtime(
  onActivity: (items: TransactionRecord[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  const db = getRealtimeDb();
  let disposed = false;

  const q = query(ref(db, 'recentActivity'), orderByChild('createdAt'), limitToLast(limitCount));
  const unsub = onValue(
    q,
    (snap) => {
      if (disposed) return;
      const list = snapshotEntries<Partial<TransactionRecord>>(snap)
        .map(({ id, data }) => ({
          ...data,
          id,
          uid: String(data.uid || ''),
          type: (data.type || 'admin_credit') as TransactionType,
          title: String(data.title || 'Wallet Activity'),
          amount: Number(data.amount || 0),
          balanceAfter: Number(data.balanceAfter || 0),
          createdAt: parseTimestampMs(data.createdAt),
        }))
        .sort((a, b) => b.createdAt - a.createdAt);

      const store = readLocalStore();
      for (const item of list) {
        const { id, ...rest } = item;
        store.recentActivity[id] = rest;
      }
      writeLocalStore(store);
      onActivity(list);
    },
    (err) => {
      if (disposed) return;
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync recent activity.')));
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
    const targetRef = isListPath
      ? query(ref(db, path), limitToLast(DEFAULT_QUERY_LIMIT))
      : ref(db, path);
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
        if (isPermissionDeniedError(err)) {
          console.warn(`Optional RTDB listener on "${path}" skipped (permission denied).`);
          return;
        }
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
    const targetRef = isListPath
      ? query(ref(db, path), limitToLast(DEFAULT_QUERY_LIMIT))
      : ref(db, path);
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
        if (isPermissionDeniedError(err)) {
          console.warn(`Optional RTDB admin listener on "${path}" skipped (permission denied).`);
          return;
        }
        if (shouldFallbackToLocalStore(err)) {
          switchToLocal();
        }
      }
    );
    unsubs.push(unsub);
  };

  watchPath('appeals', true);
  watchPath('recentActivity', true);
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
  try {
    const settingsRef = ref(db, 'settings');
    const snap = await withRtdbTimeout(get(settingsRef));
    if (!snap.exists()) {
      await withRtdbTimeout(set(settingsRef, DEFAULT_SETTINGS)).catch(() => {});
      return { ...DEFAULT_SETTINGS };
    }
    const merged = { ...DEFAULT_SETTINGS, ...(snap.val() as Partial<AppSettings>) };
    const store = readLocalStore();
    store.settings = { ...store.settings, ...merged };
    writeLocalStore(store);
    return merged;
  } catch {
    return getLocalCachedSettings();
  }
}

export async function updateSettings(next: AppSettings): Promise<AppSettings> {
  const l1Rate = Number(
    next.level1CommissionPercent ?? DEFAULT_SETTINGS.level1CommissionPercent ?? 0.9
  );
  const l2Rate = Number(
    next.level2CommissionPercent ?? DEFAULT_SETTINGS.level2CommissionPercent ?? 0.45
  );
  const clean: AppSettings = {
    commissionPercent: Number(next.commissionPercent || 0),
    level1CommissionPercent: Number.isFinite(l1Rate) && l1Rate >= 0 ? Math.round(l1Rate * 1000) / 1000 : 0.9,
    level2CommissionPercent: Number.isFinite(l2Rate) && l2Rate >= 0 ? Math.round(l2Rate * 1000) / 1000 : 0.45,
    usdtRateInr: Number(next.usdtRateInr || 117),
    usdtTrc20Address: (next.usdtTrc20Address || DEFAULT_SETTINGS.usdtTrc20Address || '').trim(),
    usdtBep20Address: (next.usdtBep20Address || DEFAULT_SETTINGS.usdtBep20Address || '').trim(),
    adminUpiId: (next.adminUpiId || '').trim(),
    adminQrUrl: (next.adminQrUrl || '').trim(),
    minOrderAmount: Number(next.minOrderAmount || 300),
    maxOrderAmount: Number(next.maxOrderAmount || 100000),
  };

  const db = getRealtimeDb();
  try {
    await withRtdbTimeout(update(ref(db, 'settings'), clean));
    const usdtSnap = await withRtdbTimeout(get(ref(db, 'settings/usdtDepositConfig')));
    const prevUsdtConfig = usdtSnap.exists()
      ? (usdtSnap.val() as Partial<UsdtDepositConfig>)
      : DEFAULT_USDT_DEPOSIT_CONFIG;
    const syncedUsdtConfig: UsdtDepositConfig = {
      trc20Address:
        clean.usdtTrc20Address ||
        prevUsdtConfig.trc20Address ||
        DEFAULT_USDT_DEPOSIT_CONFIG.trc20Address,
      trc20QrUrl: prevUsdtConfig.trc20QrUrl || '',
      bep20Address:
        clean.usdtBep20Address ||
        prevUsdtConfig.bep20Address ||
        DEFAULT_USDT_DEPOSIT_CONFIG.bep20Address,
      bep20QrUrl: prevUsdtConfig.bep20QrUrl || '',
      rateInr: clean.usdtRateInr || prevUsdtConfig.rateInr || DEFAULT_USDT_DEPOSIT_CONFIG.rateInr,
      updatedAt: Date.now(),
    };
    await withRtdbTimeout(update(ref(db, 'settings/usdtDepositConfig'), syncedUsdtConfig));

    const store = readLocalStore();
    store.settings = { ...clean, usdtDepositConfig: syncedUsdtConfig };
    writeLocalStore(store);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(USDT_CONFIG_EVENT, { detail: syncedUsdtConfig }));
    }
    return clean;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, 'settings');
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to update settings.'));
  }
}

export async function getUsdtDepositConfig(): Promise<UsdtDepositConfig> {
  const db = getRealtimeDb();
  try {
    const configRef = ref(db, 'settings/usdtDepositConfig');
    const snap = await withRtdbTimeout(get(configRef));
    if (snap.exists()) {
      const val = snap.val() as Partial<UsdtDepositConfig>;
      const resolved: UsdtDepositConfig = {
        trc20Address: val.trc20Address || DEFAULT_USDT_DEPOSIT_CONFIG.trc20Address,
        trc20QrUrl: val.trc20QrUrl || '',
        bep20Address: val.bep20Address || DEFAULT_USDT_DEPOSIT_CONFIG.bep20Address,
        bep20QrUrl: val.bep20QrUrl || '',
        rateInr: Number(val.rateInr || 117),
        updatedAt: Number(val.updatedAt || 0),
      };
      const store = readLocalStore();
      store.settings.usdtDepositConfig = resolved;
      writeLocalStore(store);
      return resolved;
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
    await withRtdbTimeout(set(configRef, seeded)).catch(() => {});
    return seeded;
  } catch {
    return getLocalCachedUsdtConfig();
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
      const resolved: UsdtDepositConfig = {
        trc20Address: val.trc20Address || DEFAULT_USDT_DEPOSIT_CONFIG.trc20Address,
        trc20QrUrl: val.trc20QrUrl || '',
        bep20Address: val.bep20Address || DEFAULT_USDT_DEPOSIT_CONFIG.bep20Address,
        bep20QrUrl: val.bep20QrUrl || '',
        rateInr: Number(val.rateInr || 117),
        updatedAt: Number(val.updatedAt || 0),
      };
      const store = readLocalStore();
      store.settings.usdtDepositConfig = resolved;
      writeLocalStore(store);
      onChange(resolved);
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
  actorRole?: 'user' | 'admin'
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
  try {
    await withRtdbTimeout(set(ref(db, 'settings/usdtDepositConfig'), clean));
    await withRtdbTimeout(
      update(ref(db, 'settings'), {
        usdtRateInr: clean.rateInr,
        usdtTrc20Address: clean.trc20Address,
        usdtBep20Address: clean.bep20Address,
      })
    );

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
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, 'settings/usdtDepositConfig');
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to update USDT settings.'));
  }
}

export async function pushRtdbPath(path: string, value: unknown): Promise<string> {
  const db = getRealtimeDb();
  const newRef = push(ref(db, path));
  await withRtdbTimeout(set(newRef, stripUndefinedDeep(value)));
  return newRef.key || '';
}

export { getFirebaseAuth, getReadableFirebaseError, getRealtimeDb, handleDatabaseError, isPermissionDeniedError, OperationType, waitForAuthReady, withRtdbTimeout };
