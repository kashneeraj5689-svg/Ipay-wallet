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
  getSettings,
  getUsdtDepositConfig,
  loadMoreAdminAppeals,
  loadMoreAdminMarketOrders,
  loadMoreAdminOrders,
  loadMoreAdminUsdtOrders,
  loadMoreAdminUsers,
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
      allUsers,
      allOrders,
      allUsdtOrders,
      allMarketOrders,
      allAppeals,
      allBanks,
      allPaymentMethods,
      currentSettings,
      currentUsdtConfig,
    ] = await Promise.all([
      getAllUsers(DEFAULT_QUERY_LIMIT),
      getAllOrders(DEFAULT_QUERY_LIMIT),
      getAllUsdtOrders(DEFAULT_QUERY_LIMIT),
      getAllMarketOrders(DEFAULT_QUERY_LIMIT),
      getAllAppeals(DEFAULT_QUERY_LIMIT),
      getAllBankAccounts(),
      getAllPaymentMethods(),
      getSettings(),
      getUsdtDepositConfig(),
    ]);

    setUsers(Array.isArray(allUsers) ? allUsers : []);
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
        const msg = getReadableFirebaseError(err, 'Failed to load admin data from Firestore.');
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
    const firestoreUnsubs: Array<() => void> = [];
    const unsubOtherCollections = subscribeAdminRealtimeData(() => {
      void fetchStaticAndAppealCollections().catch(() => {});
    });

    const startSync = async () => {
      setLoading(true);
      try {
        await ensureAdminFirebaseAuth();
        if (!active) return;

        firestoreUnsubs.push(
          subscribeAllUsersRealtime(
            (freshUsers) => {
              if (!active) return;
              setUsers(Array.isArray(freshUsers) ? freshUsers : []);
            },
            (err) => {
              if (!active) return;
              showToast(err.message, 'error');
            },
            DEFAULT_QUERY_LIMIT
          )
        );

        firestoreUnsubs.push(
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

        firestoreUnsubs.push(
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

        firestoreUnsubs.push(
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

        await fetchStaticAndAppealCollections();
      } catch (err) {
        if (active) {
          showToast(
            getReadableFirebaseError(err, 'Failed to sync users from Firestore.'),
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

    return () => {
      active = false;
      unsubOtherCollections();
      firestoreUnsubs.forEach((u) => {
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

  const hasMoreUsers = hasMoreUsersState ?? users.length >= DEFAULT_QUERY_LIMIT;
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

  const handleSilentRefresh = useCallback(() => fetchAdminData(true), [fetchAdminData]);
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

  const tabs: { id: AdminTab; label: string; icon: typeof LayoutDashboard; count?: number }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'orders', label: 'Live Orders', icon: ReceiptText, count: pendingCount },
    { id: 'usdt_orders', label: 'USDT Orders', icon: Coins, count: pendingUsdtCount },
    { id: 'market', label: 'All Market Orders', icon: Store, count: availableMarketCount },
    { id: 'appeals', label: 'Appeals / Disputes', icon: ShieldAlert, count: openAppealsCount },
    { id: 'users', label: 'Users & Banks', icon: Users },
    { id: 'usdt_settings', label: 'USDT Settings', icon: Wallet },
    { id: 'settings', label: 'App Settings', icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col bg-[#0F172A] text-white shrink-0">
        <div className="px-5 py-5 border-b border-white/10 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-[#1E40AF] text-white flex items-center justify-center font-extrabold text-sm">
            iP
          </div>
          <div>
            <p className="text-base font-bold leading-none">iPay Admin</p>
            <p className="text-[11px] text-slate-400 mt-1">Control Center</p>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`w-full min-h-[44px] px-3.5 rounded-xl flex items-center justify-between text-sm font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1E40AF] text-white'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <Icon className="w-4 h-4" />
                  {tab.label}
                </span>
                {typeof tab.count === 'number' && tab.count > 0 && (
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-400 text-[#0F172A] tabular-nums">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-white/10">
          <button
            type="button"
            onClick={onLogout}
            className="w-full min-h-[42px] px-3.5 rounded-xl text-xs font-semibold text-red-300 hover:bg-red-500/15 flex items-center gap-2 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="lg:hidden w-8 h-8 rounded-lg bg-[#0F172A] text-white flex items-center justify-center font-extrabold text-xs shrink-0">
              iP
            </div>
            <span className="text-sm font-bold text-[#0F172A] truncate">
              Admin / {tabs.find((t) => t.id === activeTab)?.label}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void fetchAdminData(false)}
              disabled={loading}
              className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#1E40AF]' : ''}`} />
              Refresh
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="lg:hidden min-h-[38px] px-3 rounded-xl bg-red-50 text-xs font-semibold text-red-700 cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </header>

        {/* Mobile / Tablet Top Tabs */}
        <div className="lg:hidden bg-white border-b border-slate-200 px-4 py-2 overflow-x-auto">
          <div className="flex items-center gap-1.5 min-w-max">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#0F172A] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {tab.label}
                  {typeof tab.count === 'number' && tab.count > 0 && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-400 text-[#0F172A] tabular-nums">
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Tab Body */}
        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto">
          {loading && mergedUsers.length === 0 && mergedOrders.length === 0 ? (
            <div className="py-20 flex flex-col items-center justify-center gap-3 text-slate-500">
              <Loader2 className="w-7 h-7 animate-spin text-[#1E40AF]" />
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
