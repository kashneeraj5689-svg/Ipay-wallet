import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Droplet,
  LayoutGrid,
  Loader2,
  User,
  Users,
  X,
} from 'lucide-react';
import type {
  AppNotification,
  AppSettings,
  BankAccount,
  MarketOrder,
  MobileTab,
  OrderRecord,
  TokenHistoryEntry,
  TransactionRecord,
  UsdtDepositConfig,
  UsdtOrder,
  UserPaymentMethods,
  UserRecord,
} from '../types/ipay';
import {
  ADMIN_MOBILE,
  ADMIN_UID,
  buildPoolMarketOrdersSnapshot,
  cancelOwnSellOrder,
  CLAIM_EXPIRY_MS,
  claimMarketOrder,
  cleanupExpiredMarketOrders,
  expireClaimedMarketOrder,
  getBankAccount,
  getLocalCachedSettings,
  getLocalCachedUsdtConfig,
  getLocalCachedUser,
  getPoolMarketOrdersForUser,
  getSettings,
  getUsdtDepositConfig,
  getUserById,
  getUserOrders,
  getUserPaymentMethods,
  getUserTokenLogs,
  getUserTransactions,
  getUserUsdtOrders,
  markNotificationRead,
  releaseEscrowBySeller,
  saveCachedSessionUser,
  subscribeMarketOrdersRealtime,
  subscribeUsdtDepositConfig,
  subscribeUserNotificationsRealtime,
  subscribeUserOrdersRealtime,
  subscribeUserProfileRealtime,
  subscribeUserRealtimeData,
  subscribeUserTransactionsRealtime,
  subscribeUserUsdtOrdersRealtime,
} from '../lib/database';
import { signOut } from 'firebase/auth';
import {
  getFirebaseAuth,
  markRealtimeDbOfflineFallback,
  RTDB_TIMEOUT_MS,
  waitForAuthReady,
  withRtdbTimeout,
} from '../lib/firebase';
import { isValidSafeImageUrl } from '../lib/utils';
import { AuthScreen } from './AuthScreen';
import { HomeTab } from './HomeTab';
import { DepositTab } from './DepositTab';
import { UpiTab } from './UpiTab';
import { TeamTab } from './TeamTab';
import { MeTab, type MeSubView } from './MeTab';
import { OrderDetailModal } from './OrderDetailModal';
import { ClaimMarketOrderModal } from './ClaimMarketOrderModal';
import { LateProofModal } from './LateProofModal';
import { AppealModal, type AppealTarget } from './AppealModal';
import { ExpiredOrderAppealModal } from './ExpiredOrderAppealModal';
import { SellInrModal } from './SellInrModal';
import { VerifyReleaseModal, type VerifyReleaseTarget } from './VerifyReleaseModal';
import type { OrderFilterOption } from './OrdersTab';
import { useToast } from './Toast';

const SESSION_UID_KEY = 'ipay_user_uid_v1';

interface MobileAppProps {
  onAdminAuthenticated: () => void;
}

function readSavedUid(): string {
  try {
    return localStorage.getItem(SESSION_UID_KEY) || '';
  } catch {
    return '';
  }
}

