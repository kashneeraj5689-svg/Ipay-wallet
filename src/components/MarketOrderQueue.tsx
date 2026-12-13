import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Clock, Loader2, Pause } from 'lucide-react';
import { motion } from 'motion/react';
import type { MarketOrder } from '../types/ipay';
import { formatDecimal } from '../lib/utils';

const UPI_LABELS: Record<string, string> = {
  mobikwik: 'MobiKwik',
  fampay: 'FamPay',
  supermoney: 'Super.money',
  freecharge: 'Freecharge',
  phonepe: 'PhonePe',
  paytm: 'Paytm',
  navi: 'Navi',
  airtel: 'Airtel Pay',
  gpay: 'Google Pay',
};

function getOrderPlatformLabel(item: MarketOrder): string {
  const raw = (item.upiApp || '').toLowerCase().trim();
  if (raw && UPI_LABELS[raw]) return UPI_LABELS[raw];
  const upi = (item.upiId || '').toLowerCase();
  if (upi.includes('@ikwik')) return 'MobiKwik';
  if (upi.includes('@fam')) return 'FamPay';
  if (upi.includes('@super')) return 'Super.money';
  if (upi.includes('@freecharge')) return 'Freecharge';
  if (upi.includes('@pt') || upi.includes('@paytm')) return 'Paytm';
  if (upi.includes('@navi')) return 'Navi';
  if (upi.includes('@airtel')) return 'Airtel Pay';
  if (upi.includes('@ybl') || upi.includes('@ibl') || upi.includes('@axl')) return 'PhonePe';
  return 'UPI';
}

interface MarketOrderQueueProps {
  orders: MarketOrder[];
  currentUserUid: string;
  sortFilterKey: string;
  claimingId: string | null;
  cancellingId: string | null;
  isModalOpen: boolean;
  onClaimMarketOrder: (order: MarketOrder) => void;
  onCancelOwnOrder: (order: MarketOrder) => void;
}

const ROTATE_DURATION_MS = 10_000;
const TICK_MS = 100;
const EXIT_ANIMATION_MS = 360;

function buildStaggeredTimes(ids: string[]): Record<string, number> {
  const result: Record<string, number> = {};
  if (ids.length === 0) return result;
  if (ids.length === 1) {
    result[ids[0]] = ROTATE_DURATION_MS;
    return result;
  }

  const minStart = ids.length <= 5 ? 3000 : 2000;
  const span = ROTATE_DURATION_MS - minStart;
  const step = span / (ids.length - 1);

  ids.forEach((id, index) => {
    result[id] = Math.round(minStart + index * step);
  });
  return result;
}

