import {
  endBefore,
  get,
  limitToLast,
  onValue,
  orderByChild,
  query,
  ref,
  runTransaction,
  set,
  update,
} from 'firebase/database';
import {
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
  updatePassword,
  updateProfile,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  collection,
  getDocs,
  query as fsQuery,
  updateDoc,
  where,
} from 'firebase/firestore';
import { getFirestoreDb } from '../firebase';
import {
  ADMIN_MOBILE,
  ADMIN_PASSWORD,
  ADMIN_UID,
  appendTransactionLocal,
  appendTransactionRtdb,
  buildFixedAdminUser,
  DEFAULT_QUERY_LIMIT,
  generateId,
  getFirebaseAuth,
  getReadableFirebaseError,
  getRealtimeDb,
  handleDatabaseError,
  isPermissionDeniedError,
  NEW_USER_BONUS_INR,
  NEW_USER_BONUS_TITLE,
  normalizeUserRecord,
  OperationType,
  readLocalStore,
  saveCachedSessionUser,
  snapshotEntries,
  stripUndefinedDeep,
  waitForAuthReady,
  withRtdbTimeout,
  writeLocalStore,
} from './core';
import {
  formatFirebaseErrorDetail,
  generateUniqueReferralCodeRtdb,
  resolveUserByReferralCodeRtdb,
  syncReferralOnRegisterLocal,
  syncReferralOnRegisterRtdb,
  validateReferralCodeForSignupRtdb,
} from './team';
import type { TransactionType, UserRecord, UserRole, UserStatus } from '../../types/ipay';
import { generateReferralCode, hashPassword, verifyPassword } from '../utils';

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

