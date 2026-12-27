/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import { ToastProvider, useToast } from './components/Toast';
import { MobileApp } from './components/MobileApp';
import { AdminPanel } from './components/admin/AdminPanel';
import { ApkDownloadGate } from './components/ApkDownloadGate';
import { signOut } from 'firebase/auth';
import { ADMIN_UID, saveCachedSessionUser } from './lib/database';
import { getFirebaseAuth } from './lib/firebase';

const SESSION_UID_KEY = 'ipay_user_uid_v1';
const APP_FLAG_KEY = 'is_ipay_app';

function isAndroidWebView(): boolean {
  try {
    const ua = navigator.userAgent || '';
    return /\bwv\b|webview|webintoapp/i.test(ua);
  } catch {
    return false;
  }
}

function resolveIsIpayApp(): boolean {
  try {
    if (isAndroidWebView()) {
      localStorage.setItem(APP_FLAG_KEY, 'true');
      return true;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get('app') === '1' || params.get('app') === 'true') {
      localStorage.setItem(APP_FLAG_KEY, 'true');
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function readReferralCodeFromUrl(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('ref') || params.get('code') || '';
    return code.trim().toUpperCase();
  } catch {
    return '';
  }
}

function readInitialAdminSession(): boolean {
  try {
    return localStorage.getItem(SESSION_UID_KEY) === ADMIN_UID;
  } catch {
    return false;
  }
}

function AppContent() {
  const { showToast } = useToast();
  const [isIpayApp] = useState<boolean>(resolveIsIpayApp);
  const [urlReferralCode] = useState<string>(readReferralCodeFromUrl);
  const [isAdminSession, setIsAdminSession] = useState<boolean>(readInitialAdminSession);

  useEffect(() => {
    try {
      if (window.location.pathname !== '/') {
        const search = window.location.search || '';
        window.history.replaceState({}, '', `/${search}`);
      }
    } catch {
      // ignore history errors
    }
  }, []);

  if (!isIpayApp) {
    return <ApkDownloadGate referralCode={urlReferralCode} />;
  }

  const handleAdminAuthenticated = () => {
    setIsAdminSession(true);
    window.scrollTo({ top: 0 });
  };

  const handleAdminLogout = () => {
    try {
      localStorage.removeItem(SESSION_UID_KEY);
    } catch {
      // ignore storage errors
    }
    saveCachedSessionUser(null);
    signOut(getFirebaseAuth()).catch(() => {});
    setIsAdminSession(false);
    showToast('Signed out successfully', 'info');
    window.scrollTo({ top: 0 });
  };

  if (isAdminSession) {
    return <AdminPanel onLogout={handleAdminLogout} />;
  }

  return <MobileApp onAdminAuthenticated={handleAdminAuthenticated} />;
}

export default function App() {
  return (
    <ToastProvider>
      <AppContent />
    </ToastProvider>
  );
}
