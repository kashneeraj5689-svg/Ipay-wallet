import {
  get,
  limitToLast,
  onValue,
  orderByChild,
  query,
  ref,
  runTransaction,
  set,
  update,
  type Database,
} from 'firebase/database';
import {
  appendTransactionLocal,
  appendTransactionRtdb,
  DEFAULT_QUERY_LIMIT,
  generateId,
  getFirebaseAuth,
  getReadableFirebaseError,
  getRealtimeDb,
  type LocalRtdbShape,
  normalizeUserRecord,
  parseTimestampMs,
  readLocalStore,
  snapshotEntries,
  stripUndefinedDeep,
  waitForAuthReady,
  withRtdbTimeout,
  writeLocalStore,
} from './core';
import type {
  AppNotification,
  OrderRecord,
  ReferralDoc,
  ReferralMemberNode,
  TeamMemberSummary,
  TeamSummary,
  UserRecord,
} from '../../types/ipay';

export function syncReferralOnRegisterLocal(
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

export async function resolveUserByReferralCodeRtdb(
  db: Database,
  code: string
): Promise<UserRecord | null> {
  const cleanCode = (code || '').trim().toUpperCase();
  if (!cleanCode) return null;

  try {
    const codeSnap = await withRtdbTimeout(get(ref(db, `referralCodes/${cleanCode}`)));
    if (codeSnap.exists()) {
      const ownerUid = String((codeSnap.val() as { ownerUid?: string }).ownerUid || '');
      if (ownerUid) {
        const userSnap = await withRtdbTimeout(get(ref(db, `users/${ownerUid}`)));
        if (userSnap.exists()) {
          return normalizeUserRecord(
            ownerUid,
            userSnap.val() as Partial<Omit<UserRecord, 'uid'>> & {
              phone?: unknown;
              balance?: unknown;
            }
          );
        }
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

export async function syncReferralOnRegisterRtdb(
  db: Database,
  newUid: string,
  newUser: Omit<UserRecord, 'uid'>
): Promise<void> {
  const refCode = (newUser.referredBy || '').trim().toUpperCase();
  if (!refCode) return;

  try {
    const levelAUser = await resolveUserByReferralCodeRtdb(db, refCode);
    if (!levelAUser || levelAUser.uid === newUid) return;

    const updates: Record<string, unknown> = {
      [`referrals/${levelAUser.uid}/members/${newUid}`]: {
        uid: newUid,
        name: newUser.name,
        mobile: newUser.mobile,
        referralCode: newUser.referralCode,
        level: 'A',
        buyVolume: 0,
        earnedCommission: 0,
        createdAt: newUser.createdAt,
      },
    };

    const refTxId = generateId('TXN');
    const refMsg = `${newUser.name} registered using your referral code ${refCode}.`;
    const refTxPayload = {
      id: refTxId,
      uid: levelAUser.uid,
      type: 'referral_joined',
      title: 'New Referral Joined!',
      message: refMsg,
      status: 'info',
      amount: 0,
      balanceAfter: Number(levelAUser.walletBalance || 0),
      createdAt: newUser.createdAt,
    };
    updates[`transactions/${levelAUser.uid}/${refTxId}`] = refTxPayload;
    updates[`recentActivity/${refTxId}`] = refTxPayload;

    const levelBCode = (levelAUser.referredBy || '').trim().toUpperCase();
    if (levelBCode) {
      const levelBUser = await resolveUserByReferralCodeRtdb(db, levelBCode);
      if (levelBUser && levelBUser.uid !== newUid && levelBUser.uid !== levelAUser.uid) {
        updates[`referrals/${levelBUser.uid}/members/${newUid}`] = {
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
    }

    await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));
  } catch {
    // Non-fatal referral sync
  }
}

/**
 * Buy-only referral commission credit (Level A: 0.5%, Level B: 0.25%).
 * Strictly idempotent via `order.referralCommissionCredited` flag.
 */
export function creditReferralCommissionsForBuyOrderLocal(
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
    levelAUser.balance = nextBalance;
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
    levelBUser.balance = nextBalanceB;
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

export async function creditReferralCommissionsForBuyOrderRtdb(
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
    if (orderAmount <= 0 || !order.uid) return;

    const buyerSnap = await withRtdbTimeout(get(ref(db, `users/${order.uid}`)));
    if (!buyerSnap.exists()) return;
    const buyer = normalizeUserRecord(
      order.uid,
      buyerSnap.val() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    );

    const buyerRefCode = (buyer.referredBy || '').trim().toUpperCase();
    if (!buyerRefCode) return;

    const levelAUser = await resolveUserByReferralCodeRtdb(db, buyerRefCode);
    if (!levelAUser || levelAUser.uid === buyer.uid) return;

    const levelAComm = Math.round(orderAmount * 0.005 * 100) / 100;
    if (levelAComm > 0) {
      let nextBalA = 0;
      const userTx = await withRtdbTimeout(
        runTransaction(ref(db, `users/${levelAUser.uid}`), (cur) => {
          if (!cur) return;
          const prevBal = Number(cur.walletBalance ?? cur.balance ?? 0);
          const prevComm = Number(cur.totalCommission || 0);
          nextBalA = Math.round((prevBal + levelAComm) * 100) / 100;
          return {
            ...cur,
            balance: nextBalA,
            walletBalance: nextBalA,
            totalCommission: Math.round((prevComm + levelAComm) * 100) / 100,
          };
        })
      );
      if (userTx.committed) {
        await appendTransactionRtdb(db, {
          uid: levelAUser.uid,
          type: 'referral_commission',
          title: `Level A Referral Commission (+0.5% on ${buyer.name} Buy)`,
          message: `Earned ₹${levelAComm} Level A referral commission.`,
          status: 'approved',
          amount: levelAComm,
          balanceAfter: nextBalA,
          orderId,
          createdAt: now,
          tokenKind: 'referral_commission',
        });
      }
    }

    const memberARef = ref(db, `referrals/${levelAUser.uid}/members/${order.uid}`);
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
    const levelBUser = await resolveUserByReferralCodeRtdb(db, levelBCode);
    if (!levelBUser || levelBUser.uid === buyer.uid || levelBUser.uid === levelAUser.uid) return;

    const levelBComm = Math.round(orderAmount * 0.0025 * 100) / 100;
    if (levelBComm > 0) {
      let nextBalB = 0;
      const userTxB = await withRtdbTimeout(
        runTransaction(ref(db, `users/${levelBUser.uid}`), (cur) => {
          if (!cur) return;
          const prevBal = Number(cur.walletBalance ?? cur.balance ?? 0);
          const prevComm = Number(cur.totalCommission || 0);
          nextBalB = Math.round((prevBal + levelBComm) * 100) / 100;
          return {
            ...cur,
            balance: nextBalB,
            walletBalance: nextBalB,
            totalCommission: Math.round((prevComm + levelBComm) * 100) / 100,
          };
        })
      );
      if (userTxB.committed) {
        await appendTransactionRtdb(db, {
          uid: levelBUser.uid,
          type: 'referral_commission',
          title: `Level B Referral Commission (+0.25% on ${buyer.name} Buy)`,
          message: `Earned ₹${levelBComm} Level B referral commission.`,
          status: 'approved',
          amount: levelBComm,
          balanceAfter: nextBalB,
          orderId,
          createdAt: now,
          tokenKind: 'referral_commission',
        });
      }
    }

    const memberBRef = ref(db, `referrals/${levelBUser.uid}/members/${order.uid}`);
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
  } catch {
    // Non-blocking referral bonus sync
  }
}

export function subscribeUserReferralsRealtime(
  uid: string,
  onReferrals: (referrals: ReferralDoc[]) => void,
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  if (!uid) {
    onReferrals([]);
    return () => {};
  }
  const db = getRealtimeDb();
  let disposed = false;

  const referralsQuery = query(
    ref(db, `referrals/${uid}/members`),
    orderByChild('createdAt'),
    limitToLast(limitCount)
  );

  const unsub = onValue(
    referralsQuery,
    (snap) => {
      if (disposed) return;
      const list: ReferralDoc[] = snapshotEntries<Partial<ReferralMemberNode> & Partial<ReferralDoc>>(snap)
        .map(({ id, data }): ReferralDoc => ({
          uid: String(data.uid || id),
          name: String(data.name || 'iPay User'),
          phone: String(data.phone || data.mobile || ''),
          mobile: String(data.mobile || data.phone || ''),
          email: data.email ? String(data.email) : undefined,
          joinedAt: parseTimestampMs(data.joinedAt || data.createdAt),
          status: data.status === 'blocked' ? 'blocked' : 'active',
          level: data.level === 'B' ? 'B' : 'A',
        }))
        .sort((a, b) => (b.joinedAt || 0) - (a.joinedAt || 0));
      onReferrals(list);
    },
    (err) => {
      if (disposed) return;
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync referrals.')));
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
  onError?: (err: Error) => void,
  limitCount = DEFAULT_QUERY_LIMIT
): () => void {
  if (!uid) return () => {};
  const db = getRealtimeDb();
  let disposed = false;

  const q = query(
    ref(db, `notifications/${uid}`),
    orderByChild('createdAt'),
    limitToLast(limitCount)
  );
  const unsub = onValue(
    q,
    (snap) => {
      if (disposed) return;
      const list = snapshotEntries<Partial<AppNotification>>(snap)
        .map(({ id, data }) => ({
          id,
          uid,
          orderId: String(data.orderId || ''),
          orderKind: data.orderKind === 'usdt' ? 'usdt' : 'order',
          status:
            data.status === 'approved' || data.status === 'rejected' ? data.status : 'info',
          title: String(data.title || 'Order Update'),
          message: String(data.message || ''),
          amount: Number(data.amount || 0),
          read: Boolean(data.read),
          createdAt: parseTimestampMs(data.createdAt),
        } as AppNotification))
        .sort((a, b) => b.createdAt - a.createdAt);
      onNotifications(list);
    },
    (err) => {
      if (disposed) return;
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

export async function markNotificationRead(notifId: string, uid?: string): Promise<void> {
  if (!notifId) return;
  const resolvedUid = uid || getFirebaseAuth().currentUser?.uid || '';
  if (!resolvedUid) return;
  const db = getRealtimeDb();
  await withRtdbTimeout(
    update(ref(db, `notifications/${resolvedUid}/${notifId}`), { read: true })
  ).catch(() => {});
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

  await waitForAuthReady();
  const db = getRealtimeDb();
  const membersMap = new Map<string, TeamMemberSummary>();

  try {
    const membersSnap = await withRtdbTimeout(
      get(
        query(
          ref(db, `referrals/${user.uid}/members`),
          orderByChild('createdAt'),
          limitToLast(DEFAULT_QUERY_LIMIT)
        )
      )
    );
    if (membersSnap.exists()) {
      for (const { id, data } of snapshotEntries<Partial<ReferralMemberNode>>(membersSnap)) {
        const uid = String(data.uid || id);
        membersMap.set(uid, {
          uid,
          name: String(data.name || 'iPay User'),
          mobile: String(data.mobile || ''),
          level: data.level === 'B' ? 'B' : 'A',
          volume: Number(data.buyVolume || 0),
          earnedCommission: Number(data.earnedCommission || 0),
          createdAt: parseTimestampMs(data.createdAt),
        });
      }
    }
  } catch {
    // ignore and compute from local/bounded queries below
  }

  try {
    const [usersSnap, ordersSnap] = await withRtdbTimeout(
      Promise.all([
        get(query(ref(db, 'users'), orderByChild('createdAt'), limitToLast(DEFAULT_QUERY_LIMIT))),
        get(query(ref(db, 'orders'), orderByChild('createdAt'), limitToLast(DEFAULT_QUERY_LIMIT))),
      ])
    );

    const recentUsers: UserRecord[] = usersSnap.exists()
      ? snapshotEntries<Partial<Omit<UserRecord, 'uid'>>>(usersSnap).map(({ id, data }) =>
          normalizeUserRecord(id, data)
        )
      : [];
    const recentOrders: OrderRecord[] = ordersSnap.exists()
      ? snapshotEntries<Omit<OrderRecord, 'orderId'>>(ordersSnap).map(({ id, data }) => ({
          ...data,
          orderId: id,
        }))
      : [];

    const completedBuyByUid = new Map<string, number>();
    for (const ord of recentOrders) {
      if (ord.type === 'BUY' && (ord.status === 'approved' || ord.status === 'completed')) {
        completedBuyByUid.set(
          ord.uid,
          (completedBuyByUid.get(ord.uid) || 0) + Number(ord.amount || 0)
        );
      }
    }

    const levelAUsers = recentUsers.filter(
      (u) => u.uid !== user.uid && (u.referredBy || '').trim().toUpperCase() === code
    );
    const levelACodes = new Set(
      levelAUsers.map((u) => (u.referralCode || '').trim().toUpperCase()).filter(Boolean)
    );
    const levelBUsers = recentUsers.filter(
      (u) =>
        u.uid !== user.uid &&
        !levelAUsers.some((a) => a.uid === u.uid) &&
        levelACodes.has((u.referredBy || '').trim().toUpperCase())
    );

    for (const m of levelAUsers) {
      if (!membersMap.has(m.uid)) {
        const vol = completedBuyByUid.get(m.uid) || 0;
        membersMap.set(m.uid, {
          uid: m.uid,
          name: m.name || 'iPay User',
          mobile: m.mobile || '',
          level: 'A',
          volume: vol,
          earnedCommission: Math.round(vol * 0.005 * 100) / 100,
          createdAt: Number(m.createdAt || 0),
        });
      }
    }

    for (const m of levelBUsers) {
      if (!membersMap.has(m.uid)) {
        const vol = completedBuyByUid.get(m.uid) || 0;
        membersMap.set(m.uid, {
          uid: m.uid,
          name: m.name || 'iPay User',
          mobile: m.mobile || '',
          level: 'B',
          volume: vol,
          earnedCommission: Math.round(vol * 0.0025 * 100) / 100,
          createdAt: Number(m.createdAt || 0),
        });
      }
    }
  } catch {
    // non-fatal
  }

  const members = Array.from(membersMap.values()).sort(
    (a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)
  );

  let levelACount = 0;
  let levelAVolume = 0;
  let levelACommission = 0;
  let levelBCount = 0;
  let levelBVolume = 0;
  let levelBCommission = 0;

  for (const m of members) {
    if (m.level === 'A') {
      levelACount += 1;
      levelAVolume += m.volume;
      levelACommission += m.earnedCommission;
    } else {
      levelBCount += 1;
      levelBVolume += m.volume;
      levelBCommission += m.earnedCommission;
    }
  }

  return {
    levelACount,
    levelACommission: Math.round(levelACommission * 100) / 100,
    levelAVolume,
    levelBCount,
    levelBCommission: Math.round(levelBCommission * 100) / 100,
    levelBVolume,
    totalTeamCount: levelACount + levelBCount,
    totalTeamVolume: levelAVolume + levelBVolume,
    totalTeamCommission: Math.round((levelACommission + levelBCommission) * 100) / 100,
    members,
  };
}