export function MarketOrderQueue({
  orders,
  currentUserUid,
  sortFilterKey,
  claimingId,
  cancellingId,
  isModalOpen,
  onClaimMarketOrder,
  onCancelOwnOrder,
}: MarketOrderQueueProps) {
  const [queueIds, setQueueIds] = useState<string[]>(() => orders.map((o) => o.id));
  const [timersMs, setTimersMs] = useState<Record<string, number>>(() =>
    buildStaggeredTimes(orders.map((o) => o.id))
  );
  const [cycles, setCycles] = useState<Record<string, number>>({});
  const [exitingId, setExitingId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [touchedId, setTouchedId] = useState<string | null>(null);
  const [isTabHidden, setIsTabHidden] = useState<boolean>(
    typeof document !== 'undefined' ? document.hidden : false
  );

  const prevSortFilterKeyRef = useRef(sortFilterKey);
  const touchReleaseTimeoutRef = useRef<number | null>(null);

  const orderMap = useMemo(() => {
    const map = new Map<string, MarketOrder>();
    for (const item of orders) {
      map.set(item.id, item);
    }
    return map;
  }, [orders]);

  useEffect(() => {
    const onVisibility = () => setIsTabHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    return () => {
      if (touchReleaseTimeoutRef.current !== null) {
        window.clearTimeout(touchReleaseTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const incomingIds = orders.map((o) => o.id);
    const incomingSet = new Set(incomingIds);
    const sortOrFilterChanged = prevSortFilterKeyRef.current !== sortFilterKey;
    prevSortFilterKeyRef.current = sortFilterKey;

    if (sortOrFilterChanged) {
      setQueueIds(incomingIds);
      setTimersMs(buildStaggeredTimes(incomingIds));
      setExitingId(null);
      return;
    }

    setQueueIds((prev) => {
      const preserved = prev.filter((id) => incomingSet.has(id));
      const preservedSet = new Set(preserved);
      const added = incomingIds.filter((id) => !preservedSet.has(id));
      const nextIds = [...preserved, ...added];

      setTimersMs((prevTimers) => {
        const nextTimers: Record<string, number> = {};
        const needsFullStagger = preserved.length === 0 && nextIds.length > 1;
        if (needsFullStagger) {
          return buildStaggeredTimes(nextIds);
        }
        nextIds.forEach((id, idx) => {
          if (prevTimers[id] !== undefined) {
            nextTimers[id] = prevTimers[id];
          } else {
            nextTimers[id] =
              nextIds.length > 1
                ? Math.max(2500, ROTATE_DURATION_MS - (nextIds.length - 1 - idx) * 1500)
                : ROTATE_DURATION_MS;
          }
        });
        return nextTimers;
      });

      return nextIds;
    });

    setExitingId((prev) => (prev && !incomingSet.has(prev) ? null : prev));
  }, [orders, sortFilterKey]);

  const isPaused = isModalOpen || hoveredId !== null || touchedId !== null || isTabHidden;

  useEffect(() => {
    if (isPaused || exitingId !== null || queueIds.length === 0) return;

    const interval = window.setInterval(() => {
      setTimersMs((prev) => {
        const next: Record<string, number> = { ...prev };
        let triggeredId: string | null = null;

        for (const id of queueIds) {
          const current = next[id] ?? ROTATE_DURATION_MS;
          const updated = Math.max(0, current - TICK_MS);
          next[id] = updated;
          if (updated === 0 && triggeredId === null) {
            triggeredId = id;
          }
        }

        if (triggeredId !== null) {
          setExitingId(triggeredId);
        }

        return next;
      });
    }, TICK_MS);

    return () => window.clearInterval(interval);
  }, [isPaused, exitingId, queueIds]);

  useEffect(() => {
    if (!exitingId) return;

    const timer = window.setTimeout(() => {
      setQueueIds((prev) => {
        if (!prev.includes(exitingId)) return prev;
        return [...prev.filter((id) => id !== exitingId), exitingId];
      });
      setTimersMs((prev) => ({
        ...prev,
        [exitingId]: ROTATE_DURATION_MS,
      }));
      setCycles((prev) => ({
        ...prev,
        [exitingId]: (prev[exitingId] || 0) + 1,
      }));
      setExitingId(null);
    }, EXIT_ANIMATION_MS);

    return () => window.clearTimeout(timer);
  }, [exitingId]);

  const handleTouchStartCard = (id: string) => {
    if (touchReleaseTimeoutRef.current !== null) {
      window.clearTimeout(touchReleaseTimeoutRef.current);
      touchReleaseTimeoutRef.current = null;
    }
    setTouchedId(id);
  };

  const handleTouchEndCard = (id: string) => {
    if (touchReleaseTimeoutRef.current !== null) {
      window.clearTimeout(touchReleaseTimeoutRef.current);
    }
    touchReleaseTimeoutRef.current = window.setTimeout(() => {
      setTouchedId((prev) => (prev === id ? null : prev));
      touchReleaseTimeoutRef.current = null;
    }, 600);
  };

  const orderedItems = queueIds
    .map((id) => orderMap.get(id))
    .filter((item): item is MarketOrder => Boolean(item));

  return (
    <div className="space-y-2.5 overflow-x-hidden pb-1">
      {orderedItems.map((item) => {
        const isClaiming = claimingId === item.id;
        const isExiting = exitingId === item.id;
        const isOwnOrder = Boolean(item.sellerUid && item.sellerUid === currentUserUid);
        const remainingMs = timersMs[item.id] ?? ROTATE_DURATION_MS;
        const secondsDisplay = Math.max(0, Math.ceil(remainingMs / 1000));
        const progress = Math.max(0, Math.min(1, remainingMs / ROTATE_DURATION_MS));
        const isLowTime = secondsDisplay <= 3;
        const cycle = cycles[item.id] || 0;

        const computedIncome =
          item.commissionAmount > 0
            ? item.commissionAmount
            : (Number(item.amount) * Number(item.commissionRate || 0)) / 100;
        const computedTotalCredit =
          item.totalReturn > 0 ? item.totalReturn : Number(item.amount) + computedIncome;

        return (
          <motion.div
            key={`${item.id}-${cycle}`}
            layout="position"
            initial={cycle > 0 ? { opacity: 0, y: 20, x: 0 } : false}
            animate={
              isExiting
                ? { opacity: 0, x: '100%', y: 0 }
                : { opacity: 1, x: 0, y: 0 }
            }
            transition={
              isExiting
                ? { duration: 0.34, ease: [0.4, 0, 1, 1] }
                : { duration: 0.32, ease: [0.16, 1, 0.3, 1] }
            }
            onMouseEnter={() => setHoveredId(item.id)}
            onMouseLeave={() => setHoveredId((prev) => (prev === item.id ? null : prev))}
            onTouchStart={() => handleTouchStartCard(item.id)}
            onTouchEnd={() => handleTouchEndCard(item.id)}
            onTouchCancel={() => handleTouchEndCard(item.id)}
            className={`glass-card rounded-2xl overflow-hidden transition-colors ${
              hoveredId === item.id || touchedId === item.id
                ? 'border-[#D4AF37]/60'
                : ''
            }`}
          >
            {/* Thin Top Queue Progress Bar */}
            <div className="h-[2px] w-full bg-white/10 overflow-hidden" aria-hidden="true">
              <div
                className={`h-full w-full origin-left transition-transform duration-100 ease-linear ${
                  isPaused
                    ? 'bg-slate-500'
                    : isLowTime
                      ? 'bg-[#D4AF37]'
                      : 'bg-emerald-400'
                }`}
                style={{ transform: `scaleX(${progress})` }}
              />
            </div>

            <div className="p-4 flex items-center justify-between gap-3">
              {/* Left Info */}
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex items-center gap-2.5">
                  <span className="text-xl font-extrabold font-mono tabular-nums text-white tracking-tight">
                    {Number(item.amount).toLocaleString('en-IN')}{' '}
                    <span className="text-xs font-bold text-slate-300">INR</span>
                  </span>
                  <span
                    aria-label={
                      isPaused
                        ? `Queue paused at ${secondsDisplay} seconds`
                        : `Rotating in ${secondsDisplay} seconds`
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-400 tabular-nums"
                  >
                    {isPaused ? (
                      <Pause className="w-3 h-3 text-slate-400" />
                    ) : (
                      <Clock className={`w-3 h-3 ${isLowTime ? 'text-[#F3E5AB]' : 'text-emerald-400'}`} />
                    )}
                    {secondsDisplay}s
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-400">Income</span>
                    <span className="font-mono font-bold text-emerald-400">
                      {formatDecimal(computedIncome, computedIncome % 1 === 0 ? 0 : 2)}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/35 text-emerald-400 text-[10px] font-extrabold">
                      {item.commissionRate}%
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-400">Total Credit</span>
                    <span className="font-mono font-bold text-[#F3E5AB]">
                      +{formatDecimal(computedTotalCredit, computedTotalCredit % 1 === 0 ? 0 : 2)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 text-[11px] text-slate-400 truncate">
                  <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/12 border border-[#D4AF37]/30 text-[#F3E5AB] text-[10px] font-bold shrink-0">
                    {getOrderPlatformLabel(item)}
                  </span>
                  <span className="truncate">
                    {item.sellerName ? item.sellerName : 'Verified Transfer'} · Direct UPI
                  </span>
                </div>
              </div>

              {/* Right-Aligned Action Button */}
              {isOwnOrder ? (
                <button
                  type="button"
                  disabled={cancellingId === item.id || isExiting}
                  onClick={() => onCancelOwnOrder(item)}
                  className="min-h-[40px] px-4 rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-400 text-xs font-bold inline-flex items-center justify-center gap-1 shrink-0 cursor-pointer whitespace-nowrap"
                >
                  {cancellingId === item.id ? 'Cancelling...' : 'Cancel'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={Boolean(claimingId) || isExiting}
                  onClick={() => onClaimMarketOrder(item)}
                  className="min-h-[42px] px-4 rounded-full gold-btn disabled:opacity-60 text-xs font-extrabold inline-flex items-center justify-center gap-1 shrink-0 cursor-pointer whitespace-nowrap"
                >
                  {isClaiming ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Locking
                    </>
                  ) : (
                    <>
                      Buy
                      <ChevronRight className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              )}
            </div>
          </motion.div>
        );
      })}
    </div>
  );
}
