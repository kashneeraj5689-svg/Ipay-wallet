import {
  endAt,
  endBefore,
  get,
  limitToLast,
  onValue,
  orderByChild,
  query,
  ref,
  runTransaction,
  startAt,
  update,
} from 'firebase/database';
import {
  appendTransactionLocal,
  buildNotificationPayload,
  buildTransactionPayload,
  DEFAULT_QUERY_LIMIT,
  generateId,
  getReadableFirebaseError,
  getRealtimeDb,
  handleDatabaseError,
  isActiveMarketStatus,
  isPermissionDeniedError,
  makeCompositeSortKey,
  normalizeUserRecord,
  OperationType,
  parseTimestampMs,
  readLocalStore,
  snapshotEntries,
  stripOrderProofForList,
  stripUndefined,
  stripUndefinedDeep,
  waitForAuthReady,
  withRtdbTimeout,
  writeLocalStore,
} from './core';
import { resolveActiveUpiFromNodes } from './payments';
import { creditReferralCommissionsForOrderRtdb } from './team';
import { ensureAdminFirebaseAuth, getUserById } from './users';
import type {
  BankAccount,
  MarketOrder,
  OrderRecord,
  TokenHistoryEntry,
  TransactionRecord,
  TransactionType,
  UserRecord,
} from '../../types/ipay';
import { isValidSafeImageUrl } from '../utils';

