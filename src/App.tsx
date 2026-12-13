/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import { ToastProvider, useToast } from './components/Toast';
import { MobileApp } from './components/MobileApp';
import { AdminPanel } from './components/admin/AdminPanel';
import { ADMIN_UID, saveCachedSessionUser } from './lib/database';

const SESSION_UID_KEY = 'ipay_user_uid_v1';

function readInitialAdminSession(): boolean {
  try {
    return localStorage.getItem(SESSION_UID_KEY) === ADMIN_UID;
  } catch {
    return false;
  }
}

function AppContent() {
  const { showToast } = useToast();
  const [isAdminSession, setIsAdminSession] = useState<boolean>(readInitialAdminSession);

  useEffect(() => {
    try {
      if (window.location.pathname !== '/') {
        window.history.replaceState({}, '', '/');
      }
    } catch {
      // ignore history errors
    }
  }, []);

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
