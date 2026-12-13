import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth, type User } from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  type Firestore,
} from 'firebase/firestore';
import {
  getDatabase,
  goOffline,
  goOnline,
  type Database,
} from 'firebase/database';
import firebaseConfig from '../../firebase-applet-config.json';

const envDbUrl = (import.meta.env.VITE_FIREBASE_DATABASE_URL as string | undefined)?.trim() || '';
const configDbUrl = (
  (firebaseConfig as { databaseURL?: string }).databaseURL || ''
).trim();
const resolvedDbUrl = envDbUrl || configDbUrl;

export const RTDB_TIMEOUT_MS = 2000;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

let firebaseApp: FirebaseApp | null = null;
let firebaseAuth: Auth | null = null;
let firestoreDb: Firestore | null = null;
let realtimeDb: Database | null = null;
let visibilityBound = false;
let rtdbFallbackActive = false;
let connectionTested = false;

export function isRealtimeDbConfigured(): boolean {
  return (
    resolvedDbUrl.startsWith('https://') &&
    (resolvedDbUrl.includes('firebaseio.com') || resolvedDbUrl.includes('firebasedatabase.app'))
  );
}

export function isRealtimeDbOfflineFallback(): boolean {
  return rtdbFallbackActive;
}

export function getFirebaseApp(): FirebaseApp {
  if (!firebaseApp) {
    const existingApps = getApps();
    if (existingApps.length > 0) {
      firebaseApp = existingApps[0];
    } else {
      firebaseApp = initializeApp({
        apiKey: firebaseConfig.apiKey,
        authDomain: firebaseConfig.authDomain,
        projectId: firebaseConfig.projectId,
        storageBucket: firebaseConfig.storageBucket,
        messagingSenderId: firebaseConfig.messagingSenderId,
        appId: firebaseConfig.appId,
        ...(isRealtimeDbConfigured() ? { databaseURL: resolvedDbUrl } : {}),
      });
    }
  }
  return firebaseApp;
}

export function getFirebaseAuth(): Auth {
  if (!firebaseAuth) {
    firebaseAuth = getAuth(getFirebaseApp());
  }
  return firebaseAuth;
}

export async function waitForAuthReady(): Promise<User | null> {
  const auth = getFirebaseAuth();
  try {
    await auth.authStateReady();
  } catch {
    // ignore authStateReady failure and return currentUser
  }
  return auth.currentUser;
}

async function testFirestoreConnection(db: Firestore): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export function getFirestoreDb(): Firestore {
  if (!firestoreDb) {
    const app = getFirebaseApp();
    firestoreDb = getFirestore(app, firebaseConfig.firestoreDatabaseId);
    void testFirestoreConnection(firestoreDb);
  }
  return firestoreDb;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const auth = getFirebaseAuth();
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  const serialized = JSON.stringify(errInfo);
  console.error('Firestore Error: ', serialized);
  throw new Error(serialized);
}

export function getReadableFirebaseError(err: unknown, fallback: string): string {
  if (!err) return fallback;
  const rawMessage = err instanceof Error ? err.message : String(err);
  if (rawMessage.startsWith('{')) {
    try {
      const parsed = JSON.parse(rawMessage) as Partial<FirestoreErrorInfo>;
      if (parsed && typeof parsed.error === 'string' && parsed.error) {
        if (parsed.error.toLowerCase().includes('permission')) {
          return `Database permission denied (${parsed.operationType || 'write'} on ${parsed.path || 'users'}).`;
        }
        return parsed.error;
      }
    } catch {
      // fall through to rawMessage
    }
  }
  return rawMessage || fallback;
}

export function isPermissionDeniedError(err: unknown): boolean {
  if (!err) return false;
  const code = (err as { code?: unknown }).code;
  const message = err instanceof Error ? err.message : String(err);
  return (
    String(code || '').toUpperCase().includes('PERMISSION_DENIED') ||
    String(code || '').toLowerCase().includes('permission-denied') ||
    message.toLowerCase().includes('permission denied') ||
    message.toLowerCase().includes('insufficient permissions') ||
    message.toUpperCase().includes('PERMISSION_DENIED')
  );
}

export function isRtdbTimeoutError(err: unknown): boolean {
  if (!err) return false;
  const message = err instanceof Error ? err.message : String(err);
  return message.includes('RTDB_TIMEOUT');
}

export function shouldFallbackToLocalStore(err: unknown): boolean {
  return isPermissionDeniedError(err) || isRtdbTimeoutError(err);
}

export function markRealtimeDbPermissionDenied(): void {
  rtdbFallbackActive = true;
  if (realtimeDb) {
    try {
      goOffline(realtimeDb);
    } catch {
      // ignore disconnect errors
    }
  }
}

export function markRealtimeDbOfflineFallback(): void {
  markRealtimeDbPermissionDenied();
}

export function withRtdbTimeout<T>(promise: Promise<T>, ms = RTDB_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`RTDB_TIMEOUT after ${ms}ms`));
    }, ms);

    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function getRealtimeDb(): Database | null {
  if (!isRealtimeDbConfigured() || rtdbFallbackActive) {
    return null;
  }

  if (!realtimeDb) {
    const app = getFirebaseApp();
    realtimeDb = getDatabase(app);

    if (!visibilityBound && typeof document !== 'undefined') {
      visibilityBound = true;
      document.addEventListener('visibilitychange', () => {
        if (!realtimeDb || rtdbFallbackActive) return;
        if (document.visibilityState === 'hidden') {
          goOffline(realtimeDb);
        } else if (document.visibilityState === 'visible') {
          goOnline(realtimeDb);
        }
      });
    }
  }

  return realtimeDb;
}
