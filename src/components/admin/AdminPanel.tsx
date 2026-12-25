import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  LayoutDashboard,
  ReceiptText,
  Users,
  Settings,
  LogOut,
  RefreshCw,
  Loader2,
  Store,
  ShieldAlert,
  Coins,
  Wallet,
} from 'lucide-react';
import type {
  AdminTab,
  AppealRecord,
  AppSettings,
  BankAccount,
  MarketOrder,
  OrderRecord,
  UsdtDepositConfig,
  UsdtOrder,
  UserPaymentMethods,
  UserRecord,
  UserRole,
} from '../../types/ipay';
import {
  cleanupExpiredMarketOrders,
  DEFAULT_QUERY_LIMIT,
  DEFAULT_SETTINGS,
  DEFAULT_USDT_DEPOSIT_CONFIG,
  ensureAdminFirebaseAuth,
  getAllAppeals,
  getAllBankAccounts,
  getAllMarketOrders,
  getAllOrders,
  getAllPaymentMethods,
  getAllUsdtOrders,
  getAllUsers,
  getAllUsersWithStats,
  getSettings,
  getUsdtDepositConfig,
  loadMoreAdminAppeals,
  loadMoreAdminMarketOrders,
  loadMoreAdminOrders,
  loadMoreAdminUsdtOrders,
  loadMoreAdminUsers,
  subscribeAdminAppealsRealtime,
  subscribeAdminOrdersRealtime,
  subscribeAdminRealtimeData,
  subscribeAdminUsdtOrdersRealtime,
  subscribeAllUsersRealtime,
  subscribeMarketOrdersRealtime,
} from '../../lib/database';
import { getReadableFirebaseError } from '../../lib/firebase';
import { AdminOverview } from './AdminOverview';
import { AdminOrders } from './AdminOrders';
import { AdminUsdtOrders } from './AdminUsdtOrders';
import { AdminMarketOrders } from './AdminMarketOrders';
import { AdminAppeals } from './AdminAppeals';
import { AdminUsers } from './AdminUsers';
import { AdminUsdtSettings } from './AdminUsdtSettings';
import { AdminSettings } from './AdminSettings';
import { useToast } from '../Toast';
import { BrandLogo } from '../BrandLogo';

interface AdminPanelProps {
  onLogout: () => void;
}

function mergeByKey<T>(
  live: T[],
  extra: T[],
  getKey: (item: T) => string,
  getTs: (item: T) => number
): T[] {
  if (extra.length === 0) return live;
  const map = new Map<string, T>();
  for (const item of extra) map.set(getKey(item), item);
  for (const item of live) map.set(getKey(item), item);
  return Array.from(map.values()).sort((a, b) => getTs(b) - getTs(a));
}

