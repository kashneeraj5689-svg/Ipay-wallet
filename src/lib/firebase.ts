import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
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

let firebaseApp: FirebaseApp | null = null;
let firebaseAuth: Auth | null = null;
let realtimeDb: Database | null = null;
let visibilityBound = false;
let rtdbFallbackActive = false;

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

export function isPermissionDeniedError(err: unknown): boolean {
  if (!err) return false;
  const code = (err as { code?: unknown }).code;
  const message = err instanceof Error ? err.message : String(err);
  return (
    String(code || '').toUpperCase().includes('PERMISSION_DENIED') ||
    message.toLowerCase().includes('permission denied') ||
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
