import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

/**
 * Isolated leaf timer for a single queue card.
 * Uses CSS keyframe animation on the GPU for the progress bar and a local 1s tick
 * solely for the seconds display so parent list & cards never re-render on timer updates.
 */
const QueueProgressBar = memo(function QueueProgressBar({
  durationMs,
  initialFraction,
  paused,
  cycleKey,
}: {
  durationMs: number;
  initialFraction: number;
  paused: boolean;
  cycleKey: string;
}) {
  return (
    <div className="h-[2px] w-full bg-white/10 overflow-hidden" aria-hidden="true">
      <div
        key={cycleKey}
        className={`h-full w-full origin-left ${paused ? 'bg-slate-500' : 'bg-emerald-400'}`}
        style={{
          transform: `scaleX(${Math.max(0, Math.min(1, initialFraction))})`,
          animationName: 'ipay-queue-bar',
          animationDuration: `${Math.max(300, durationMs)}ms`,
          animationTimingFunction: 'linear',
          animationFillMode: 'forwards',
          animationPlayState: paused ? 'paused' : 'running',
        }}
      />
    </div>
  );
});

const QueueSecondsBadge = memo(function QueueSecondsBadge({
  durationMs,
  paused,
  cycleKey,
}: {
  durationMs: number;
  paused: boolean;
  cycleKey: string;
}) {
  const [secondsDisplay, setSecondsDisplay] = useState(() =>
    Math.max(0, Math.ceil(durationMs / 1000))
  );
  const remainingRef = useRef(durationMs);

  useEffect(() => {
    remainingRef.current = durationMs;
    setSecondsDisplay(Math.max(0, Math.ceil(durationMs / 1000)));
  }, [durationMs, cycleKey]);

  useEffect(() => {
    if (paused) return;

    const interval = window.setInterval(() => {
      remainingRef.current = Math.max(0, remainingRef.current - 1000);
      setSecondsDisplay(Math.max(0, Math.ceil(remainingRef.current / 1000)));
      if (remainingRef.current === 0) {
        window.clearInterval(interval);
      }
    }, 1000);

    return () => window.clearInterval(interval);
  }, [paused, cycleKey]);

  const isLowTime = secondsDisplay <= 3;

  return (
    <span
      aria-label={
        paused
          ? `Queue paused at ${secondsDisplay} seconds`
          : `Rotating in ${secondsDisplay} seconds`
      }
      className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-400 tabular-nums"
    >
      {paused ? (
        <Pause className="w-3 h-3 text-slate-400" />
      ) : (
        <Clock className={`w-3 h-3 ${isLowTime ? 'text-[#F3E5AB]' : 'text-emerald-400'}`} />
      )}
      {secondsDisplay}s
    </span>
  );
});

interface MarketOrderQueueCardProps {
  item: MarketOrder;
  cycle: number;
  durationMs: number;
  isExiting: boolean;
  isHighlighted: boolean;
  isPaused: boolean;
  isOwnOrder: boolean;
  isClaiming: boolean;
  isClaimDisabled: boolean;
  isCancelling: boolean;
  onMouseEnterCard: (id: string) => void;
  onMouseLeaveCard: (id: string) => void;
  onTouchStartCard: (id: string) => void;
  onTouchEndCard: (id: string) => void;
  onClaimMarketOrder: (order: MarketOrder) => void;
  onCancelOwnOrder: (order: MarketOrder) => void;
}

