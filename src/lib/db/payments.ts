import { get, limitToLast, push, query, ref, set, update } from 'firebase/database';
import {
  DEFAULT_QUERY_LIMIT,
  generateId,
  getReadableFirebaseError,
  getRealtimeDb,
  handleDatabaseError,
  isPermissionDeniedError,
  type LocalPaymentMethodsNode,
  OperationType,
  readLocalStore,
  stripUndefinedDeep,
  waitForAuthReady,
  withRtdbTimeout,
  writeLocalStore,
} from './core';
import type {
  BankAccount,
  PaymentMethodBank,
  PaymentMethodUpi,
  UpiAccountItem,
  UserPaymentMethods,
} from '../../types/ipay';
import { isValidSafeImageUrl } from '../utils';

export function bankAccountToPaymentMethodsNode(account: BankAccount): LocalPaymentMethodsNode {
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

export function resolveActiveUpiFromNodes(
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
    bankName: activeBank?.bankName || (activeUpi ? 'UPI Linked' : ''),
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

export async function getBankAccount(uid: string): Promise<BankAccount | null> {
  if (!uid) return null;
  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const snap = await withRtdbTimeout(get(ref(db, `bankAccounts/${uid}`)));
    if (!snap.exists()) return null;
    const val = snap.val() as BankAccount;
    const store = readLocalStore();
    store.bankAccounts[uid] = val;
    writeLocalStore(store);
    return val;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.GET, `bankAccounts/${uid}`);
    }
    return readLocalStore().bankAccounts[uid] || null;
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

  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    await withRtdbTimeout(set(ref(db, `bankAccounts/${uid}`), stripUndefinedDeep(clean)));
    const store = readLocalStore();
    store.bankAccounts[uid] = clean;
    writeLocalStore(store);
    return clean;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `bankAccounts/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to save bank account.'));
  }
}

export async function getAllBankAccounts(
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<Record<string, BankAccount>> {
  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const snap = await withRtdbTimeout(
      get(query(ref(db, 'bankAccounts'), limitToLast(limitCount)))
    );
    if (!snap.exists()) return {};
    const val = (snap.val() as Record<string, BankAccount>) || {};
    const store = readLocalStore();
    store.bankAccounts = { ...store.bankAccounts, ...val };
    writeLocalStore(store);
    return val;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      console.warn('Optional RTDB node "bankAccounts" is not readable; returning cached/empty map.');
    }
    return readLocalStore().bankAccounts || {};
  }
}

export async function getAllPaymentMethods(
  limitCount = DEFAULT_QUERY_LIMIT
): Promise<Record<string, UserPaymentMethods>> {
  await waitForAuthReady();
  const store = readLocalStore();
  const db = getRealtimeDb();
  try {
    const [paSnap, pmSnap, bankSnap] = await withRtdbTimeout(
      Promise.all([
        get(query(ref(db, 'paymentAccounts'), limitToLast(limitCount))).catch(() => null),
        get(query(ref(db, 'paymentMethods'), limitToLast(limitCount))).catch(() => null),
        get(query(ref(db, 'bankAccounts'), limitToLast(limitCount))).catch(() => null),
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
    if (isPermissionDeniedError(err)) {
      console.warn('Optional RTDB nodes "paymentAccounts/paymentMethods" are not readable; returning cached/empty map.');
    }
    return mergePaymentMethodsMaps(
      store.paymentAccounts || {},
      store.paymentMethods || {},
      store.bankAccounts || {}
    );
  }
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

  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    await withRtdbTimeout(
      update(ref(db), stripUndefinedDeep({
        [`bankAccounts/${uid}`]: merged,
        [`paymentAccounts/${uid}`]: syncedNode,
        [`paymentMethods/${uid}`]: syncedNode,
        [`users/${uid}/sellingEnabled`]: true,
      }))
    );

    const store = readLocalStore();
    store.bankAccounts[uid] = merged;
    store.paymentAccounts[uid] = syncedNode;
    store.paymentMethods[uid] = syncedNode;
    if (store.users[uid]) {
      store.users[uid].sellingEnabled = true;
    }
    writeLocalStore(store);
    return merged;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.WRITE, `bankAccounts/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to save UPI tool.'));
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

  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    await withRtdbTimeout(
      update(ref(db), stripUndefinedDeep({
        [`bankAccounts/${uid}`]: nextBank,
        [`paymentAccounts/${uid}`]: syncedNode,
        [`paymentMethods/${uid}`]: syncedNode,
        [`users/${uid}/sellingEnabled`]: anyEnabled,
      }))
    );

    const store = readLocalStore();
    store.bankAccounts[uid] = nextBank;
    store.paymentAccounts[uid] = syncedNode;
    store.paymentMethods[uid] = syncedNode;
    if (store.users[uid]) {
      store.users[uid].sellingEnabled = anyEnabled;
    }
    writeLocalStore(store);
    return { bankAccount: nextBank, sellingEnabled: anyEnabled };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `bankAccounts/${uid}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to update UPI entry.'));
  }
}

export async function getUserPaymentMethods(uid: string): Promise<UserPaymentMethods> {
  if (!uid) return { upi: [], bank: [] };
  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const [paSnap, pmSnap] = await withRtdbTimeout(
      Promise.all([get(ref(db, `paymentAccounts/${uid}`)), get(ref(db, `paymentMethods/${uid}`))])
    );
    if (paSnap.exists()) {
      const val = paSnap.val() as LocalPaymentMethodsNode;
      const mapped = mapMethodsSnapshot(val);
      if (mapped.upi.length > 0 || mapped.bank.length > 0) {
        const store = readLocalStore();
        store.paymentAccounts[uid] = val;
        writeLocalStore(store);
        return mapped;
      }
    }
    if (pmSnap.exists()) {
      const val = pmSnap.val() as LocalPaymentMethodsNode;
      const mapped = mapMethodsSnapshot(val);
      if (mapped.upi.length > 0 || mapped.bank.length > 0) {
        await withRtdbTimeout(set(ref(db, `paymentAccounts/${uid}`), val)).catch(() => {});
        const store = readLocalStore();
        store.paymentAccounts[uid] = val;
        store.paymentMethods[uid] = val;
        writeLocalStore(store);
        return mapped;
      }
    }

    const legacy = await getBankAccount(uid);
    if (!legacy) return { upi: [], bank: [] };

    const migratedNode = bankAccountToPaymentMethodsNode(legacy);
    if (
      Object.keys(migratedNode.upi).length > 0 ||
      Object.keys(migratedNode.bank).length > 0
    ) {
      await withRtdbTimeout(
        update(ref(db), {
          [`paymentAccounts/${uid}`]: migratedNode,
          [`paymentMethods/${uid}`]: migratedNode,
        })
      ).catch(() => {});
    }
    return mapMethodsSnapshot(migratedNode);
  } catch {
    const store = readLocalStore();
    const node = store.paymentAccounts[uid] || store.paymentMethods[uid];
    if (node) return mapMethodsSnapshot(node);
    const legacy = store.bankAccounts[uid];
    return legacy ? mapMethodsSnapshot(bankAccountToPaymentMethodsNode(legacy)) : { upi: [], bank: [] };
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

  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const newRef = push(ref(db, `paymentAccounts/${uid}/upi`));
    const id = newRef.key || generateId('UPI');

    const method: PaymentMethodUpi = { id, ...body };
    const nextMethods: UserPaymentMethods = {
      upi: [method, ...currentMethods.upi],
      bank: currentMethods.bank,
    };
    const existingBank = await getBankAccount(uid);
    const syncedBank = buildSyncedBankAccount(nextMethods, existingBank);

    await withRtdbTimeout(
      update(ref(db), stripUndefinedDeep({
        [`paymentAccounts/${uid}/upi/${id}`]: body,
        [`paymentMethods/${uid}/upi/${id}`]: body,
        [`bankAccounts/${uid}`]: syncedBank,
        [`users/${uid}/sellingEnabled`]: true,
      }))
    );

    const store = readLocalStore();
    if (!store.paymentAccounts[uid]) store.paymentAccounts[uid] = { upi: {}, bank: {} };
    if (!store.paymentMethods[uid]) store.paymentMethods[uid] = { upi: {}, bank: {} };
    store.paymentAccounts[uid].upi[id] = body;
    store.paymentMethods[uid].upi[id] = body;
    store.bankAccounts[uid] = syncedBank;
    if (store.users[uid]) store.users[uid].sellingEnabled = true;
    writeLocalStore(store);

    return { method, methods: nextMethods, bankAccount: syncedBank };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.CREATE, `paymentAccounts/${uid}/upi`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to add UPI method.'));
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

  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const newRef = push(ref(db, `paymentAccounts/${uid}/bank`));
    const id = newRef.key || generateId('BNK');

    const method: PaymentMethodBank = { id, ...body };
    const nextMethods: UserPaymentMethods = {
      upi: currentMethods.upi,
      bank: [method, ...currentMethods.bank],
    };
    const existingBank = await getBankAccount(uid);
    const syncedBank = buildSyncedBankAccount(nextMethods, existingBank);

    await withRtdbTimeout(
      update(ref(db), stripUndefinedDeep({
        [`paymentAccounts/${uid}/bank/${id}`]: body,
        [`paymentMethods/${uid}/bank/${id}`]: body,
        [`bankAccounts/${uid}`]: syncedBank,
        [`users/${uid}/sellingEnabled`]: true,
      }))
    );

    const store = readLocalStore();
    if (!store.paymentAccounts[uid]) store.paymentAccounts[uid] = { upi: {}, bank: {} };
    if (!store.paymentMethods[uid]) store.paymentMethods[uid] = { upi: {}, bank: {} };
    store.paymentAccounts[uid].bank[id] = body;
    store.paymentMethods[uid].bank[id] = body;
    store.bankAccounts[uid] = syncedBank;
    if (store.users[uid]) store.users[uid].sellingEnabled = true;
    writeLocalStore(store);

    return { method, methods: nextMethods, bankAccount: syncedBank };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.CREATE, `paymentAccounts/${uid}/bank`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to add bank account.'));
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

  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const existingBank = await getBankAccount(uid);
    const syncedBank = buildSyncedBankAccount(nextMethods, existingBank);

    await withRtdbTimeout(
      update(ref(db), stripUndefinedDeep({
        [`paymentAccounts/${uid}/${type}/${methodId}/isAvailable`]: isAvailable,
        [`paymentMethods/${uid}/${type}/${methodId}/isAvailable`]: isAvailable,
        [`bankAccounts/${uid}`]: syncedBank,
        [`users/${uid}/sellingEnabled`]: anyAvailable,
      }))
    );

    const store = readLocalStore();
    if (store.paymentMethods[uid]?.[type]?.[methodId]) {
      store.paymentMethods[uid][type][methodId].isAvailable = isAvailable;
    }
    if (store.paymentAccounts[uid]?.[type]?.[methodId]) {
      store.paymentAccounts[uid][type][methodId].isAvailable = isAvailable;
    }
    store.bankAccounts[uid] = syncedBank;
    if (store.users[uid]) {
      store.users[uid].sellingEnabled = anyAvailable;
    }
    writeLocalStore(store);

    return { methods: nextMethods, bankAccount: syncedBank, sellingEnabled: anyAvailable };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.UPDATE, `paymentAccounts/${uid}/${type}/${methodId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to toggle payment method.'));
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

  await waitForAuthReady();
  const db = getRealtimeDb();
  try {
    const existingBank = await getBankAccount(uid);
    const syncedBank = buildSyncedBankAccount(nextMethods, existingBank);

    await withRtdbTimeout(
      update(ref(db), stripUndefinedDeep({
        [`paymentAccounts/${uid}/${type}/${methodId}`]: null,
        [`paymentMethods/${uid}/${type}/${methodId}`]: null,
        [`bankAccounts/${uid}`]: syncedBank,
        [`users/${uid}/sellingEnabled`]: anyAvailable,
      }))
    );

    const store = readLocalStore();
    if (store.paymentMethods[uid]?.[type]?.[methodId]) {
      delete store.paymentMethods[uid][type][methodId];
    }
    if (store.paymentAccounts[uid]?.[type]?.[methodId]) {
      delete store.paymentAccounts[uid][type][methodId];
    }
    store.bankAccounts[uid] = syncedBank;
    if (store.users[uid]) {
      store.users[uid].sellingEnabled = anyAvailable;
    }
    writeLocalStore(store);

    return { methods: nextMethods, bankAccount: syncedBank, sellingEnabled: anyAvailable };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleDatabaseError(err, OperationType.DELETE, `paymentAccounts/${uid}/${type}/${methodId}`);
    }
    throw new Error(getReadableFirebaseError(err, 'Unable to delete payment method.'));
  }
}