export function subscribeUserProfileRealtime(
  uid: string,
  onUser: (user: UserRecord | null) => void,
  onError?: (err: Error) => void
): () => void {
  if (!uid) return () => {};
  const db = getRealtimeDb();
  let disposed = false;

  const unsub = onValue(
    ref(db, `users/${uid}`),
    (snap) => {
      if (disposed) return;
      if (!snap.exists()) {
        onUser(null);
        return;
      }
      const userRecord = normalizeUserRecord(
        uid,
        snap.val() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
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
      console.error('RTDB user profile listener error:', err);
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

export function subscribeAllUsersRealtime(
  onUsers: (users: UserRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  const db = getRealtimeDb();
  let disposed = false;

  const q = query(ref(db, 'users'), orderByChild('createdAt'));

  const unsub = onValue(
    q,
    (snap) => {
      if (disposed) return;
      const list = snapshotEntries<
        Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
      >(snap)
        .map(({ id, data }) => normalizeUserRecord(id, data))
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
      console.warn('RTDB users listener error:', err);
      if (isPermissionDeniedError(err)) {
        onError?.(new Error('Database permission denied (list on users).'));
        return;
      }
      onError?.(new Error(getReadableFirebaseError(err, 'Unable to sync users from database.')));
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
  onWarning?: (warningMessage: string) => void;
}): Promise<UserRecord> {
  const name = input.name.trim();
  const mobile = input.mobile.replace(/\D/g, '');
  const email = (input.email || '').trim().toLowerCase();
  const referredByInput = (input.referredBy || '').trim();
  const referredByCode = referredByInput.toUpperCase();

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
  if (!referredByCode) {
    throw new Error('Valid Referral Code is required to register');
  }
  if (input.password.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
  }
  if (input.password.length > 128) {
    throw new Error('Password must be 128 characters or fewer.');
  }

  // 1. Pre-signup validation: check referralCodes/{CODE} or users without failing on permissions
  const db = getRealtimeDb();
  const validation = await validateReferralCodeForSignupRtdb(db, referredByCode);
  let level1User = validation.user;

  if (!level1User) {
    if (validation.permissionDenied) {
      const detail = validation.errors.join(' | ') || 'PERMISSION_DENIED';
      console.error('[Signup] Referral validation blocked by RTDB rules:', detail);
      throw new Error(
        `Unable to verify referral code due to database permissions (${detail}). Please allow read access on referralCodes/${referredByCode}.`
      );
    }
    throw new Error('Valid Referral Code is required to register');
  }

  const level2Ref = (level1User.referredBy || '').trim();
  const level2User = level2Ref
    ? await resolveUserByReferralCodeRtdb(db, level2Ref)
    : null;
  const resolvedLevel2Uid =
    level2User && level2User.uid !== level1User.uid ? level2User.uid : '';
  const storedReferredBy = level1User.referralCode || referredByCode || level1User.uid;

  const authEmail = `${mobile}@ipay.com`;
  const auth = getFirebaseAuth();

  let cred;
  try {
    cred = await withAuthTimeout(
      createUserWithEmailAndPassword(auth, authEmail, input.password),
      10000
    );
    await updateProfile(cred.user, { displayName: name }).catch((err) => {
      console.warn('[Signup] updateProfile warning:', formatFirebaseErrorDetail(err));
    });
  } catch (err) {
    throw new Error(mapFirebaseAuthError(err, 'Unable to create your authentication account.'));
  }

  const uid = cred.user.uid;
  const now = Date.now();
  const hashedPassword = await hashPassword(input.password);
  const referralCode = await generateUniqueReferralCodeRtdb(db);
  const postSignupWarnings: string[] = [];

  const userDocBody: Omit<UserRecord, 'uid'> = {
    name,
    phone: mobile,
    mobile,
    email,
    password: hashedPassword,
    plainPassword: input.password,
    role: 'user',
    sellingEnabled: true,
    balance: NEW_USER_BONUS_INR,
    walletBalance: NEW_USER_BONUS_INR,
    usdtBalance: 0,
    bonusReceived: NEW_USER_BONUS_INR,
    frozenBalance: 0,
    appealHoldBalance: 0,
    totalCommission: 0,
    teamCommissionWallet: 0,
    totalTeamEarnings: 0,
    referralCode,
    referredBy: storedReferredBy,
    level2Upline: resolvedLevel2Uid,
    teamCount: 0,
    level1Count: 0,
    level2Count: 0,
    status: 'active',
    createdAt: now,
  };

  // Primary write: save new user's profile in users/{newUid}
  try {
    await withRtdbTimeout(set(ref(db, `users/${uid}`), stripUndefinedDeep({ uid, ...userDocBody })));
  } catch (err) {
    console.error(`[Signup] Primary write users/${uid} failed:`, formatFirebaseErrorDetail(err));
    await cred.user.delete().catch(() => {});
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.CREATE, `users/${uid}`);
    }
    throw new Error(
      getReadableFirebaseError(
        err,
        'Account authentication succeeded, but saving your profile to the database failed. Please try again.'
      )
    );
  }

  // Secondary write 1: save new user's code mapping in referralCodes/{newUserCode}
  try {
    await withRtdbTimeout(
      set(ref(db, `referralCodes/${referralCode}`), {
        ownerUid: uid,
        referralCode,
        name,
        referredBy: storedReferredBy,
        createdAt: now,
      })
    );
  } catch (err) {
    const detail = formatFirebaseErrorDetail(err);
    console.error(`[Signup] Failed saving referralCodes/${referralCode}:`, detail);
    postSignupWarnings.push(`referralCodes/${referralCode}: ${detail}`);
  }

  // Secondary write 2: log welcome bonus transaction (never breaks signup if rules block it)
  try {
    await appendTransactionRtdb(db, {
      uid,
      type: 'welcome_bonus',
      title: NEW_USER_BONUS_TITLE,
      message: `Welcome bonus +₹${NEW_USER_BONUS_INR} credited to your wallet.`,
      status: 'approved',
      amount: NEW_USER_BONUS_INR,
      balanceAfter: NEW_USER_BONUS_INR,
      createdAt: now,
      tokenKind: 'bonus',
    });
  } catch (err) {
    const detail = formatFirebaseErrorDetail(err);
    console.error(`[Signup] Failed logging welcome bonus transaction for ${uid}:`, detail);
    postSignupWarnings.push(`welcome bonus log: ${detail}`);
  }

  // Secondary write 3: add record in referrals + update referrer's team data in users/{referrerUid}
  try {
    const syncRes = await syncReferralOnRegisterRtdb(db, uid, userDocBody, level1User, level2User);
    if (syncRes.warnings.length > 0) {
      postSignupWarnings.push(...syncRes.warnings);
    }
    if (syncRes.level2User && !userDocBody.level2Upline) {
      userDocBody.level2Upline = syncRes.level2User.uid;
    }
  } catch (err) {
    const detail = formatFirebaseErrorDetail(err);
    console.error(`[Signup] Unexpected error linking referral for ${uid}:`, detail);
    postSignupWarnings.push(`referral link: ${detail}`);
  }

  // Save locally so dashboard has fresh state right away
  const savedUser = saveUserToLocalStore(uid, userDocBody, now);

  if (postSignupWarnings.length > 0) {
    const summaryMsg = `Account created, but some secondary sync updates failed: ${postSignupWarnings.join('; ')}`;
    console.error('[Signup] Partial write warnings:', summaryMsg);
    input.onWarning?.(summaryMsg);
  }

  void recordUserSessionTracking(uid).catch((err) => {
    console.warn('[Signup] Session tracking warning:', formatFirebaseErrorDetail(err));
  });

  return savedUser;
}

export async function loginUser(mobileInput: string, password: string): Promise<UserRecord> {
  const cleanMobile = mobileInput.replace(/\D/g, '');
  if (!/^\d{10}$/.test(cleanMobile) || !password) {
    throw new Error('Enter your 10-digit mobile number and password.');
  }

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

  const db = getRealtimeDb();
  let userSnap;
  try {
    userSnap = await withRtdbTimeout(get(ref(db, `users/${uid}`)));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.GET, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to load user profile from database.'));
  }

  let rawUserData: Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown };
  const now = Date.now();

  if (!userSnap.exists()) {
    const fsUser = await fetchFirestoreUserByUidOrMobile(uid, cleanMobile);
    if (fsUser) {
      const migrated = await syncFirestoreUserToRtdb(uid, fsUser);
      rawUserData = migrated;
    } else {
      const name = `User ${cleanMobile.slice(-4)}`;
      const referralCode = generateReferralCode(name);
      const newDoc: Omit<UserRecord, 'uid'> = {
        name,
        phone: cleanMobile,
        mobile: cleanMobile,
        email: `${cleanMobile}@ipay.com`,
        password: '',
        plainPassword: password,
        role: 'user',
        sellingEnabled: true,
        balance: 0,
        walletBalance: 0,
        usdtBalance: 0,
        bonusReceived: 0,
        frozenBalance: 0,
        appealHoldBalance: 0,
        totalCommission: 0,
        referralCode,
        referredBy: '',
        status: 'active',
        createdAt: now,
      };
      await withRtdbTimeout(set(ref(db, `users/${uid}`), stripUndefinedDeep({ uid, ...newDoc }))).catch(() => {});
      rawUserData = newDoc;
    }
  } else {
    rawUserData = userSnap.val() as Partial<Omit<UserRecord, 'uid'>> & {
      phone?: unknown;
      balance?: unknown;
    };
  }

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
    await withRtdbTimeout(update(ref(db, `users/${uid}`), loginUpdates)).catch(() => {});
    userRecord.plainPassword = password;
  }

  const store = readLocalStore();
  const { uid: _omitUid, ...rest } = userRecord;
  void _omitUid;
  store.users[uid] = rest;
  writeLocalStore(store);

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

  const db = getRealtimeDb();
  const userRef = ref(db, `users/${uid}`);
  const now = Date.now();

  try {
    const snap = await withRtdbTimeout(get(userRef));
    const current = snap.exists() ? (snap.val() as Partial<UserRecord>) : {};
    const prevHistory = Array.isArray(current.ipHistory) ? current.ipHistory : [];
    const nextHistory = ip && !prevHistory.includes(ip) ? [...prevHistory, ip] : prevHistory;

    const updates: Record<string, unknown> = {
      userAgent: ua,
    };
    if (ip) {
      updates.lastIp = ip;
      updates.ipHistory = nextHistory;
    }
    await withRtdbTimeout(update(userRef, updates)).catch(() => {});

    await appendTransactionRtdb(db, {
      uid,
      type: 'user_login',
      title: 'User Login & Session Detected',
      message: `Session from IP: ${ip || 'Unknown'} (${ua.includes('Mobile') ? 'Mobile' : 'Desktop'})`,
      status: 'info',
      amount: 0,
      balanceAfter: Number(current.walletBalance ?? current.balance ?? 0),
      createdAt: now,
    });
  } catch {
    // Non-fatal tracking
  }
}

export async function fetchFirestoreUserByUidOrMobile(
  uid: string,
  mobile?: string
): Promise<Partial<UserRecord> | null> {
  try {
    const fsDb = getFirestoreDb();
    const docRef = doc(fsDb, 'users', uid);
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      return docSnap.data() as Partial<UserRecord>;
    }

    if (mobile) {
      const usersRef = collection(fsDb, 'users');
      const qMobile = fsQuery(usersRef, where('mobile', '==', mobile));
      const snapMobile = await getDocs(qMobile);
      if (!snapMobile.empty) {
        return snapMobile.docs[0].data() as Partial<UserRecord>;
      }
      const qPhone = fsQuery(usersRef, where('phone', '==', mobile));
      const snapPhone = await getDocs(qPhone);
      if (!snapPhone.empty) {
        return snapPhone.docs[0].data() as Partial<UserRecord>;
      }
    }
  } catch {
    // ignore firestore fetch errors
  }
  return null;
}

export async function syncFirestoreUserToRtdb(
  uid: string,
  rawData: Partial<UserRecord>
): Promise<UserRecord> {
  const db = getRealtimeDb();
  const normalized = normalizeUserRecord(uid, rawData);
  const rtdbPayload = stripUndefinedDeep({
    uid,
    name: normalized.name,
    phone: normalized.phone,
    mobile: normalized.mobile,
    email: normalized.email,
    password: normalized.password,
    plainPassword: normalized.plainPassword,
    role: normalized.role,
    sellingEnabled: normalized.sellingEnabled,
    balance: normalized.walletBalance,
    walletBalance: normalized.walletBalance,
    usdtBalance: normalized.usdtBalance,
    bonusReceived: normalized.bonusReceived,
    frozenBalance: normalized.frozenBalance,
    appealHoldBalance: normalized.appealHoldBalance,
    totalCommission: normalized.totalCommission,
    referralCode: normalized.referralCode,
    referredBy: normalized.referredBy,
    status: normalized.status,
    createdAt: normalized.createdAt || Date.now(),
    lastIp: normalized.lastIp,
    ipHistory: normalized.ipHistory,
    userAgent: normalized.userAgent,
  });

  await withRtdbTimeout(set(ref(db, `users/${uid}`), rtdbPayload)).catch(() => {});
  return normalized;
}

export async function getUserById(uid: string): Promise<UserRecord | null> {
  if (!uid) return null;
  if (uid === ADMIN_UID) {
    return buildFixedAdminUser();
  }

  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const userRef = ref(db, `users/${uid}`);
    const snap = await withRtdbTimeout(get(userRef));
    if (!snap.exists()) {
      const fsUser = await fetchFirestoreUserByUidOrMobile(uid);
      if (fsUser) {
        const migrated = await syncFirestoreUserToRtdb(uid, fsUser);
        const store = readLocalStore();
        const { uid: _omitUid, ...rest } = migrated;
        void _omitUid;
        store.users[uid] = rest;
        writeLocalStore(store);
        return migrated;
      }

      const authUser = getFirebaseAuth().currentUser;
      if (authUser && authUser.uid === uid) {
        const now = Date.now();
        const email = authUser.email || '';
        const name = authUser.displayName || email.split('@')[0] || 'iPay User';
        const mobile = email.includes('@ipay.com') ? email.split('@')[0] : '';
        const referralCode = generateReferralCode(name);
        const autoSyncedDoc: Omit<UserRecord, 'uid'> = {
          name,
          phone: mobile,
          mobile,
          email,
          password: '',
          plainPassword: '',
          role: 'user',
          sellingEnabled: true,
          balance: NEW_USER_BONUS_INR,
          walletBalance: NEW_USER_BONUS_INR,
          usdtBalance: 0,
          bonusReceived: NEW_USER_BONUS_INR,
          frozenBalance: 0,
          appealHoldBalance: 0,
          totalCommission: 0,
          referralCode,
          referredBy: '',
          status: 'active',
          createdAt: now,
        };
        await withRtdbTimeout(set(userRef, stripUndefinedDeep({ uid, ...autoSyncedDoc }))).catch(() => {});
        const store = readLocalStore();
        store.users[uid] = autoSyncedDoc;
        writeLocalStore(store);
        return normalizeUserRecord(uid, autoSyncedDoc);
      }
      return null;
    }
    const userRecord = normalizeUserRecord(
      uid,
      snap.val() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    );
    const store = readLocalStore();
    const { uid: _omitUid, ...rest } = userRecord;
    void _omitUid;
    store.users[uid] = rest;
    writeLocalStore(store);
    return userRecord;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.GET, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to load user profile from database.'));
  }
}