const MarketOrderQueueCard = memo(function MarketOrderQueueCard({
  item,
  cycle,
  durationMs,
  isExiting,
  isHighlighted,
  isPaused,
  isOwnOrder,
  isClaiming,
  isClaimDisabled,
  isCancelling,
  onMouseEnterCard,
  onMouseLeaveCard,
  onTouchStartCard,
  onTouchEndCard,
  onClaimMarketOrder,
  onCancelOwnOrder,
}: MarketOrderQueueCardProps) {
  const computedIncome =
    item.commissionAmount > 0
      ? item.commissionAmount
      : (Number(item.amount) * Number(item.commissionRate || 0)) / 100;
  const computedTotalCredit =
    item.totalReturn > 0 ? item.totalReturn : Number(item.amount) + computedIncome;

  const platformLabel = getOrderPlatformLabel(item);
  const cycleKey = `${item.id}-${cycle}`;
  const initialFraction = Math.max(0, Math.min(1, durationMs / ROTATE_DURATION_MS));

  return (
    <motion.div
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
      onMouseEnter={() => onMouseEnterCard(item.id)}
      onMouseLeave={() => onMouseLeaveCard(item.id)}
      onTouchStart={() => onTouchStartCard(item.id)}
      onTouchEnd={() => onTouchEndCard(item.id)}
      onTouchCancel={() => onTouchEndCard(item.id)}
      className={`glass-card rounded-2xl overflow-hidden transition-colors ${
        isHighlighted ? 'border-[#D4AF37]/60' : ''
      }`}
    >
      <QueueProgressBar
        durationMs={durationMs}
        initialFraction={initialFraction}
        paused={isPaused}
        cycleKey={cycleKey}
      />

      <div className="p-4 flex items-center justify-between gap-3">
        {/* Left Info */}
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-center gap-2.5">
            <span className="text-xl font-extrabold font-mono tabular-nums text-white tracking-tight">
              {Number(item.amount).toLocaleString('en-IN')}{' '}
              <span className="text-xs font-bold text-slate-300">INR</span>
            </span>
            <QueueSecondsBadge
              durationMs={durationMs}
              paused={isPaused}
              cycleKey={cycleKey}
            />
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
              {platformLabel}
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
            disabled={isCancelling || isExiting}
            onClick={() => onCancelOwnOrder(item)}
            className="min-h-[40px] px-4 rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-400 text-xs font-bold inline-flex items-center justify-center gap-1 shrink-0 cursor-pointer whitespace-nowrap"
          >
            {isCancelling ? 'Cancelling...' : 'Cancel'}
          </button>
        ) : (
          <button
            type="button"
            disabled={isClaimDisabled || isExiting}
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
});

export const MarketOrderQueue = memo(function MarketOrderQueue({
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
  const [cardDurationsMs, setCardDurationsMs] = useState<Record<string, number>>(() =>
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
  const remainingRef = useRef<Record<string, number>>(
    buildStaggeredTimes(orders.map((o) => o.id))
  );
  const runStartedAtRef = useRef<number | null>(null);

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
      const freshTimes = buildStaggeredTimes(incomingIds);
      remainingRef.current = { ...freshTimes };
      runStartedAtRef.current = null;
      setQueueIds(incomingIds);
      setCardDurationsMs(freshTimes);
      setExitingId(null);
      return;
    }

    setQueueIds((prev) => {
      const preserved = prev.filter((id) => incomingSet.has(id));
      const preservedSet = new Set(preserved);
      const added = incomingIds.filter((id) => !preservedSet.has(id));
      const nextIds = [...preserved, ...added];

      const needsFullStagger = preserved.length === 0 && nextIds.length > 1;
      const nextDurations = needsFullStagger
        ? buildStaggeredTimes(nextIds)
        : nextIds.reduce<Record<string, number>>((acc, id, idx) => {
            if (remainingRef.current[id] !== undefined) {
              acc[id] = remainingRef.current[id];
            } else {
              acc[id] =
                nextIds.length > 1
                  ? Math.max(2500, ROTATE_DURATION_MS - (nextIds.length - 1 - idx) * 1500)
                  : ROTATE_DURATION_MS;
            }
            return acc;
          }, {});

      remainingRef.current = { ...nextDurations };
      setCardDurationsMs(nextDurations);
      return nextIds;
    });

    setExitingId((prev) => (prev && !incomingSet.has(prev) ? null : prev));
  }, [orders, sortFilterKey]);

  const isPaused = isModalOpen || hoveredId !== null || touchedId !== null || isTabHidden;

  // Single event-driven timeout for the next rotating card instead of a 100ms parent-wide polling loop
  useEffect(() => {
    if (isPaused || exitingId !== null || queueIds.length === 0) {
      if (runStartedAtRef.current !== null) {
        const elapsed = Date.now() - runStartedAtRef.current;
        runStartedAtRef.current = null;
        for (const id of queueIds) {
          const prev = remainingRef.current[id] ?? ROTATE_DURATION_MS;
          remainingRef.current[id] = Math.max(0, prev - elapsed);
        }
      }
      return;
    }

    runStartedAtRef.current = Date.now();
    let nextId: string | null = null;
    let minRemaining = Infinity;

    for (const id of queueIds) {
      const rem = remainingRef.current[id] ?? ROTATE_DURATION_MS;
      if (rem < minRemaining) {
        minRemaining = rem;
        nextId = id;
      }
    }

    if (!nextId) return;

    const timeout = window.setTimeout(() => {
      if (runStartedAtRef.current !== null) {
        const elapsed = Date.now() - runStartedAtRef.current;
        runStartedAtRef.current = null;
        for (const id of queueIds) {
          const prev = remainingRef.current[id] ?? ROTATE_DURATION_MS;
          remainingRef.current[id] = Math.max(0, prev - elapsed);
        }
      }
      setExitingId(nextId);
    }, Math.max(0, minRemaining));

    return () => {
      window.clearTimeout(timeout);
      if (runStartedAtRef.current !== null) {
        const elapsed = Date.now() - runStartedAtRef.current;
        runStartedAtRef.current = null;
        for (const id of queueIds) {
          const prev = remainingRef.current[id] ?? ROTATE_DURATION_MS;
          remainingRef.current[id] = Math.max(0, prev - elapsed);
        }
      }
    };
  }, [isPaused, exitingId, queueIds]);

  useEffect(() => {
    if (!exitingId) return;

    const timer = window.setTimeout(() => {
      remainingRef.current[exitingId] = ROTATE_DURATION_MS;
      setQueueIds((prev) => {
        if (!prev.includes(exitingId)) return prev;
        return [...prev.filter((id) => id !== exitingId), exitingId];
      });
      setCardDurationsMs((prev) => ({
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

  const handleMouseEnterCard = useCallback((id: string) => {
    setHoveredId(id);
  }, []);

  const handleMouseLeaveCard = useCallback((id: string) => {
    setHoveredId((prev) => (prev === id ? null : prev));
  }, []);

  const handleTouchStartCard = useCallback((id: string) => {
    if (touchReleaseTimeoutRef.current !== null) {
      window.clearTimeout(touchReleaseTimeoutRef.current);
      touchReleaseTimeoutRef.current = null;
    }
    setTouchedId(id);
  }, []);

  const handleTouchEndCard = useCallback((id: string) => {
    if (touchReleaseTimeoutRef.current !== null) {
      window.clearTimeout(touchReleaseTimeoutRef.current);
    }
    touchReleaseTimeoutRef.current = window.setTimeout(() => {
      setTouchedId((prev) => (prev === id ? null : prev));
      touchReleaseTimeoutRef.current = null;
    }, 600);
  }, []);

  const orderedItems = useMemo(
    () =>
      queueIds
        .map((id) => orderMap.get(id))
        .filter((item): item is MarketOrder => Boolean(item)),
    [queueIds, orderMap]
  );

  return (
    <div className="space-y-2.5 overflow-x-hidden pb-1">
      {orderedItems.map((item) => (
        <MarketOrderQueueCard
          key={`${item.id}-${cycles[item.id] || 0}`}
          item={item}
          cycle={cycles[item.id] || 0}
          durationMs={cardDurationsMs[item.id] ?? ROTATE_DURATION_MS}
          isExiting={exitingId === item.id}
          isHighlighted={hoveredId === item.id || touchedId === item.id}
          isPaused={isPaused}
          isOwnOrder={Boolean(item.sellerUid && item.sellerUid === currentUserUid)}
          isClaiming={claimingId === item.id}
          isClaimDisabled={Boolean(claimingId)}
          isCancelling={cancellingId === item.id}
          onMouseEnterCard={handleMouseEnterCard}
          onMouseLeaveCard={handleMouseLeaveCard}
          onTouchStartCard={handleTouchStartCard}
          onTouchEndCard={handleTouchEndCard}
          onClaimMarketOrder={onClaimMarketOrder}
          onCancelOwnOrder={onCancelOwnOrder}
        />
      ))}
    </div>
  );
});