export async function getUserTransactions(
  uid: string,
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<TransactionRecord[]> {
  if (!uid) return [];
  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const q = query(
      ref(db, `transactions/${uid}`),
      orderByChild('createdAt'),
      limitToLast(limitCount)
    );
    const snap = await withRtdbTimeout(get(q));
    const list = snapshotEntries<Partial<TransactionRecord>>(snap)
      .map(({ id, data }) => ({
        ...data,
        id,
        uid,
        type: (data.type || 'admin_credit') as TransactionType,
        title: String(data.title || 'Wallet Activity'),
        amount: Number(data.amount || 0),
        balanceAfter: Number(data.balanceAfter || 0),
        createdAt: parseTimestampMs(data.createdAt),
      } as TransactionRecord))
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
      handleDatabaseError(err, OperationType.LIST, `transactions/${uid}`);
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

export function subscribeUserTransactionsRealtime(
  uid: string,
  onTransactions: (transactions: TransactionRecord[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  if (!uid) return () => {};
  const db = getRealtimeDb();
  let disposed = false;

  const q = query(
    ref(db, `transactions/${uid}`),
    orderByChild('createdAt'),
    limitToLast(limitCount)
  );
  const unsub = onValue(
    q,
    (snap) => {
      if (disposed) return;
      const list = snapshotEntries<Partial<TransactionRecord>>(snap)
        .map(({ id, data }) => ({
          ...data,
          id,
          uid,
          type: (data.type || 'admin_credit') as TransactionType,
          title: String(data.title || 'Wallet Activity'),
          amount: Number(data.amount || 0),
          balanceAfter: Number(data.balanceAfter || 0),
          createdAt: parseTimestampMs(data.createdAt),
        } as TransactionRecord))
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
      console.error('RTDB transactions listener error:', err);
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

export function subscribeUserActivityRealtime(
  uid: string,
  onActivity: (data: { transactions: TransactionRecord[]; orders: OrderRecord[] }) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  if (!uid) {
    onActivity({ transactions: [], orders: [] });
    return () => {};
  }
  const db = getRealtimeDb();
  let latestTxs: TransactionRecord[] = [];
  let latestOrders: OrderRecord[] = [];

  const unsubTx = subscribeUserTransactionsRealtime(
    uid,
    (txs) => {
      latestTxs = txs;
      onActivity({ transactions: latestTxs, orders: latestOrders });
    },
    onError,
    limitCount
  );

  const ordQuery = query(
    ref(db, 'orders'),
    orderByChild('uidCreatedAt'),
    startAt(`${uid}_`),
    endAt(`${uid}_\uf8ff`),
    limitToLast(limitCount)
  );
  const unsubOrd = onValue(
    ordQuery,
    (snap) => {
      latestOrders = snapshotEntries<Omit<OrderRecord, 'orderId'>>(snap)
        .map(({ id, data }) => ({
          ...data,
          orderId: id,
          createdAt: parseTimestampMs(data.createdAt),
        } as OrderRecord))
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
      onActivity({ transactions: latestTxs, orders: latestOrders });
    },
    (err) => {
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync orders activity.')));
    }
  );

  return () => {
    unsubTx();
    try {
      unsubOrd();
    } catch {
      // ignore
    }
  };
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
  const db = getRealtimeDb();
  const orderId = generateId('ORD');
  const now = Date.now();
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
    hasProof: true,
    status: 'pending',
    createdAt: now,
  };

  try {
    await withRtdbTimeout(
      update(ref(db), {
        [`orders/${orderId}`]: stripUndefinedDeep({
          orderId,
          ...orderBody,
          uidCreatedAt: makeCompositeSortKey(input.user.uid, now),
        }),
      })
    );
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.CREATE, `orders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to submit Buy order.'));
  }

  const store = readLocalStore();
  store.orders[orderId] = orderBody;
  writeLocalStore(store);
  return { orderId, ...orderBody };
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
  const rawAmount = Number(input.amount);
  if (!Number.isFinite(rawAmount) || !Number.isInteger(rawAmount) || rawAmount < 100 || rawAmount % 100 !== 0) {
    throw new Error('Please enter an amount in multiples of ₹100 (e.g., 300, 400, 500)');
  }
  const amount = rawAmount;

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
  const db = getRealtimeDb();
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
  let txError: Error | null = null;

  try {
    const userRef = ref(db, `users/${input.user.uid}`);
    const preUserSnap = await withRtdbTimeout(get(userRef));
    if (!preUserSnap.exists()) {
      throw new Error(`User account not found at users/${input.user.uid}.`);
    }
    const userTx = await withRtdbTimeout(
      runTransaction(userRef, (current) => {
        if (current === null) return null;
        const userData = normalizeUserRecord(
          input.user.uid,
          current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        const currentBalance = Number(userData.walletBalance || 0);
        const currentFrozen = Number(userData.frozenBalance || 0);
        if (currentBalance <= 0 || amount > currentBalance) {
          txError = new Error('Insufficient available wallet balance to sell.');
          return;
        }
        newWalletBalance = Math.round((currentBalance - amount) * 100) / 100;
        newFrozenBalance = Math.round((currentFrozen + amount) * 100) / 100;
        return {
          ...current,
          balance: newWalletBalance,
          walletBalance: newWalletBalance,
          frozenBalance: newFrozenBalance,
        };
      })
    );

    if (txError) throw txError;
    if (!userTx.committed || !userTx.snapshot.exists()) {
      throw new Error('Unable to create Sell order.');
    }

    const txPayload = buildTransactionPayload(txId, {
      uid: input.user.uid,
      type: 'sell_lock',
      title: `Sell Order Escrow Locked (-₹${amount.toLocaleString('en-IN')})`,
      message: `₹${amount.toLocaleString('en-IN')} moved to reserved sell escrow.`,
      status: 'info',
      amount: -amount,
      balanceAfter: newWalletBalance,
      orderId,
      createdAt: now,
    });

    await withRtdbTimeout(
      update(
        ref(db),
        stripUndefinedDeep({
          [`marketOrders/${marketOrderId}`]: marketRecord,
          [`orders/${orderId}`]: {
            orderId,
            ...orderBody,
            uidCreatedAt: makeCompositeSortKey(input.user.uid, now),
          },
          [`transactions/${input.user.uid}/${txId}`]: txPayload,
          [`recentActivity/${txId}`]: txPayload,
        })
      )
    );
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.WRITE, `users/${input.user.uid}`);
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
  const rawAmount = Number(input.amount);
  if (!Number.isFinite(rawAmount) || !Number.isInteger(rawAmount) || rawAmount < 100 || rawAmount % 100 !== 0) {
    throw new Error('Please enter an amount in multiples of ₹100 (e.g., 300, 400, 500)');
  }
  const amount = rawAmount;

  const commissionRate = 4;
  const commissionAmount = Math.round((amount * commissionRate) / 100);
  const totalReturn = amount + commissionAmount;
  const now = Date.now();
  await waitForAuthReady();
  const db = getRealtimeDb();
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
  let txError: Error | null = null;

  try {
    const userRef = ref(db, `users/${input.user.uid}`);
    const preUserSnap = await withRtdbTimeout(get(userRef));
    if (!preUserSnap.exists()) {
      throw new Error(`User account not found at users/${input.user.uid}.`);
    }
    const userTx = await withRtdbTimeout(
      runTransaction(userRef, (current) => {
        if (current === null) return null;
        const userData = normalizeUserRecord(
          input.user.uid,
          current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        const currentBalance = Number(userData.walletBalance || 0);
        const currentFrozen = Number(userData.frozenBalance || 0);
        if (currentBalance <= 0 || amount > currentBalance) {
          txError = new Error('Insufficient available wallet balance to sell.');
          return;
        }
        newWalletBalance = Math.round((currentBalance - amount) * 100) / 100;
        newFrozenBalance = Math.round((currentFrozen + amount) * 100) / 100;
        return {
          ...current,
          balance: newWalletBalance,
          walletBalance: newWalletBalance,
          frozenBalance: newFrozenBalance,
        };
      })
    );

    if (txError) throw txError;
    if (!userTx.committed || !userTx.snapshot.exists()) {
      throw new Error('Unable to create Sell INR order.');
    }

    const txPayload = buildTransactionPayload(txId, {
      uid: input.user.uid,
      type: 'sell_inr_created',
      title: `Sell Order ₹${amount.toLocaleString('en-IN')} Placed`,
      message: `Sell order ₹${amount.toLocaleString('en-IN')} listed in market pool.`,
      status: 'info',
      amount: -amount,
      balanceAfter: newWalletBalance,
      orderId,
      createdAt: now,
    });

    await withRtdbTimeout(
      update(
        ref(db),
        stripUndefinedDeep({
          [`marketOrders/${marketOrderId}`]: marketRecord,
          [`orders/${orderId}`]: {
            orderId,
            ...orderBody,
            uidCreatedAt: makeCompositeSortKey(input.user.uid, now),
          },
          [`transactions/${input.user.uid}/${txId}`]: txPayload,
          [`recentActivity/${txId}`]: txPayload,
        })
      )
    );
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.WRITE, `users/${input.user.uid}`);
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
  const db = getRealtimeDb();

  try {
    const userRec = await getUserById(uid).catch(() => null);
    if (userRec) {
      await import('./market')
        .then((m) => m.cleanupExpiredMarketOrders(userRec))
        .catch(() => null);
    }
  } catch {
    // Ignore non-fatal cleanup error
  }

  try {
    const q = query(
      ref(db, 'orders'),
      orderByChild('uidCreatedAt'),
      startAt(`${uid}_`),
      endAt(`${uid}_\uf8ff`),
      limitToLast(limitCount)
    );
    const snap = await withRtdbTimeout(get(q));
    const list = snapshotEntries<Omit<OrderRecord, 'orderId'>>(snap)
      .map(({ id, data }) => ({
        ...data,
        orderId: id,
        createdAt: parseTimestampMs(data.createdAt),
      } as OrderRecord))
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
      handleDatabaseError(err, OperationType.LIST, `orders?uid=${uid}`);
    }
    const store = readLocalStore();
    return Object.entries(store.orders)
      .filter(([, o]) => o && o.uid === uid)
      .map(([orderId, o]) => stripOrderProofForList({ orderId, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
      .slice(0, limitCount);
  }
}

export function subscribeUserOrdersRealtime(
  uid: string,
  onOrders: (orders: OrderRecord[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  if (!uid) return () => {};
  const db = getRealtimeDb();
  let disposed = false;

  const q = query(
    ref(db, 'orders'),
    orderByChild('uidCreatedAt'),
    startAt(`${uid}_`),
    endAt(`${uid}_\uf8ff`),
    limitToLast(limitCount)
  );
  const unsub = onValue(
    q,
    (snap) => {
      if (disposed) return;
      const list = snapshotEntries<Omit<OrderRecord, 'orderId'>>(snap)
        .map(({ id, data }) => ({
          ...data,
          orderId: id,
          createdAt: parseTimestampMs(data.createdAt),
        } as OrderRecord))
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
      console.error('RTDB user orders listener error:', err);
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

export function subscribeAdminOrdersRealtime(
  onOrders: (orders: OrderRecord[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  const db = getRealtimeDb();
  let disposed = false;

  const q = query(ref(db, 'orders'), orderByChild('createdAt'), limitToLast(limitCount));
  const unsub = onValue(
    q,
    (snap) => {
      if (disposed) return;
      const list = snapshotEntries<Omit<OrderRecord, 'orderId'>>(snap)
        .map(({ id, data }) => ({
          ...data,
          orderId: id,
          createdAt: parseTimestampMs(data.createdAt),
        } as OrderRecord))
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
      console.warn('RTDB admin orders listener error:', err);
      if (isPermissionDeniedError(err)) {
        onError?.(new Error('Database permission denied (list on orders).'));
        return;
      }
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

export async function getAllOrders(limitCount = DEFAULT_QUERY_LIMIT): Promise<OrderRecord[]> {
  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const q = query(ref(db, 'orders'), orderByChild('createdAt'), limitToLast(limitCount));
    const snap = await withRtdbTimeout(get(q));
    const list = snapshotEntries<Omit<OrderRecord, 'orderId'>>(snap)
      .map(({ id, data }) => ({
        ...data,
        orderId: id,
        createdAt: parseTimestampMs(data.createdAt),
      } as OrderRecord))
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
      handleDatabaseError(err, OperationType.LIST, 'orders');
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
  const db = getRealtimeDb();
  const q = query(
    ref(db, 'orders'),
    orderByChild('createdAt'),
    endBefore(beforeCreatedAt),
    limitToLast(pageSize)
  );
  const snap = await withRtdbTimeout(get(q));
  return snapshotEntries<Omit<OrderRecord, 'orderId'>>(snap)
    .map(({ id, data }) =>
      stripOrderProofForList({
        ...data,
        orderId: id,
        createdAt: parseTimestampMs(data.createdAt),
      } as OrderRecord)
    )
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
}

export async function approveOrder(orderId: string): Promise<void> {
  const now = Date.now();
  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();

  let approvedOrderType: 'BUY' | 'SELL' | 'sell_inr' = 'BUY';
  let buyerOrderToCreditReferral = '';
  let sellerOrderToCreditReferral = '';

  try {
    const orderRef = ref(db, `orders/${orderId}`);
    const preOrderSnap = await withRtdbTimeout(get(orderRef));
    if (!preOrderSnap.exists()) {
      throw new Error(`Order not found at orders/${orderId}.`);
    }
    const prevOrder = preOrderSnap.val() as OrderRecord;
    const prevOrderStatus = prevOrder.status;

    let lockErr: Error | null = null;
    const orderTx = await withRtdbTimeout(
      runTransaction(orderRef, (current) => {
        if (current === null) return null;
        if (current.status !== 'pending' && current.status !== 'payment_submitted') {
          lockErr = new Error('Order has already been approved or processed.');
          return;
        }
        return {
          ...current,
          status: 'approved',
          approvedAt: now,
        };
      })
    );
    if (lockErr) throw lockErr;
    if (!orderTx.committed || !orderTx.snapshot.exists()) {
      throw new Error('Order has already been approved or processed.');
    }

    const order = orderTx.snapshot.val() as OrderRecord;
    approvedOrderType = order.type;

    const marketSnap = order.marketOrderId
      ? await withRtdbTimeout(get(ref(db, `marketOrders/${order.marketOrderId}`)))
      : null;
    const marketVal = marketSnap?.exists() ? (marketSnap.val() as MarketOrder) : null;

    const updates: Record<string, unknown> = {};

    if (order.type === 'BUY') {
      const creditAmount = Math.round(Number(order.totalPayout || order.amount || 0) * 100) / 100;
      const commissionAmt = Math.round(Number(order.commissionAmount || 0) * 100) / 100;
      let nextBalance = 0;
      let userErr: Error | null = null;

      const buyerRef = ref(db, `users/${order.uid}`);
      const preBuyerSnap = await withRtdbTimeout(get(buyerRef));
      if (!preBuyerSnap.exists()) {
        await withRtdbTimeout(
          update(orderRef, { status: prevOrderStatus, approvedAt: null })
        ).catch((revertErr) => console.error('Failed to revert order status:', revertErr));
        throw new Error(`Associated user account not found at users/${order.uid}.`);
      }

      const userTx = await withRtdbTimeout(
        runTransaction(buyerRef, (current) => {
          if (current === null) return null;
          const u = normalizeUserRecord(
            order.uid,
            current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
          );
          nextBalance = Math.round((Number(u.walletBalance || 0) + creditAmount) * 100) / 100;
          const nextComm = Math.round((Number(u.totalCommission || 0) + commissionAmt) * 100) / 100;
          return {
            ...current,
            balance: nextBalance,
            walletBalance: nextBalance,
            totalCommission: nextComm,
          };
        })
      );
      if (userErr) {
        await withRtdbTimeout(
          update(orderRef, { status: prevOrderStatus, approvedAt: null })
        ).catch((revertErr) => console.error('Failed to revert order status:', revertErr));
        throw userErr;
      }
      if (!userTx.committed || !userTx.snapshot.exists()) {
        await withRtdbTimeout(
          update(orderRef, { status: prevOrderStatus, approvedAt: null })
        ).catch((revertErr) => console.error('Failed to revert order status:', revertErr));
        throw new Error(`Unable to credit buyer wallet at users/${order.uid}.`);
      }

      const formattedAmt = Number(order.amount || creditAmount).toLocaleString('en-IN');
      const formattedCredit = creditAmount.toLocaleString('en-IN');
      const activityMessage = `Order ₹${formattedAmt} Approved! ₹${formattedCredit} added to your wallet.`;

      const txId = generateId('TXN');
      const notifId = generateId('NTF');
      const logId = generateId('TOK');
      const txPayload = buildTransactionPayload(txId, {
        uid: order.uid,
        type: 'buy_credit',
        title: `Order ₹${formattedAmt} Approved!`,
        message: activityMessage,
        status: 'approved',
        amount: creditAmount,
        balanceAfter: nextBalance,
        orderId,
        createdAt: now,
      });
      updates[`transactions/${order.uid}/${txId}`] = txPayload;
      updates[`recentActivity/${txId}`] = txPayload;
      updates[`tokenLogs/${logId}`] = {
        id: logId,
        uid: order.uid,
        title: txPayload.title,
        amount: creditAmount,
        createdAt: now,
        kind: 'buy_credit',
      };
      updates[`notifications/${order.uid}/${notifId}`] = buildNotificationPayload(notifId, {
        uid: order.uid,
        orderId,
        orderKind: 'order',
        status: 'approved',
        title: 'Order Approved',
        message: activityMessage,
        amount: creditAmount,
        read: false,
        createdAt: now,
      });

      if (order.marketOrderId && marketVal && !order.isLateSubmission) {
        updates[`marketOrders/${order.marketOrderId}/status`] = 'completed';
        if (marketVal.sellerUid) {
          const sellerRef = ref(db, `users/${marketVal.sellerUid}`);
          const preSellerSnap = await withRtdbTimeout(get(sellerRef));
          if (preSellerSnap.exists()) {
            try {
              await withRtdbTimeout(
                runTransaction(sellerRef, (current) => {
                  if (current === null) return null;
                  const sellerData = normalizeUserRecord(
                    marketVal.sellerUid!,
                    current as Partial<Omit<UserRecord, 'uid'>> & {
                      phone?: unknown;
                      balance?: unknown;
                    }
                  );
                  const decAmt = Math.min(
                    Number(sellerData.frozenBalance || 0),
                    Number(marketVal.amount || 0)
                  );
                  if (decAmt <= 0) return current;
                  return {
                    ...current,
                    frozenBalance:
                      Math.round(Math.max(0, Number(sellerData.frozenBalance || 0) - decAmt) * 100) /
                      100,
                  };
                })
              );
            } catch (sellerErr) {
              console.error(
                `RTDB approveOrder seller frozenBalance decrement failed at users/${marketVal.sellerUid}:`,
                sellerErr
              );
            }
          }
        }
      }

      const linkedSellerOrderId =
        order.sellerOrderId || (marketVal?.sellerOrderId ? marketVal.sellerOrderId : '');
      if (linkedSellerOrderId) {
        const sSnap = await withRtdbTimeout(get(ref(db, `orders/${linkedSellerOrderId}`)));
        if (sSnap.exists()) {
          const sellerOrder = sSnap.val() as OrderRecord;
          if (sellerOrder.status === 'pending' || sellerOrder.status === 'payment_submitted') {
            updates[`orders/${linkedSellerOrderId}/status`] = 'completed';
            updates[`orders/${linkedSellerOrderId}/approvedAt`] = now;
            updates[`orders/${linkedSellerOrderId}/buyerName`] = order.userName;
            updates[`orders/${linkedSellerOrderId}/buyerOrderId`] = orderId;
            updates[`orders/${linkedSellerOrderId}/utrNumber`] = order.utrNumber || '';
            sellerOrderToCreditReferral = linkedSellerOrderId;
          }
        }
      }

      buyerOrderToCreditReferral = orderId;
    } else {
      // SELL withdrawal approval
      const sellAmt = Math.round(Number(order.amount || 0) * 100) / 100;
      let balanceAfterSell = 0;
      let sellErr: Error | null = null;

      const sellerRef = ref(db, `users/${order.uid}`);
      const preSellerSnap = await withRtdbTimeout(get(sellerRef));
      if (!preSellerSnap.exists()) {
        await withRtdbTimeout(
          update(orderRef, { status: prevOrderStatus, approvedAt: null })
        ).catch((revertErr) => console.error('Failed to revert order status:', revertErr));
        throw new Error(`Associated seller account not found at users/${order.uid}.`);
      }

      const userTx = await withRtdbTimeout(
        runTransaction(sellerRef, (current) => {
          if (current === null) return null;
          const userData = normalizeUserRecord(
            order.uid,
            current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
          );
          balanceAfterSell = Number(userData.walletBalance || 0);

          if (order.isEscrowHeld || order.type === 'sell_inr') {
            const decFrozen = Math.min(Number(userData.frozenBalance || 0), sellAmt);
            return {
              ...current,
              frozenBalance:
                Math.round(Math.max(0, Number(userData.frozenBalance || 0) - decFrozen) * 100) /
                100,
            };
          }
          if (balanceAfterSell < sellAmt) {
            sellErr = new Error('Insufficient user wallet balance to approve withdrawal.');
            return;
          }
          balanceAfterSell = Math.round((balanceAfterSell - sellAmt) * 100) / 100;
          return {
            ...current,
            balance: balanceAfterSell,
            walletBalance: balanceAfterSell,
          };
        })
      );
      if (sellErr) {
        await withRtdbTimeout(
          update(orderRef, { status: prevOrderStatus, approvedAt: null })
        ).catch((revertErr) => console.error('Failed to revert order status:', revertErr));
        throw sellErr;
      }
      if (!userTx.committed || !userTx.snapshot.exists()) {
        await withRtdbTimeout(
          update(orderRef, { status: prevOrderStatus, approvedAt: null })
        ).catch((revertErr) => console.error('Failed to revert order status:', revertErr));
        throw new Error(`Unable to settle seller account at users/${order.uid}.`);
      }

      const sellerTxId = generateId('TXN');
      const sellerNotifId = generateId('NTF');
      const sellMsg = `Sell Order ₹${sellAmt.toLocaleString('en-IN')} Approved & settled.`;
      const sellTxPayload = buildTransactionPayload(sellerTxId, {
        uid: order.uid,
        type: 'sell_release',
        title: `Sell Order ₹${sellAmt.toLocaleString('en-IN')} Approved`,
        message: sellMsg,
        status: 'approved',
        amount: 0,
        balanceAfter: balanceAfterSell,
        orderId,
        createdAt: now,
      });
      updates[`transactions/${order.uid}/${sellerTxId}`] = sellTxPayload;
      updates[`recentActivity/${sellerTxId}`] = sellTxPayload;
      updates[`notifications/${order.uid}/${sellerNotifId}`] = buildNotificationPayload(
        sellerNotifId,
        {
          uid: order.uid,
          orderId,
          orderKind: 'order',
          status: 'approved',
          title: 'Sell Order Approved',
          message: sellMsg,
          amount: sellAmt,
          read: false,
          createdAt: now,
        }
      );

      if (order.marketOrderId && marketVal) {
        if (isActiveMarketStatus(marketVal.status)) {
          updates[`marketOrders/${order.marketOrderId}`] = null;
        } else {
          updates[`marketOrders/${order.marketOrderId}/status`] = 'completed';
          if (marketVal.claimedByUid) {
            const buyerCredit =
              Math.round(Number(marketVal.totalReturn || marketVal.amount || 0) * 100) / 100;
            const buyerComm = Math.round(Number(marketVal.commissionAmount || 0) * 100) / 100;
            let nextBuyerBal = 0;

            const buyerRef = ref(db, `users/${marketVal.claimedByUid}`);
            const preBuyerSnap = await withRtdbTimeout(get(buyerRef));
            if (preBuyerSnap.exists()) {
              const buyerTx = await withRtdbTimeout(
                runTransaction(buyerRef, (current) => {
                  if (current === null) return null;
                  const buyerData = normalizeUserRecord(
                    marketVal.claimedByUid,
                    current as Partial<Omit<UserRecord, 'uid'>> & {
                      phone?: unknown;
                      balance?: unknown;
                    }
                  );
                  nextBuyerBal =
                    Math.round((Number(buyerData.walletBalance || 0) + buyerCredit) * 100) / 100;
                  const nextBuyerComm =
                    Math.round((Number(buyerData.totalCommission || 0) + buyerComm) * 100) / 100;
                  return {
                    ...current,
                    balance: nextBuyerBal,
                    walletBalance: nextBuyerBal,
                    totalCommission: nextBuyerComm,
                  };
                })
              );
              if (!buyerTx.committed || !buyerTx.snapshot.exists()) {
                throw new Error(
                  `Unable to credit matched buyer wallet at users/${marketVal.claimedByUid}.`
                );
              }
            }

            const buyerTxId = generateId('TXN');
            const buyerNotifId = generateId('NTF');
            const buyerLogId = generateId('TOK');
            const buyerMsg = `Order ₹${buyerCredit.toLocaleString('en-IN')} Approved! Balance added to your wallet.`;
            const buyerTxPayload = buildTransactionPayload(buyerTxId, {
              uid: marketVal.claimedByUid,
              type: 'buy_credit',
              title: `Buy Order Completed (+₹${buyerCredit.toLocaleString('en-IN')})`,
              message: buyerMsg,
              status: 'approved',
              amount: buyerCredit,
              balanceAfter: nextBuyerBal,
              orderId: marketVal.buyerOrderId || orderId,
              createdAt: now,
            });
            updates[`transactions/${marketVal.claimedByUid}/${buyerTxId}`] = buyerTxPayload;
            updates[`recentActivity/${buyerTxId}`] = buyerTxPayload;
            updates[`tokenLogs/${buyerLogId}`] = {
              id: buyerLogId,
              uid: marketVal.claimedByUid,
              title: buyerTxPayload.title,
              amount: buyerCredit,
              createdAt: now,
              kind: 'buy_credit',
            };
            updates[`notifications/${marketVal.claimedByUid}/${buyerNotifId}`] =
              buildNotificationPayload(buyerNotifId, {
                uid: marketVal.claimedByUid,
                orderId: marketVal.buyerOrderId || orderId,
                orderKind: 'order',
                status: 'approved',
                title: 'Order Approved',
                message: buyerMsg,
                amount: buyerCredit,
                read: false,
                createdAt: now,
              });
          }

          if (marketVal.buyerOrderId) {
            const bSnap = await withRtdbTimeout(get(ref(db, `orders/${marketVal.buyerOrderId}`)));
            if (bSnap.exists()) {
              updates[`orders/${marketVal.buyerOrderId}/status`] = 'completed';
              updates[`orders/${marketVal.buyerOrderId}/approvedAt`] = now;
              buyerOrderToCreditReferral = marketVal.buyerOrderId;
            }
          }
        }
      }
    }

    if (Object.keys(updates).length > 0) {
      await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));
    }
  } catch (err) {
    console.error(`RTDB approveOrder error at orders/${orderId}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.WRITE, `orders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to approve order.'));
  }

  const idsToCredit = Array.from(
    new Set(
      [orderId, buyerOrderToCreditReferral, sellerOrderToCreditReferral].filter(
        (id): id is string => Boolean(id)
      )
    )
  );
  if (
    approvedOrderType === 'BUY' ||
    approvedOrderType === 'SELL' ||
    approvedOrderType === 'sell_inr' ||
    idsToCredit.length > 0
  ) {
    for (const oid of idsToCredit) {
      await creditReferralCommissionsForOrderRtdb(db, oid, now);
    }
  }
}

export async function adminCompleteOrder(orderId: string): Promise<void> {
  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();
  const now = Date.now();
  const orderRef = ref(db, `orders/${orderId}`);
  try {
    const snap = await withRtdbTimeout(get(orderRef));
    if (!snap.exists()) {
      throw new Error(`Order not found at orders/${orderId}.`);
    }
    const existing = snap.val() as OrderRecord;
    if (existing.status === 'pending' || existing.status === 'payment_submitted') {
      await approveOrder(orderId);
      await withRtdbTimeout(update(orderRef, { status: 'completed', completedAt: now }));
      await creditReferralCommissionsForOrderRtdb(db, orderId, now);
      return;
    }
    if (existing.status === 'approved') {
      await withRtdbTimeout(update(orderRef, { status: 'completed', completedAt: now }));
      await creditReferralCommissionsForOrderRtdb(db, orderId, now);
      return;
    }
    if (existing.status === 'completed') {
      await creditReferralCommissionsForOrderRtdb(db, orderId, now);
      return;
    }
    throw new Error(`Cannot mark order with status "${existing.status}" as completed.`);
  } catch (err) {
    console.error(`RTDB adminCompleteOrder error at orders/${orderId}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `orders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to complete order.'));
  }
}

export async function rejectOrder(orderId: string, reason?: string): Promise<void> {
  const now = Date.now();
  const cleanReason = (reason || '').trim();
  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();

  try {
    const orderRef = ref(db, `orders/${orderId}`);
    const preOrderSnap = await withRtdbTimeout(get(orderRef));
    if (!preOrderSnap.exists()) {
      throw new Error(`Order not found at orders/${orderId}.`);
    }

    let lockErr: Error | null = null;
    const orderTx = await withRtdbTimeout(
      runTransaction(orderRef, (current) => {
        if (current === null) return null;
        if (current.status !== 'pending' && current.status !== 'payment_submitted') {
          lockErr = new Error('Order has already been processed.');
          return;
        }
        return stripUndefined({
          ...current,
          status: 'rejected',
          rejectedAt: now,
          ...(cleanReason ? { rejectionReason: cleanReason } : {}),
        });
      })
    );
    if (lockErr) throw lockErr;
    if (!orderTx.committed || !orderTx.snapshot.exists()) {
      throw new Error('Order has already been processed.');
    }

    const order = orderTx.snapshot.val() as OrderRecord;
    const userSnap = await withRtdbTimeout(get(ref(db, `users/${order.uid}`)));
    const userData = userSnap.exists()
      ? normalizeUserRecord(
          order.uid,
          userSnap.val() as Partial<Omit<UserRecord, 'uid'>> & {
            phone?: unknown;
            balance?: unknown;
          }
        )
      : null;

    const marketSnap = order.marketOrderId
      ? await withRtdbTimeout(get(ref(db, `marketOrders/${order.marketOrderId}`)))
      : null;
    const marketItem = marketSnap?.exists() ? (marketSnap.val() as MarketOrder) : null;

    const updates: Record<string, unknown> = {};

    if (order.type === 'SELL' || order.type === 'sell_inr') {
      const amt = Math.round(Number(order.amount || 0) * 100) / 100;
      let nextWallet = Number(userData?.walletBalance || 0);

      if ((order.isEscrowHeld || order.type === 'sell_inr') && userData) {
        const userRef = ref(db, `users/${order.uid}`);
        const sellerTx = await withRtdbTimeout(
          runTransaction(userRef, (current) => {
            if (current === null) return null;
            const u = normalizeUserRecord(
              order.uid,
              current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
            );
            const refundFrozen = Math.min(Number(u.frozenBalance || 0), amt);
            nextWallet = Math.round((Number(u.walletBalance || 0) + amt) * 100) / 100;
            return {
              ...current,
              balance: nextWallet,
              walletBalance: nextWallet,
              frozenBalance:
                Math.round(Math.max(0, Number(u.frozenBalance || 0) - refundFrozen) * 100) / 100,
            };
          })
        );
        if (!sellerTx.committed || !sellerTx.snapshot.exists()) {
          throw new Error(`Unable to refund seller balance at users/${order.uid}.`);
        }

        const txId = generateId('TXN');
        const msg = `Sell Order ₹${amt.toLocaleString('en-IN')} Rejected & Refunded to wallet.`;
        const txPayload = buildTransactionPayload(txId, {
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
        });
        updates[`transactions/${order.uid}/${txId}`] = txPayload;
        updates[`recentActivity/${txId}`] = txPayload;

        const notifId = generateId('NTF');
        updates[`notifications/${order.uid}/${notifId}`] = buildNotificationPayload(notifId, {
          uid: order.uid,
          orderId,
          orderKind: 'order',
          status: 'rejected',
          title: 'Sell Order Rejected & Refunded',
          message: msg,
          amount: amt,
          read: false,
          createdAt: now,
        });
      }

      if (marketItem?.buyerOrderId) {
        updates[`orders/${marketItem.buyerOrderId}/status`] = 'rejected';
        updates[`orders/${marketItem.buyerOrderId}/rejectedAt`] = now;
      }
      if (order.marketOrderId && marketItem) {
        updates[`marketOrders/${order.marketOrderId}`] = null;
      }
    } else {
      // BUY order rejection
      const currentBal = Number(userData?.walletBalance || 0);
      const formattedAmt = Number(order.amount || 0).toLocaleString('en-IN');
      const rejectMsg = cleanReason
        ? `Order ₹${formattedAmt} Rejected: ${cleanReason}`
        : `Order ₹${formattedAmt} Rejected. No balance was added.`;

      const txId = generateId('TXN');
      const notifId = generateId('NTF');
      const txPayload = buildTransactionPayload(txId, {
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
      });
      updates[`transactions/${order.uid}/${txId}`] = txPayload;
      updates[`recentActivity/${txId}`] = txPayload;
      updates[`notifications/${order.uid}/${notifId}`] = buildNotificationPayload(notifId, {
        uid: order.uid,
        orderId,
        orderKind: 'order',
        status: 'rejected',
        title: 'Order Rejected',
        message: rejectMsg,
        amount: Number(order.amount || 0),
        read: false,
        createdAt: now,
      });

      const linkedSellerOrderId =
        !order.isLateSubmission && (order.sellerOrderId || marketItem?.sellerOrderId)
          ? order.sellerOrderId || marketItem?.sellerOrderId || ''
          : '';

      if (!order.isLateSubmission && order.marketOrderId && marketItem) {
        if (linkedSellerOrderId) {
          const sellerOrderSnap = await withRtdbTimeout(
            get(ref(db, `orders/${linkedSellerOrderId}`))
          );
          const sellerOrderData = sellerOrderSnap.exists()
            ? (sellerOrderSnap.val() as OrderRecord)
            : null;
          if (
            sellerOrderData &&
            (sellerOrderData.status === 'pending' || sellerOrderData.status === 'payment_submitted')
          ) {
            updates[`orders/${linkedSellerOrderId}/status`] = 'rejected';
            updates[`orders/${linkedSellerOrderId}/rejectedAt`] = now;
            if (sellerOrderData.isEscrowHeld) {
              const refundAmt = Math.round(Number(sellerOrderData.amount || 0) * 100) / 100;
              let nextSellerBal = 0;
              const sellerRef = ref(db, `users/${sellerOrderData.uid}`);
              const preSellerSnap = await withRtdbTimeout(get(sellerRef));
              if (preSellerSnap.exists()) {
                const sellerTx = await withRtdbTimeout(
                  runTransaction(sellerRef, (current) => {
                    if (current === null) return null;
                    const su = normalizeUserRecord(
                      sellerOrderData.uid,
                      current as Partial<Omit<UserRecord, 'uid'>> & {
                        phone?: unknown;
                        balance?: unknown;
                      }
                    );
                    const refundFrozen = Math.min(Number(su.frozenBalance || 0), refundAmt);
                    nextSellerBal =
                      Math.round((Number(su.walletBalance || 0) + refundAmt) * 100) / 100;
                    return {
                      ...current,
                      balance: nextSellerBal,
                      walletBalance: nextSellerBal,
                      frozenBalance:
                        Math.round(Math.max(0, Number(su.frozenBalance || 0) - refundFrozen) * 100) /
                        100,
                    };
                  })
                );
                if (!sellerTx.committed || !sellerTx.snapshot.exists()) {
                  throw new Error(
                    `Unable to refund seller escrow at users/${sellerOrderData.uid}.`
                  );
                }
              }
              const sTxId = generateId('TXN');
              const sTxPayload = buildTransactionPayload(sTxId, {
                uid: sellerOrderData.uid,
                type: 'sell_refund',
                title: `Escrow Refunded (+₹${refundAmt.toLocaleString('en-IN')})`,
                message: `Escrow ₹${refundAmt.toLocaleString('en-IN')} refunded after buyer payment rejection.`,
                status: 'info',
                amount: refundAmt,
                balanceAfter: nextSellerBal,
                orderId: linkedSellerOrderId,
                createdAt: now,
              });
              updates[`transactions/${sellerOrderData.uid}/${sTxId}`] = sTxPayload;
              updates[`recentActivity/${sTxId}`] = sTxPayload;
            }
          }
          updates[`marketOrders/${order.marketOrderId}`] = null;
        } else {
          updates[`marketOrders/${order.marketOrderId}/status`] = marketItem.sellerUid
            ? 'active'
            : 'available';
          updates[`marketOrders/${order.marketOrderId}/claimedByUid`] = '';
          updates[`marketOrders/${order.marketOrderId}/claimedByName`] = '';
          updates[`marketOrders/${order.marketOrderId}/utrNumber`] = '';
          updates[`marketOrders/${order.marketOrderId}/proofImageBase64`] = '';
          updates[`marketOrders/${order.marketOrderId}/paymentScreenshot`] = '';
          updates[`marketOrders/${order.marketOrderId}/buyerOrderId`] = '';
        }
      }
    }

    if (Object.keys(updates).length > 0) {
      await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));
    }
  } catch (err) {
    console.error(`RTDB rejectOrder error at orders/${orderId}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.WRITE, `orders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to reject order.'));
  }
}

export async function adminCancelOrder(orderId: string, reason?: string): Promise<void> {
  const now = Date.now();
  const cleanReason = (reason || 'Cancelled by Admin').trim();
  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();

  try {
    const orderRef = ref(db, `orders/${orderId}`);
    const preOrderSnap = await withRtdbTimeout(get(orderRef));
    if (!preOrderSnap.exists()) {
      throw new Error(`Order not found at orders/${orderId}.`);
    }

    let lockErr: Error | null = null;
    const orderTx = await withRtdbTimeout(
      runTransaction(orderRef, (current) => {
        if (current === null) return null;
        if (
          current.status === 'completed' ||
          current.status === 'approved' ||
          current.status === 'cancelled' ||
          current.status === 'rejected'
        ) {
          lockErr = new Error(`Order with status "${current.status}" cannot be cancelled.`);
          return;
        }
        return stripUndefined({
          ...current,
          status: 'cancelled',
          rejectedAt: now,
          rejectionReason: cleanReason,
        });
      })
    );
    if (lockErr) throw lockErr;
    if (!orderTx.committed || !orderTx.snapshot.exists()) {
      throw new Error('Unable to cancel order.');
    }

    const order = orderTx.snapshot.val() as OrderRecord;
    const marketSnap = order.marketOrderId
      ? await withRtdbTimeout(get(ref(db, `marketOrders/${order.marketOrderId}`)))
      : null;
    const marketItem = marketSnap?.exists() ? (marketSnap.val() as MarketOrder) : null;
    const updates: Record<string, unknown> = {};

    if ((order.type === 'SELL' || order.type === 'sell_inr') && order.isEscrowHeld) {
      const amt = Math.round(Number(order.amount || 0) * 100) / 100;
      const sellerRef = ref(db, `users/${order.uid}`);
      const preSellerSnap = await withRtdbTimeout(get(sellerRef));
      let nextWallet = 0;
      if (preSellerSnap.exists()) {
        const sellerTx = await withRtdbTimeout(
          runTransaction(sellerRef, (current) => {
            if (current === null) return null;
            const u = normalizeUserRecord(
              order.uid,
              current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
            );
            const refundFrozen = Math.min(Number(u.frozenBalance || 0), amt);
            nextWallet = Math.round((Number(u.walletBalance || 0) + amt) * 100) / 100;
            return {
              ...current,
              balance: nextWallet,
              walletBalance: nextWallet,
              frozenBalance:
                Math.round(Math.max(0, Number(u.frozenBalance || 0) - refundFrozen) * 100) / 100,
            };
          })
        );
        if (!sellerTx.committed || !sellerTx.snapshot.exists()) {
          throw new Error(`Unable to refund seller balance at users/${order.uid}.`);
        }
      }
      const txId = generateId('TXN');
      const notifId = generateId('NTF');
      const msg = `Order ₹${amt.toLocaleString('en-IN')} cancelled by Admin and refunded to wallet.`;
      const txPayload = buildTransactionPayload(txId, {
        uid: order.uid,
        type: 'sell_refund',
        title: `Order Cancelled & Refunded (+₹${amt.toLocaleString('en-IN')})`,
        message: msg,
        status: 'info',
        amount: amt,
        balanceAfter: nextWallet,
        orderId,
        note: cleanReason,
        createdAt: now,
      });
      updates[`transactions/${order.uid}/${txId}`] = txPayload;
      updates[`recentActivity/${txId}`] = txPayload;
      updates[`notifications/${order.uid}/${notifId}`] = buildNotificationPayload(notifId, {
        uid: order.uid,
        orderId,
        orderKind: 'order',
        status: 'rejected',
        title: 'Order Cancelled & Refunded',
        message: msg,
        amount: amt,
        read: false,
        createdAt: now,
      });

      if (marketItem?.buyerOrderId) {
        updates[`orders/${marketItem.buyerOrderId}/status`] = 'cancelled';
        updates[`orders/${marketItem.buyerOrderId}/rejectedAt`] = now;
      }
      if (order.marketOrderId && marketItem) {
        updates[`marketOrders/${order.marketOrderId}/status`] = 'cancelled_by_admin';
      }
    } else {
      const userSnap = await withRtdbTimeout(get(ref(db, `users/${order.uid}`)));
      const currentBal = userSnap.exists()
        ? Number(
            normalizeUserRecord(
              order.uid,
              userSnap.val() as Partial<Omit<UserRecord, 'uid'>> & {
                phone?: unknown;
                balance?: unknown;
              }
            ).walletBalance || 0
          )
        : 0;
      const amt = Math.round(Number(order.amount || 0) * 100) / 100;
      const txId = generateId('TXN');
      const notifId = generateId('NTF');
      const msg = `Order ₹${amt.toLocaleString('en-IN')} cancelled by Admin.`;
      const txPayload = buildTransactionPayload(txId, {
        uid: order.uid,
        type: 'order_rejected',
        title: `Order ₹${amt.toLocaleString('en-IN')} Cancelled`,
        message: msg,
        status: 'rejected',
        amount: 0,
        balanceAfter: currentBal,
        orderId,
        note: cleanReason,
        createdAt: now,
      });
      updates[`transactions/${order.uid}/${txId}`] = txPayload;
      updates[`recentActivity/${txId}`] = txPayload;
      updates[`notifications/${order.uid}/${notifId}`] = buildNotificationPayload(notifId, {
        uid: order.uid,
        orderId,
        orderKind: 'order',
        status: 'rejected',
        title: 'Order Cancelled',
        message: msg,
        amount: amt,
        read: false,
        createdAt: now,
      });

      if (order.marketOrderId && marketItem && !order.isLateSubmission) {
        if (marketItem.sellerOrderId) {
          const sOrderSnap = await withRtdbTimeout(get(ref(db, `orders/${marketItem.sellerOrderId}`)));
          if (sOrderSnap.exists()) {
            const sOrder = sOrderSnap.val() as OrderRecord;
            if (sOrder.status === 'pending' || sOrder.status === 'payment_submitted') {
              updates[`orders/${marketItem.sellerOrderId}/status`] = 'cancelled';
              if (sOrder.isEscrowHeld) {
                const refundAmt = Math.round(Number(sOrder.amount || 0) * 100) / 100;
                const sellerRef = ref(db, `users/${sOrder.uid}`);
                const preSellerSnap = await withRtdbTimeout(get(sellerRef));
                let nextSellerBal = 0;
                if (preSellerSnap.exists()) {
                  await withRtdbTimeout(
                    runTransaction(sellerRef, (current) => {
                      if (current === null) return null;
                      const su = normalizeUserRecord(
                        sOrder.uid,
                        current as Partial<Omit<UserRecord, 'uid'>> & {
                          phone?: unknown;
                          balance?: unknown;
                        }
                      );
                      const refundFrozen = Math.min(Number(su.frozenBalance || 0), refundAmt);
                      nextSellerBal =
                        Math.round((Number(su.walletBalance || 0) + refundAmt) * 100) / 100;
                      return {
                        ...current,
                        balance: nextSellerBal,
                        walletBalance: nextSellerBal,
                        frozenBalance:
                          Math.round(
                            Math.max(0, Number(su.frozenBalance || 0) - refundFrozen) * 100
                          ) / 100,
                      };
                    })
                  );
                }
                const sTxId = generateId('TXN');
                const sTxPayload = buildTransactionPayload(sTxId, {
                  uid: sOrder.uid,
                  type: 'sell_refund',
                  title: `Escrow Refunded (+₹${refundAmt.toLocaleString('en-IN')})`,
                  message: `Escrow ₹${refundAmt.toLocaleString('en-IN')} refunded after Admin cancelled order.`,
                  status: 'info',
                  amount: refundAmt,
                  balanceAfter: nextSellerBal,
                  orderId: marketItem.sellerOrderId,
                  createdAt: now,
                });
                updates[`transactions/${sOrder.uid}/${sTxId}`] = sTxPayload;
                updates[`recentActivity/${sTxId}`] = sTxPayload;
              }
            }
          }
          updates[`marketOrders/${order.marketOrderId}/status`] = 'cancelled_by_admin';
        } else {
          updates[`marketOrders/${order.marketOrderId}/status`] = marketItem.sellerUid
            ? 'active'
            : 'available';
          updates[`marketOrders/${order.marketOrderId}/claimedByUid`] = '';
          updates[`marketOrders/${order.marketOrderId}/claimedByName`] = '';
          updates[`marketOrders/${order.marketOrderId}/utrNumber`] = '';
          updates[`marketOrders/${order.marketOrderId}/proofImageBase64`] = '';
          updates[`marketOrders/${order.marketOrderId}/paymentScreenshot`] = '';
          updates[`marketOrders/${order.marketOrderId}/buyerOrderId`] = '';
        }
      }
    }

    if (Object.keys(updates).length > 0) {
      await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));
    }
  } catch (err) {
    console.error(`RTDB adminCancelOrder error at orders/${orderId}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.WRITE, `orders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to cancel order.'));
  }
}