export function MobileApp({ onAdminAuthenticated }: MobileAppProps) {
  const { showToast } = useToast();
  const initialUidRef = useRef<string | null>(null);
  if (initialUidRef.current === null) {
    initialUidRef.current = readSavedUid();
  }
  const initialCachedUser = initialUidRef.current
    ? getLocalCachedUser(initialUidRef.current)
    : null;

  const [booting, setBooting] = useState<boolean>(
    () => Boolean(initialUidRef.current && !initialCachedUser)
  );
  const [user, setUser] = useState<UserRecord | null>(initialCachedUser);
  const [bankAccount, setBankAccount] = useState<BankAccount | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<UserPaymentMethods>({ upi: [], bank: [] });
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [usdtOrders, setUsdtOrders] = useState<UsdtOrder[]>([]);
  const [tokenLogs, setTokenLogs] = useState<TokenHistoryEntry[]>([]);
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [marketOrders, setMarketOrders] = useState<MarketOrder[]>([]);
  const [activeClaim, setActiveClaim] = useState<MarketOrder | null>(null);
  const [sellerOrders, setSellerOrders] = useState<MarketOrder[]>([]);
  const [buyerSubmittedOrders, setBuyerSubmittedOrders] = useState<MarketOrder[]>([]);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [releasingOrderId, setReleasingOrderId] = useState<string | null>(null);
  const [cancellingOrderId, setCancellingOrderId] = useState<string | null>(null);
  const [showClaimModal, setShowClaimModal] = useState(false);
  const [showSellInrModal, setShowSellInrModal] = useState(false);

  const [settings, setSettings] = useState<AppSettings>(() => getLocalCachedSettings());
  const [usdtConfig, setUsdtConfig] = useState<UsdtDepositConfig>(() =>
    getLocalCachedUsdtConfig()
  );
  const [activeTab, setActiveTab] = useState<MobileTab>('home');
  const [depositSubModeReq, setDepositSubModeReq] = useState<{
    mode: 'usdt' | 'inr';
    nonce: number;
  } | null>(null);
  const [upiSubModeReq, setUpiSubModeReq] = useState<{
    mode: 'receive' | 'send';
    nonce: number;
  } | null>(null);
  const [meSubViewRequest, setMeSubViewRequest] = useState<{
    view: MeSubView;
    nonce: number;
  } | null>(null);
  const [ordersFilterRequest, setOrdersFilterRequest] = useState<{
    filter: OrderFilterOption;
    nonce: number;
  } | null>(null);
  const [extraOrders, setExtraOrders] = useState<OrderRecord[]>([]);
  const [extraUsdtOrders, setExtraUsdtOrders] = useState<UsdtOrder[]>([]);
  const [extraTransactions, setExtraTransactions] = useState<TransactionRecord[]>([]);
  const [ordersLimit, setOrdersLimit] = useState(25);
  const [usdtLimit, setUsdtLimit] = useState(25);
  const [txLimit, setTxLimit] = useState(25);
  const [hasMoreOrdersState, setHasMoreOrdersState] = useState<boolean | null>(null);
  const [hasMoreUsdtState, setHasMoreUsdtState] = useState<boolean | null>(null);
  const [hasMoreTxState, setHasMoreTxState] = useState<boolean | null>(null);
  const [loadingMoreOrders, setLoadingMoreOrders] = useState(false);
  const [loadingMoreUsdtOrders, setLoadingMoreUsdtOrders] = useState(false);
  const [loadingMoreTransactions, setLoadingMoreTransactions] = useState(false);

  const [refreshing, setRefreshing] = useState(false);

  const [selectedOrder, setSelectedOrder] = useState<OrderRecord | null>(null);
  const [verifyReleaseTarget, setVerifyReleaseTarget] = useState<VerifyReleaseTarget | null>(null);
  const [lateProofOrder, setLateProofOrder] = useState<OrderRecord | null>(null);
  const [expiredAppealOrder, setExpiredAppealOrder] = useState<OrderRecord | null>(null);
  const [appealTarget, setAppealTarget] = useState<AppealTarget | null>(null);
  const [previewImage, setPreviewImage] = useState<{ url: string; subtitle?: string } | null>(null);

  const notifiedPaymentIdsRef = useRef<Set<string>>(new Set());
  const shownNotificationIdsRef = useRef<Set<string>>(new Set());

  const loadUserContext = useCallback(
    async (uid: string, silent = false) => {
      if (!uid) return;
      if (!silent) setRefreshing(true);
      try {
        const [
          freshUser,
          freshBank,
          freshPaymentMethods,
          freshOrders,
          freshUsdtOrders,
          freshTokenLogs,
          freshTransactions,
          freshSettings,
          freshUsdtConfig,
          pool,
        ] = await Promise.all([
          getUserById(uid),
          getBankAccount(uid),
          getUserPaymentMethods(uid),
          getUserOrders(uid),
          getUserUsdtOrders(uid),
          getUserTokenLogs(uid),
          getUserTransactions(uid),
          getSettings(),
          getUsdtDepositConfig(),
          getPoolMarketOrdersForUser(uid),
        ]);

        if (!freshUser || freshUser.status === 'blocked') {
          localStorage.removeItem(SESSION_UID_KEY);
          saveCachedSessionUser(null);
          setUser(null);
          if (freshUser?.status === 'blocked') {
            showToast('Your account has been blocked by the administrator.', 'error');
          }
          return;
        }

        const safeOrders = Array.isArray(freshOrders) ? freshOrders : [];
        const safeUsdtOrders = Array.isArray(freshUsdtOrders) ? freshUsdtOrders : [];
        const safeTokenLogs = Array.isArray(freshTokenLogs) ? freshTokenLogs : [];
        const safeTransactions = Array.isArray(freshTransactions) ? freshTransactions : [];
        const safeMethods: UserPaymentMethods = {
          upi: Array.isArray(freshPaymentMethods?.upi) ? freshPaymentMethods.upi : [],
          bank: Array.isArray(freshPaymentMethods?.bank) ? freshPaymentMethods.bank : [],
        };
        const safeAvailable = Array.isArray(pool?.available) ? pool.available : [];
        const safeSellerOrders = Array.isArray(pool?.sellerOrders) ? pool.sellerOrders : [];
        const safeBuyerSubmitted = Array.isArray(pool?.buyerSubmittedOrders)
          ? pool.buyerSubmittedOrders
          : [];

        saveCachedSessionUser(freshUser);
        setUser(freshUser);
        setBankAccount(freshBank || null);
        setPaymentMethods(safeMethods);
        setOrders(safeOrders);
        setUsdtOrders(safeUsdtOrders);
        setTokenLogs(safeTokenLogs);
        setTransactions(safeTransactions);
        setSettings(freshSettings);
        setUsdtConfig(freshUsdtConfig);
        setMarketOrders(safeAvailable);
        setActiveClaim(pool?.activeClaim || null);
        setSellerOrders(safeSellerOrders);
        setBuyerSubmittedOrders(safeBuyerSubmitted);

        const newlySubmitted = safeSellerOrders.filter(
          (item) =>
            item.status === 'payment_submitted' && !notifiedPaymentIdsRef.current.has(item.id)
        );
        if (newlySubmitted.length > 0) {
          newlySubmitted.forEach((item) => notifiedPaymentIdsRef.current.add(item.id));
          showToast(
            `Buyer ${newlySubmitted[0].claimedByName || 'User'} submitted payment proof! Verify & release balance.`,
            'info'
          );
        }
      } catch (err) {
        if (!silent) {
          showToast(err instanceof Error ? err.message : 'Failed to load wallet data.', 'error');
        }
      } finally {
        setRefreshing(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    let active = true;

    // Strict 2-second startup fallback: never hang on Firebase RTDB
    const bootDeadlineTimer = window.setTimeout(() => {
      if (!active) return;
      markRealtimeDbOfflineFallback();
      setSettings(getLocalCachedSettings());
      setUsdtConfig(getLocalCachedUsdtConfig());
      const savedUid = readSavedUid();
      if (savedUid) {
        const localUser = getLocalCachedUser(savedUid);
        if (localUser) {
          setUser((prev) => prev || localUser);
        }
      }
      setBooting(false);
    }, RTDB_TIMEOUT_MS);

    const init = async () => {
      try {
        const [freshSettings, freshUsdtConfig] = await withRtdbTimeout(
          Promise.all([getSettings(), getUsdtDepositConfig()]),
          RTDB_TIMEOUT_MS
        );
        if (active) {
          setSettings(freshSettings);
          setUsdtConfig(freshUsdtConfig);
        }
        const savedUid = readSavedUid();
        if (savedUid && active) {
          await withRtdbTimeout(loadUserContext(savedUid, true), RTDB_TIMEOUT_MS);
        }
      } catch {
        markRealtimeDbOfflineFallback();
        if (active) {
          setSettings(getLocalCachedSettings());
          setUsdtConfig(getLocalCachedUsdtConfig());
          const savedUid = readSavedUid();
          if (savedUid) {
            const localUser = getLocalCachedUser(savedUid);
            if (localUser) {
              setUser((prev) => prev || localUser);
            }
          }
        }
      } finally {
        window.clearTimeout(bootDeadlineTimer);
        if (active) setBooting(false);
      }
    };
    init();
    return () => {
      active = false;
      window.clearTimeout(bootDeadlineTimer);
    };
  }, [loadUserContext]);

  useEffect(() => {
    let unsubscribe: () => void = () => {};
    try {
      unsubscribe = subscribeUsdtDepositConfig((nextConfig) => {
        setUsdtConfig(nextConfig);
        setSettings((prev) => ({
          ...prev,
          usdtRateInr: nextConfig.rateInr,
          usdtTrc20Address: nextConfig.trc20Address,
          usdtBep20Address: nextConfig.bep20Address,
        }));
      });
    } catch {
      markRealtimeDbOfflineFallback();
    }
    return () => {
      try {
        unsubscribe();
      } catch {
        // ignore unsubscribe error
      }
    };
  }, []);

  useEffect(() => {
    const uid = user?.uid;
    if (!uid) return;

    let active = true;
    const unsubs: Array<() => void> = [];

    const attachRealtimeListeners = async () => {
      const authUser = await waitForAuthReady();
      if (!active || !authUser) return;

      unsubs.push(
        subscribeUserProfileRealtime(uid, (freshUser) => {
          if (!active) return;
          if (!freshUser || freshUser.status === 'blocked') {
            localStorage.removeItem(SESSION_UID_KEY);
            saveCachedSessionUser(null);
            setUser(null);
            if (freshUser?.status === 'blocked') {
              showToast('Your account has been blocked by the administrator.', 'error');
            }
            return;
          }
          saveCachedSessionUser(freshUser);
          setUser(freshUser);
        })
      );

      unsubs.push(
        subscribeUserOrdersRealtime(uid, (freshOrders) => {
          if (!active) return;
          setOrders(Array.isArray(freshOrders) ? freshOrders : []);
        })
      );

      unsubs.push(
        subscribeUserUsdtOrdersRealtime(uid, (freshUsdtOrders) => {
          if (!active) return;
          setUsdtOrders(Array.isArray(freshUsdtOrders) ? freshUsdtOrders : []);
        })
      );

      unsubs.push(
        subscribeUserTransactionsRealtime(uid, (freshTxs) => {
          if (!active) return;
          const safeTxs = Array.isArray(freshTxs) ? freshTxs : [];
          setTransactions(safeTxs);
          const derivedLogs: TokenHistoryEntry[] = [];
          for (const tx of safeTxs) {
            if (
              tx.type === 'welcome_bonus' ||
              tx.type === 'usdt_credit' ||
              tx.type === 'referral_commission' ||
              tx.type === 'admin_credit' ||
              tx.type === 'buy_credit'
            ) {
              derivedLogs.push({
                id: tx.id,
                uid: tx.uid,
                title: tx.title,
                amount: Math.abs(Number(tx.amount || 0)),
                createdAt: Number(tx.createdAt || 0),
                kind: tx.type === 'welcome_bonus' ? 'bonus' : tx.type,
              });
            }
          }
          setTokenLogs(derivedLogs);
        })
      );

      unsubs.push(
        subscribeUserNotificationsRealtime(uid, (freshNotifs) => {
          if (!active) return;
          const safeNotifs = Array.isArray(freshNotifs) ? freshNotifs : [];
          setNotifications(safeNotifs);
          for (const notif of safeNotifs) {
            if (!notif.read && !shownNotificationIdsRef.current.has(notif.id)) {
              shownNotificationIdsRef.current.add(notif.id);
              showToast(
                notif.message,
                notif.status === 'approved'
                  ? 'success'
                  : notif.status === 'rejected'
                    ? 'error'
                    : 'info'
              );
              void markNotificationRead(notif.id, uid);
            }
          }
        })
      );

      unsubs.push(
        subscribeMarketOrdersRealtime((allMarket) => {
          if (!active) return;
          const pool = buildPoolMarketOrdersSnapshot(
            Array.isArray(allMarket) ? allMarket : [],
            uid
          );
          setMarketOrders(pool.available);
          setActiveClaim(pool.activeClaim);
          setSellerOrders(pool.sellerOrders);
          setBuyerSubmittedOrders(pool.buyerSubmittedOrders);

          const hasAnyExpiredLocked = (Array.isArray(allMarket) ? allMarket : []).some((m) => {
            const isLocked =
              m.status === 'locked' || m.status === 'pending_payment' || m.status === 'claimed';
            const hasProof = Boolean(
              (m.utrNumber && String(m.utrNumber).trim()) ||
                (m.proofImageBase64 && String(m.proofImageBase64).trim()) ||
                (m.paymentScreenshot && String(m.paymentScreenshot).trim()) ||
                m.hasProof
            );
            const lockTs = Number(m.lockedAt || m.claimedAt || 0);
            const nowTs = Date.now();
            const expiredByLockTs = lockTs > 0 && nowTs - lockTs >= CLAIM_EXPIRY_MS;
            const expiredByExpiresAt = Boolean(
              m.expiresAt && Number(m.expiresAt) > 0 && nowTs >= Number(m.expiresAt)
            );
            return isLocked && !hasProof && (expiredByLockTs || expiredByExpiresAt);
          });

          if ((pool.expiredOwnClaims.length > 0 || hasAnyExpiredLocked) && user) {
            void cleanupExpiredMarketOrders(user, allMarket).then((released) => {
              if (released) {
                void loadUserContext(user.uid, true);
              }
            });
          }

          const newlySubmitted = pool.sellerOrders.filter(
            (item) =>
              item.status === 'payment_submitted' && !notifiedPaymentIdsRef.current.has(item.id)
          );
          if (newlySubmitted.length > 0) {
            newlySubmitted.forEach((item) => notifiedPaymentIdsRef.current.add(item.id));
            showToast(
              `Buyer ${newlySubmitted[0].claimedByName || 'User'} submitted payment proof! Verify & release balance.`,
              'info'
            );
          }
        })
      );
    };

    void attachRealtimeListeners();

    const runExpiryCheck = () => {
      if (!active || !user) return;
      void cleanupExpiredMarketOrders(user).then((released) => {
        if (released && active) {
          void loadUserContext(uid, true);
        }
      });
    };
    runExpiryCheck();
    const expiryInterval = window.setInterval(runExpiryCheck, 10_000);

    const unsubscribeRealtime = subscribeUserRealtimeData(uid, () => {
      loadUserContext(uid, true).catch(() => {});
    });
    const onVis = () => {
      if (!document.hidden) {
        runExpiryCheck();
        loadUserContext(uid, true).catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      active = false;
      window.clearInterval(expiryInterval);
      unsubs.forEach((u) => {
        try {
          u();
        } catch {
          // ignore cleanup
        }
      });
      unsubscribeRealtime();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [user?.uid, loadUserContext, showToast]);

  const handleAuthSuccess = async (loggedUser: UserRecord) => {
    localStorage.setItem(SESSION_UID_KEY, loggedUser.uid);
    saveCachedSessionUser(loggedUser);
    if (
      loggedUser.uid === ADMIN_UID ||
      (loggedUser.role === 'admin' && loggedUser.mobile === ADMIN_MOBILE)
    ) {
      onAdminAuthenticated();
      return;
    }
    notifiedPaymentIdsRef.current.clear();
    shownNotificationIdsRef.current.clear();
    setActiveTab('home');
    setMeSubViewRequest(null);
    setUser(loggedUser);
    await loadUserContext(loggedUser.uid, true);
  };

  const handleLogout = useCallback(() => {
    localStorage.removeItem(SESSION_UID_KEY);
    saveCachedSessionUser(null);
    signOut(getFirebaseAuth()).catch(() => {});
    notifiedPaymentIdsRef.current.clear();
    shownNotificationIdsRef.current.clear();
    setUser(null);
    setBankAccount(null);
    setPaymentMethods({ upi: [], bank: [] });
    setOrders([]);
    setUsdtOrders([]);
    setTokenLogs([]);
    setTransactions([]);
    setExtraOrders([]);
    setExtraUsdtOrders([]);
    setExtraTransactions([]);
    setOrdersLimit(25);
    setUsdtLimit(25);
    setTxLimit(25);
    setHasMoreOrdersState(null);
    setHasMoreUsdtState(null);
    setHasMoreTxState(null);
    setNotifications([]);
    setMarketOrders([]);
    setActiveClaim(null);
    setSellerOrders([]);
    setBuyerSubmittedOrders([]);
    setShowClaimModal(false);
    setActiveTab('home');
    setMeSubViewRequest(null);
    showToast('Signed out successfully', 'info');
  }, [showToast]);

  useEffect(() => {
    if (!user || !activeClaim || showClaimModal) return;
    const deadline = activeClaim.expiresAt
      ? Number(activeClaim.expiresAt)
      : Number(activeClaim.lockedAt || activeClaim.claimedAt || Date.now()) + CLAIM_EXPIRY_MS;
    const msLeft = Math.max(0, deadline - Date.now());

    const timer = window.setTimeout(() => {
      expireClaimedMarketOrder(activeClaim.id, user, activeClaim)
        .then((expiredOrder) => {
          setOrders((prev) =>
            prev.some((o) => o.orderId === expiredOrder.orderId)
              ? prev
              : [expiredOrder, ...prev]
          );
          setActiveClaim(null);
          showToast(
            '10-minute payment timer expired. Order moved to Failed / Expired.',
            'info'
          );
          loadUserContext(user.uid, true);
        })
        .catch(() => {
          setActiveClaim(null);
          loadUserContext(user.uid, true);
        });
    }, msLeft);

    return () => window.clearTimeout(timer);
  }, [user, activeClaim, showClaimModal, loadUserContext, showToast]);

  const pinnedPendingBuyOrders = useMemo(() => {
    const coveredIds = new Set<string>();
    if (activeClaim?.id) coveredIds.add(activeClaim.id);
    buyerSubmittedOrders.forEach((m) => {
      if (m?.id) coveredIds.add(m.id);
      if (m?.buyerOrderId) coveredIds.add(m.buyerOrderId);
    });
    return orders.filter(
      (o) =>
        o.type === 'BUY' &&
        (o.status === 'pending' ||
          o.status === 'payment_submitted' ||
          o.status === 'under_appeal') &&
        !coveredIds.has(o.orderId) &&
        !(o.marketOrderId && coveredIds.has(o.marketOrderId))
    );
  }, [orders, activeClaim, buyerSubmittedOrders]);

  const handleAcceptAndPay = useCallback(
    async (item: MarketOrder) => {
      if (!user) return;
      if (item.sellerUid && item.sellerUid === user.uid) {
        showToast('This is your own sell order and cannot be accepted by you.', 'error');
        return;
      }
      if (activeClaim && activeClaim.id !== item.id) {
        showToast('Please complete or cancel your currently locked order first.', 'error');
        setShowClaimModal(true);
        return;
      }
      if (buyerSubmittedOrders.length > 0 || pinnedPendingBuyOrders.length > 0) {
        showToast(
          'You already have an active Buy order awaiting confirmation. Complete or view it above first.',
          'error'
        );
        return;
      }

      setClaimingId(item.id);
      try {
        const claimed = await claimMarketOrder(item.id, user);
        setMarketOrders((prev) => prev.filter((m) => m.id !== item.id));
        setActiveClaim(claimed);
        setShowClaimModal(true);
        showToast('Order locked for 10 minutes. Complete UPI payment now.', 'info');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not lock this order.', 'error');
        await loadUserContext(user.uid, true);
      } finally {
        setClaimingId(null);
      }
    },
    [user, activeClaim, buyerSubmittedOrders.length, pinnedPendingBuyOrders.length, loadUserContext, showToast]
  );

  const handleReleaseEscrow = useCallback(
    async (marketOrderId: string) => {
      if (!user) return;
      setReleasingOrderId(marketOrderId);
      try {
        await releaseEscrowBySeller({
          marketOrderId,
          sellerUid: user.uid,
        });
        showToast('Instant Settlement complete! Buyer balance credited and order marked completed.', 'success');
        setSelectedOrder(null);
        setVerifyReleaseTarget(null);
        await loadUserContext(user.uid, true);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not release balance.', 'error');
      } finally {
        setReleasingOrderId(null);
      }
    },
    [user, loadUserContext, showToast]
  );

  const handleOpenVerifyReleaseFromMarketOrder = useCallback((item: MarketOrder) => {
    setSelectedOrder(null);
    setVerifyReleaseTarget({
      marketOrderId: item.id,
      orderId: item.sellerOrderId || item.id,
      amount: item.amount,
      buyerName: item.claimedByName,
      utrNumber: item.utrNumber,
      screenshotUrl: item.paymentScreenshot || item.proofImageBase64,
      paymentSubmittedAt: item.paymentSubmittedAt,
    });
  }, []);

  const handleOpenVerifyReleaseFromOrderRecord = useCallback(
    (order: OrderRecord) => {
      if (!order.marketOrderId) return;
      const matchedMarket = sellerOrders.find((m) => m.id === order.marketOrderId);
      setSelectedOrder(null);
      setVerifyReleaseTarget({
        marketOrderId: order.marketOrderId,
        orderId: order.orderId,
        amount: order.amount,
        buyerName: order.buyerName || matchedMarket?.claimedByName,
        utrNumber: order.utrNumber || matchedMarket?.utrNumber,
        screenshotUrl:
          order.paymentScreenshot ||
          order.proofImageBase64 ||
          matchedMarket?.paymentScreenshot ||
          matchedMarket?.proofImageBase64,
        paymentSubmittedAt: order.paymentSubmittedAt || matchedMarket?.paymentSubmittedAt,
      });
    },
    [sellerOrders]
  );

  const handleOpenAppealFromMarketOrder = useCallback(
    (item: MarketOrder) => {
      if (!user) return;
      const isSeller = item.sellerUid === user.uid;
      setAppealTarget({
        marketOrderId: item.id,
        orderId: isSeller ? item.sellerOrderId : item.buyerOrderId,
        amount: item.amount,
        utrNumber: item.utrNumber,
        screenshotUrl: item.paymentScreenshot || item.proofImageBase64,
        counterpartyName: isSeller ? item.claimedByName : item.sellerName,
        role: isSeller ? 'seller' : 'buyer',
      });
    },
    [user]
  );

  const handleOpenAppealFromOrderRecord = useCallback((order: OrderRecord) => {
    if (!order.marketOrderId) return;
    const isSeller = order.type === 'SELL' || order.type === 'sell_inr';
    setSelectedOrder(null);
    setAppealTarget({
      marketOrderId: order.marketOrderId,
      orderId: order.orderId,
      amount: order.amount,
      utrNumber: order.utrNumber,
      screenshotUrl: order.paymentScreenshot || order.proofImageBase64,
      counterpartyName: isSeller ? order.buyerName : order.sellerName,
      role: isSeller ? 'seller' : 'buyer',
    });
  }, []);

  const handleCancelOwnSellOrder = useCallback(
    async (marketOrderId: string) => {
      if (!user) return;
      setCancellingOrderId(marketOrderId);
      try {
        const res = await cancelOwnSellOrder({
          marketOrderId,
          sellerUid: user.uid,
        });
        setUser((prev) =>
          prev
            ? {
                ...prev,
                walletBalance: res.newWalletBalance,
                frozenBalance: res.newFrozenBalance,
              }
            : prev
        );
        setMarketOrders((prev) => prev.filter((m) => m.id !== marketOrderId));
        setSelectedOrder(null);
        showToast('Sell order cancelled and balance refunded to your wallet.', 'success');
        await loadUserContext(user.uid, true);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not cancel sell order.', 'error');
        await loadUserContext(user.uid, true);
      } finally {
        setCancellingOrderId(null);
      }
    },
    [user, loadUserContext, showToast]
  );

  const openDepositInr = useCallback(() => {
    setDepositSubModeReq({ mode: 'inr', nonce: Date.now() });
    setActiveTab('deposit');
  }, []);

  const openDepositUsdt = useCallback(() => {
    setDepositSubModeReq({ mode: 'usdt', nonce: Date.now() });
    setActiveTab('deposit');
  }, []);

  const openUpiSend = useCallback(() => {
    setUpiSubModeReq({ mode: 'send', nonce: Date.now() });
    setActiveTab('upi');
  }, []);

  const openUpiReceive = useCallback(() => {
    setUpiSubModeReq({ mode: 'receive', nonce: Date.now() });
    setActiveTab('upi');
  }, []);

  const openMeBank = useCallback(() => {
    setMeSubViewRequest({ view: 'bank', nonce: Date.now() });
    setActiveTab('me');
  }, []);

  const handleRefreshUser = useCallback(() => {
    if (user?.uid) {
      void loadUserContext(user.uid);
    }
  }, [user?.uid, loadUserContext]);

  const handleOpenSellInr = useCallback(() => setShowSellInrModal(true), []);
  const handleGoToTeam = useCallback(() => setActiveTab('team'), []);
  const handleHomeResumeClaim = useCallback(() => {
    openDepositInr();
    setShowClaimModal(true);
  }, [openDepositInr]);
  const handleDepositResumeClaim = useCallback(() => setShowClaimModal(true), []);
  const handleCancelDepositOwnOrder = useCallback(
    (item: MarketOrder) => handleCancelOwnSellOrder(item.id),
    [handleCancelOwnSellOrder]
  );
  const handleUsdtOrderCreated = useCallback((created: UsdtOrder) => {
    setUsdtOrders((prev) => [created, ...prev]);
  }, []);
  const handleUserPatched = useCallback(
    (patch: Partial<UserRecord>) => setUser((prev) => (prev ? { ...prev, ...patch } : prev)),
    []
  );
  const handleBankSaved = useCallback((saved: BankAccount) => setBankAccount(saved), []);
  const handlePreviewScreenshot = useCallback(
    (url: string, subtitle?: string) => setPreviewImage({ url, subtitle }),
    []
  );
  const handleReleaseUpiOrder = useCallback(
    (item: MarketOrder) => handleReleaseEscrow(item.id),
    [handleReleaseEscrow]
  );
  const handleCancelMeOrder = useCallback(
    (order: OrderRecord) => {
      if (order.marketOrderId) void handleCancelOwnSellOrder(order.marketOrderId);
    },
    [handleCancelOwnSellOrder]
  );
  const handleReleaseMeOrder = useCallback(
    (order: OrderRecord) => {
      if (order.marketOrderId) void handleReleaseEscrow(order.marketOrderId);
    },
    [handleReleaseEscrow]
  );

  const mergedOrders = useMemo(() => {
    const map = new Map<string, OrderRecord>();
    for (const o of extraOrders) map.set(o.orderId, o);
    for (const o of orders) map.set(o.orderId, o);

    if (user?.uid && marketOrders.length > 0) {
      const coveredMarketIds = new Set<string>();
      for (const o of map.values()) {
        if (o.marketOrderId) coveredMarketIds.add(o.marketOrderId);
      }
      for (const m of marketOrders) {
        if (
          m.expiredForUserId === user.uid &&
          !coveredMarketIds.has(m.id) &&
          (m.status === 'active' || m.status === 'available')
        ) {
          const syntheticId = `EXP_${m.id}_${user.uid}`;
          if (!map.has(syntheticId)) {
            map.set(syntheticId, {
              orderId: syntheticId,
              uid: user.uid,
              expiredForUserId: user.uid,
              userName: user.name,
              userMobile: user.mobile,
              type: 'BUY',
              amount: m.amount,
              commissionRate: m.commissionRate,
              commissionAmount: m.commissionAmount,
              totalPayout: m.totalReturn,
              utrNumber: '',
              proofImageBase64: '',
              status: 'expired_locked',
              createdAt: Number(m.createdAt || Date.now()),
              marketOrderId: m.id,
              sellerUid: m.sellerUid,
              sellerName: m.sellerName,
              sellerOrderId: m.sellerOrderId,
              rejectionReason: 'Failed - Time Expired (10 minutes limit reached)',
            });
          }
        }
      }
    }

    return Array.from(map.values()).sort(
      (a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)
    );
  }, [orders, extraOrders, marketOrders, user]);

  const mergedUsdtOrders = useMemo(() => {
    if (extraUsdtOrders.length === 0) return usdtOrders;
    const map = new Map<string, UsdtOrder>();
    for (const o of extraUsdtOrders) map.set(o.id, o);
    for (const o of usdtOrders) map.set(o.id, o);
    return Array.from(map.values()).sort(
      (a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)
    );
  }, [usdtOrders, extraUsdtOrders]);

  const mergedTransactions = useMemo(() => {
    if (extraTransactions.length === 0) return transactions;
    const map = new Map<string, TransactionRecord>();
    for (const t of extraTransactions) map.set(t.id, t);
    for (const t of transactions) map.set(t.id, t);
    return Array.from(map.values()).sort(
      (a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)
    );
  }, [transactions, extraTransactions]);

  const mergedTokenLogs = useMemo(() => {
    if (extraTransactions.length === 0) return tokenLogs;
    const logs: TokenHistoryEntry[] = [];
    for (const tx of mergedTransactions) {
      if (
        tx.type === 'welcome_bonus' ||
        tx.type === 'usdt_credit' ||
        tx.type === 'referral_commission' ||
        tx.type === 'admin_credit' ||
        tx.type === 'buy_credit'
      ) {
        logs.push({
          id: tx.id,
          uid: tx.uid,
          title: tx.title,
          amount: Math.abs(Number(tx.amount || 0)),
          createdAt: Number(tx.createdAt || 0),
          kind: tx.type === 'welcome_bonus' ? 'bonus' : tx.type,
        });
      }
    }
    return logs;
  }, [extraTransactions.length, mergedTransactions, tokenLogs]);

  const hasMoreOrders = hasMoreOrdersState ?? orders.length >= 25;
  const hasMoreUsdtOrders = hasMoreUsdtState ?? usdtOrders.length >= 25;
  const hasMoreTransactions = hasMoreTxState ?? transactions.length >= 25;

  const handleLoadMoreOrders = useCallback(async () => {
    if (!user?.uid || loadingMoreOrders) return;
    setLoadingMoreOrders(true);
    try {
      const nextLimit = ordersLimit + 25;
      const fetched = await getUserOrders(user.uid, nextLimit);
      setExtraOrders(fetched);
      setOrdersLimit(nextLimit);
      setHasMoreOrdersState(fetched.length >= nextLimit);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load older orders.', 'error');
    } finally {
      setLoadingMoreOrders(false);
    }
  }, [user?.uid, loadingMoreOrders, ordersLimit, showToast]);

  const handleLoadMoreUsdtOrders = useCallback(async () => {
    if (!user?.uid || loadingMoreUsdtOrders) return;
    setLoadingMoreUsdtOrders(true);
    try {
      const nextLimit = usdtLimit + 25;
      const fetched = await getUserUsdtOrders(user.uid, nextLimit);
      setExtraUsdtOrders(fetched);
      setUsdtLimit(nextLimit);
      setHasMoreUsdtState(fetched.length >= nextLimit);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load older USDT orders.', 'error');
    } finally {
      setLoadingMoreUsdtOrders(false);
    }
  }, [user?.uid, loadingMoreUsdtOrders, usdtLimit, showToast]);

  const handleLoadMoreTransactions = useCallback(async () => {
    if (!user?.uid || loadingMoreTransactions) return;
    setLoadingMoreTransactions(true);
    try {
      const nextLimit = txLimit + 25;
      const fetched = await getUserTransactions(user.uid, nextLimit);
      setExtraTransactions(fetched);
      setTxLimit(nextLimit);
      setHasMoreTxState(fetched.length >= nextLimit);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load older transactions.', 'error');
    } finally {
      setLoadingMoreTransactions(false);
    }
  }, [user?.uid, loadingMoreTransactions, txLimit, showToast]);

  const activeMarketOrderIds = useMemo(
    () => new Set(marketOrders.map((m) => m.id)),
    [marketOrders]
  );

  const ownActiveMarketOrders = useMemo(
    () => marketOrders.filter((m) => Boolean(m.sellerUid && user && m.sellerUid === user.uid)),
    [marketOrders, user]
  );

  if (booting) {
    return (
      <div className="min-h-screen obsidian-canvas flex flex-col items-center justify-center gap-3">
        <Loader2 className="w-7 h-7 text-[#D4AF37] animate-spin" />
        <p className="text-xs font-semibold text-[#9CA3AF]">Loading iPay...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        onSuccess={handleAuthSuccess}
        commissionPercent={settings.commissionPercent}
        usdtRateInr={Number(settings.usdtRateInr || 117)}
      />
    );
  }

  const sellPendingReleaseCount = sellerOrders.filter(
    (item) => item.status === 'payment_submitted'
  ).length;
  const depositBadgeCount =
    (activeClaim ? 1 : 0) + buyerSubmittedOrders.length + pinnedPendingBuyOrders.length;

  return (
    <div className="min-h-screen obsidian-canvas text-white">
      {/* Dark Obsidian Glassmorphism Mobile-First App Container */}
      <div className="max-w-[480px] mx-auto min-h-screen border-x border-[#D4AF37]/12 flex flex-col relative">
        {/* Scrollable Viewport Content */}
        <main className="flex-1 px-4 pt-3 pb-24">
          {activeTab === 'home' && (
            <HomeTab
              user={user}
              orders={mergedOrders}
              transactions={mergedTransactions}
              notifications={notifications}
              activeClaim={activeClaim}
              sellerOrders={sellerOrders}
              buyerSubmittedOrders={buyerSubmittedOrders}
              ownActiveMarketOrders={ownActiveMarketOrders}
              pinnedPendingBuyCount={pinnedPendingBuyOrders.length}
              settings={settings}
              refreshing={refreshing}
              onRefresh={handleRefreshUser}
              onGoToDepositInr={openDepositInr}
              onGoToDepositUsdt={openDepositUsdt}
              onOpenSellInr={handleOpenSellInr}
              onGoToUpiSend={openUpiSend}
              onGoToUpiReceive={openUpiReceive}
              onGoToTeam={handleGoToTeam}
              onResumeActiveClaim={handleHomeResumeClaim}
              onOpenVerifyRelease={handleOpenVerifyReleaseFromMarketOrder}
            />
          )}

          {activeTab === 'deposit' && (
            <DepositTab
              user={user}
              orders={mergedOrders}
              usdtOrders={mergedUsdtOrders}
              marketOrders={marketOrders}
              activeClaim={activeClaim}
              buyerSubmittedOrders={buyerSubmittedOrders}
              pinnedPendingBuyOrders={pinnedPendingBuyOrders}
              claimingId={claimingId}
              cancellingOrderId={cancellingOrderId}
              isClaimFlowActive={
                showClaimModal || Boolean(claimingId) || Boolean(appealTarget) || Boolean(previewImage)
              }
              settings={settings}
              usdtConfig={usdtConfig}
              refreshing={refreshing}
              hasMoreUsdtOrders={hasMoreUsdtOrders}
              loadingMoreUsdtOrders={loadingMoreUsdtOrders}
              initialSubMode={depositSubModeReq}
              onRefresh={handleRefreshUser}
              onLoadMoreUsdtOrders={handleLoadMoreUsdtOrders}
              onClaimMarketOrder={handleAcceptAndPay}
              onCancelOwnOrder={handleCancelDepositOwnOrder}
              onResumeActiveClaim={handleDepositResumeClaim}
              onViewPendingOrder={setSelectedOrder}
              onViewSubmittedOrder={(marketItem) => {
                const matched = mergedOrders.find(
                  (o) => o.marketOrderId === marketItem.id || o.orderId === marketItem.buyerOrderId
                );
                if (matched) {
                  setSelectedOrder(matched);
                  return;
                }
                setSelectedOrder({
                  orderId: marketItem.buyerOrderId || marketItem.id,
                  uid: user.uid,
                  userName: user.name,
                  userMobile: user.mobile,
                  type: 'BUY',
                  amount: marketItem.amount,
                  commissionRate: marketItem.commissionRate,
                  commissionAmount: marketItem.commissionAmount,
                  totalPayout: marketItem.totalReturn,
                  utrNumber: marketItem.utrNumber,
                  payerUpiId: marketItem.payerUpiId,
                  proofImageBase64: marketItem.proofImageBase64,
                  paymentScreenshot: marketItem.paymentScreenshot,
                  hasProof: marketItem.hasProof,
                  status: marketItem.status === 'under_appeal' ? 'under_appeal' : 'payment_submitted',
                  createdAt: marketItem.claimedAt || marketItem.createdAt,
                  paymentSubmittedAt: marketItem.paymentSubmittedAt,
                  marketOrderId: marketItem.id,
                  sellerUid: marketItem.sellerUid,
                  sellerName: marketItem.sellerName,
                  sellerOrderId: marketItem.sellerOrderId,
                });
              }}
              onOpenAppeal={handleOpenAppealFromMarketOrder}
              onUsdtOrderCreated={handleUsdtOrderCreated}
            />
          )}

          {activeTab === 'upi' && (
            <UpiTab
              user={user}
              bankAccount={bankAccount}
              paymentMethods={paymentMethods}
              settings={settings}
              ownActiveMarketOrders={ownActiveMarketOrders}
              sellerOrders={sellerOrders}
              releasingOrderId={releasingOrderId}
              cancellingOrderId={cancellingOrderId}
              initialSubMode={upiSubModeReq}
              onUserUpdated={handleUserPatched}
              onBankUpdated={handleBankSaved}
              onPaymentMethodsUpdated={setPaymentMethods}
              onOrderCreated={({ order, marketOrder, newWalletBalance, newFrozenBalance }) => {
                setOrders((prev) => [order, ...prev]);
                setMarketOrders((prev) => [marketOrder, ...prev]);
                setUser((prev) =>
                  prev
                    ? {
                        ...prev,
                        walletBalance: newWalletBalance,
                        frozenBalance: newFrozenBalance,
                      }
                    : prev
                );
              }}
              onReleaseEscrow={handleReleaseUpiOrder}
              onOpenAppeal={handleOpenAppealFromMarketOrder}
              onCancelOwnOrder={handleCancelOwnSellOrder}
              onPreviewScreenshot={handlePreviewScreenshot}
              onGoToFullBank={openMeBank}
            />
          )}

          {activeTab === 'team' && (
            <TeamTab
              user={user}
              settings={settings}
              onUserUpdated={handleUserPatched}
            />
          )}

          {activeTab === 'me' && (
            <MeTab
              user={user}
              bankAccount={bankAccount}
              paymentMethods={paymentMethods}
              orders={mergedOrders}
              usdtOrders={mergedUsdtOrders}
              tokenLogs={mergedTokenLogs}
              transactions={mergedTransactions}
              settings={settings}
              activeMarketOrderIds={activeMarketOrderIds}
              refreshing={refreshing}
              releasingOrderId={releasingOrderId}
              cancellingOrderId={cancellingOrderId}
              hasMoreOrders={hasMoreOrders}
              loadingMoreOrders={loadingMoreOrders}
              hasMoreTransactions={hasMoreTransactions}
              loadingMoreTransactions={loadingMoreTransactions}
              hasMoreUsdtOrders={hasMoreUsdtOrders}
              loadingMoreUsdtOrders={loadingMoreUsdtOrders}
              subViewRequest={meSubViewRequest}
              ordersFilterRequest={ordersFilterRequest}
              onRefresh={handleRefreshUser}
              onLoadMoreOrders={handleLoadMoreOrders}
              onLoadMoreTransactions={handleLoadMoreTransactions}
              onLoadMoreUsdtOrders={handleLoadMoreUsdtOrders}
              onUserUpdated={handleUserPatched}
              onBankSaved={handleBankSaved}
              onPaymentMethodsUpdated={setPaymentMethods}
              onPreviewScreenshot={handlePreviewScreenshot}
              onSelectOrder={setSelectedOrder}
              onSubmitLateProof={setLateProofOrder}
              onOpenExpiredAppeal={setExpiredAppealOrder}
              onOpenVerifyReleaseForOrder={handleOpenVerifyReleaseFromOrderRecord}
              onReleaseEscrowForOrder={handleReleaseMeOrder}
              onOpenAppealForOrder={handleOpenAppealFromOrderRecord}
              onCancelSellOrder={handleCancelMeOrder}
              onGoToTeam={handleGoToTeam}
              onLogout={handleLogout}
            />
          )}
        </main>

        {/* Sticky 5-Tab Bottom Navigation */}
        <nav
          aria-label="Primary navigation"
          className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[480px] z-40 h-16 bg-[#101319]/96 border-t border-[#D4AF37]/20 grid grid-cols-5 items-center px-1 shadow-[0_-8px_24px_rgba(0,0,0,0.65)]"
        >
          {/* 1. Home */}
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-1 rounded-xl transition-colors cursor-pointer ${
              activeTab === 'home' ? 'text-[#F3E5AB]' : 'text-[#8E96A4] hover:text-white'
            }`}
          >
            <LayoutGrid className="w-5 h-5" strokeWidth={activeTab === 'home' ? 2.4 : 1.9} />
            <span className="text-[11px] font-bold tracking-tight leading-none">Home</span>
          </button>

          {/* 2. Deposit */}
          <button
            type="button"
            onClick={() => setActiveTab('deposit')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-1 rounded-xl transition-colors cursor-pointer ${
              activeTab === 'deposit' ? 'text-[#F3E5AB]' : 'text-[#8E96A4] hover:text-white'
            }`}
          >
            <div className="relative">
              <Droplet className="w-5 h-5" strokeWidth={activeTab === 'deposit' ? 2.4 : 1.9} />
              {depositBadgeCount > 0 && (
                <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-emerald-400 text-[#0B0D10] text-[9px] font-extrabold flex items-center justify-center tabular-nums">
                  {depositBadgeCount}
                </span>
              )}
            </div>
            <span className="text-[11px] font-bold tracking-tight leading-none">Deposit</span>
          </button>

          {/* 3. Center Bold UPI> Tab */}
          <button
            type="button"
            onClick={() => setActiveTab('upi')}
            className="min-h-[48px] flex flex-col items-center justify-center gap-1 rounded-xl cursor-pointer relative"
          >
            <div className="relative">
              <span
                className={`px-2.5 py-1 rounded-lg font-extrabold text-xs tracking-tight italic inline-flex items-center transition-all ${
                  activeTab === 'upi'
                    ? 'gold-btn'
                    : 'bg-[#1A1F28] border border-[#D4AF37]/25 text-[#E5E7EB]'
                }`}
              >
                UPI<span className={activeTab === 'upi' ? 'text-[#111111]' : 'text-[#D4AF37]'}>&gt;</span>
              </span>
              {sellPendingReleaseCount > 0 && (
                <span className="absolute -top-1.5 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-emerald-400 text-[#0B0D10] text-[9px] font-extrabold flex items-center justify-center tabular-nums">
                  {sellPendingReleaseCount}
                </span>
              )}
            </div>
            <span
              className={`text-[10px] font-bold leading-none ${
                activeTab === 'upi' ? 'text-[#F3E5AB]' : 'text-[#8E96A4]'
              }`}
            >
              UPI
            </span>
          </button>

          {/* 4. Team */}
          <button
            type="button"
            onClick={() => setActiveTab('team')}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-1 rounded-xl transition-colors cursor-pointer ${
              activeTab === 'team' ? 'text-[#F3E5AB]' : 'text-[#8E96A4] hover:text-white'
            }`}
          >
            <Users className="w-5 h-5" strokeWidth={activeTab === 'team' ? 2.4 : 1.9} />
            <span className="text-[11px] font-bold tracking-tight leading-none">Team</span>
          </button>

          {/* 5. Me */}
          <button
            type="button"
            onClick={() => {
              setOrdersFilterRequest(null);
              setMeSubViewRequest({ view: 'menu', nonce: Date.now() });
              setActiveTab('me');
            }}
            className={`min-h-[48px] flex flex-col items-center justify-center gap-1 rounded-xl transition-colors cursor-pointer ${
              activeTab === 'me' ? 'text-[#F3E5AB]' : 'text-[#8E96A4] hover:text-white'
            }`}
          >
            <User className="w-5 h-5" strokeWidth={activeTab === 'me' ? 2.4 : 1.9} />
            <span className="text-[11px] font-bold tracking-tight leading-none">Me</span>
          </button>
        </nav>

        {/* Active Locked Order Modal */}
        {showClaimModal && activeClaim && (
          <ClaimMarketOrderModal
            order={activeClaim}
            user={user}
            initialPaymentMethods={paymentMethods}
            onPaymentMethodsUpdated={(nextMethods, nextBankAccount) => {
              setPaymentMethods(nextMethods);
              setBankAccount(nextBankAccount);
              setUser((prev) => (prev ? { ...prev, sellingEnabled: true } : prev));
            }}
            onCloseKeepClaim={() => setShowClaimModal(false)}
            onReleased={() => {
              setShowClaimModal(false);
              setActiveClaim(null);
              loadUserContext(user.uid, true);
            }}
            onExpired={(expiredOrder) => {
              setOrders((prev) =>
                prev.some((o) => o.orderId === expiredOrder.orderId)
                  ? prev
                  : [expiredOrder, ...prev]
              );
              setShowClaimModal(false);
              setActiveClaim(null);
              loadUserContext(user.uid, true);
            }}
            onSubmitted={(createdOrder) => {
              setOrders((prev) => [createdOrder, ...prev]);
              setShowClaimModal(false);
              setActiveClaim(null);
              loadUserContext(user.uid, true);
            }}
          />
        )}

        {selectedOrder && (
          <OrderDetailModal
            order={selectedOrder}
            releasing={Boolean(
              selectedOrder.marketOrderId && releasingOrderId === selectedOrder.marketOrderId
            )}
            cancelling={Boolean(
              selectedOrder.marketOrderId && cancellingOrderId === selectedOrder.marketOrderId
            )}
            canCancelActiveSell={
              (selectedOrder.type === 'SELL' || selectedOrder.type === 'sell_inr') &&
              selectedOrder.status === 'pending' &&
              Boolean(
                selectedOrder.marketOrderId &&
                  activeMarketOrderIds.has(selectedOrder.marketOrderId)
              )
            }
            onClose={() => setSelectedOrder(null)}
            onSubmitLateProof={(order) => {
              setSelectedOrder(null);
              setLateProofOrder(order);
            }}
            onOpenExpiredAppeal={(order) => {
              setSelectedOrder(null);
              setExpiredAppealOrder(order);
            }}
            onOpenVerifyRelease={handleOpenVerifyReleaseFromOrderRecord}
            onReleaseEscrow={(order) =>
              order.marketOrderId && handleReleaseEscrow(order.marketOrderId)
            }
            onOpenAppeal={handleOpenAppealFromOrderRecord}
            onCancelSellOrder={(order) =>
              order.marketOrderId && handleCancelOwnSellOrder(order.marketOrderId)
            }
          />
        )}

        {verifyReleaseTarget && (
          <VerifyReleaseModal
            target={verifyReleaseTarget}
            releasing={releasingOrderId === verifyReleaseTarget.marketOrderId}
            onClose={() => setVerifyReleaseTarget(null)}
            onConfirmRelease={(target) => handleReleaseEscrow(target.marketOrderId)}
            onRaiseAppeal={(target) => {
              setVerifyReleaseTarget(null);
              setAppealTarget({
                marketOrderId: target.marketOrderId,
                orderId: target.orderId,
                amount: target.amount,
                utrNumber: target.utrNumber,
                screenshotUrl: target.screenshotUrl,
                counterpartyName: target.buyerName,
                role: 'seller',
              });
            }}
            onPreviewImage={(url, subtitle) => setPreviewImage({ url, subtitle })}
          />
        )}

        {lateProofOrder && (
          <LateProofModal
            order={lateProofOrder}
            user={user}
            onClose={() => setLateProofOrder(null)}
            onSubmitted={(updatedOrder) => {
              setOrders((prev) =>
                prev.map((o) => (o.orderId === updatedOrder.orderId ? updatedOrder : o))
              );
              setLateProofOrder(null);
              loadUserContext(user.uid, true);
            }}
          />
        )}

        {expiredAppealOrder && (
          <ExpiredOrderAppealModal
            order={expiredAppealOrder}
            user={user}
            onClose={() => setExpiredAppealOrder(null)}
            onSubmitted={(updatedOrder) => {
              setOrders((prev) =>
                prev.some((o) => o.orderId === updatedOrder.orderId)
                  ? prev.map((o) => (o.orderId === updatedOrder.orderId ? updatedOrder : o))
                  : [updatedOrder, ...prev]
              );
              setExpiredAppealOrder(null);
              loadUserContext(user.uid, true);
            }}
          />
        )}

        {appealTarget && (
          <AppealModal
            user={user}
            target={appealTarget}
            onClose={() => setAppealTarget(null)}
            onSubmitted={() => {
              setAppealTarget(null);
              loadUserContext(user.uid, true);
            }}
          />
        )}

        {showSellInrModal && (
          <SellInrModal
            isOpen={showSellInrModal}
            onClose={() => setShowSellInrModal(false)}
            user={user}
            paymentMethods={paymentMethods}
            bankAccount={bankAccount}
            maxOrderAmount={settings.maxOrderAmount}
            onSuccess={(newOrder, newWallet, newFrozen) => {
              setUser((prev) =>
                prev
                  ? {
                      ...prev,
                      walletBalance: newWallet,
                      balance: newWallet,
                      frozenBalance: newFrozen,
                    }
                  : null
              );
              setOrders((prev) => [newOrder, ...prev]);
              loadUserContext(user.uid, true);
            }}
            onOpenAddPayment={() => {
              setShowSellInrModal(false);
              setActiveTab('upi');
            }}
          />
        )}

        {previewImage && isValidSafeImageUrl(previewImage.url) && (
          <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
            <div className="w-full max-w-[440px] glass-modal rounded-3xl overflow-hidden">
              <div className="px-4 py-3.5 border-b border-[#D4AF37]/18 flex items-center justify-between">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-white">Payment Screenshot / QR Proof</p>
                  {previewImage.subtitle && (
                    <p className="text-xs text-[#9CA3AF] truncate mt-0.5">
                      {previewImage.subtitle}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewImage(null)}
                  className="min-h-[36px] min-w-[36px] rounded-xl bg-white/8 hover:bg-white/15 text-[#CBD2DC] hover:text-white flex items-center justify-center cursor-pointer"
                  aria-label="Close image preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-3 bg-[#0B0D10]/80 flex items-center justify-center">
                <img
                  src={previewImage.url}
                  alt="Full payment proof"
                  referrerPolicy="no-referrer"
                  className="max-h-[70vh] w-auto object-contain rounded-xl bg-white border border-[#D4AF37]/20"
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