export function AdminPanel({ onLogout }: AdminPanelProps) {
  const { showToast } = useToast();

  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [loading, setLoading] = useState(false);
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [usdtOrders, setUsdtOrders] = useState<UsdtOrder[]>([]);
  const [marketOrders, setMarketOrders] = useState<MarketOrder[]>([]);
  const [appeals, setAppeals] = useState<AppealRecord[]>([]);
  const [extraUsers, setExtraUsers] = useState<UserRecord[]>([]);
  const [extraOrders, setExtraOrders] = useState<OrderRecord[]>([]);
  const [extraUsdtOrders, setExtraUsdtOrders] = useState<UsdtOrder[]>([]);
  const [extraMarketOrders, setExtraMarketOrders] = useState<MarketOrder[]>([]);
  const [extraAppeals, setExtraAppeals] = useState<AppealRecord[]>([]);

  const [hasMoreUsersState, setHasMoreUsersState] = useState<boolean | null>(null);
  const [hasMoreOrdersState, setHasMoreOrdersState] = useState<boolean | null>(null);
  const [hasMoreUsdtState, setHasMoreUsdtState] = useState<boolean | null>(null);
  const [hasMoreMarketState, setHasMoreMarketState] = useState<boolean | null>(null);
  const [hasMoreAppealsState, setHasMoreAppealsState] = useState<boolean | null>(null);

  const [loadingMoreUsers, setLoadingMoreUsers] = useState(false);
  const [loadingMoreOrders, setLoadingMoreOrders] = useState(false);
  const [loadingMoreUsdt, setLoadingMoreUsdt] = useState(false);
  const [loadingMoreMarket, setLoadingMoreMarket] = useState(false);
  const [loadingMoreAppeals, setLoadingMoreAppeals] = useState(false);

  const [bankAccounts, setBankAccounts] = useState<Record<string, BankAccount>>({});
  const [paymentMethodsMap, setPaymentMethodsMap] = useState<Record<string, UserPaymentMethods>>({});
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [usdtConfig, setUsdtConfig] = useState<UsdtDepositConfig>(DEFAULT_USDT_DEPOSIT_CONFIG);
  const [userLoadStats, setUserLoadStats] = useState<{
    firestoreCount: number;
    rtdbCount: number;
    firestoreError?: string;
  } | null>(null);

  const actorRole: UserRole = 'admin';

  const fetchStaticAndAppealCollections = useCallback(async () => {
    await ensureAdminFirebaseAuth();
    const [
      allAppeals,
      allBanks,
      allPaymentMethods,
      currentSettings,
      currentUsdtConfig,
    ] = await Promise.all([
      getAllAppeals(DEFAULT_QUERY_LIMIT),
      getAllBankAccounts(),
      getAllPaymentMethods(),
      getSettings(),
      getUsdtDepositConfig(),
    ]);

    setAppeals(Array.isArray(allAppeals) ? allAppeals : []);
    setBankAccounts(allBanks && typeof allBanks === 'object' ? allBanks : {});
    setPaymentMethodsMap(
      allPaymentMethods && typeof allPaymentMethods === 'object' ? allPaymentMethods : {}
    );
    setSettings(currentSettings || DEFAULT_SETTINGS);
    setUsdtConfig(currentUsdtConfig || DEFAULT_USDT_DEPOSIT_CONFIG);
  }, []);

  const fetchAllAdminCollections = useCallback(async () => {
    await ensureAdminFirebaseAuth();
    const [
      userStatsRes,
      allOrders,
      allUsdtOrders,
      allMarketOrders,
      allAppeals,
      allBanks,
      allPaymentMethods,
      currentSettings,
      currentUsdtConfig,
    ] = await Promise.all([
      getAllUsersWithStats(),
      getAllOrders(DEFAULT_QUERY_LIMIT),
      getAllUsdtOrders(DEFAULT_QUERY_LIMIT),
      getAllMarketOrders(DEFAULT_QUERY_LIMIT),
      getAllAppeals(DEFAULT_QUERY_LIMIT),
      getAllBankAccounts(),
      getAllPaymentMethods(),
      getSettings(),
      getUsdtDepositConfig(),
    ]);

    setUsers(Array.isArray(userStatsRes.users) ? userStatsRes.users : []);
    setUserLoadStats({
      firestoreCount: userStatsRes.firestoreCount,
      rtdbCount: userStatsRes.rtdbCount,
      firestoreError: userStatsRes.firestoreError,
    });
    setOrders(Array.isArray(allOrders) ? allOrders : []);
    setUsdtOrders(Array.isArray(allUsdtOrders) ? allUsdtOrders : []);
    setMarketOrders(Array.isArray(allMarketOrders) ? allMarketOrders : []);
    setAppeals(Array.isArray(allAppeals) ? allAppeals : []);
    setBankAccounts(allBanks && typeof allBanks === 'object' ? allBanks : {});
    setPaymentMethodsMap(
      allPaymentMethods && typeof allPaymentMethods === 'object' ? allPaymentMethods : {}
    );
    setSettings(currentSettings || DEFAULT_SETTINGS);
    setUsdtConfig(currentUsdtConfig || DEFAULT_USDT_DEPOSIT_CONFIG);
  }, []);

  const fetchAdminData = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
      }
      try {
        await fetchAllAdminCollections();
      } catch (err) {
        const msg = getReadableFirebaseError(err, 'Failed to load admin data from Realtime Database.');
        if (!silent) {
          showToast(msg, 'error');
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [fetchAllAdminCollections, showToast]
  );

  useEffect(() => {
    let active = true;
    const rtdbUnsubs: Array<() => void> = [];
    const unsubOtherCollections = subscribeAdminRealtimeData(() => {
      void fetchStaticAndAppealCollections().catch(() => {});
    });

    const startSync = async () => {
      setLoading(true);
      try {
        await ensureAdminFirebaseAuth();
        if (!active) return;

        rtdbUnsubs.push(
          subscribeAllUsersRealtime(
            (freshUsers) => {
              if (!active) return;
              setUsers(Array.isArray(freshUsers) ? freshUsers : []);
            },
            (err) => {
              if (!active) return;
              showToast(err.message, 'error');
            }
          )
        );

        rtdbUnsubs.push(
          subscribeAdminOrdersRealtime(
            (freshOrders) => {
              if (!active) return;
              setOrders(Array.isArray(freshOrders) ? freshOrders : []);
            },
            (err) => {
              if (!active) return;
              showToast(err.message, 'error');
            },
            DEFAULT_QUERY_LIMIT
          )
        );

        rtdbUnsubs.push(
          subscribeAdminUsdtOrdersRealtime(
            (freshUsdtOrders) => {
              if (!active) return;
              setUsdtOrders(Array.isArray(freshUsdtOrders) ? freshUsdtOrders : []);
            },
            (err) => {
              if (!active) return;
              showToast(err.message, 'error');
            },
            DEFAULT_QUERY_LIMIT
          )
        );

        rtdbUnsubs.push(
          subscribeMarketOrdersRealtime(
            (freshMarket) => {
              if (!active) return;
              setMarketOrders(Array.isArray(freshMarket) ? freshMarket : []);
            },
            (err) => {
              if (!active) return;
              showToast(err.message, 'error');
            },
            DEFAULT_QUERY_LIMIT
          )
        );

        rtdbUnsubs.push(
          subscribeAdminAppealsRealtime(
            (freshAppeals) => {
              if (!active) return;
              setAppeals(Array.isArray(freshAppeals) ? freshAppeals : []);
            },
            (err) => {
              if (!active) return;
              showToast(err.message, 'error');
            },
            DEFAULT_QUERY_LIMIT
          )
        );

        await fetchStaticAndAppealCollections();
      } catch (err) {
        if (active) {
          showToast(
            getReadableFirebaseError(err, 'Failed to sync users from Realtime Database.'),
            'error'
          );
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    void startSync();

    const runExpiryCleanup = () => {
      if (!active) return;
      void cleanupExpiredMarketOrders();
    };
    runExpiryCleanup();
    const expiryInterval = window.setInterval(runExpiryCleanup, 10_000);

    return () => {
      active = false;
      window.clearInterval(expiryInterval);
      unsubOtherCollections();
      rtdbUnsubs.forEach((u) => {
        try {
          u();
        } catch {
          // ignore cleanup
        }
      });
    };
  }, [fetchStaticAndAppealCollections, showToast]);

  const mergedUsers = useMemo(
    () => mergeByKey(users, extraUsers, (u) => u.uid, (u) => Number(u.createdAt || 0)),
    [users, extraUsers]
  );
  const mergedOrders = useMemo(
    () => mergeByKey(orders, extraOrders, (o) => o.orderId, (o) => Number(o.createdAt || 0)),
    [orders, extraOrders]
  );
  const mergedUsdtOrders = useMemo(
    () => mergeByKey(usdtOrders, extraUsdtOrders, (u) => u.id, (u) => Number(u.createdAt || 0)),
    [usdtOrders, extraUsdtOrders]
  );
  const mergedMarketOrders = useMemo(
    () => mergeByKey(marketOrders, extraMarketOrders, (m) => m.id, (m) => Number(m.createdAt || 0)),
    [marketOrders, extraMarketOrders]
  );
  const mergedAppeals = useMemo(
    () => mergeByKey(appeals, extraAppeals, (a) => a.id, (a) => Number(a.appealCreatedAt || 0)),
    [appeals, extraAppeals]
  );

  // All users are loaded live from /users without a 25-item cap.
  const hasMoreUsers = false;
  const hasMoreOrders = hasMoreOrdersState ?? orders.length >= DEFAULT_QUERY_LIMIT;
  const hasMoreUsdtOrders = hasMoreUsdtState ?? usdtOrders.length >= DEFAULT_QUERY_LIMIT;
  const hasMoreMarketOrders = hasMoreMarketState ?? marketOrders.length >= DEFAULT_QUERY_LIMIT;
  const hasMoreAppeals = hasMoreAppealsState ?? appeals.length >= DEFAULT_QUERY_LIMIT;

  const handleLoadMoreUsers = useCallback(async () => {
    if (loadingMoreUsers || mergedUsers.length === 0) return;
    setLoadingMoreUsers(true);
    try {
      const oldest = Number(mergedUsers[mergedUsers.length - 1].createdAt || 0);
      const next = await loadMoreAdminUsers(oldest, DEFAULT_QUERY_LIMIT);
      if (next.length > 0) {
        setExtraUsers((prev) => mergeByKey(prev, next, (u) => u.uid, (u) => Number(u.createdAt || 0)));
      }
      setHasMoreUsersState(next.length >= DEFAULT_QUERY_LIMIT);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load more users.', 'error');
    } finally {
      setLoadingMoreUsers(false);
    }
  }, [loadingMoreUsers, mergedUsers, showToast]);

  const handleLoadMoreOrders = useCallback(async () => {
    if (loadingMoreOrders || mergedOrders.length === 0) return;
    setLoadingMoreOrders(true);
    try {
      const oldest = Number(mergedOrders[mergedOrders.length - 1].createdAt || 0);
      const next = await loadMoreAdminOrders(oldest, DEFAULT_QUERY_LIMIT);
      if (next.length > 0) {
        setExtraOrders((prev) =>
          mergeByKey(prev, next, (o) => o.orderId, (o) => Number(o.createdAt || 0))
        );
      }
      setHasMoreOrdersState(next.length >= DEFAULT_QUERY_LIMIT);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load more orders.', 'error');
    } finally {
      setLoadingMoreOrders(false);
    }
  }, [loadingMoreOrders, mergedOrders, showToast]);

  const handleLoadMoreUsdtOrders = useCallback(async () => {
    if (loadingMoreUsdt || mergedUsdtOrders.length === 0) return;
    setLoadingMoreUsdt(true);
    try {
      const oldest = Number(mergedUsdtOrders[mergedUsdtOrders.length - 1].createdAt || 0);
      const next = await loadMoreAdminUsdtOrders(oldest, DEFAULT_QUERY_LIMIT);
      if (next.length > 0) {
        setExtraUsdtOrders((prev) =>
          mergeByKey(prev, next, (u) => u.id, (u) => Number(u.createdAt || 0))
        );
      }
      setHasMoreUsdtState(next.length >= DEFAULT_QUERY_LIMIT);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load more USDT orders.', 'error');
    } finally {
      setLoadingMoreUsdt(false);
    }
  }, [loadingMoreUsdt, mergedUsdtOrders, showToast]);

  const handleLoadMoreMarketOrders = useCallback(async () => {
    if (loadingMoreMarket || mergedMarketOrders.length === 0) return;
    setLoadingMoreMarket(true);
    try {
      const oldest = Number(mergedMarketOrders[mergedMarketOrders.length - 1].createdAt || 0);
      const next = await loadMoreAdminMarketOrders(oldest, DEFAULT_QUERY_LIMIT);
      if (next.length > 0) {
        setExtraMarketOrders((prev) =>
          mergeByKey(prev, next, (m) => m.id, (m) => Number(m.createdAt || 0))
        );
      }
      setHasMoreMarketState(next.length >= DEFAULT_QUERY_LIMIT);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load more market orders.', 'error');
    } finally {
      setLoadingMoreMarket(false);
    }
  }, [loadingMoreMarket, mergedMarketOrders, showToast]);

  const handleLoadMoreAppeals = useCallback(async () => {
    if (loadingMoreAppeals || mergedAppeals.length === 0) return;
    setLoadingMoreAppeals(true);
    try {
      const oldest = Number(mergedAppeals[mergedAppeals.length - 1].appealCreatedAt || 0);
      const next = await loadMoreAdminAppeals(oldest, DEFAULT_QUERY_LIMIT);
      if (next.length > 0) {
        setExtraAppeals((prev) =>
          mergeByKey(prev, next, (a) => a.id, (a) => Number(a.appealCreatedAt || 0))
        );
      }
      setHasMoreAppealsState(next.length >= DEFAULT_QUERY_LIMIT);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load more appeals.', 'error');
    } finally {
      setLoadingMoreAppeals(false);
    }
  }, [loadingMoreAppeals, mergedAppeals, showToast]);

  const handleSilentRefresh = useCallback(async () => {
    // Users, Orders, Market Orders, USDT Orders, and Appeals stay synced via live onValue listeners.
    // Refresh only static config collections here to avoid redundant full Firestore/RTDB scans.
    try {
      await fetchStaticAndAppealCollections();
    } catch (err) {
      console.error('Admin silent refresh failed:', err);
    }
  }, [fetchStaticAndAppealCollections]);
  const handleGoToOrders = useCallback(() => setActiveTab('orders'), []);

  const pendingCount = useMemo(
    () =>
      mergedOrders.filter((o) => o.status === 'pending' || o.status === 'payment_submitted')
        .length,
    [mergedOrders]
  );
  const pendingUsdtCount = useMemo(
    () => mergedUsdtOrders.filter((o) => o.status === 'pending').length,
    [mergedUsdtOrders]
  );
  const availableMarketCount = useMemo(
    () =>
      mergedMarketOrders.filter((m) => m.status === 'active' || m.status === 'available').length,
    [mergedMarketOrders]
  );
  const openAppealsCount = useMemo(
    () => mergedAppeals.filter((a) => a.status === 'open').length,
    [mergedAppeals]
  );

  const tabs: { id: AdminTab; label: string; shortLabel: string; icon: typeof LayoutDashboard; count?: number }[] = [
    { id: 'overview', label: 'Overview', shortLabel: 'Overview', icon: LayoutDashboard },
    { id: 'orders', label: 'Live Orders', shortLabel: 'Orders', icon: ReceiptText, count: pendingCount },
    { id: 'usdt_orders', label: 'USDT Orders', shortLabel: 'USDT', icon: Coins, count: pendingUsdtCount },
    { id: 'market', label: 'All Market Orders', shortLabel: 'Market', icon: Store, count: availableMarketCount },
    { id: 'appeals', label: 'Appeals / Disputes', shortLabel: 'Appeals', icon: ShieldAlert, count: openAppealsCount },
    { id: 'users', label: 'Users & Banks', shortLabel: 'Users', icon: Users },
    { id: 'usdt_settings', label: 'USDT Settings', shortLabel: 'USDT Config', icon: Wallet },
    { id: 'settings', label: 'App Settings', shortLabel: 'Settings', icon: Settings },
  ];

  return (
    <div className="min-h-screen w-full max-w-[100vw] overflow-x-hidden bg-[#0B0D12] text-white">
      <div className="min-h-screen w-full flex flex-col">
        {/* Sticky Mobile-First Top Bar */}
        <header className="sticky top-0 z-30 bg-[#0B0D12]/95 backdrop-blur-md border-b border-[#D4AF37]/20">
          <div className="max-w-5xl mx-auto px-3.5 sm:px-6 py-2.5 flex items-center justify-between gap-2">
            <BrandLogo layout="horizontal" size="sm" subtitle="Admin Panel" />

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void fetchAdminData(false)}
                disabled={loading}
                className="min-h-[38px] px-2.5 sm:px-3 rounded-xl bg-[#12151E] hover:bg-[#191D29] border border-[#D4AF37]/25 text-xs font-semibold text-[#F3E5AB] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                aria-label="Refresh admin data"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#E5C158]' : ''}`} />
                <span className="hidden sm:inline">Refresh</span>
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="min-h-[38px] px-2.5 sm:px-3 rounded-xl bg-rose-500/12 hover:bg-rose-500/20 border border-rose-400/30 text-xs font-semibold text-rose-300 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                aria-label="Sign out"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            </div>
          </div>

          {/* Scrollable / Wrapping Top Navigation Tabs */}
          <nav
            className="max-w-5xl mx-auto px-3 sm:px-6 pb-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar"
            aria-label="Admin sections"
          >
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[38px] px-3 rounded-xl flex items-center gap-1.5 text-xs font-bold whitespace-nowrap shrink-0 transition-all cursor-pointer border ${
                    active
                      ? 'bg-[#D4AF37]/18 border-[#D4AF37]/60 text-[#F3E5AB] shadow-[0_0_12px_rgba(212,175,55,0.16)]'
                      : 'bg-[#12151E] border-white/8 text-slate-300 hover:border-[#D4AF37]/30 hover:text-white'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[#E5C158]' : 'text-slate-400'}`} />
                  <span className="sm:hidden">{tab.shortLabel}</span>
                  <span className="hidden sm:inline">{tab.label}</span>
                  {typeof tab.count === 'number' && tab.count > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold tabular-nums leading-none ${
                        active
                          ? 'bg-[#E5C158] text-[#0B0D12]'
                          : 'bg-[#D4AF37]/20 text-[#F3E5AB]'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </header>

        {/* Main Content Area */}
        <main className="flex-1 w-full max-w-5xl mx-auto px-3 sm:px-6 py-4 sm:py-6 pb-10">
          {userLoadStats && (
            <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-[#D4AF37]/10 border border-[#D4AF37]/35 text-[#F3E5AB] text-xs font-medium break-words">
              {userLoadStats.firestoreError
                ? userLoadStats.firestoreError
                : `Loaded ${userLoadStats.firestoreCount} users from Firestore & ${userLoadStats.rtdbCount} from RTDB`}
            </div>
          )}

          {loading && mergedUsers.length === 0 && mergedOrders.length === 0 ? (
            <div className="py-20 flex flex-col items-center justify-center gap-3 text-slate-400">
              <Loader2 className="w-7 h-7 animate-spin text-[#E5C158]" />
              <p className="text-sm font-medium">Loading admin records...</p>
            </div>
          ) : (
            <>
              {activeTab === 'overview' && (
                <AdminOverview
                  users={mergedUsers}
                  orders={mergedOrders}
                  settings={settings}
                  onGoToOrders={handleGoToOrders}
                />
              )}

              {activeTab === 'orders' && (
                <AdminOrders
                  orders={mergedOrders}
                  bankAccounts={bankAccounts}
                  paymentMethodsMap={paymentMethodsMap}
                  hasMoreOrders={hasMoreOrders}
                  loadingMoreOrders={loadingMoreOrders}
                  onLoadMoreOrders={handleLoadMoreOrders}
                  onUpdated={handleSilentRefresh}
                />
              )}

              {activeTab === 'usdt_orders' && (
                <AdminUsdtOrders
                  usdtOrders={mergedUsdtOrders}
                  actorRole={actorRole}
                  hasMoreUsdtOrders={hasMoreUsdtOrders}
                  loadingMoreUsdtOrders={loadingMoreUsdt}
                  onLoadMoreUsdtOrders={handleLoadMoreUsdtOrders}
                  onUpdated={handleSilentRefresh}
                />
              )}

              {activeTab === 'market' && (
                <AdminMarketOrders
                  marketOrders={mergedMarketOrders}
                  bankAccounts={bankAccounts}
                  paymentMethodsMap={paymentMethodsMap}
                  settings={settings}
                  hasMoreMarketOrders={hasMoreMarketOrders}
                  loadingMoreMarketOrders={loadingMoreMarket}
                  onLoadMoreMarketOrders={handleLoadMoreMarketOrders}
                  onUpdated={handleSilentRefresh}
                />
              )}

              {activeTab === 'appeals' && (
                <AdminAppeals
                  appeals={mergedAppeals}
                  hasMoreAppeals={hasMoreAppeals}
                  loadingMoreAppeals={loadingMoreAppeals}
                  onLoadMoreAppeals={handleLoadMoreAppeals}
                  onUpdated={handleSilentRefresh}
                />
              )}

              {activeTab === 'users' && (
                <AdminUsers
                  users={mergedUsers}
                  bankAccounts={bankAccounts}
                  paymentMethodsMap={paymentMethodsMap}
                  hasMoreUsers={hasMoreUsers}
                  loadingMoreUsers={loadingMoreUsers}
                  onLoadMoreUsers={handleLoadMoreUsers}
                  onUpdated={handleSilentRefresh}
                />
              )}

              {activeTab === 'usdt_settings' && (
                <AdminUsdtSettings
                  config={usdtConfig}
                  actorRole={actorRole}
                  onUpdated={(next) => {
                    setUsdtConfig(next);
                    setSettings((prev) => ({
                      ...prev,
                      usdtRateInr: next.rateInr,
                      usdtTrc20Address: next.trc20Address,
                      usdtBep20Address: next.bep20Address,
                    }));
                  }}
                />
              )}

              {activeTab === 'settings' && (
                <AdminSettings
                  settings={settings}
                  onUpdated={(next) => setSettings(next)}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
