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
  DEFAULT_SETTINGS,
  generateId,
  getFirebaseAuth,
  getLocalCachedSettings,
  getReadableFirebaseError,
  getRealtimeDb,
  isPermissionDeniedError,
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
import { generateReferralCode } from '../utils';
import type {
  AppNotification,
  AppSettings,
  CommissionHistoryRecord,
  OrderRecord,
  OrderType,
  ReferralDoc,
  ReferralMemberNode,
  ReferralSyncResult,
  TeamMemberSummary,
  TeamSummary,
  UserRecord,
} from '../../types/ipay';

const TEAM_QUERY_LIMIT = 200;

async function readCommissionRatesRtdb(db: Database): Promise<{ l1: number; l2: number }> {
  try {
    const snap = await withRtdbTimeout(get(ref(db, 'settings')));
    if (snap.exists()) {
      const s = snap.val() as Partial<AppSettings>;
      const l1 = Number(s.level1CommissionPercent ?? DEFAULT_SETTINGS.level1CommissionPercent ?? 0.9);
      const l2 = Number(s.level2CommissionPercent ?? DEFAULT_SETTINGS.level2CommissionPercent ?? 0.45);
      return {
        l1: Number.isFinite(l1) && l1 >= 0 ? l1 : 0.9,
        l2: Number.isFinite(l2) && l2 >= 0 ? l2 : 0.45,
      };
    }
  } catch {
    // fall through to cached settings
  }
  const cached = getLocalCachedSettings();
  const l1 = Number(cached.level1CommissionPercent ?? 0.9);
  const l2 = Number(cached.level2CommissionPercent ?? 0.45);
  return {
    l1: Number.isFinite(l1) && l1 >= 0 ? l1 : 0.9,
    l2: Number.isFinite(l2) && l2 >= 0 ? l2 : 0.45,
  };
}

function getCommissionRatesLocal(store: LocalRtdbShape): { l1: number; l2: number } {
  const l1 = Number(store.settings?.level1CommissionPercent ?? DEFAULT_SETTINGS.level1CommissionPercent ?? 0.9);
  const l2 = Number(store.settings?.level2CommissionPercent ?? DEFAULT_SETTINGS.level2CommissionPercent ?? 0.45);
  return {
    l1: Number.isFinite(l1) && l1 >= 0 ? l1 : 0.9,
    l2: Number.isFinite(l2) && l2 >= 0 ? l2 : 0.45,
  };
}

export async function generateUniqueReferralCodeRtdb(
  db: Database,
  takenCodes?: Set<string>
): Promise<string> {
  const store = readLocalStore();
  const localCodes = new Set(
    Object.values(store.users)
      .map((u) => (u?.referralCode || '').trim().toUpperCase())
      .filter(Boolean)
  );

  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = generateReferralCode();
    if (candidate.startsWith('IPAY')) continue;
    if (takenCodes?.has(candidate) || localCodes.has(candidate)) continue;
    try {
      const snap = await withRtdbTimeout(get(ref(db, `referralCodes/${candidate}`)));
      if (!snap.exists()) {
        return candidate;
      }
    } catch {
      return candidate;
    }
  }
  return generateReferralCode();
}

