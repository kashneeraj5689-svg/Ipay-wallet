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
  buildNotificationPayload,
  buildTransactionPayload,
  DEFAULT_QUERY_LIMIT,
  generateId,
  getReadableFirebaseError,
  getRealtimeDb,
  getUsdtDepositConfig,
  handleDatabaseError,
  isPermissionDeniedError,
  makeCompositeSortKey,
  normalizeUserRecord,
  OperationType,
  parseTimestampMs,
  readLocalStore,
  snapshotEntries,
  stripUndefinedDeep,
  stripUsdtOrderProofForList,
  waitForAuthReady,
  withRtdbTimeout,
  writeLocalStore,
} from './core';
import { ensureAdminFirebaseAuth } from './users';
import type { UsdtNetwork, UsdtOrder, UserRecord, UserRole } from '../../types/ipay';
import { isValidSafeImageUrl } from '../utils';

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
  const db = getRealtimeDb();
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
    hasProof: true,
    status: 'pending',
    createdAt: now,
  };

  try {
    const storeForDup = readLocalStore();
    const localDup = Object.values(storeForDup.usdtOrders || {}).some(
      (o) => o && (o.normalizedTxid || '').toLowerCase() === normalizedTxid
    );
    if (localDup) {
      throw new Error('This TXID has already been submitted.');
    }

    try {
      let duplicateError: Error | null = null;
      const txidRef = ref(db, `usedTxids/${txidKey}`);
      const txRes = await withRtdbTimeout(
        runTransaction(txidRef, (current) => {
          if (current) {
            duplicateError = new Error('This TXID has already been submitted.');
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
      if (duplicateError) throw duplicateError;
      if (!txRes.committed) {
        throw new Error('This TXID has already been submitted.');
      }
    } catch (txidErr) {
      if (isPermissionDeniedError(txidErr)) {
        console.warn('Optional RTDB node "usedTxids" is not writable; continuing with usdtOrders write.');
      } else {
        throw txidErr;
      }
    }

    await withRtdbTimeout(
      update(ref(db), {
        [`usdtOrders/${orderId}`]: stripUndefinedDeep({
          id: orderId,
          ...body,
          userIdCreatedAt: makeCompositeSortKey(input.user.uid, now),
        }),
      })
    );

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
      handleDatabaseError(err, OperationType.CREATE, `usdtOrders/${orderId}`);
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
  const db = getRealtimeDb();
  try {
    const q = query(
      ref(db, 'usdtOrders'),
      orderByChild('userIdCreatedAt'),
      startAt(`${uid}_`),
      endAt(`${uid}_\uf8ff`),
      limitToLast(limitCount)
    );
    const snap = await withRtdbTimeout(get(q));
    const list = snapshotEntries<Omit<UsdtOrder, 'id'>>(snap)
      .map(({ id, data }) =>
        stripUsdtOrderProofForList({
          ...data,
          id,
          createdAt: parseTimestampMs(data.createdAt),
        } as UsdtOrder)
      )
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

    const store = readLocalStore();
    for (const ord of list) {
      const { id, ...rest } = ord;
      store.usdtOrders[id] = rest;
    }
    writeLocalStore(store);
    return list;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      console.warn('Optional RTDB node "usdtOrders" is not readable; returning cached/empty list.');
    }
    const store = readLocalStore();
    return Object.entries(store.usdtOrders)
      .filter(([, o]) => o && o.userId === uid)
      .map(([id, o]) => stripUsdtOrderProofForList({ id, ...o }))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
      .slice(0, limitCount);
  }
}

export function subscribeUserUsdtOrdersRealtime(
  uid: string,
  onUsdtOrders: (orders: UsdtOrder[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  if (!uid) return () => {};
  const db = getRealtimeDb();
  let disposed = false;

  const q = query(
    ref(db, 'usdtOrders'),
    orderByChild('userIdCreatedAt'),
    startAt(`${uid}_`),
    endAt(`${uid}_\uf8ff`),
    limitToLast(limitCount)
  );
  const unsub = onValue(
    q,
    (snap) => {
      if (disposed) return;
      const list = snapshotEntries<Omit<UsdtOrder, 'id'>>(snap)
        .map(({ id, data }) => ({
          ...data,
          id,
          createdAt: parseTimestampMs(data.createdAt),
        } as UsdtOrder))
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
      if (isPermissionDeniedError(err)) {
        console.warn('Optional RTDB node "usdtOrders" is not readable for user listener; using cached/empty list.');
        const store = readLocalStore();
        const fallback = Object.entries(store.usdtOrders || {})
          .filter(([, o]) => o && o.userId === uid)
          .map(([id, o]) => stripUsdtOrderProofForList({ id, ...o }))
          .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
          .slice(0, limitCount);
        onUsdtOrders(fallback);
        return;
      }
      console.warn('RTDB user USDT orders listener error:', err);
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

export function subscribeAdminUsdtOrdersRealtime(
  onOrders: (orders: UsdtOrder[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  const db = getRealtimeDb();
  let disposed = false;

  const q = query(ref(db, 'usdtOrders'), orderByChild('createdAt'), limitToLast(limitCount));
  const unsub = onValue(
    q,
    (snap) => {
      if (disposed) return;
      const list = snapshotEntries<Omit<UsdtOrder, 'id'>>(snap)
        .map(({ id, data }) => ({
          ...data,
          id,
          createdAt: parseTimestampMs(data.createdAt),
        } as UsdtOrder))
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
      if (isPermissionDeniedError(err)) {
        console.warn('Optional RTDB node "usdtOrders" is not readable for admin listener; using cached/empty list.');
        const store = readLocalStore();
        const fallback = Object.entries(store.usdtOrders || {})
          .filter(([, o]) => Boolean(o))
          .map(([id, o]) => stripUsdtOrderProofForList({ id, ...o }))
          .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
          .slice(0, limitCount);
        onOrders(fallback);
        return;
      }
      console.warn('RTDB admin USDT orders listener error:', err);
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

export async function getAllUsdtOrders(
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<UsdtOrder[]> {
  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();
  try {
    const q = query(ref(db, 'usdtOrders'), orderByChild('createdAt'), limitToLast(limitCount));
    const snap = await withRtdbTimeout(get(q));
    const list = snapshotEntries<Omit<UsdtOrder, 'id'>>(snap)
      .map(({ id, data }) =>
        stripUsdtOrderProofForList({
          ...data,
          id,
          createdAt: parseTimestampMs(data.createdAt),
        } as UsdtOrder)
      )
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

    const store = readLocalStore();
    for (const ord of list) {
      const { id, ...rest } = ord;
      store.usdtOrders[id] = rest;
    }
    writeLocalStore(store);
    return list;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      console.warn('Optional RTDB node "usdtOrders" is not readable; returning cached/empty list.');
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
  const db = getRealtimeDb();
  try {
    const q = query(
      ref(db, 'usdtOrders'),
      orderByChild('createdAt'),
      endBefore(beforeCreatedAt),
      limitToLast(pageSize)
    );
    const snap = await withRtdbTimeout(get(q));
    return snapshotEntries<Omit<UsdtOrder, 'id'>>(snap)
      .map(({ id, data }) =>
        stripUsdtOrderProofForList({
          ...data,
          id,
          createdAt: parseTimestampMs(data.createdAt),
        } as UsdtOrder)
      )
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      console.warn('Optional RTDB node "usdtOrders" is not readable during pagination; returning empty page.');
      return [];
    }
    throw err;
  }
}

export async function approveUsdtOrder(orderId: string, actorRole?: UserRole): Promise<void> {
  if (actorRole !== 'admin') {
    throw new Error('Access denied: only administrators can approve USDT orders.');
  }

  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();
  const now = Date.now();

  try {
    let txErr: Error | null = null;
    const orderRef = ref(db, `usdtOrders/${orderId}`);
    const preOrderSnap = await withRtdbTimeout(get(orderRef));
    if (!preOrderSnap.exists()) {
      throw new Error(`USDT order not found at usdtOrders/${orderId}.`);
    }
    const orderTx = await withRtdbTimeout(
      runTransaction(orderRef, (current) => {
        if (current === null) return null;
        if (current.status !== 'pending') {
          txErr = new Error('This USDT order has already been processed.');
          return;
        }
        return {
          ...current,
          status: 'approved',
          processedAt: now,
          approvedAt: now,
        };
      })
    );
    if (txErr) throw txErr;
    if (!orderTx.committed || !orderTx.snapshot.exists()) {
      throw new Error('This USDT order has already been processed.');
    }

    const order = orderTx.snapshot.val() as Omit<UsdtOrder, 'id'>;
    const creditInr = Math.round(Number(order.calculatedInr || 0) * 100) / 100;
    const creditUsdt = Math.round(Number(order.amountUsdt || 0) * 10000) / 10000;

    let updatedBalance = 0;
    let userErr: Error | null = null;
    const userRef = ref(db, `users/${order.userId}`);
    const preUserSnap = await withRtdbTimeout(get(userRef));
    if (!preUserSnap.exists()) {
      throw new Error(`Associated user account not found at users/${order.userId}.`);
    }
    const userTx = await withRtdbTimeout(
      runTransaction(userRef, (current) => {
        if (current === null) return null;
        const userData = normalizeUserRecord(
          order.userId,
          current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        updatedBalance = Math.round((Number(userData.walletBalance || 0) + creditInr) * 100) / 100;
        const nextUsdt =
          Math.round((Number(userData.usdtBalance || 0) + creditUsdt) * 10000) / 10000;
        return {
          ...current,
          balance: updatedBalance,
          walletBalance: updatedBalance,
          usdtBalance: nextUsdt,
        };
      })
    );
    if (userErr) throw userErr;
    if (!userTx.committed || !userTx.snapshot.exists()) {
      throw new Error('Unable to credit user wallet.');
    }

    const txId = generateId('TXN');
    const notifId = generateId('NTF');
    const logId = generateId('TOK');
    const activityMessage = `USDT Deposit (${order.amountUsdt} USDT · ${order.network}) Approved! ₹${creditInr.toLocaleString('en-IN')} added to your wallet.`;

    const txPayload = buildTransactionPayload(txId, {
      uid: order.userId,
      type: 'usdt_credit',
      title: `USDT Deposit Approved (${order.amountUsdt} USDT · ${order.network})`,
      message: activityMessage,
      status: 'approved',
      amount: creditInr,
      balanceAfter: updatedBalance,
      orderId,
      createdAt: now,
    });
    const notifPayload = buildNotificationPayload(notifId, {
      uid: order.userId,
      orderId,
      orderKind: 'usdt',
      status: 'approved',
      title: 'USDT Deposit Approved',
      message: activityMessage,
      amount: creditInr,
      read: false,
      createdAt: now,
    });

    await withRtdbTimeout(
      update(ref(db), stripUndefinedDeep({
        [`transactions/${order.userId}/${txId}`]: txPayload,
        [`recentActivity/${txId}`]: txPayload,
        [`tokenLogs/${logId}`]: {
          id: logId,
          uid: order.userId,
          title: txPayload.title,
          amount: creditInr,
          createdAt: now,
          kind: 'usdt_credit',
        },
        [`notifications/${order.userId}/${notifId}`]: notifPayload,
      }))
    );
  } catch (err) {
    console.error(`RTDB approveUsdtOrder error at usdtOrders/${orderId}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `usdtOrders/${orderId}`);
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
  const db = getRealtimeDb();
  const now = Date.now();
  const cleanReason = (
    (rejectionReason || '').trim() || 'TXID or deposit proof could not be verified.'
  ).slice(0, 280);

  try {
    let txErr: Error | null = null;
    const orderRef = ref(db, `usdtOrders/${orderId}`);
    const preOrderSnap = await withRtdbTimeout(get(orderRef));
    if (!preOrderSnap.exists()) {
      throw new Error(`USDT order not found at usdtOrders/${orderId}.`);
    }
    const orderTx = await withRtdbTimeout(
      runTransaction(orderRef, (current) => {
        if (current === null) return null;
        if (current.status !== 'pending') {
          txErr = new Error('This USDT order has already been processed.');
          return;
        }
        return {
          ...current,
          status: 'rejected',
          rejectionReason: cleanReason,
          processedAt: now,
          rejectedAt: now,
        };
      })
    );
    if (txErr) throw txErr;
    if (!orderTx.committed || !orderTx.snapshot.exists()) {
      throw new Error('This USDT order has already been processed.');
    }

    const order = orderTx.snapshot.val() as Omit<UsdtOrder, 'id'>;
    const userSnap = await withRtdbTimeout(get(ref(db, `users/${order.userId}`)));
    const userData = userSnap.exists()
      ? normalizeUserRecord(
          order.userId,
          userSnap.val() as Partial<Omit<UserRecord, 'uid'>> & {
            phone?: unknown;
            balance?: unknown;
          }
        )
      : null;

    const txId = generateId('TXN');
    const notifId = generateId('NTF');
    const rejectMessage = `USDT Order (${order.amountUsdt} USDT) Rejected. Reason: ${cleanReason}`;

    const txPayload = buildTransactionPayload(txId, {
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
    });
    const notifPayload = buildNotificationPayload(notifId, {
      uid: order.userId,
      orderId,
      orderKind: 'usdt',
      status: 'rejected',
      title: 'USDT Order Rejected',
      message: rejectMessage,
      amount: Number(order.calculatedInr || 0),
      read: false,
      createdAt: now,
    });

    await withRtdbTimeout(
      update(ref(db), stripUndefinedDeep({
        [`transactions/${order.userId}/${txId}`]: txPayload,
        [`recentActivity/${txId}`]: txPayload,
        [`notifications/${order.userId}/${notifId}`]: notifPayload,
      }))
    );
  } catch (err) {
    console.error(`RTDB rejectUsdtOrder error at usdtOrders/${orderId}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `usdtOrders/${orderId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to reject USDT order.'));
  }
}
