import {
  endBefore,
  get,
  limitToLast,
  onValue,
  orderByChild,
  query,
  ref,
  remove,
  runTransaction,
  set,
  update,
} from 'firebase/database';
import {
  buildNotificationPayload,
  buildTransactionPayload,
  CLAIM_EXPIRY_MS,
  DEFAULT_QUERY_LIMIT,
  generateId,
  getReadableFirebaseError,
  getRealtimeDb,
  handleDatabaseError,
  isActiveMarketStatus,
  isExpiredOrderStatus,
  isLockedMarketStatus,
  isPermissionDeniedError,
  makeCompositeSortKey,
  normalizeUserRecord,
  OperationType,
  parseTimestampMs,
  readLocalStore,
  snapshotEntries,
  stripAppealProofForList,
  stripMarketOrderProofForList,
  stripUndefined,
  stripUndefinedDeep,
  waitForAuthReady,
  withRtdbTimeout,
  writeLocalStore,
} from './core';
import { getUserOrders } from './orders';
import { creditReferralCommissionsForOrderRtdb } from './team';
import { ensureAdminFirebaseAuth, getUserById } from './users';
import type {
  AppealRecord,
  AppSettings,
  MarketOrder,
  OrderRecord,
  OrderStatus,
  UserRecord,
} from '../../types/ipay';
import { isValidSafeImageUrl, isValidSafeVideoUrl } from '../utils';