export interface UsersLoadStats {
  users: UserRecord[];
  firestoreCount: number;
  rtdbCount: number;
  firestoreError?: string;
}

export async function getAllUsersWithStats(): Promise<UsersLoadStats> {
  await waitForAuthReady();
  const db = getRealtimeDb();

  let rtdbUsers: UserRecord[] = [];
  try {
    const q = query(ref(db, 'users'), orderByChild('createdAt'));
    const snap = await withRtdbTimeout(get(q));
    rtdbUsers = snapshotEntries<
      Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    >(snap).map(({ id, data }) => normalizeUserRecord(id, data));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.LIST, 'users');
    }
  }

  let firestoreUsers: UserRecord[] = [];
  let firestoreError: string | undefined = undefined;
  try {
    const fsDb = getFirestoreDb();
    const querySnapshot = await getDocs(collection(fsDb, 'users'));
    const migrationPromises: Promise<unknown>[] = [];

    querySnapshot.forEach((docSnap) => {
      const data = docSnap.data() as Partial<Omit<UserRecord, 'uid'>> & {
        phone?: unknown;
        balance?: unknown;
      };
      const uid = docSnap.id;
      const normalized = normalizeUserRecord(uid, data);
      firestoreUsers.push(normalized);
      migrationPromises.push(syncFirestoreUserToRtdb(uid, data).catch(() => {}));
    });

    await Promise.all(migrationPromises).catch(() => {});
  } catch (err) {
    firestoreError = err instanceof Error ? err.message : String(err || 'Firestore connection/fetch failed');
  }

  const userMap = new Map<string, UserRecord>();
  for (const u of firestoreUsers) {
    if (u.uid) userMap.set(u.uid, u);
  }
  for (const u of rtdbUsers) {
    if (u.uid) {
      userMap.set(u.uid, { ...(userMap.get(u.uid) || {}), ...u });
    }
  }

  const list = Array.from(userMap.values()).sort((a, b) => b.createdAt - a.createdAt);

  const store = readLocalStore();
  for (const u of list) {
    const { uid, ...rest } = u;
    store.users[uid] = rest;
  }
  writeLocalStore(store);

  return {
    users: list,
    firestoreCount: firestoreUsers.length,
    rtdbCount: rtdbUsers.length,
    firestoreError,
  };
}