export function syncReferralOnRegisterLocal(
  store: LocalRtdbShape,
  newUid: string,
  newUser: Omit<UserRecord, 'uid'>
): void {
  const refInput = (newUser.referredBy || '').trim();
  const refUpper = refInput.toUpperCase();
  if (!refInput) return;

  const levelAEntry = Object.entries(store.users).find(
    ([uid, u]) =>
      uid !== newUid &&
      (uid === refInput || (u.referralCode || '').trim().toUpperCase() === refUpper)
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

  const levelBRef = (newUser.level2Upline || levelAUser.referredBy || '').trim();
  const levelBUpper = levelBRef.toUpperCase();
  if (!levelBRef) return;
  const levelBEntry = Object.entries(store.users).find(
    ([uid, u]) =>
      uid !== newUid &&
      uid !== levelAUid &&
      (uid === levelBRef || (u.referralCode || '').trim().toUpperCase() === levelBUpper)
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

/**
 * Resolves an existing user by referral code (case-insensitive) OR UID.
 * Checks `referralCodes/{code}`, direct `users/{id}`, and falls back to scanning `users`.
 */
export async function resolveUserByReferralCodeRtdb(
  db: Database,
  codeOrUid: string
): Promise<UserRecord | null> {
  const raw = (codeOrUid || '').trim();
  if (!raw) return null;
  const cleanCode = raw.toUpperCase();

  // 1. Check referralCodes index (fast path)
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

  // 2. Check direct UID lookup (handles UID-based referredBy / level2Upline)
  if (!/[.#$[\]/]/.test(raw)) {
    try {
      const directSnap = await withRtdbTimeout(get(ref(db, `users/${raw}`)));
      if (directSnap.exists()) {
        return normalizeUserRecord(
          raw,
          directSnap.val() as Partial<Omit<UserRecord, 'uid'>> & {
            phone?: unknown;
            balance?: unknown;
          }
        );
      }
    } catch {
      // fallback below
    }
  }

  // 3. Scan RTDB users node for legacy users missing referralCodes index
  try {
    const usersSnap = await withRtdbTimeout(get(ref(db, 'users')));
    if (usersSnap.exists()) {
      const entries = snapshotEntries<
        Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
      >(usersSnap);
      const found = entries.find(
        ({ id, data }) =>
          id === raw || (data?.referralCode || '').trim().toUpperCase() === cleanCode
      );
      if (found) {
        return normalizeUserRecord(found.id, found.data);
      }
    }
  } catch {
    // fallback below
  }

  // 4. Local cache fallback
  const store = readLocalStore();
  const entry = Object.entries(store.users).find(
    ([uid, u]) =>
      u && (uid === raw || (u.referralCode || '').trim().toUpperCase() === cleanCode)
  );
  return entry ? normalizeUserRecord(entry[0], entry[1]) : null;
}

export async function syncReferralOnRegisterRtdb(
  db: Database,
  newUid: string,
  newUser: Omit<UserRecord, 'uid'>,
  knownLevel1?: UserRecord | null,
  knownLevel2?: UserRecord | null
): Promise<void> {
  const refInput = (newUser.referredBy || '').trim();
  if (!refInput) return;

  try {
    const levelAUser = knownLevel1 || (await resolveUserByReferralCodeRtdb(db, refInput));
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
    const refMsg = `${newUser.name} registered using your referral code ${levelAUser.referralCode || refInput.toUpperCase()}.`;
    const refTxPayload = {
      id: refTxId,
      uid: levelAUser.uid,
      type: 'referral_joined',
      title: 'New Level 1 Referral Joined!',
      message: refMsg,
      status: 'info',
      amount: 0,
      balanceAfter: Number(levelAUser.walletBalance || 0),
      createdAt: newUser.createdAt,
    };
    updates[`transactions/${levelAUser.uid}/${refTxId}`] = refTxPayload;
    updates[`recentActivity/${refTxId}`] = refTxPayload;

    const levelBRef = (newUser.level2Upline || levelAUser.referredBy || '').trim();
    const levelBUser =
      knownLevel2 !== undefined
        ? knownLevel2
        : levelBRef
          ? await resolveUserByReferralCodeRtdb(db, levelBRef)
          : null;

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

    await withRtdbTimeout(update(ref(db), stripUndefinedDeep(updates)));
  } catch {
    // Non-fatal referral sync
  }
}

async function writeCommissionHistoryRtdb(
  db: Database,
  entry: Omit<CommissionHistoryRecord, 'id'>
): Promise<void> {
  const histId = generateId('COM');
  const payload: CommissionHistoryRecord = { id: histId, ...entry };

  // Save in local fallback store so UI stays instant even if optional RTDB node rules restrict writes
  try {
    const store = readLocalStore();
    if (!store.commissionHistory[entry.recipientUid]) {
      store.commissionHistory[entry.recipientUid] = {};
    }
    const { id: _id, ...rest } = payload;
    store.commissionHistory[entry.recipientUid][histId] = rest;
    writeLocalStore(store);
  } catch {
    // ignore storage errors
  }

  try {
    await withRtdbTimeout(
      set(ref(db, `commissionHistory/${entry.recipientUid}/${histId}`), stripUndefinedDeep(payload))
    );
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      console.warn(
        `Optional RTDB node "commissionHistory/${entry.recipientUid}" write skipped (permission denied).`
      );
    }
  }
}

/**
 * 2-Level Team Commission credit for completed/approved BUY & SELL orders.
 * Strictly idempotent via `commissionPaid` (and honors legacy `referralCommissionCredited`).
 * Credits `teamCommissionWallet` + `totalTeamEarnings` (+ legacy `totalCommission`).
 */
export function creditReferralCommissionsForBuyOrderLocal(
  store: LocalRtdbShape,
  orderId: string,
  now: number
): void {
  const order = store.orders[orderId];
  if (!order) return;
  if (order.status !== 'completed' && order.status !== 'approved') return;
  if (order.commissionPaid || order.referralCommissionCredited) return;

  const isEligibleType =
    order.type === 'BUY' || order.type === 'SELL' || order.type === 'sell_inr';
  if (!isEligibleType) return;

  order.commissionPaid = true;
  order.referralCommissionCredited = true;

  const actor = store.users[order.uid];
  if (!actor) return;
  const actorRef = (actor.referredBy || '').trim();
  if (!actorRef) return;

  const orderAmount = Number(order.amount || 0);
  if (orderAmount <= 0) return;

  const { l1: l1Percent, l2: l2Percent } = getCommissionRatesLocal(store);
  const orderLabel = order.type === 'BUY' ? 'Buy' : 'Sell';

  const levelAEntry = Object.entries(store.users).find(
    ([uid, u]) =>
      uid !== order.uid &&
      (uid === actorRef || (u.referralCode || '').trim().toUpperCase() === actorRef.toUpperCase())
  );
  if (!levelAEntry) return;

  const [levelAUid, levelAUser] = levelAEntry;
  const levelAComm = Math.round(orderAmount * (l1Percent / 100) * 100) / 100;
  if (levelAComm > 0) {
    const nextTeamWallet =
      Math.round((Number(levelAUser.teamCommissionWallet ?? 0) + levelAComm) * 100) / 100;
    const nextTeamEarnings =
      Math.round(
        (Number(levelAUser.totalTeamEarnings ?? levelAUser.totalCommission ?? 0) + levelAComm) *
          100
      ) / 100;
    levelAUser.teamCommissionWallet = nextTeamWallet;
    levelAUser.totalTeamEarnings = nextTeamEarnings;
    levelAUser.totalCommission =
      Math.round((Number(levelAUser.totalCommission || 0) + levelAComm) * 100) / 100;

    appendTransactionLocal(store, {
      uid: levelAUid,
      type: 'referral_commission',
      title: `Level 1 Commission (+${l1Percent}% on ${actor.name} ${orderLabel})`,
      amount: levelAComm,
      balanceAfter: Number(levelAUser.walletBalance || 0),
      orderId,
      createdAt: now,
      tokenKind: 'referral_commission',
    });

    if (!store.commissionHistory[levelAUid]) store.commissionHistory[levelAUid] = {};
    store.commissionHistory[levelAUid][generateId('COM')] = {
      recipientUid: levelAUid,
      senderUid: order.uid,
      senderName: actor.name,
      level: 'Level 1',
      orderId,
      orderType: order.type,
      orderAmount,
      commissionRate: l1Percent,
      commissionAmount: levelAComm,
      createdAt: now,
    };
  }

  if (!store.referrals[levelAUid]) store.referrals[levelAUid] = { members: {} };
  if (!store.referrals[levelAUid].members) store.referrals[levelAUid].members = {};
  const existingAMember = store.referrals[levelAUid].members![order.uid];
  store.referrals[levelAUid].members![order.uid] = {
    uid: order.uid,
    name: actor.name,
    mobile: actor.mobile,
    referralCode: actor.referralCode,
    level: 'A',
    buyVolume: Number(existingAMember?.buyVolume || 0) + orderAmount,
    earnedCommission:
      Math.round((Number(existingAMember?.earnedCommission || 0) + levelAComm) * 100) / 100,
    createdAt: Number(existingAMember?.createdAt || actor.createdAt || now),
  };

  const levelBRef = (actor.level2Upline || levelAUser.referredBy || '').trim();
  if (!levelBRef) return;

  const levelBEntry = Object.entries(store.users).find(
    ([uid, u]) =>
      uid !== order.uid &&
      uid !== levelAUid &&
      (uid === levelBRef || (u.referralCode || '').trim().toUpperCase() === levelBRef.toUpperCase())
  );
  if (!levelBEntry) return;

  const [levelBUid, levelBUser] = levelBEntry;
  const levelBComm = Math.round(orderAmount * (l2Percent / 100) * 100) / 100;
  if (levelBComm > 0) {
    const nextTeamWalletB =
      Math.round((Number(levelBUser.teamCommissionWallet ?? 0) + levelBComm) * 100) / 100;
    const nextTeamEarningsB =
      Math.round(
        (Number(levelBUser.totalTeamEarnings ?? levelBUser.totalCommission ?? 0) + levelBComm) *
          100
      ) / 100;
    levelBUser.teamCommissionWallet = nextTeamWalletB;
    levelBUser.totalTeamEarnings = nextTeamEarningsB;
    levelBUser.totalCommission =
      Math.round((Number(levelBUser.totalCommission || 0) + levelBComm) * 100) / 100;

    appendTransactionLocal(store, {
      uid: levelBUid,
      type: 'referral_commission',
      title: `Level 2 Commission (+${l2Percent}% on ${actor.name} ${orderLabel})`,
      amount: levelBComm,
      balanceAfter: Number(levelBUser.walletBalance || 0),
      orderId,
      createdAt: now,
      tokenKind: 'referral_commission',
    });

    if (!store.commissionHistory[levelBUid]) store.commissionHistory[levelBUid] = {};
    store.commissionHistory[levelBUid][generateId('COM')] = {
      recipientUid: levelBUid,
      senderUid: order.uid,
      senderName: actor.name,
      level: 'Level 2',
      orderId,
      orderType: order.type,
      orderAmount,
      commissionRate: l2Percent,
      commissionAmount: levelBComm,
      createdAt: now,
    };
  }

  if (!store.referrals[levelBUid]) store.referrals[levelBUid] = { members: {} };
  if (!store.referrals[levelBUid].members) store.referrals[levelBUid].members = {};
  const existingBMember = store.referrals[levelBUid].members![order.uid];
  store.referrals[levelBUid].members![order.uid] = {
    uid: order.uid,
    name: actor.name,
    mobile: actor.mobile,
    referralCode: actor.referralCode,
    level: 'B',
    buyVolume: Number(existingBMember?.buyVolume || 0) + orderAmount,
    earnedCommission:
      Math.round((Number(existingBMember?.earnedCommission || 0) + levelBComm) * 100) / 100,
    createdAt: Number(existingBMember?.createdAt || actor.createdAt || now),
  };
}

/**
 * Triggers 2-level referral commissions (default Level 1: 0.9%, Level 2: 0.45%)
 * on BOTH completed/approved BUY and SELL orders.
 * Strictly idempotent via `commissionPaid` + legacy `referralCommissionCredited`.
 */
export async function creditReferralCommissionsForOrderRtdb(
  db: Database,
  orderId: string,
  now: number
): Promise<void> {
  if (!orderId) return;
  try {
    const orderRef = ref(db, `orders/${orderId}`);
    const tx = await withRtdbTimeout(
      runTransaction(orderRef, (current) => {
        if (!current) return;
        const isEligibleType =
          current.type === 'BUY' || current.type === 'SELL' || current.type === 'sell_inr';
        if (!isEligibleType) return;
        if (current.status !== 'completed' && current.status !== 'approved') return;
        if (current.commissionPaid || current.referralCommissionCredited) return;
        return {
          ...current,
          commissionPaid: true,
          referralCommissionCredited: true,
        };
      })
    );
    if (!tx.committed || !tx.snapshot.exists()) return;

    const order = tx.snapshot.val() as Omit<OrderRecord, 'orderId'>;
    const orderAmount = Number(order.amount || 0);
    if (orderAmount <= 0 || !order.uid) return;

    const actorSnap = await withRtdbTimeout(get(ref(db, `users/${order.uid}`)));
    if (!actorSnap.exists()) return;
    const actor = normalizeUserRecord(
      order.uid,
      actorSnap.val() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    );

    const actorRef = (actor.referredBy || '').trim();
    if (!actorRef) return;

    const levelAUser = await resolveUserByReferralCodeRtdb(db, actorRef);
    if (!levelAUser || levelAUser.uid === actor.uid) return;

    const { l1: l1Percent, l2: l2Percent } = await readCommissionRatesRtdb(db);
    const orderLabel = order.type === 'BUY' ? 'Buy' : 'Sell';

    // Level 1 Commission -> teamCommissionWallet + totalTeamEarnings
    const levelAComm = Math.round(orderAmount * (l1Percent / 100) * 100) / 100;
    if (levelAComm > 0) {
      let currentMainBalA = Number(levelAUser.walletBalance || 0);
      const userTx = await withRtdbTimeout(
        runTransaction(ref(db, `users/${levelAUser.uid}`), (cur) => {
          if (!cur) return;
          currentMainBalA = Number(cur.walletBalance ?? cur.balance ?? 0);
          const prevTeamWallet = Number(cur.teamCommissionWallet ?? 0);
          const prevTeamEarnings = Number(cur.totalTeamEarnings ?? cur.totalCommission ?? 0);
          const prevComm = Number(cur.totalCommission || 0);
          return {
            ...cur,
            teamCommissionWallet: Math.round((prevTeamWallet + levelAComm) * 100) / 100,
            totalTeamEarnings: Math.round((prevTeamEarnings + levelAComm) * 100) / 100,
            totalCommission: Math.round((prevComm + levelAComm) * 100) / 100,
          };
        })
      );
      if (userTx.committed) {
        await appendTransactionRtdb(db, {
          uid: levelAUser.uid,
          type: 'referral_commission',
          title: `Level 1 Commission (+${l1Percent}% on ${actor.name} ${orderLabel})`,
          message: `Earned ₹${levelAComm} Level 1 team commission in Team Commission Wallet.`,
          status: 'approved',
          amount: levelAComm,
          balanceAfter: currentMainBalA,
          orderId,
          createdAt: now,
          tokenKind: 'referral_commission',
        }).catch(() => {});

        await writeCommissionHistoryRtdb(db, {
          recipientUid: levelAUser.uid,
          senderUid: order.uid,
          senderName: actor.name,
          level: 'Level 1',
          orderId,
          orderType: order.type,
          orderAmount,
          commissionRate: l1Percent,
          commissionAmount: levelAComm,
          createdAt: now,
        });
      }
    }

    // Update Level 1 member stats
    const memberARef = ref(db, `referrals/${levelAUser.uid}/members/${order.uid}`);
    const memberASnap = await withRtdbTimeout(get(memberARef));
    const prevA = memberASnap.exists() ? (memberASnap.val() as Partial<ReferralMemberNode>) : null;
    await withRtdbTimeout(
      set(memberARef, {
        uid: order.uid,
        name: actor.name,
        mobile: actor.mobile,
        referralCode: actor.referralCode,
        level: 'A',
        buyVolume: Math.round((Number(prevA?.buyVolume || 0) + orderAmount) * 100) / 100,
        earnedCommission:
          Math.round((Number(prevA?.earnedCommission || 0) + levelAComm) * 100) / 100,
        createdAt: Number(prevA?.createdAt || actor.createdAt || now),
      })
    );

    // Level 2 Commission -> teamCommissionWallet + totalTeamEarnings
    const levelBRef = (actor.level2Upline || levelAUser.referredBy || '').trim();
    if (!levelBRef) return;
    const levelBUser = await resolveUserByReferralCodeRtdb(db, levelBRef);
    if (!levelBUser || levelBUser.uid === actor.uid || levelBUser.uid === levelAUser.uid) return;

    const levelBComm = Math.round(orderAmount * (l2Percent / 100) * 100) / 100;
    if (levelBComm > 0) {
      let currentMainBalB = Number(levelBUser.walletBalance || 0);
      const userTxB = await withRtdbTimeout(
        runTransaction(ref(db, `users/${levelBUser.uid}`), (cur) => {
          if (!cur) return;
          currentMainBalB = Number(cur.walletBalance ?? cur.balance ?? 0);
          const prevTeamWallet = Number(cur.teamCommissionWallet ?? 0);
          const prevTeamEarnings = Number(cur.totalTeamEarnings ?? cur.totalCommission ?? 0);
          const prevComm = Number(cur.totalCommission || 0);
          return {
            ...cur,
            teamCommissionWallet: Math.round((prevTeamWallet + levelBComm) * 100) / 100,
            totalTeamEarnings: Math.round((prevTeamEarnings + levelBComm) * 100) / 100,
            totalCommission: Math.round((prevComm + levelBComm) * 100) / 100,
          };
        })
      );
      if (userTxB.committed) {
        await appendTransactionRtdb(db, {
          uid: levelBUser.uid,
          type: 'referral_commission',
          title: `Level 2 Commission (+${l2Percent}% on ${actor.name} ${orderLabel})`,
          message: `Earned ₹${levelBComm} Level 2 team commission in Team Commission Wallet.`,
          status: 'approved',
          amount: levelBComm,
          balanceAfter: currentMainBalB,
          orderId,
          createdAt: now,
          tokenKind: 'referral_commission',
        }).catch(() => {});

        await writeCommissionHistoryRtdb(db, {
          recipientUid: levelBUser.uid,
          senderUid: order.uid,
          senderName: actor.name,
          level: 'Level 2',
          orderId,
          orderType: order.type,
          orderAmount,
          commissionRate: l2Percent,
          commissionAmount: levelBComm,
          createdAt: now,
        });
      }
    }

    const memberBRef = ref(db, `referrals/${levelBUser.uid}/members/${order.uid}`);
    const memberBSnap = await withRtdbTimeout(get(memberBRef));
    const prevB = memberBSnap.exists() ? (memberBSnap.val() as Partial<ReferralMemberNode>) : null;
    await withRtdbTimeout(
      set(memberBRef, {
        uid: order.uid,
        name: actor.name,
        mobile: actor.mobile,
        referralCode: actor.referralCode,
        level: 'B',
        buyVolume: Math.round((Number(prevB?.buyVolume || 0) + orderAmount) * 100) / 100,
        earnedCommission:
          Math.round((Number(prevB?.earnedCommission || 0) + levelBComm) * 100) / 100,
        createdAt: Number(prevB?.createdAt || actor.createdAt || now),
      })
    );
  } catch {
    // Non-blocking referral bonus sync
  }
}

// Backward-compatible alias for existing imports
export const creditReferralCommissionsForBuyOrderRtdb = creditReferralCommissionsForOrderRtdb;

/**
 * Atomically transfers available `teamCommissionWallet` balance into the user's main wallet.
 */
export async function transferTeamCommissionToMainWallet(uid: string): Promise<{
  transferredAmount: number;
  newWalletBalance: number;
  newTeamCommissionWallet: number;
}> {
  if (!uid) throw new Error('Please sign in to transfer team commission.');
  await waitForAuthReady();
  const db = getRealtimeDb();
  const now = Date.now();

  let transferredAmount = 0;
  let newWalletBalance = 0;

  const userTx = await withRtdbTimeout(
    runTransaction(ref(db, `users/${uid}`), (cur) => {
      if (!cur) return;
      const available = Math.round(Number(cur.teamCommissionWallet ?? 0) * 100) / 100;
      if (available <= 0) {
        transferredAmount = 0;
        return;
      }
      const prevMain = Number(cur.walletBalance ?? cur.balance ?? 0);
      transferredAmount = available;
      newWalletBalance = Math.round((prevMain + available) * 100) / 100;
      return {
        ...cur,
        walletBalance: newWalletBalance,
        balance: newWalletBalance,
        teamCommissionWallet: 0,
      };
    })
  );

  if (!userTx.committed || transferredAmount <= 0) {
    throw new Error('No available team commission balance to transfer.');
  }

  await appendTransactionRtdb(db, {
    uid,
    type: 'team_commission_transfer',
    title: `Team Commission Transferred (+₹${transferredAmount.toFixed(2)})`,
    message: `Moved ₹${transferredAmount.toFixed(2)} from Team Commission Wallet to Main Wallet.`,
    status: 'approved',
    amount: transferredAmount,
    balanceAfter: newWalletBalance,
    createdAt: now,
  }).catch(() => {});

  const store = readLocalStore();
  if (store.users[uid]) {
    store.users[uid].walletBalance = newWalletBalance;
    store.users[uid].balance = newWalletBalance;
    store.users[uid].teamCommissionWallet = 0;
    writeLocalStore(store);
  }

  return {
    transferredAmount,
    newWalletBalance,
    newTeamCommissionWallet: 0,
  };
}

export function subscribeUserCommissionHistoryRealtime(
  uid: string,
  onHistory: (items: CommissionHistoryRecord[]) => void,
  limitCount = 50
): () => void {
  if (!uid) {
    onHistory([]);
    return () => {};
  }

  const readLocalHistory = (): CommissionHistoryRecord[] => {
    const store = readLocalStore();
    const map = store.commissionHistory?.[uid] || {};
    return Object.entries(map)
      .map(([id, item]) => ({
        id,
        recipientUid: String(item.recipientUid || uid),
        senderUid: String(item.senderUid || ''),
        senderName: item.senderName ? String(item.senderName) : undefined,
        level: (item.level === 'Level 2' ? 'Level 2' : 'Level 1') as 'Level 1' | 'Level 2',
        orderId: String(item.orderId || ''),
        orderType: (item.orderType || 'BUY') as OrderType,
        orderAmount: Number(item.orderAmount || 0),
        commissionRate: Number(item.commissionRate || 0),
        commissionAmount: Number(item.commissionAmount || 0),
        createdAt: parseTimestampMs(item.createdAt),
      }))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limitCount);
  };

  const db = getRealtimeDb();
  let disposed = false;

  const q = query(
    ref(db, `commissionHistory/${uid}`),
    orderByChild('createdAt'),
    limitToLast(limitCount)
  );

  const unsub = onValue(
    q,
    (snap) => {
      if (disposed) return;
      if (!snap.exists()) {
        onHistory(readLocalHistory());
        return;
      }
      const list: CommissionHistoryRecord[] = snapshotEntries<Partial<CommissionHistoryRecord>>(snap)
        .map(({ id, data }) => ({
          id,
          recipientUid: String(data.recipientUid || uid),
          senderUid: String(data.senderUid || ''),
          senderName: data.senderName ? String(data.senderName) : undefined,
          level: (data.level === 'Level 2' ? 'Level 2' : 'Level 1') as 'Level 1' | 'Level 2',
          orderId: String(data.orderId || ''),
          orderType: (data.orderType || 'BUY') as OrderType,
          orderAmount: Number(data.orderAmount || 0),
          commissionRate: Number(data.commissionRate || 0),
          commissionAmount: Number(data.commissionAmount || 0),
          createdAt: parseTimestampMs(data.createdAt),
        }))
        .sort((a, b) => b.createdAt - a.createdAt);

      onHistory(list);
    },
    (err) => {
      if (disposed) return;
      if (isPermissionDeniedError(err)) {
        console.warn(`Optional RTDB node "commissionHistory/${uid}" not readable; using cache.`);
      }
      onHistory(readLocalHistory());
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

export function subscribeUserReferralsRealtime(
  uid: string,
  onReferrals: (referrals: ReferralDoc[]) => void,
  onError?: (err: Error) => void,
  limitCount = TEAM_QUERY_LIMIT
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
      if (isPermissionDeniedError(err)) {
        console.warn(`Optional RTDB listener on "referrals/${uid}/members" skipped.`);
        onReferrals([]);
        return;
      }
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
  const myUid = user.uid;
  if (!myUid) {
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
  const { l1: l1Percent, l2: l2Percent } = await readCommissionRatesRtdb(db);
  const membersMap = new Map<string, TeamMemberSummary>();

  // 1. Read authoritative referrals/{uid}/members node
  try {
    const membersSnap = await withRtdbTimeout(
      get(
        query(
          ref(db, `referrals/${myUid}/members`),
          orderByChild('createdAt'),
          limitToLast(TEAM_QUERY_LIMIT)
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
    // ignore and compute from users below
  }

  // 2. Cross-check recent users & completed orders for any unsynced legacy relationships
  try {
    const [usersSnap, ordersSnap] = await withRtdbTimeout(
      Promise.all([
        get(query(ref(db, 'users'), orderByChild('createdAt'), limitToLast(TEAM_QUERY_LIMIT))),
        get(query(ref(db, 'orders'), orderByChild('createdAt'), limitToLast(TEAM_QUERY_LIMIT))),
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

    const completedVolumeByUid = new Map<string, number>();
    for (const ord of recentOrders) {
      const eligible = ord.type === 'BUY' || ord.type === 'SELL' || ord.type === 'sell_inr';
      if (eligible && (ord.status === 'approved' || ord.status === 'completed')) {
        completedVolumeByUid.set(
          ord.uid,
          (completedVolumeByUid.get(ord.uid) || 0) + Number(ord.amount || 0)
        );
      }
    }

    const matchesMe = (val?: string) => {
      const trimmed = (val || '').trim();
      if (!trimmed) return false;
      return trimmed === myUid || (Boolean(code) && trimmed.toUpperCase() === code);
    };

    const levelAUsers = recentUsers.filter(
      (u) => u.uid !== myUid && matchesMe(u.referredBy)
    );
    const levelAIds = new Set(levelAUsers.map((u) => u.uid));
    const levelACodes = new Set(
      levelAUsers.map((u) => (u.referralCode || '').trim().toUpperCase()).filter(Boolean)
    );

    const levelBUsers = recentUsers.filter(
      (u) =>
        u.uid !== myUid &&
        !levelAIds.has(u.uid) &&
        (matchesMe(u.level2Upline) ||
          levelAIds.has((u.referredBy || '').trim()) ||
          levelACodes.has((u.referredBy || '').trim().toUpperCase()))
    );

    for (const m of levelAUsers) {
      if (!membersMap.has(m.uid)) {
        const vol = completedVolumeByUid.get(m.uid) || 0;
        membersMap.set(m.uid, {
          uid: m.uid,
          name: m.name || 'iPay User',
          mobile: m.mobile || '',
          level: 'A',
          volume: vol,
          earnedCommission: Math.round(vol * (l1Percent / 100) * 100) / 100,
          createdAt: Number(m.createdAt || 0),
        });
      }
    }

    for (const m of levelBUsers) {
      if (!membersMap.has(m.uid)) {
        const vol = completedVolumeByUid.get(m.uid) || 0;
        membersMap.set(m.uid, {
          uid: m.uid,
          name: m.name || 'iPay User',
          mobile: m.mobile || '',
          level: 'B',
          volume: vol,
          earnedCommission: Math.round(vol * (l2Percent / 100) * 100) / 100,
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
    levelAVolume: Math.round(levelAVolume * 100) / 100,
    levelBCount,
    levelBCommission: Math.round(levelBCommission * 100) / 100,
    levelBVolume: Math.round(levelBVolume * 100) / 100,
    totalTeamCount: levelACount + levelBCount,
    totalTeamVolume: Math.round((levelAVolume + levelBVolume) * 100) / 100,
    totalTeamCommission: Math.round((levelACommission + levelBCommission) * 100) / 100,
    members,
  };
}

/**
 * Retroactive Admin Sync:
 * - Assigns unique random 7-char alphanumeric referral codes (no "IPAY") to any user missing one.
 * - Ensures `referralCodes/{code}` index exists for every user.
 * - Links missing `level2Upline` fields from `referredBy` chains.
 * - Backfills missing `referrals/{uplineUid}/members/{memberUid}` entries for Level 1 & Level 2.
 * - NEVER modifies wallet balances or double-pays existing commissions.
 */
export async function syncExistingUsersAndPastReferrals(): Promise<ReferralSyncResult> {
  await waitForAuthReady();
  const db = getRealtimeDb();
  const now = Date.now();

  const usersSnap = await withRtdbTimeout(get(ref(db, 'users')));
  if (!usersSnap.exists()) {
    return {
      totalUsers: 0,
      updatedCodes: 0,
      indexedCodes: 0,
      linkedLevel2: 0,
      syncedLinks: 0,
    };
  }

  const usersMap = new Map<string, UserRecord>();
  const rawEntries = snapshotEntries<
    Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
  >(usersSnap);

  for (const { id, data } of rawEntries) {
    if (!id || !data) continue;
    usersMap.set(id, normalizeUserRecord(id, data));
  }

  const existingCodeIndexSnap = await withRtdbTimeout(get(ref(db, 'referralCodes'))).catch(
    () => null
  );
  const existingCodeIndex = new Map<string, string>();
  if (existingCodeIndexSnap && existingCodeIndexSnap.exists()) {
    const val = existingCodeIndexSnap.val() as Record<string, { ownerUid?: string }>;
    for (const [c, meta] of Object.entries(val || {})) {
      if (meta?.ownerUid) {
        existingCodeIndex.set(c.toUpperCase(), meta.ownerUid);
      }
    }
  }

  const takenCodes = new Set<string>(existingCodeIndex.keys());
  for (const u of usersMap.values()) {
    const c = (u.referralCode || '').trim().toUpperCase();
    if (c) takenCodes.add(c);
  }

  const updates: Record<string, unknown> = {};
  let updatedCodes = 0;
  let indexedCodes = 0;
  let linkedLevel2 = 0;
  let syncedLinks = 0;

  // Step 1: Ensure every user has a unique referralCode & referralCodes/{code} index
  const byCode = new Map<string, UserRecord>();
  for (const user of usersMap.values()) {
    let code = (user.referralCode || '').trim().toUpperCase();
    if (!code) {
      let candidate = generateReferralCode();
      let guard = 0;
      while ((takenCodes.has(candidate) || candidate.startsWith('IPAY')) && guard < 40) {
        candidate = generateReferralCode();
        guard++;
      }
      code = candidate;
      takenCodes.add(code);
      user.referralCode = code;
      updates[`users/${user.uid}/referralCode`] = code;
      updatedCodes += 1;
    }

    if (existingCodeIndex.get(code) !== user.uid) {
      updates[`referralCodes/${code}`] = {
        ownerUid: user.uid,
        createdAt: user.createdAt || now,
      };
      existingCodeIndex.set(code, user.uid);
      indexedCodes += 1;
    }

    byCode.set(code, user);
  }

  // Helper to find user by referralCode or UID
  const findUpline = (refVal?: string): UserRecord | null => {
    const raw = (refVal || '').trim();
    if (!raw) return null;
    if (usersMap.has(raw)) return usersMap.get(raw) || null;
    return byCode.get(raw.toUpperCase()) || null;
  };

  // Pre-load existing referrals node so we never overwrite earnedCommission/buyVolume
  const referralsSnap = await withRtdbTimeout(get(ref(db, 'referrals'))).catch(() => null);
  const existingReferrals = (referralsSnap?.exists()
    ? (referralsSnap.val() as Record<string, { members?: Record<string, Partial<ReferralMemberNode>> }>)
    : {}) || {};

  // Step 2: Populate level2Upline & backfill missing Level 1 / Level 2 member records
  for (const user of usersMap.values()) {
    const l1 = findUpline(user.referredBy);
    if (!l1 || l1.uid === user.uid) continue;

    // Backfill Level 1 member link if missing
    if (!existingReferrals[l1.uid]?.members?.[user.uid]) {
      updates[`referrals/${l1.uid}/members/${user.uid}`] = {
        uid: user.uid,
        name: user.name,
        mobile: user.mobile,
        referralCode: user.referralCode,
        level: 'A',
        buyVolume: 0,
        earnedCommission: 0,
        createdAt: user.createdAt || now,
      };
      if (!existingReferrals[l1.uid]) existingReferrals[l1.uid] = { members: {} };
      if (!existingReferrals[l1.uid].members) existingReferrals[l1.uid].members = {};
      existingReferrals[l1.uid].members![user.uid] = { level: 'A' };
      syncedLinks += 1;
    }

    const l2 = findUpline(l1.referredBy);
    if (l2 && l2.uid !== user.uid && l2.uid !== l1.uid) {
      if ((user.level2Upline || '').trim() !== l2.uid) {
        updates[`users/${user.uid}/level2Upline`] = l2.uid;
        user.level2Upline = l2.uid;
        linkedLevel2 += 1;
      }

      if (!existingReferrals[l2.uid]?.members?.[user.uid]) {
        updates[`referrals/${l2.uid}/members/${user.uid}`] = {
          uid: user.uid,
          name: user.name,
          mobile: user.mobile,
          referralCode: user.referralCode,
          level: 'B',
          buyVolume: 0,
          earnedCommission: 0,
          createdAt: user.createdAt || now,
        };
        if (!existingReferrals[l2.uid]) existingReferrals[l2.uid] = { members: {} };
        if (!existingReferrals[l2.uid].members) existingReferrals[l2.uid].members = {};
        existingReferrals[l2.uid].members![user.uid] = { level: 'B' };
        syncedLinks += 1;
      }
    }
  }

  // Write in chunks to avoid huge single RTDB update payloads
  const keys = Object.keys(updates);
  const CHUNK_SIZE = 200;
  for (let i = 0; i < keys.length; i += CHUNK_SIZE) {
    const chunk: Record<string, unknown> = {};
    for (const k of keys.slice(i, i + CHUNK_SIZE)) {
      chunk[k] = updates[k];
    }
    await withRtdbTimeout(update(ref(db), stripUndefinedDeep(chunk)));
  }

  return {
    totalUsers: usersMap.size,
    updatedCodes,
    indexedCodes,
    linkedLevel2,
    syncedLinks,
  };
}