export function subscribeMarketOrdersRealtime(
  onMarketOrders: (items: MarketOrder[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  const db = getRealtimeDb();
  let disposed = false;

  const q = query(ref(db, 'marketOrders'), orderByChild('createdAt'), limitToLast(limitCount));
  const unsub = onValue(
    q,
    (snap) => {
      if (disposed) return;
      const list = snapshotEntries<Omit<MarketOrder, 'id'>>(snap)
        .map(({ id, data }) => ({
          ...data,
          id,
          createdAt: parseTimestampMs(data.createdAt),
        } as MarketOrder))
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
      if (isPermissionDeniedError(err)) {
        console.warn('RTDB listener on "marketOrders" denied permission; using cached list.');
        const store = readLocalStore();
        const fallback = Object.entries(store.marketOrders || {})
          .map(([id, m]) => stripMarketOrderProofForList({ ...m, id }))
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
          .slice(0, limitCount);
        onMarketOrders(fallback);
        onError?.(new Error('Database permission denied (list on marketOrders).'));
        return;
      }
      console.warn('RTDB marketOrders listener error:', err);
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

export async function getAllMarketOrders(
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<MarketOrder[]> {
  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const q = query(ref(db, 'marketOrders'), orderByChild('createdAt'), limitToLast(limitCount));
    const snap = await withRtdbTimeout(get(q));
    const list = snapshotEntries<Omit<MarketOrder, 'id'>>(snap)
      .map(({ id, data }) => ({
        ...data,
        id,
        createdAt: parseTimestampMs(data.createdAt),
      } as MarketOrder))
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
      handleDatabaseError(err, OperationType.LIST, 'marketOrders');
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
  const db = getRealtimeDb();
  const q = query(
    ref(db, 'marketOrders'),
    orderByChild('createdAt'),
    endBefore(beforeCreatedAt),
    limitToLast(pageSize)
  );
  const snap = await withRtdbTimeout(get(q));
  return snapshotEntries<Omit<MarketOrder, 'id'>>(snap)
    .map(({ id, data }) =>
      stripMarketOrderProofForList({
        ...data,
        id,
        createdAt: parseTimestampMs(data.createdAt),
      } as MarketOrder)
    )
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

function hasMarketOrderProof(m: Partial<MarketOrder>): boolean {
  return Boolean(
    (m.utrNumber && String(m.utrNumber).trim()) ||
      (m.proofImageBase64 && String(m.proofImageBase64).trim()) ||
      (m.paymentScreenshot && String(m.paymentScreenshot).trim()) ||
      m.hasProof
  );
}

function isMarketOrderLockExpired(m: Partial<MarketOrder>, now = Date.now()): boolean {
  const lockTs = Number(m.lockedAt || m.claimedAt || 0);
  if (lockTs > 0 && now - lockTs >= CLAIM_EXPIRY_MS) {
    return true;
  }
  if (m.expiresAt && Number(m.expiresAt) > 0) {
    return now >= Number(m.expiresAt);
  }
  const fallbackTs = Number(m.createdAt || 0);
  return fallbackTs > 0 && now - fallbackTs >= CLAIM_EXPIRY_MS;
}

function buildExpiredOrderId(marketOrderId: string, buyerUid: string, claimTs: number): string {
  const safeMarket = String(marketOrderId || 'MKT').replace(/[^A-Za-z0-9_-]/g, '');
  const safeUid = String(buyerUid || 'USR').replace(/[^A-Za-z0-9_-]/g, '');
  return claimTs > 0 ? `EXP_${safeMarket}_${safeUid}_${claimTs}` : generateId('EXP');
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
      const hasProof = hasMarketOrderProof(item);
      const isExpired = !hasProof && isMarketOrderLockExpired(item, now);
      const lockOwnerUid = item.claimedByUid || item.buyerId || item.lockedBy || '';
      const isClaimedByUser = !isOwnSellOrder && lockOwnerUid === uid;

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
          lockedBy: undefined,
          claimedAt: 0,
          lockedAt: undefined,
          expiresAt: undefined,
          expiredForUserId: lockOwnerUid || item.expiredForUserId || '',
        });
      } else if (isOwnSellOrder) {
        sellerOrders.push(item);
      }
    } else if (item.status === 'payment_submitted' || item.status === 'under_appeal') {
      if (isOwnSellOrder) {
        sellerOrders.push(item);
      } else if (
        item.claimedByUid === uid ||
        item.buyerId === uid ||
        item.lockedBy === uid
      ) {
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
  const db = getRealtimeDb();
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
    await withRtdbTimeout(set(ref(db, `marketOrders/${id}`), stripUndefinedDeep(fullRecord)));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.CREATE, `marketOrders/${id}`);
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
  const db = getRealtimeDb();

  const [allMarket, userOrders] = await Promise.all([
    getAllMarketOrders(),
    getUserOrders(user.uid),
  ]);

  const hasOtherLocked = allMarket.some(
    (m) =>
      m.id !== marketOrderId &&
      isLockedMarketStatus(m.status) &&
      (m.claimedByUid === user.uid || m.buyerId === user.uid || m.lockedBy === user.uid) &&
      !isMarketOrderLockExpired(m, now)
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
    const marketRef = ref(db, `marketOrders/${marketOrderId}`);
    const preSnap = await withRtdbTimeout(get(marketRef));
    if (!preSnap.exists()) {
      throw new Error('Market order no longer exists.');
    }
    let lockedResult: MarketOrder | null = null;
    let txError: Error | null = null;
    const txRes = await withRtdbTimeout(
      runTransaction(marketRef, (current) => {
        if (current === null) return null;
        const m = current as MarketOrder;
        if (m.sellerUid && m.sellerUid === user.uid) {
          txError = new Error('You cannot accept or buy your own sell order.');
          return;
        }

        const isExpired =
          isLockedMarketStatus(m.status) &&
          !hasMarketOrderProof(m) &&
          isMarketOrderLockExpired(m, now);
        const wasLockedByUser =
          isLockedMarketStatus(m.status) &&
          (m.claimedByUid === user.uid || m.buyerId === user.uid || m.lockedBy === user.uid);

        if (!isActiveMarketStatus(m.status) && !isExpired && !wasLockedByUser) {
          txError = new Error('This order was just locked by another buyer. Please pick another order.');
          return;
        }

        const existingLockTs = Number(m.lockedAt || m.claimedAt || 0);
        const lockedAt =
          wasLockedByUser && existingLockTs > 0 && !isExpired ? existingLockTs : now;
        const expiresAt = lockedAt + CLAIM_EXPIRY_MS;

        const nextObj: MarketOrder = {
          ...m,
          id: marketOrderId,
          status: 'locked',
          claimedByUid: user.uid,
          claimedByName: user.name,
          claimedAt: lockedAt,
          buyerId: user.uid,
          lockedBy: user.uid,
          lockedAt,
          expiresAt,
        };
        lockedResult = nextObj;
        return nextObj;
      })
    );

    if (txError) throw txError;
    if (!txRes.committed || !lockedResult) {
      throw new Error('Could not lock this order.');
    }
    return lockedResult;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `marketOrders/${marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Could not lock this order.'));
  }
}

export async function releaseMarketOrder(marketOrderId: string, uid: string): Promise<void> {
  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    await withRtdbTimeout(
      runTransaction(ref(db, `marketOrders/${marketOrderId}`), (current) => {
        if (!current) return current;
        const m = current as MarketOrder;
        if (
          isLockedMarketStatus(m.status) &&
          (m.claimedByUid === uid || m.buyerId === uid || m.lockedBy === uid)
        ) {
          return {
            ...m,
            status: m.sellerUid ? 'active' : 'available',
            claimedByUid: '',
            claimedByName: '',
            buyerId: '',
            lockedBy: null,
            claimedAt: 0,
            lockedAt: null,
            expiresAt: null,
          };
        }
        return current;
      })
    );
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `marketOrders/${marketOrderId}`);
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
  const db = getRealtimeDb();
  const now = Date.now();
  const orderId = generateId('ORD');

  try {
    const marketRef = ref(db, `marketOrders/${input.marketOrderId}`);
    const preSnap = await withRtdbTimeout(get(marketRef));
    if (!preSnap.exists()) {
      throw new Error('Market order not found.');
    }
    let txError: Error | null = null;
    let capturedMarketItem: MarketOrder | null = null;

    const marketTx = await withRtdbTimeout(
      runTransaction(marketRef, (current) => {
        if (current === null) return null;
        const m = current as MarketOrder;
        if (!isLockedMarketStatus(m.status) || m.claimedByUid !== input.user.uid) {
          txError = new Error('Order lock expired or is no longer locked by you.');
          return;
        }
        capturedMarketItem = m;
        const isSellerOrder = Boolean(m.sellerUid);
        return stripUndefined({
          ...m,
          utrNumber,
          payerUpiId: payerUpiId || undefined,
          proofImageBase64: screenshot,
          paymentScreenshot: screenshot,
          hasProof: true,
          paymentSubmittedAt: now,
          buyerOrderId: orderId,
          status: isSellerOrder ? 'payment_submitted' : 'completed',
        });
      })
    );

    if (txError) throw txError;
    if (!marketTx.committed || !capturedMarketItem) {
      throw new Error('Order lock expired or is no longer locked by you.');
    }

    const marketItem = capturedMarketItem as MarketOrder;
    const isSellerOrder = Boolean(marketItem.sellerUid);
    const nextOrderStatus: OrderStatus = isSellerOrder ? 'payment_submitted' : 'pending';
    const orderCreatedAt = marketItem.claimedAt || now;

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
      hasProof: true,
      status: nextOrderStatus,
      createdAt: orderCreatedAt,
      paymentSubmittedAt: now,
      marketOrderId: input.marketOrderId,
      sellerUid: marketItem.sellerUid || undefined,
      sellerName: marketItem.sellerName || undefined,
      sellerOrderId: marketItem.sellerOrderId || undefined,
    });

    const updates: Record<string, unknown> = {
      [`orders/${orderId}`]: stripUndefinedDeep({
        orderId,
        ...orderBody,
        uidCreatedAt: makeCompositeSortKey(input.user.uid, orderCreatedAt),
      }),
    };

    if (marketItem.sellerOrderId) {
      const sSnap = await withRtdbTimeout(get(ref(db, `orders/${marketItem.sellerOrderId}`)));
      if (sSnap.exists()) {
        updates[`orders/${marketItem.sellerOrderId}/status`] = 'payment_submitted';
        updates[`orders/${marketItem.sellerOrderId}/utrNumber`] = utrNumber;
        updates[`orders/${marketItem.sellerOrderId}/proofImageBase64`] = screenshot;
        updates[`orders/${marketItem.sellerOrderId}/paymentScreenshot`] = screenshot;
        updates[`orders/${marketItem.sellerOrderId}/hasProof`] = true;
        updates[`orders/${marketItem.sellerOrderId}/paymentSubmittedAt`] = now;
        updates[`orders/${marketItem.sellerOrderId}/buyerUid`] = input.user.uid;
        updates[`orders/${marketItem.sellerOrderId}/buyerName`] = input.user.name;
        updates[`orders/${marketItem.sellerOrderId}/buyerOrderId`] = orderId;
      }
    }

    await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));

    const createdOrder: OrderRecord = { orderId, ...orderBody };
    const store = readLocalStore();
    store.orders[orderId] = orderBody;
    writeLocalStore(store);
    return createdOrder;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.WRITE, `marketOrders/${input.marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to submit payment proof.'));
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
  await waitForAuthReady();
  const db = getRealtimeDb();

  try {
    const marketRef = ref(db, `marketOrders/${input.marketOrderId}`);
    const preMarketSnap = await withRtdbTimeout(get(marketRef));
    if (!preMarketSnap.exists()) {
      throw new Error('Market order not found.');
    }
    let txError: Error | null = null;
    const marketTx = await withRtdbTimeout(
      runTransaction(marketRef, (current) => {
        if (current === null) return null;
        const m = current as MarketOrder;
        if (m.sellerUid !== input.sellerUid) {
          txError = new Error('Only the seller of this order can confirm and release funds.');
          return;
        }
        if (m.status !== 'payment_submitted') {
          txError = new Error('Only orders with submitted payment proof can be released.');
          return;
        }
        return {
          ...m,
          status: 'completed',
        };
      })
    );

    if (txError) throw txError;
    if (!marketTx.committed || !marketTx.snapshot.exists()) {
      throw new Error('Could not release market order.');
    }

    const marketItem = marketTx.snapshot.val() as Omit<MarketOrder, 'id'>;
    const amount = Number(marketItem.amount || 0);
    const exactTotalReturn = Number(marketItem.totalReturn ?? amount);
    const exactCommission = Number(marketItem.commissionAmount ?? 0);

    let sellerWallet = 0;
    let newSellerFrozenBalance = 0;
    let sellerErr: Error | null = null;

    const sellerRef = ref(db, `users/${input.sellerUid}`);
    const preSellerSnap = await withRtdbTimeout(get(sellerRef));
    if (!preSellerSnap.exists()) {
      throw new Error('Seller account not found.');
    }
    const sellerTx = await withRtdbTimeout(
      runTransaction(sellerRef, (current) => {
        if (current === null) return null;
        const sellerData = normalizeUserRecord(
          input.sellerUid,
          current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        sellerWallet = Math.round(Number(sellerData.walletBalance || 0) * 100) / 100;
        newSellerFrozenBalance =
          Math.round(Math.max(0, Number(sellerData.frozenBalance || 0) - amount) * 100) / 100;
        return {
          ...current,
          balance: sellerWallet,
          walletBalance: sellerWallet,
          frozenBalance: newSellerFrozenBalance,
        };
      })
    );
    if (sellerErr) throw sellerErr;
    if (!sellerTx.committed || !sellerTx.snapshot.exists()) {
      throw new Error('Unable to update seller escrow balance.');
    }

    let nextBuyerBal = exactTotalReturn;
    if (marketItem.claimedByUid) {
      const buyerRef = ref(db, `users/${marketItem.claimedByUid}`);
      const preBuyerSnap = await withRtdbTimeout(get(buyerRef));
      if (preBuyerSnap.exists()) {
        await withRtdbTimeout(
          runTransaction(buyerRef, (current) => {
            if (current === null) return null;
            const buyerData = normalizeUserRecord(
              marketItem.claimedByUid,
              current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
            );
            nextBuyerBal =
              Math.round((Number(buyerData.walletBalance || 0) + exactTotalReturn) * 100) / 100;
            const nextBuyerComm =
              Math.round((Number(buyerData.totalCommission || 0) + exactCommission) * 100) / 100;
            return {
              ...current,
              balance: nextBuyerBal,
              walletBalance: nextBuyerBal,
              totalCommission: nextBuyerComm,
              lastReleasedMarketOrderId: input.marketOrderId,
            };
          })
        );
      }
    }

    const updates: Record<string, unknown> = {};
    if (marketItem.sellerOrderId) {
      updates[`orders/${marketItem.sellerOrderId}/status`] = 'completed';
      updates[`orders/${marketItem.sellerOrderId}/approvedAt`] = now;
    }

    let buyerOrderTotalPayout = exactTotalReturn;
    if (marketItem.buyerOrderId) {
      const bSnap = await withRtdbTimeout(get(ref(db, `orders/${marketItem.buyerOrderId}`)));
      if (bSnap.exists()) {
        buyerOrderTotalPayout = Number(
          (bSnap.val() as OrderRecord).totalPayout ?? exactTotalReturn
        );
        updates[`orders/${marketItem.buyerOrderId}/status`] = 'completed';
        updates[`orders/${marketItem.buyerOrderId}/approvedAt`] = now;
      }
    }

    const targetOrderId = marketItem.buyerOrderId || input.marketOrderId;
    if (marketItem.claimedByUid) {
      const buyerTxId = generateId('TXN');
      const buyerLogId = generateId('TOK');
      const notifId = generateId('NTF');
      const buyerTxPayload = buildTransactionPayload(buyerTxId, {
        uid: marketItem.claimedByUid,
        type: 'buy_credit',
        title: `Buy Order Completed (+₹${buyerOrderTotalPayout.toLocaleString('en-IN')})`,
        message: `Seller verified payment & released ₹${buyerOrderTotalPayout.toLocaleString('en-IN')} to your wallet.`,
        status: 'approved',
        amount: buyerOrderTotalPayout,
        balanceAfter: nextBuyerBal,
        orderId: targetOrderId,
        createdAt: now,
      });
      updates[`transactions/${marketItem.claimedByUid}/${buyerTxId}`] = buyerTxPayload;
      updates[`recentActivity/${buyerTxId}`] = buyerTxPayload;
      updates[`tokenLogs/${buyerLogId}`] = {
        id: buyerLogId,
        uid: marketItem.claimedByUid,
        title: buyerTxPayload.title,
        amount: buyerOrderTotalPayout,
        createdAt: now,
        kind: 'buy_credit',
      };
      updates[`notifications/${marketItem.claimedByUid}/${notifId}`] = buildNotificationPayload(
        notifId,
        {
          uid: marketItem.claimedByUid,
          orderId: targetOrderId,
          orderKind: 'order',
          status: 'approved',
          title: 'Payment Verified & Funds Released!',
          message: `Seller verified your UTR and released ₹${buyerOrderTotalPayout.toLocaleString('en-IN')} to your wallet.`,
          amount: buyerOrderTotalPayout,
          read: false,
          createdAt: now,
        }
      );
    }

    const sellerTxId = generateId('TXN');
    const sellerTxPayload = buildTransactionPayload(sellerTxId, {
      uid: input.sellerUid,
      type: 'sell_release',
      title: `Sell Order ₹${amount.toLocaleString('en-IN')} Released`,
      message: `Verified buyer payment and released ₹${amount.toLocaleString('en-IN')} from reserved balance.`,
      status: 'approved',
      amount: 0,
      balanceAfter: sellerWallet,
      orderId: marketItem.sellerOrderId || input.marketOrderId,
      createdAt: now,
    });
    updates[`transactions/${input.sellerUid}/${sellerTxId}`] = sellerTxPayload;
    updates[`recentActivity/${sellerTxId}`] = sellerTxPayload;

    await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));

    const commissionOrderIds = Array.from(
      new Set([marketItem.buyerOrderId, marketItem.sellerOrderId].filter(Boolean) as string[])
    );
    for (const oid of commissionOrderIds) {
      await creditReferralCommissionsForOrderRtdb(db, oid, now);
    }

    const finalizedOrder: MarketOrder = {
      ...marketItem,
      id: input.marketOrderId,
      status: 'completed',
    };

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
      handleDatabaseError(err, OperationType.UPDATE, `marketOrders/${input.marketOrderId}`);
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
  const db = getRealtimeDb();
  const appealId = generateId('APL');

  try {
    const marketRef = ref(db, `marketOrders/${input.marketOrderId}`);
    const preSnap = await withRtdbTimeout(get(marketRef));
    if (!preSnap.exists()) {
      throw new Error('Order could not be found in market pool.');
    }
    let txErr: Error | null = null;
    let isSeller = false;
    let isBuyer = false;
    let capturedMarketItem: Omit<MarketOrder, 'id'> | null = null;

    const marketTx = await withRtdbTimeout(
      runTransaction(marketRef, (current) => {
        if (current === null) return null;
        const m = current as Omit<MarketOrder, 'id'>;
        if (
          m.status === 'completed' ||
          m.status === 'cancelled' ||
          m.status === 'cancelled_by_admin' ||
          m.status === 'under_appeal'
        ) {
          txErr = new Error('This order cannot be appealed in its current status.');
          return;
        }
        const buyerId = m.claimedByUid || '';
        const sellerId = m.sellerUid || '';
        isBuyer = buyerId === input.currentUser.uid;
        isSeller = Boolean(sellerId && sellerId === input.currentUser.uid);
        if (!isBuyer && !isSeller) {
          txErr = new Error('Only the buyer or seller of this order can file an appeal.');
          return;
        }
        capturedMarketItem = m;
        return {
          ...m,
          status: 'under_appeal',
          appealId,
        };
      })
    );

    if (txErr) throw txErr;
    if (!marketTx.committed || !capturedMarketItem) {
      throw new Error('Could not submit dispute.');
    }

    const marketItem = capturedMarketItem as Omit<MarketOrder, 'id'>;
    const buyerId = marketItem.claimedByUid || '';
    const sellerId = marketItem.sellerUid || '';
    const amount = Number(marketItem.amount || 0);

    if (isSeller) {
      await withRtdbTimeout(
        runTransaction(ref(db, `users/${input.currentUser.uid}`), (current) => {
          if (current === null) return null;
          const sellerData = normalizeUserRecord(
            input.currentUser.uid,
            current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
          );
          const currWallet = Math.round(Number(sellerData.walletBalance || 0) * 100) / 100;
          const currFrozen = Math.round(Number(sellerData.frozenBalance || 0) * 100) / 100;
          const currAppealHold = Math.round(Number(sellerData.appealHoldBalance || 0) * 100) / 100;
          const transferAmt = Math.min(currFrozen, amount);
          if (transferAmt <= 0) return current;
          return {
            ...current,
            balance: currWallet,
            walletBalance: currWallet,
            frozenBalance: Math.round((currFrozen - transferAmt) * 100) / 100,
            appealHoldBalance: Math.round((currAppealHold + transferAmt) * 100) / 100,
          };
        })
      );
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
      hasProof: Boolean(screenshotUrl),
      hasVideoProof: Boolean(videoProofUrl),
      reason,
      orderCreatedAt: Number(marketItem.claimedAt || marketItem.createdAt || now),
      paymentSubmittedAt: Number(marketItem.paymentSubmittedAt || now),
      appealCreatedAt: now,
      status: 'open',
    };

    const updates: Record<string, unknown> = {
      [`appeals/${appealId}`]: stripUndefinedDeep({ id: appealId, ...appealBody }),
    };

    const orderIdsToCheck = Array.from(
      new Set(
        [input.orderId, marketItem.buyerOrderId, marketItem.sellerOrderId].filter(
          (id): id is string => Boolean(id)
        )
      )
    );
    for (const oid of orderIdsToCheck) {
      const oSnap = await withRtdbTimeout(get(ref(db, `orders/${oid}`)));
      if (oSnap.exists()) {
        updates[`orders/${oid}/status`] = 'under_appeal';
        updates[`orders/${oid}/appealId`] = appealId;
      }
    }

    await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));

    const createdAppeal: AppealRecord = { id: appealId, ...appealBody };
    const store = readLocalStore();
    store.appeals[appealId] = appealBody;
    if (store.marketOrders[input.marketOrderId]) {
      store.marketOrders[input.marketOrderId].status = 'under_appeal';
      store.marketOrders[input.marketOrderId].appealId = appealId;
    }
    writeLocalStore(store);

    return createdAppeal;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.WRITE, `appeals/${appealId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to submit dispute.'));
  }
}

export function subscribeAdminAppealsRealtime(
  onAppeals: (items: AppealRecord[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  const db = getRealtimeDb();
  let disposed = false;

  const q = query(ref(db, 'appeals'), orderByChild('appealCreatedAt'), limitToLast(limitCount));
  const unsub = onValue(
    q,
    (snap) => {
      if (disposed) return;
      const list = snapshotEntries<Omit<AppealRecord, 'id'>>(snap)
        .map(({ id, data }) => ({
          ...data,
          id,
          appealCreatedAt: parseTimestampMs(data.appealCreatedAt),
        } as AppealRecord))
        .sort((a, b) => Number(b.appealCreatedAt || 0) - Number(a.appealCreatedAt || 0));

      const store = readLocalStore();
      for (const appeal of list) {
        const { id, ...rest } = appeal;
        store.appeals[id] = rest;
      }
      writeLocalStore(store);
      onAppeals(list.map(stripAppealProofForList));
    },
    (err) => {
      if (disposed) return;
      if (isPermissionDeniedError(err)) {
        console.warn('Optional RTDB node "appeals" is not readable for admin listener; using cached/empty list.');
        const store = readLocalStore();
        const fallback = Object.entries(store.appeals || {})
          .map(([id, a]) => stripAppealProofForList({ ...a, id }))
          .sort((a, b) => Number(b.appealCreatedAt || 0) - Number(a.appealCreatedAt || 0))
          .slice(0, limitCount);
        onAppeals(fallback);
        return;
      }
      console.warn('RTDB appeals listener error:', err);
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync appeals in real time.')));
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

export async function getAllAppeals(
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<AppealRecord[]> {
  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();
  try {
    const q = query(ref(db, 'appeals'), orderByChild('appealCreatedAt'), limitToLast(limitCount));
    const snap = await withRtdbTimeout(get(q));
    const list = snapshotEntries<Omit<AppealRecord, 'id'>>(snap)
      .map(({ id, data }) => ({
        ...data,
        id,
        appealCreatedAt: parseTimestampMs(data.appealCreatedAt),
      } as AppealRecord))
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
      console.warn('Optional RTDB node "appeals" is not readable; returning cached/empty list.');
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
  const db = getRealtimeDb();
  const q = query(
    ref(db, 'appeals'),
    orderByChild('appealCreatedAt'),
    endBefore(beforeAppealCreatedAt),
    limitToLast(pageSize)
  );
  const snap = await withRtdbTimeout(get(q));
  return snapshotEntries<Omit<AppealRecord, 'id'>>(snap)
    .map(({ id, data }) =>
      stripAppealProofForList({
        ...data,
        id,
        appealCreatedAt: parseTimestampMs(data.appealCreatedAt),
      } as AppealRecord)
    )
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
  const db = getRealtimeDb();

  let buyerOrderIdToCredit = '';

  try {
    const appealRef = ref(db, `appeals/${input.appealId}`);
    const preAppealSnap = await withRtdbTimeout(get(appealRef));
    if (!preAppealSnap.exists()) {
      throw new Error(`Appeal record not found at appeals/${input.appealId}.`);
    }
    let txErr: Error | null = null;
    const appealTx = await withRtdbTimeout(
      runTransaction(appealRef, (current) => {
        if (current === null) return null;
        if (current.status !== 'open') {
          txErr = new Error('This appeal has already been resolved.');
          return;
        }
        return stripUndefined({
          ...current,
          status: input.resolution,
          resolvedAt: now,
          resolutionNote: note || undefined,
        });
      })
    );
    if (txErr) throw txErr;
    if (!appealTx.committed || !appealTx.snapshot.exists()) {
      throw new Error('This appeal has already been resolved.');
    }

    const appeal = appealTx.snapshot.val() as Omit<AppealRecord, 'id'>;
    const marketSnap = appeal.marketOrderId
      ? await withRtdbTimeout(get(ref(db, `marketOrders/${appeal.marketOrderId}`)))
      : null;
    const marketItem = marketSnap?.exists()
      ? (marketSnap.val() as Omit<MarketOrder, 'id'>)
      : null;

    const heldAmount = Number(appeal.amount || 0);
    const isEscrowDispute = Boolean(
      marketItem &&
        (marketItem.status === 'under_appeal' || marketItem.appealId === input.appealId)
    );

    const updates: Record<string, unknown> = {};

    if (isEscrowDispute && appeal.sellerId) {
      let nextSellerBal = 0;
      const sellerRef = ref(db, `users/${appeal.sellerId}`);
      const preSellerSnap = await withRtdbTimeout(get(sellerRef));
      const sellerTx = preSellerSnap.exists()
        ? await withRtdbTimeout(
            runTransaction(sellerRef, (current) => {
              if (current === null) return null;
              const sellerData = normalizeUserRecord(
                appeal.sellerId,
                current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
              );
              const currAppealHold = Number(sellerData.appealHoldBalance || 0);
              const currFrozen = Number(sellerData.frozenBalance || 0);
              const deductFromAppeal = Math.min(currAppealHold, heldAmount);
              const remainingToDeduct = heldAmount - deductFromAppeal;
              const nextAppealHold =
                Math.round(Math.max(0, currAppealHold - deductFromAppeal) * 100) / 100;
              const nextFrozen =
                Math.round(Math.max(0, currFrozen - remainingToDeduct) * 100) / 100;

              if (input.resolution === 'resolved_seller') {
                nextSellerBal =
                  Math.round((Number(sellerData.walletBalance || 0) + heldAmount) * 100) / 100;
                return {
                  ...current,
                  balance: nextSellerBal,
                  walletBalance: nextSellerBal,
                  appealHoldBalance: nextAppealHold,
                  frozenBalance: nextFrozen,
                };
              }
              return {
                ...current,
                appealHoldBalance: nextAppealHold,
                frozenBalance: nextFrozen,
              };
            })
          )
        : { committed: false, snapshot: null };
      if (sellerTx.committed && input.resolution === 'resolved_seller') {
        const sTxId = generateId('TXN');
        const sTxPayload = buildTransactionPayload(sTxId, {
          uid: appeal.sellerId,
          type: 'sell_refund',
          title: `Appeal Resolved: Escrow Refunded (+₹${heldAmount.toLocaleString('en-IN')})`,
          message: `Dispute resolved in seller favor; ₹${heldAmount.toLocaleString('en-IN')} refunded to wallet.`,
          status: 'approved',
          amount: heldAmount,
          balanceAfter: nextSellerBal,
          orderId: marketItem?.sellerOrderId || appeal.orderId,
          createdAt: now,
        });
        updates[`transactions/${appeal.sellerId}/${sTxId}`] = sTxPayload;
        updates[`recentActivity/${sTxId}`] = sTxPayload;
      }
    }

    if (input.resolution === 'resolved_buyer' && appeal.buyerId) {
      const buyerCredit = Number(appeal.totalReturn || heldAmount);
      let nextBuyerBal = 0;
      const buyerRef = ref(db, `users/${appeal.buyerId}`);
      const preBuyerSnap = await withRtdbTimeout(get(buyerRef));
      const buyerTx = preBuyerSnap.exists()
        ? await withRtdbTimeout(
            runTransaction(buyerRef, (current) => {
              if (current === null) return null;
          const buyerData = normalizeUserRecord(
            appeal.buyerId,
            current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
          );
          nextBuyerBal =
            Math.round((Number(buyerData.walletBalance || 0) + buyerCredit) * 100) / 100;
          const nextBuyerComm =
            Math.round(
              (Number(buyerData.totalCommission || 0) + Number(appeal.commissionAmount || 0)) * 100
            ) / 100;
              return {
                ...current,
                balance: nextBuyerBal,
                walletBalance: nextBuyerBal,
                totalCommission: nextBuyerComm,
              };
            })
          )
        : { committed: false, snapshot: null };
      if (buyerTx.committed) {
        const bTxId = generateId('TXN');
        const bLogId = generateId('TOK');
        const bTxPayload = buildTransactionPayload(bTxId, {
          uid: appeal.buyerId,
          type: 'buy_credit',
          title: `Appeal Resolved in Your Favor (+₹${buyerCredit.toLocaleString('en-IN')})`,
          message: `Dispute resolved in buyer favor; ₹${buyerCredit.toLocaleString('en-IN')} credited to wallet.`,
          status: 'approved',
          amount: buyerCredit,
          balanceAfter: nextBuyerBal,
          orderId: marketItem?.buyerOrderId || appeal.orderId,
          createdAt: now,
        });
        updates[`transactions/${appeal.buyerId}/${bTxId}`] = bTxPayload;
        updates[`recentActivity/${bTxId}`] = bTxPayload;
        updates[`tokenLogs/${bLogId}`] = {
          id: bLogId,
          uid: appeal.buyerId,
          title: bTxPayload.title,
          amount: buyerCredit,
          createdAt: now,
          kind: 'buy_credit',
        };
      }
    }

    if (isEscrowDispute && appeal.marketOrderId && marketItem) {
      if (input.resolution === 'resolved_buyer') {
        updates[`marketOrders/${appeal.marketOrderId}/status`] = 'completed';
      } else if (appeal.sellerId) {
        updates[`marketOrders/${appeal.marketOrderId}/status`] = 'cancelled';
      } else {
        updates[`marketOrders/${appeal.marketOrderId}/status`] = 'available';
        updates[`marketOrders/${appeal.marketOrderId}/claimedByUid`] = '';
        updates[`marketOrders/${appeal.marketOrderId}/claimedByName`] = '';
        updates[`marketOrders/${appeal.marketOrderId}/buyerId`] = '';
        updates[`marketOrders/${appeal.marketOrderId}/lockedBy`] = '';
        updates[`marketOrders/${appeal.marketOrderId}/claimedAt`] = 0;
        updates[`marketOrders/${appeal.marketOrderId}/lockedAt`] = 0;
        updates[`marketOrders/${appeal.marketOrderId}/expiresAt`] = 0;
        updates[`marketOrders/${appeal.marketOrderId}/appealId`] = '';
      }
    }

    const nextOrderStatus: OrderStatus =
      input.resolution === 'resolved_buyer' ? 'completed' : 'rejected';
    const orderIds = Array.from(
      new Set(
        [appeal.orderId, marketItem?.buyerOrderId, marketItem?.sellerOrderId].filter(
          (id): id is string => Boolean(id)
        )
      )
    );
    for (const oid of orderIds) {
      const oSnap = await withRtdbTimeout(get(ref(db, `orders/${oid}`)));
      if (oSnap.exists()) {
        updates[`orders/${oid}/status`] = nextOrderStatus;
        updates[`orders/${oid}/appealStatus`] = input.resolution;
        if (input.resolution === 'resolved_buyer') {
          updates[`orders/${oid}/approvedAt`] = now;
        } else {
          updates[`orders/${oid}/rejectedAt`] = now;
        }
      }
    }

    if (input.resolution === 'resolved_buyer') {
      buyerOrderIdToCredit = marketItem?.buyerOrderId || appeal.orderId;
    }

    if (Object.keys(updates).length > 0) {
      await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));
    }

    if (input.resolution === 'resolved_buyer') {
      const idsToCredit = Array.from(
        new Set(
          [marketItem?.buyerOrderId, marketItem?.sellerOrderId, appeal.orderId, buyerOrderIdToCredit].filter(
            (id): id is string => Boolean(id)
          )
        )
      );
      for (const oid of idsToCredit) {
        await creditReferralCommissionsForOrderRtdb(db, oid, now);
      }
    }
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `appeals/${input.appealId}`);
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
  const db = getRealtimeDb();
  const existingOrders = await getUserOrders(user.uid);
  const now = Date.now();

  try {
    let marketItem: Omit<MarketOrder, 'id'> | undefined = fallbackOrder;
    const marketRef = ref(db, `marketOrders/${marketOrderId}`);
    const snap = await withRtdbTimeout(get(marketRef));
    if (snap.exists()) {
      marketItem = snap.val() as Omit<MarketOrder, 'id'>;
    }

    if (marketItem && hasMarketOrderProof(marketItem)) {
      throw new Error('Payment proof has already been submitted for this order.');
    }

    const claimOwnerUid =
      marketItem?.claimedByUid || marketItem?.buyerId || marketItem?.lockedBy || '';
    const claimTs = Number(
      (snap.exists() && claimOwnerUid === user.uid
        ? marketItem?.lockedAt || marketItem?.claimedAt
        : undefined) ||
        fallbackOrder?.lockedAt ||
        fallbackOrder?.claimedAt ||
        0
    );

    const expOrderId = buildExpiredOrderId(marketOrderId, user.uid, claimTs);
    const alreadyRecorded = existingOrders.find(
      (o) =>
        o.orderId === expOrderId ||
        (o.marketOrderId === marketOrderId &&
          (claimTs ? o.marketClaimedAt === claimTs : isExpiredOrderStatus(o.status)))
    );

    // STEP 1: Save buyer's expired_locked Order History record BEFORE resetting market order back to available.
    let savedOrder: OrderRecord | null = alreadyRecorded || null;
    if (!savedOrder) {
      if (!marketItem) {
        throw new Error('Market order not found.');
      }
      const expRef = ref(db, `orders/${expOrderId}`);
      const existingExpSnap = await withRtdbTimeout(get(expRef));
      if (existingExpSnap.exists()) {
        const existingVal = existingExpSnap.val() as Omit<OrderRecord, 'orderId'>;
        savedOrder = { orderId: expOrderId, ...existingVal };
      } else {
        const effectiveLockedAt = claimTs || now;
        const effectiveExpiresAt = Number(
          marketItem.expiresAt || effectiveLockedAt + CLAIM_EXPIRY_MS
        );

        const orderBody: Omit<OrderRecord, 'orderId'> = stripUndefined({
          uid: user.uid,
          expiredForUserId: user.uid,
          userName: user.name,
          userMobile: user.mobile,
          type: 'BUY',
          amount: marketItem.amount,
          commissionRate: marketItem.commissionRate,
          commissionAmount: marketItem.commissionAmount,
          totalPayout: marketItem.totalReturn,
          utrNumber: '',
          proofImageBase64: '',
          status: 'expired_locked',
          createdAt: now,
          marketOrderId,
          marketClaimedAt: effectiveLockedAt,
          lockedAt: effectiveLockedAt,
          expiresAt: effectiveExpiresAt,
          sellerUid: marketItem.sellerUid || undefined,
          sellerName: marketItem.sellerName || undefined,
          sellerOrderId: marketItem.sellerOrderId || undefined,
          rejectionReason: 'Failed - Time Expired (10 minutes limit reached)',
        });

        await withRtdbTimeout(
          set(
            expRef,
            stripUndefinedDeep({
              orderId: expOrderId,
              ...orderBody,
              uidCreatedAt: makeCompositeSortKey(user.uid, now),
            })
          )
        );
        savedOrder = { orderId: expOrderId, ...orderBody };
      }
    }

    // STEP 2: Reset the expired market order back to available/active and clear lockedBy & lockedAt.
    if (
      snap.exists() &&
      marketItem &&
      isLockedMarketStatus(marketItem.status) &&
      !hasMarketOrderProof(marketItem)
    ) {
      await withRtdbTimeout(
        runTransaction(marketRef, (current) => {
          if (current === null) return null;
          const m = current as Omit<MarketOrder, 'id'>;
          if (!isLockedMarketStatus(m.status) || hasMarketOrderProof(m)) return current;
          const ownerUid = m.claimedByUid || m.buyerId || m.lockedBy || '';
          const sameBuyer = ownerUid === user.uid;
          if (!sameBuyer && !isMarketOrderLockExpired(m, now)) return current;
          return {
            ...m,
            status: m.sellerUid ? 'active' : 'available',
            claimedByUid: '',
            claimedByName: '',
            buyerId: '',
            lockedBy: null,
            claimedAt: 0,
            lockedAt: null,
            expiresAt: null,
            expiredForUserId: ownerUid || user.uid,
          };
        })
      );
    }

    return savedOrder;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.WRITE, `marketOrders/${marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to expire claimed order.'));
  }
}

export async function cleanupExpiredMarketOrders(
  currentUser?: UserRecord | null,
  marketOrdersSnapshot?: MarketOrder[]
): Promise<boolean> {
  try {
    await waitForAuthReady();
    const db = getRealtimeDb();
    const all = Array.isArray(marketOrdersSnapshot)
      ? marketOrdersSnapshot
      : await getAllMarketOrders();
    const now = Date.now();
    let releasedAny = false;

    for (const item of all) {
      if (!isLockedMarketStatus(item.status)) continue;
      if (hasMarketOrderProof(item)) continue;
      if (!isMarketOrderLockExpired(item, now)) continue;

      const previousBuyerId = item.claimedByUid || item.buyerId || item.lockedBy || '';
      const previousBuyerName = item.claimedByName || 'User';

      if (currentUser && previousBuyerId === currentUser.uid) {
        const res = await expireClaimedMarketOrder(item.id, currentUser, item).catch(() => null);
        if (res) releasedAny = true;
        continue;
      }

      const marketRef = ref(db, `marketOrders/${item.id}`);
      const preSnap = await withRtdbTimeout(get(marketRef)).catch(() => null);
      if (!preSnap || !preSnap.exists()) continue;

      const latestMarket = preSnap.val() as Omit<MarketOrder, 'id'>;
      if (!isLockedMarketStatus(latestMarket.status)) continue;
      if (hasMarketOrderProof(latestMarket)) continue;
      if (!isMarketOrderLockExpired(latestMarket, now)) continue;

      const capturedPrevBuyerId =
        latestMarket.claimedByUid || latestMarket.buyerId || latestMarket.lockedBy || previousBuyerId;
      const capturedPrevBuyerName = latestMarket.claimedByName || previousBuyerName;
      const capturedClaimTs = Number(latestMarket.lockedAt || latestMarket.claimedAt || item.lockedAt || item.claimedAt || 0);
      const capturedExpiresAt = Number(latestMarket.expiresAt || item.expiresAt || 0);

      // STEP 1: Save buyer's expired_locked Order History record BEFORE resetting the market order.
      if (capturedPrevBuyerId) {
        const effectiveLockedAt = capturedClaimTs || now;
        const effectiveExpiresAt = capturedExpiresAt || effectiveLockedAt + CLAIM_EXPIRY_MS;
        const expOrderId = buildExpiredOrderId(item.id, capturedPrevBuyerId, capturedClaimTs);
        const expRef = ref(db, `orders/${expOrderId}`);
        const expSnap = await withRtdbTimeout(get(expRef)).catch(() => null);
        if (expSnap && !expSnap.exists()) {
          const orderBody: Omit<OrderRecord, 'orderId'> = stripUndefined({
            uid: capturedPrevBuyerId,
            expiredForUserId: capturedPrevBuyerId,
            userName: capturedPrevBuyerName,
            userMobile: '',
            type: 'BUY',
            amount: latestMarket.amount,
            commissionRate: latestMarket.commissionRate,
            commissionAmount: latestMarket.commissionAmount,
            totalPayout: latestMarket.totalReturn,
            utrNumber: '',
            proofImageBase64: '',
            status: 'expired_locked',
            createdAt: now,
            marketOrderId: item.id,
            marketClaimedAt: effectiveLockedAt,
            lockedAt: effectiveLockedAt,
            expiresAt: effectiveExpiresAt,
            sellerUid: latestMarket.sellerUid || undefined,
            sellerName: latestMarket.sellerName || undefined,
            sellerOrderId: latestMarket.sellerOrderId || undefined,
            rejectionReason: 'Failed - Time Expired (10 minutes limit reached)',
          });
          await withRtdbTimeout(
            set(
              expRef,
              stripUndefinedDeep({
                orderId: expOrderId,
                ...orderBody,
                uidCreatedAt: makeCompositeSortKey(capturedPrevBuyerId, now),
              })
            )
          ).catch(() => {});
        }
      }

      // STEP 2: Reset the market order back to available/active and clear lockedBy & lockedAt.
      const txRes = await withRtdbTimeout(
        runTransaction(marketRef, (current) => {
          if (current === null) return null;
          const m = current as Omit<MarketOrder, 'id'>;
          if (!isLockedMarketStatus(m.status)) return current;
          if (hasMarketOrderProof(m)) return current;
          if (!isMarketOrderLockExpired(m, now)) return current;

          const ownerUid = m.claimedByUid || m.buyerId || m.lockedBy || capturedPrevBuyerId;
          return {
            ...m,
            status: m.sellerUid ? 'active' : 'available',
            claimedByUid: '',
            claimedByName: '',
            buyerId: '',
            lockedBy: null,
            claimedAt: 0,
            lockedAt: null,
            expiresAt: null,
            expiredForUserId: ownerUid,
          };
        })
      ).catch(() => null);

      if (txRes?.committed) {
        releasedAny = true;
      }
    }

    return releasedAny;
  } catch (err) {
    console.warn('cleanupExpiredMarketOrders error:', err);
    return false;
  }
}

export async function submitExpiredOrderAppeal(input: {
  orderId: string;
  marketOrderId?: string;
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
  if (!/^\d{12}$/.test(utrNumber)) {
    throw new Error('Please enter a valid 12-digit numeric UTR number.');
  }
  if (!screenshot || !isValidSafeImageUrl(screenshot)) {
    throw new Error('Please upload a payment screenshot for admin review.');
  }
  if (screenshot.length > 890000) {
    throw new Error('Payment screenshot is too large. Please upload a smaller image.');
  }

  await waitForAuthReady();
  const db = getRealtimeDb();
  const now = Date.now();
  const appealId = generateId('APL');

  try {
    const orderRef = ref(db, `orders/${input.orderId}`);
    const preSnap = await withRtdbTimeout(get(orderRef));
    let updatedOrder: OrderRecord | null = null;

    if (!preSnap.exists()) {
      const targetMarketId = input.marketOrderId || '';
      if (!targetMarketId) {
        throw new Error('Order not found.');
      }
      const mSnap = await withRtdbTimeout(get(ref(db, `marketOrders/${targetMarketId}`)));
      if (!mSnap.exists()) {
        throw new Error('Order not found.');
      }
      const mVal = mSnap.val() as Omit<MarketOrder, 'id'>;
      const newOrderBody: Omit<OrderRecord, 'orderId'> = stripUndefined({
        uid: input.user.uid,
        expiredForUserId: input.user.uid,
        userName: input.user.name,
        userMobile: input.user.mobile,
        type: 'BUY',
        amount: mVal.amount,
        commissionRate: mVal.commissionRate,
        commissionAmount: mVal.commissionAmount,
        totalPayout: mVal.totalReturn,
        utrNumber: utrNumber || '',
        proofImageBase64: screenshot || '',
        paymentScreenshot: screenshot || undefined,
        hasProof: Boolean(screenshot),
        isLateSubmission: Boolean(screenshot),
        lateSubmittedAt: screenshot ? now : undefined,
        status: 'under_appeal',
        appealStatus: 'pending',
        appealReason: reason,
        appealProof: screenshot || '',
        appealedAt: now,
        appealId,
        createdAt: now,
        marketOrderId: targetMarketId,
        sellerUid: mVal.sellerUid || undefined,
        sellerName: mVal.sellerName || undefined,
        sellerOrderId: mVal.sellerOrderId || undefined,
      });
      await withRtdbTimeout(
        set(
          orderRef,
          stripUndefinedDeep({
            orderId: input.orderId,
            ...newOrderBody,
            uidCreatedAt: makeCompositeSortKey(input.user.uid, now),
          })
        )
      );
      updatedOrder = { orderId: input.orderId, ...newOrderBody };
    } else {
      let txErr: Error | null = null;
      const orderTx = await withRtdbTimeout(
        runTransaction(orderRef, (current) => {
          if (current === null) return null;
          const existing = current as Omit<OrderRecord, 'orderId'>;
          if (
            existing.uid !== input.user.uid &&
            existing.expiredForUserId !== input.user.uid
          ) {
            txErr = new Error('Unauthorized order access.');
            return;
          }

          const nextUtr = utrNumber || existing.utrNumber || '';
          const nextProof =
            screenshot || existing.proofImageBase64 || existing.paymentScreenshot || '';

          const patch: Partial<OrderRecord> = {
            status: 'under_appeal',
            appealStatus: 'pending',
            appealReason: reason,
            appealProof: nextProof,
            appealedAt: now,
            appealId,
            expiredForUserId: existing.expiredForUserId || input.user.uid,
          };
          if (nextUtr) patch.utrNumber = nextUtr;
          if (nextProof) {
            patch.proofImageBase64 = nextProof;
            patch.paymentScreenshot = nextProof;
            patch.hasProof = true;
            patch.isLateSubmission = true;
            patch.lateSubmittedAt = now;
          }

          const nextVal = stripUndefined({
            ...existing,
            ...patch,
          });
          updatedOrder = {
            orderId: input.orderId,
            ...nextVal,
          };
          return nextVal;
        })
      );

      if (txErr) throw txErr;
      if (!orderTx.committed || !updatedOrder) {
        throw new Error('Could not submit appeal.');
      }
    }

    const finalOrder: OrderRecord = updatedOrder;
    const marketOrderIdToLock = finalOrder.marketOrderId || input.marketOrderId || '';

    // Re-lock the underlying market order as 'under_appeal' so no other buyer can claim it while Admin reviews.
    let reLockConflict = false;
    if (marketOrderIdToLock) {
      const marketRef = ref(db, `marketOrders/${marketOrderIdToLock}`);
      const mPreSnap = await withRtdbTimeout(get(marketRef)).catch(() => null);
      if (mPreSnap && mPreSnap.exists()) {
        await withRtdbTimeout(
          runTransaction(marketRef, (current) => {
            if (current === null) return null;
            const m = current as MarketOrder;
            const ownerUid = m.claimedByUid || m.buyerId || m.lockedBy || '';
            const ownedByOther = Boolean(ownerUid && ownerUid !== input.user.uid);
            const terminalStatus =
              m.status === 'completed' ||
              m.status === 'cancelled' ||
              m.status === 'cancelled_by_admin';
            const activeOtherBuyer =
              ownedByOther &&
              (m.status === 'locked' ||
                m.status === 'pending_payment' ||
                m.status === 'claimed' ||
                m.status === 'payment_submitted' ||
                m.status === 'under_appeal');

            if (terminalStatus || activeOtherBuyer) {
              reLockConflict = true;
              return current;
            }

            return stripUndefined({
              ...m,
              status: 'under_appeal',
              appealId,
              claimedByUid: input.user.uid,
              claimedByName: input.user.name,
              buyerId: input.user.uid,
              lockedBy: input.user.uid,
              expiredForUserId: input.user.uid,
              buyerOrderId: input.orderId,
              utrNumber: finalOrder.utrNumber || m.utrNumber || '',
              hasProof: Boolean(finalOrder.appealProof || m.hasProof),
              proofImageBase64: finalOrder.appealProof || m.proofImageBase64 || '',
              paymentScreenshot: finalOrder.appealProof || m.paymentScreenshot || '',
              paymentSubmittedAt: now,
              lockedAt: now,
              expiresAt: 0,
            });
          })
        ).catch(() => {});
      }
    }

    const appealReasonText = reLockConflict
      ? `${reason} [Note: Market order was already claimed/completed by another user after expiry.]`
      : reason;

    const appealBody: Omit<AppealRecord, 'id'> = {
      orderId: input.orderId,
      marketOrderId: marketOrderIdToLock || input.orderId,
      buyerId: input.user.uid,
      buyerName: input.user.name,
      buyerMobile: input.user.mobile,
      sellerId: finalOrder.sellerUid || '',
      sellerName: finalOrder.sellerName || '',
      sellerMobile: '',
      filedByUid: input.user.uid,
      filedByRole: 'buyer',
      amount: Number(finalOrder.amount || 0),
      commissionAmount: Number(finalOrder.commissionAmount || 0),
      totalReturn: Number(finalOrder.totalPayout || finalOrder.amount),
      bankName,
      utrNumber: finalOrder.utrNumber || 'NONE_SUBMITTED',
      screenshotUrl: finalOrder.appealProof || '',
      videoProofUrl: '',
      hasProof: Boolean(finalOrder.appealProof),
      hasVideoProof: false,
      reason: appealReasonText,
      orderCreatedAt: Number(finalOrder.createdAt || now),
      paymentSubmittedAt: now,
      appealCreatedAt: now,
      status: 'open',
    };

    await withRtdbTimeout(
      set(ref(db, `appeals/${appealId}`), stripUndefinedDeep({ id: appealId, ...appealBody }))
    );

    const store = readLocalStore();
    const { orderId: _oid, ...rest } = finalOrder;
    void _oid;
    store.orders[input.orderId] = rest;
    store.appeals[appealId] = appealBody;
    writeLocalStore(store);

    return finalOrder;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `orders/${input.orderId}`);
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
  const db = getRealtimeDb();
  const lateSubmittedAt = Date.now();

  try {
    const orderRef = ref(db, `orders/${input.orderId}`);
    const preSnap = await withRtdbTimeout(get(orderRef));
    if (!preSnap.exists()) {
      throw new Error('Order not found.');
    }
    let txErr: Error | null = null;
    let updatedOrder: OrderRecord | null = null;

    const orderTx = await withRtdbTimeout(
      runTransaction(orderRef, (current) => {
        if (current === null) return null;
        const existing = current as Omit<OrderRecord, 'orderId'>;
        if (existing.uid !== input.uid) {
          txErr = new Error('Unauthorized order access.');
          return;
        }
        if (!isExpiredOrderStatus(existing.status)) {
          txErr = new Error('Only expired orders can use late proof submission.');
          return;
        }
        const nextVal: Omit<OrderRecord, 'orderId'> = {
          ...existing,
          utrNumber,
          proofImageBase64: screenshot,
          paymentScreenshot: screenshot,
          hasProof: true,
          status: 'pending',
          isLateSubmission: true,
          lateSubmittedAt,
        };
        updatedOrder = {
          orderId: input.orderId,
          ...nextVal,
        };
        return nextVal;
      })
    );

    if (txErr) throw txErr;
    if (!orderTx.committed || !updatedOrder) {
      throw new Error('Order not found.');
    }
    return updatedOrder;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `orders/${input.orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to submit late payment proof.'));
  }
}

export async function cancelOwnSellOrder(input: {
  marketOrderId: string;
  sellerUid: string;
}): Promise<{ newWalletBalance: number; newFrozenBalance: number }> {
  await waitForAuthReady();
  const db = getRealtimeDb();
  const now = Date.now();
  const txId = generateId('TXN');
  let newWalletBalance = 0;
  let newFrozenBalance = 0;

  try {
    const marketRef = ref(db, `marketOrders/${input.marketOrderId}`);
    const preMarketSnap = await withRtdbTimeout(get(marketRef));
    if (!preMarketSnap.exists()) {
      throw new Error('Market order not found.');
    }
    let txErr: Error | null = null;
    const marketTx = await withRtdbTimeout(
      runTransaction(marketRef, (current) => {
        if (current === null) return null;
        const m = current as Omit<MarketOrder, 'id'>;
        if (m.sellerUid !== input.sellerUid) {
          txErr = new Error('You can only cancel your own sell orders.');
          return;
        }
        if (!isActiveMarketStatus(m.status)) {
          txErr = new Error(
            'Cannot cancel this order because a buyer has already locked or paid for it.'
          );
          return;
        }
        return {
          ...m,
          status: 'cancelled',
        };
      })
    );
    if (txErr) throw txErr;
    if (!marketTx.committed || !marketTx.snapshot.exists()) {
      throw new Error('Could not cancel sell order.');
    }

    const marketItem = marketTx.snapshot.val() as Omit<MarketOrder, 'id'>;
    const amount = Math.round(Number(marketItem.amount || 0) * 100) / 100;

    let sellerErr: Error | null = null;
    const sellerRef = ref(db, `users/${input.sellerUid}`);
    const preSellerSnap = await withRtdbTimeout(get(sellerRef));
    if (!preSellerSnap.exists()) {
      throw new Error('Seller account not found.');
    }
    const sellerTx = await withRtdbTimeout(
      runTransaction(sellerRef, (current) => {
        if (current === null) return null;
        const sellerData = normalizeUserRecord(
          input.sellerUid,
          current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        const currentWallet = Number(sellerData.walletBalance || 0);
        const currentFrozen = Number(sellerData.frozenBalance || 0);
        const totalHeldPool = currentWallet + currentFrozen;
        newFrozenBalance = Math.round(Math.max(0, currentFrozen - amount) * 100) / 100;
        newWalletBalance = Math.round((totalHeldPool - newFrozenBalance) * 100) / 100;
        return {
          ...current,
          balance: newWalletBalance,
          walletBalance: newWalletBalance,
          frozenBalance: newFrozenBalance,
        };
      })
    );
    if (sellerErr) throw sellerErr;
    if (!sellerTx.committed || !sellerTx.snapshot.exists()) {
      throw new Error('Could not refund seller wallet.');
    }

    const updates: Record<string, unknown> = {};
    if (marketItem.sellerOrderId) {
      updates[`orders/${marketItem.sellerOrderId}/status`] = 'cancelled';
    }
    const txPayload = buildTransactionPayload(txId, {
      uid: input.sellerUid,
      type: 'sell_refund',
      title: `Sell Order Cancelled & Refunded (+₹${amount.toLocaleString('en-IN')})`,
      amount,
      balanceAfter: newWalletBalance,
      orderId: marketItem.sellerOrderId || input.marketOrderId,
      createdAt: now,
    });
    updates[`transactions/${input.sellerUid}/${txId}`] = txPayload;
    updates[`recentActivity/${txId}`] = txPayload;

    await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));
    return { newWalletBalance, newFrozenBalance };
  } catch (err) {
    console.error(`RTDB cancelOwnSellOrder error at marketOrders/${input.marketOrderId}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `marketOrders/${input.marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Could not cancel sell order.'));
  }
}

export async function adminReleaseMarketOrder(marketOrderId: string): Promise<{
  creditedBuyerName?: string;
  creditedAmount: number;
}> {
  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();
  const now = Date.now();
  let creditedBuyerName: string | undefined;
  let creditedAmount = 0;
  let buyerOrderIdToCredit = '';

  try {
    const marketRef = ref(db, `marketOrders/${marketOrderId}`);
    const preMarketSnap = await withRtdbTimeout(get(marketRef));
    if (!preMarketSnap.exists()) {
      throw new Error(`Market order not found at marketOrders/${marketOrderId}.`);
    }

    let txErr: Error | null = null;
    const marketTx = await withRtdbTimeout(
      runTransaction(marketRef, (current) => {
        if (current === null) return null;
        const m = current as Omit<MarketOrder, 'id'>;
        if (m.status === 'completed') {
          txErr = new Error('This market order is already completed.');
          return;
        }
        if (m.status === 'cancelled' || m.status === 'cancelled_by_admin') {
          txErr = new Error('Cancelled market orders cannot be released.');
          return;
        }
        if (
          m.status !== 'payment_submitted' &&
          !isLockedMarketStatus(m.status) &&
          m.status !== 'under_appeal'
        ) {
          txErr = new Error('Only locked, paid, or appealed market orders can be released.');
          return;
        }
        return {
          ...m,
          status: 'completed',
        };
      })
    );
    if (txErr) throw txErr;
    if (!marketTx.committed || !marketTx.snapshot.exists()) {
      throw new Error(`Could not release market order at marketOrders/${marketOrderId}.`);
    }

    const marketItem = marketTx.snapshot.val() as Omit<MarketOrder, 'id'>;
    const amount = Math.round(Number(marketItem.amount || 0) * 100) / 100;
    const totalReturn = Math.round(Number(marketItem.totalReturn ?? amount) * 100) / 100;
    const commissionAmt = Math.round(Number(marketItem.commissionAmount ?? 0) * 100) / 100;
    const updates: Record<string, unknown> = {};

    if (marketItem.sellerUid) {
      const sellerRef = ref(db, `users/${marketItem.sellerUid}`);
      const preSellerSnap = await withRtdbTimeout(get(sellerRef));
      if (preSellerSnap.exists()) {
        await withRtdbTimeout(
          runTransaction(sellerRef, (current) => {
            if (current === null) return null;
            const sellerData = normalizeUserRecord(
              marketItem.sellerUid!,
              current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
            );
            const decFrozen = Math.min(Number(sellerData.frozenBalance || 0), amount);
            const decAppeal = Math.min(
              Number(sellerData.appealHoldBalance || 0),
              Math.max(0, amount - decFrozen)
            );
            return {
              ...current,
              frozenBalance:
                Math.round(Math.max(0, Number(sellerData.frozenBalance || 0) - decFrozen) * 100) /
                100,
              appealHoldBalance:
                Math.round(Math.max(0, Number(sellerData.appealHoldBalance || 0) - decAppeal) * 100) /
                100,
            };
          })
        );

        const sTxId = generateId('TXN');
        const sNotifId = generateId('NTF');
        const sMsg = `Market Order ₹${amount.toLocaleString('en-IN')} Released & Completed by Admin.`;
        const sPayload = buildTransactionPayload(sTxId, {
          uid: marketItem.sellerUid,
          type: 'sell_release',
          title: `Sell Order ₹${amount.toLocaleString('en-IN')} Released`,
          message: sMsg,
          status: 'approved',
          amount: 0,
          balanceAfter: Number(
            normalizeUserRecord(
              marketItem.sellerUid,
              preSellerSnap.val() as Partial<Omit<UserRecord, 'uid'>> & {
                phone?: unknown;
                balance?: unknown;
              }
            ).walletBalance || 0
          ),
          orderId: marketItem.sellerOrderId || marketOrderId,
          createdAt: now,
        });
        updates[`transactions/${marketItem.sellerUid}/${sTxId}`] = sPayload;
        updates[`recentActivity/${sTxId}`] = sPayload;
        updates[`notifications/${marketItem.sellerUid}/${sNotifId}`] = buildNotificationPayload(
          sNotifId,
          {
            uid: marketItem.sellerUid,
            orderId: marketItem.sellerOrderId || marketOrderId,
            orderKind: 'order',
            status: 'approved',
            title: 'Order Released & Completed',
            message: sMsg,
            amount,
            read: false,
            createdAt: now,
          }
        );
      }
    }

    if (marketItem.claimedByUid) {
      const buyerRef = ref(db, `users/${marketItem.claimedByUid}`);
      const preBuyerSnap = await withRtdbTimeout(get(buyerRef));
      if (preBuyerSnap.exists()) {
        let nextBuyerBal = 0;
        const buyerTx = await withRtdbTimeout(
          runTransaction(buyerRef, (current) => {
            if (current === null) return null;
            const buyerData = normalizeUserRecord(
              marketItem.claimedByUid,
              current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
            );
            creditedBuyerName = marketItem.claimedByName || buyerData.name;
            nextBuyerBal =
              Math.round((Number(buyerData.walletBalance || 0) + totalReturn) * 100) / 100;
            const nextBuyerComm =
              Math.round((Number(buyerData.totalCommission || 0) + commissionAmt) * 100) / 100;
            return {
              ...current,
              balance: nextBuyerBal,
              walletBalance: nextBuyerBal,
              totalCommission: nextBuyerComm,
              lastReleasedMarketOrderId: marketOrderId,
            };
          })
        );
        if (!buyerTx.committed || !buyerTx.snapshot.exists()) {
          throw new Error(`Unable to credit buyer wallet at users/${marketItem.claimedByUid}.`);
        }

        creditedAmount = totalReturn;
        const bTxId = generateId('TXN');
        const bNotifId = generateId('NTF');
        const bLogId = generateId('TOK');
        const bMsg = `Order ₹${amount.toLocaleString('en-IN')} Released by Admin! ₹${totalReturn.toLocaleString('en-IN')} added to your wallet.`;
        const bPayload = buildTransactionPayload(bTxId, {
          uid: marketItem.claimedByUid,
          type: 'buy_credit',
          title: `Order Released (+₹${totalReturn.toLocaleString('en-IN')})`,
          message: bMsg,
          status: 'approved',
          amount: totalReturn,
          balanceAfter: nextBuyerBal,
          orderId: marketItem.buyerOrderId || marketOrderId,
          createdAt: now,
        });
        updates[`transactions/${marketItem.claimedByUid}/${bTxId}`] = bPayload;
        updates[`recentActivity/${bTxId}`] = bPayload;
        updates[`tokenLogs/${bLogId}`] = {
          id: bLogId,
          uid: marketItem.claimedByUid,
          title: bPayload.title,
          amount: totalReturn,
          createdAt: now,
          kind: 'buy_credit',
        };
        updates[`notifications/${marketItem.claimedByUid}/${bNotifId}`] =
          buildNotificationPayload(bNotifId, {
            uid: marketItem.claimedByUid,
            orderId: marketItem.buyerOrderId || marketOrderId,
            orderKind: 'order',
            status: 'approved',
            title: 'Order Completed & Credited',
            message: bMsg,
            amount: totalReturn,
            read: false,
            createdAt: now,
          });
      }
    }

    if (marketItem.sellerOrderId) {
      const sSnap = await withRtdbTimeout(get(ref(db, `orders/${marketItem.sellerOrderId}`)));
      if (sSnap.exists()) {
        updates[`orders/${marketItem.sellerOrderId}/status`] = 'completed';
        updates[`orders/${marketItem.sellerOrderId}/approvedAt`] = now;
      }
    }
    if (marketItem.buyerOrderId) {
      const bSnap = await withRtdbTimeout(get(ref(db, `orders/${marketItem.buyerOrderId}`)));
      if (bSnap.exists()) {
        updates[`orders/${marketItem.buyerOrderId}/status`] = 'completed';
        updates[`orders/${marketItem.buyerOrderId}/approvedAt`] = now;
        buyerOrderIdToCredit = marketItem.buyerOrderId;
      }
    }

    if (Object.keys(updates).length > 0) {
      await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));
    }

    const releaseCommissionIds = Array.from(
      new Set(
        [buyerOrderIdToCredit, marketItem.buyerOrderId, marketItem.sellerOrderId].filter(
          (id): id is string => Boolean(id)
        )
      )
    );
    for (const oid of releaseCommissionIds) {
      await creditReferralCommissionsForOrderRtdb(db, oid, now);
    }

    return { creditedBuyerName, creditedAmount };
  } catch (err) {
    console.error(`RTDB adminReleaseMarketOrder error at marketOrders/${marketOrderId}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `marketOrders/${marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Could not release market order.'));
  }
}

export async function adminCancelMarketOrder(marketOrderId: string): Promise<{
  refundedSellerName?: string;
  refundedAmount: number;
}> {
  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();
  const now = Date.now();
  let refundedAmount = 0;
  let refundedSellerName: string | undefined;

  try {
    const marketRef = ref(db, `marketOrders/${marketOrderId}`);
    const preMarketSnap = await withRtdbTimeout(get(marketRef));
    if (!preMarketSnap.exists()) {
      throw new Error(`Market order not found at marketOrders/${marketOrderId}.`);
    }

    let txErr: Error | null = null;
    let prevStatus = '';
    const marketTx = await withRtdbTimeout(
      runTransaction(marketRef, (current) => {
        if (current === null) return null;
        const m = current as Omit<MarketOrder, 'id'>;
        if (m.status === 'completed') {
          txErr = new Error('Completed orders cannot be cancelled (use Delete Order for cleanup).');
          return;
        }
        if (m.status === 'cancelled' || m.status === 'cancelled_by_admin') {
          txErr = new Error('This order has already been cancelled.');
          return;
        }
        prevStatus = m.status;
        return {
          ...m,
          status: 'cancelled_by_admin',
        };
      })
    );
    if (txErr) throw txErr;
    if (!marketTx.committed || !marketTx.snapshot.exists()) {
      throw new Error('Could not cancel market order.');
    }

    const marketItem = marketTx.snapshot.val() as Omit<MarketOrder, 'id'>;
    const amount = Math.round(Number(marketItem.amount || 0) * 100) / 100;
    const updates: Record<string, unknown> = {};

    if (marketItem.sellerUid) {
      let nextWallet = 0;
      let didRefund = false;
      const sellerRef = ref(db, `users/${marketItem.sellerUid}`);
      const preSellerSnap = await withRtdbTimeout(get(sellerRef));
      if (preSellerSnap.exists()) {
        const sellerTx = await withRtdbTimeout(
          runTransaction(sellerRef, (current) => {
            if (current === null) return null;
            const sellerData = normalizeUserRecord(
              marketItem.sellerUid!,
              current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
            );
            const currAppealHold = Number(sellerData.appealHoldBalance || 0);
            const currFrozen = Number(sellerData.frozenBalance || 0);
            const refundable = prevStatus === 'under_appeal' ? currAppealHold : currFrozen;
            const actualRefund =
              refundable >= amount ? amount : refundable > 0 ? refundable : 0;
            if (actualRefund <= 0) {
              // Still record wallet balance without double-refunding already released escrow
              nextWallet = Number(sellerData.walletBalance || 0);
              return current;
            }
            didRefund = true;
            refundedAmount = Math.round(actualRefund * 100) / 100;
            nextWallet = Math.round((Number(sellerData.walletBalance || 0) + refundedAmount) * 100) / 100;
            refundedSellerName = marketItem.sellerName || sellerData.name;
            if (prevStatus === 'under_appeal') {
              const nextAppealHold = Math.max(
                0,
                Math.round((currAppealHold - refundedAmount) * 100) / 100
              );
              return {
                ...current,
                balance: nextWallet,
                walletBalance: nextWallet,
                appealHoldBalance: nextAppealHold,
              };
            }
            const nextFrozen = Math.max(
              0,
              Math.round((currFrozen - refundedAmount) * 100) / 100
            );
            return {
              ...current,
              balance: nextWallet,
              walletBalance: nextWallet,
              frozenBalance: nextFrozen,
            };
          })
        );

        if (sellerTx.committed && didRefund) {
          const txId = generateId('TXN');
          const notifId = generateId('NTF');
          const msg = `Sell listing ₹${refundedAmount.toLocaleString('en-IN')} was cancelled by Admin and refunded to your wallet.`;
          const txPayload = buildTransactionPayload(txId, {
            uid: marketItem.sellerUid,
            type: 'sell_refund',
            title: `Market Order Cancelled by Admin (+₹${refundedAmount.toLocaleString('en-IN')})`,
            message: msg,
            status: 'info',
            amount: refundedAmount,
            balanceAfter: nextWallet,
            orderId: marketItem.sellerOrderId || marketOrderId,
            createdAt: now,
          });
          updates[`transactions/${marketItem.sellerUid}/${txId}`] = txPayload;
          updates[`recentActivity/${txId}`] = txPayload;
          updates[`notifications/${marketItem.sellerUid}/${notifId}`] =
            buildNotificationPayload(notifId, {
              uid: marketItem.sellerUid,
              orderId: marketItem.sellerOrderId || marketOrderId,
              orderKind: 'order',
              status: 'rejected',
              title: 'Market Order Cancelled & Refunded',
              message: msg,
              amount: refundedAmount,
              read: false,
              createdAt: now,
            });
        }
      }
    }

    if (marketItem.sellerOrderId) {
      const sSnap = await withRtdbTimeout(get(ref(db, `orders/${marketItem.sellerOrderId}`)));
      if (sSnap.exists()) {
        updates[`orders/${marketItem.sellerOrderId}/status`] = 'cancelled';
        updates[`orders/${marketItem.sellerOrderId}/rejectedAt`] = now;
      }
    }
    if (marketItem.buyerOrderId) {
      const bSnap = await withRtdbTimeout(get(ref(db, `orders/${marketItem.buyerOrderId}`)));
      if (bSnap.exists()) {
        updates[`orders/${marketItem.buyerOrderId}/status`] = 'cancelled';
        updates[`orders/${marketItem.buyerOrderId}/rejectedAt`] = now;
      }
    }

    if (marketItem.claimedByUid) {
      const bNotifId = generateId('NTF');
      updates[`notifications/${marketItem.claimedByUid}/${bNotifId}`] = buildNotificationPayload(
        bNotifId,
        {
          uid: marketItem.claimedByUid,
          orderId: marketItem.buyerOrderId || marketOrderId,
          orderKind: 'order',
          status: 'rejected',
          title: 'Market Order Cancelled',
          message: `Market order ₹${amount.toLocaleString('en-IN')} was cancelled by Admin.`,
          amount,
          read: false,
          createdAt: now,
        }
      );
    }

    if (Object.keys(updates).length > 0) {
      await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));
    }

    return { refundedSellerName, refundedAmount };
  } catch (err) {
    console.error(`RTDB adminCancelMarketOrder error at marketOrders/${marketOrderId}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `marketOrders/${marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Could not cancel market order.'));
  }
}

export async function adminDeleteMarketOrder(marketOrderId: string): Promise<void> {
  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();
  const marketRef = ref(db, `marketOrders/${marketOrderId}`);
  try {
    const snap = await withRtdbTimeout(get(marketRef));
    if (!snap.exists()) throw new Error('Market order not found.');
    await withRtdbTimeout(remove(marketRef));
  } catch (err) {
    console.error(`RTDB adminDeleteMarketOrder error at marketOrders/${marketOrderId}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.DELETE, `marketOrders/${marketOrderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Could not delete market order.'));
  }
}