export async function getAllUsers(): Promise<UserRecord[]> {
  const res = await getAllUsersWithStats();
  return res.users;
}

export async function loadMoreAdminUsers(
  beforeCreatedAt: number,
  pageSize = DEFAULT_QUERY_LIMIT
): Promise<UserRecord[]> {
  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();
  const q = query(
    ref(db, 'users'),
    orderByChild('createdAt'),
    endBefore(beforeCreatedAt),
    limitToLast(pageSize)
  );
  const snap = await withRtdbTimeout(get(q));
  return snapshotEntries<
    Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
  >(snap)
    .map(({ id, data }) => normalizeUserRecord(id, data))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function toggleUserStatus(uid: string, nextStatus: UserStatus): Promise<void> {
  await ensureAdminFirebaseAuth();
  const db = getRealtimeDb();
  const userRef = ref(db, `users/${uid}`);

  try {
    const snap = await withRtdbTimeout(get(userRef));
    if (!snap.exists()) {
      throw new Error('User not found in database.');
    }
    const existing = normalizeUserRecord(
      uid,
      snap.val() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    );
    await withRtdbTimeout(
      update(userRef, {
        status: nextStatus,
        phone: existing.phone || existing.mobile,
        balance: existing.walletBalance,
      })
    );
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `users/${uid}`);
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
  const db = getRealtimeDb();
  const userRef = ref(db, `users/${uid}`);

  try {
    const snap = await withRtdbTimeout(get(userRef));
    if (!snap.exists()) throw new Error('User not found.');
    const existing = normalizeUserRecord(
      uid,
      snap.val() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    );
    await withRtdbTimeout(
      update(userRef, {
        role,
        phone: existing.phone || existing.mobile,
        balance: existing.walletBalance,
      })
    );
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `users/${uid}`);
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
  const numericInput = Number(input.amount);
  const amount = Math.round(numericInput * 100) / 100;
  if (!Number.isFinite(amount) || (input.mode === 'set' ? amount < 0 : amount <= 0)) {
    throw new Error('Please enter a valid numeric INR amount.');
  }

  await ensureAdminFirebaseAuth();
  const now = Date.now();
  const reason = (input.reason || '').trim();
  const db = getRealtimeDb();
  const userRef = ref(db, `users/${uid}`);

  let updatedUser: UserRecord | null = null;
  let txType: TransactionType = 'admin_set';
  let txDelta = 0;
  let nextBalance = 0;
  let txError: Error | null = null;

  try {
    // Pre-fetch to confirm user exists in RTDB before runTransaction
    // (RTDB invokes runTransaction once with null when not cached locally).
    const preSnap = await withRtdbTimeout(get(userRef));
    if (!preSnap.exists()) {
      throw new Error(`User profile not found in Realtime Database at users/${uid}.`);
    }

    const txRes = await withRtdbTimeout(
      runTransaction(userRef, (current) => {
        if (current === null) {
          return null;
        }
        const existing = normalizeUserRecord(
          uid,
          current as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
        );
        const rawPrev = Number(existing.walletBalance ?? existing.balance ?? 0);
        const prevBalance = Number.isFinite(rawPrev) ? rawPrev : 0;

        if (input.mode === 'add') {
          nextBalance = Math.round((prevBalance + amount) * 100) / 100;
          txType = 'admin_credit';
          txDelta = amount;
        } else if (input.mode === 'deduct') {
          if (amount > prevBalance) {
            txError = new Error('Deduction amount exceeds user available wallet balance.');
            return;
          }
          nextBalance = Math.round((prevBalance - amount) * 100) / 100;
          txType = 'admin_debit';
          txDelta = -amount;
        } else {
          nextBalance = amount;
          txType = 'admin_set';
          txDelta = Math.round((amount - prevBalance) * 100) / 100;
        }

        if (!Number.isFinite(nextBalance) || nextBalance < 0) {
          txError = new Error('Calculated balance is invalid.');
          return;
        }

        const safeNextBalance = Number(nextBalance);
        updatedUser = {
          ...existing,
          balance: safeNextBalance,
          walletBalance: safeNextBalance,
        };

        return {
          ...current,
          balance: safeNextBalance,
          walletBalance: safeNextBalance,
          phone: existing.phone || existing.mobile,
        };
      })
    );

    if (txError) throw txError;
    if (!txRes.committed || !txRes.snapshot.exists() || !updatedUser) {
      throw new Error(`Unable to update user balance at users/${uid}.`);
    }

    const safeFinalBalance = Number(nextBalance);
    const txTitle =
      reason ||
      (input.mode === 'add'
        ? 'Admin Wallet Credit'
        : input.mode === 'deduct'
          ? 'Admin Wallet Deduction'
          : 'Admin Balance Adjustment');

    try {
      await appendTransactionRtdb(db, {
        uid,
        type: txType,
        title: txTitle,
        message: `${txTitle} (${txDelta >= 0 ? '+' : '-'}₹${Math.abs(txDelta).toLocaleString('en-IN')}).`,
        status: txDelta >= 0 ? 'approved' : 'info',
        amount: Number(txDelta),
        balanceAfter: safeFinalBalance,
        note: reason || undefined,
        createdAt: now,
        ...(txDelta > 0 ? { tokenKind: 'admin_credit' as const } : {}),
      });
    } catch (txLogErr) {
      console.error(`Balance updated at users/${uid}, but transaction history write failed:`, txLogErr);
    }

    const store = readLocalStore();
    const finalUser: UserRecord = {
      ...(updatedUser as UserRecord),
      balance: safeFinalBalance,
      walletBalance: safeFinalBalance,
    };
    const { uid: _omitUid, ...rest } = finalUser;
    void _omitUid;
    store.users[uid] = rest;
    appendTransactionLocal(store, {
      uid,
      type: txType,
      title: txTitle,
      amount: Number(txDelta),
      balanceAfter: safeFinalBalance,
      note: reason || undefined,
      createdAt: now,
      ...(txDelta > 0 ? { tokenKind: 'admin_credit' as const } : {}),
    });
    writeLocalStore(store);

    return finalUser;
  } catch (err) {
    console.error(`RTDB adminUpdateUserBalance error at users/${uid}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, `Unable to update user balance at users/${uid}.`));
  }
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
  const db = getRealtimeDb();
  const userRef = ref(db, `users/${uid}`);

  try {
    const snap = await withRtdbTimeout(get(userRef));
    if (!snap.exists()) {
      throw new Error('User not found in database.');
    }
    const existing = normalizeUserRecord(
      uid,
      snap.val() as Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown }
    );
    await withRtdbTimeout(
      update(userRef, {
        password: hashedPassword,
        plainPassword: newPassword,
        phone: existing.phone || existing.mobile,
        balance: existing.walletBalance,
      })
    );
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `users/${uid}`);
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

export async function changeUserPassword(input: {
  uid: string;
  oldPassword: string;
  newPassword: string;
}): Promise<{ password: string; plainPassword: string }> {
  const uid = input.uid;
  const oldPassword = input.oldPassword || '';
  const newPassword = input.newPassword || '';

  if (!uid) {
    throw new Error('User session not found. Please log in again.');
  }
  if (!oldPassword) {
    throw new Error('Please enter your old password.');
  }
  if (newPassword.length < 6) {
    throw new Error('New password must be at least 6 characters long.');
  }
  if (newPassword.length > 128) {
    throw new Error('New password must be 128 characters or fewer.');
  }

  await waitForAuthReady();
  const auth = getFirebaseAuth();
  const db = getRealtimeDb();
  const userRef = ref(db, `users/${uid}`);

  let existingRaw:
    | (Partial<Omit<UserRecord, 'uid'>> & { phone?: unknown; balance?: unknown })
    | null = null;
  try {
    const snap = await withRtdbTimeout(get(userRef));
    if (snap.exists()) {
      existingRaw = snap.val() as Partial<Omit<UserRecord, 'uid'>> & {
        phone?: unknown;
        balance?: unknown;
      };
    }
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.GET, `users/${uid}`);
    }
  }

  if (!existingRaw) {
    const fsFallback = await fetchFirestoreUserByUidOrMobile(uid);
    if (fsFallback) {
      existingRaw = fsFallback;
    }
  }

  const currentUser = auth.currentUser;
  const authEmail = currentUser?.email || '';
  let verifiedByAuth = false;

  if (currentUser && currentUser.uid === uid && authEmail) {
    try {
      const credential = EmailAuthProvider.credential(authEmail, oldPassword);
      await withAuthTimeout(reauthenticateWithCredential(currentUser, credential), 10000);
      verifiedByAuth = true;
    } catch (err) {
      const code = String((err as { code?: unknown })?.code || '').toLowerCase();
      if (
        code.includes('wrong-password') ||
        code.includes('invalid-credential') ||
        code.includes('invalid-login-credentials')
      ) {
        throw new Error('Incorrect old password');
      }
      throw new Error(mapFirebaseAuthError(err, 'Unable to verify old password.'));
    }
  }

  if (!verifiedByAuth) {
    const storedPlain = typeof existingRaw?.plainPassword === 'string' ? existingRaw.plainPassword : '';
    const storedHashed = typeof existingRaw?.password === 'string' ? existingRaw.password : '';
    let matchesDb = false;
    if (storedPlain) {
      matchesDb = oldPassword === storedPlain;
    } else if (storedHashed) {
      matchesDb = await verifyPassword(oldPassword, storedHashed);
    }
    if (!matchesDb) {
      throw new Error('Incorrect old password');
    }
  }

  // Update password in Firebase Authentication so Login immediately uses the new password
  if (currentUser && currentUser.uid === uid) {
    try {
      await withAuthTimeout(updatePassword(currentUser, newPassword), 10000);
    } catch (err) {
      const code = String((err as { code?: unknown })?.code || '').toLowerCase();
      if (code.includes('weak-password')) {
        throw new Error('New password must be at least 6 characters long.');
      }
      if (code.includes('requires-recent-login')) {
        throw new Error('Please log out and sign in again before changing your password.');
      }
      throw new Error(mapFirebaseAuthError(err, 'Failed to update authentication password.'));
    }
  }

  const hashedPassword = await hashPassword(newPassword);

  // Update both hashed password and plainPassword in Realtime Database
  try {
    await withRtdbTimeout(
      update(userRef, {
        password: hashedPassword,
        plainPassword: newPassword,
      })
    );
  } catch (err) {
    console.error(`RTDB changeUserPassword error at users/${uid}:`, err);
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `users/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Failed to update password in database.'));
  }

  // Best-effort sync to named Cloud Firestore users/{uid} (allowed key: plainPassword)
  try {
    const fsDb = getFirestoreDb();
    const fsDocRef = doc(fsDb, 'users', uid);
    const fsSnap = await getDoc(fsDocRef);
    if (fsSnap.exists()) {
      await updateDoc(fsDocRef, {
        plainPassword: newPassword,
      });
    }
  } catch {
    // Non-fatal if Firestore rules deny or document only exists in RTDB
  }

  const store = readLocalStore();
  if (store.users[uid]) {
    store.users[uid].password = hashedPassword;
    store.users[uid].plainPassword = newPassword;
    writeLocalStore(store);
    saveCachedSessionUser({ uid, ...store.users[uid] });
  }

  return {
    password: hashedPassword,
    plainPassword: newPassword,
  };
}

export async function toggleUserSelling(uid: string, enabled: boolean): Promise<void> {
  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    await withRtdbTimeout(update(ref(db, `users/${uid}`), { sellingEnabled: enabled }));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `users/${uid}`);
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
  const db = getRealtimeDb();
  try {
    await withRtdbTimeout(update(ref(db, `users/${uid}`), { name: clean }));
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `users/${uid}`);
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
