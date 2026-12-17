import { memo, useEffect, useRef, useState } from 'react';
import { Clock } from 'lucide-react';
import { APPEAL_UNLOCK_MS } from '../lib/database';

function formatSeconds(totalSeconds: number): { mins: string; secs: string } {
  const safe = Math.max(0, Math.floor(totalSeconds));
  return {
    mins: String(Math.floor(safe / 60)).padStart(2, '0'),
    secs: String(safe % 60).padStart(2, '0'),
  };
}

interface LockedOrderCountdownPillProps {
  deadlineMs: number;
  dangerThresholdSec?: number;
  onExpire?: () => void;
}

export const LockedOrderCountdownPill = memo(function LockedOrderCountdownPill({
  deadlineMs,
  dangerThresholdSec = 60,
  onExpire,
}: LockedOrderCountdownPillProps) {
  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000))
  );
  const onExpireRef = useRef(onExpire);
  const expiredRef = useRef(false);

  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    expiredRef.current = false;
    const calcRemaining = () => Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));
    const initial = calcRemaining();
    setSecondsLeft(initial);

    if (initial === 0) {
      if (!expiredRef.current) {
        expiredRef.current = true;
        onExpireRef.current?.();
      }
      return;
    }

    const timer = window.setInterval(() => {
      const remaining = calcRemaining();
      setSecondsLeft(remaining);
      if (remaining === 0) {
        window.clearInterval(timer);
        if (!expiredRef.current) {
          expiredRef.current = true;
          onExpireRef.current?.();
        }
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [deadlineMs]);

  const { mins, secs } = formatSeconds(secondsLeft);
  const isDanger = secondsLeft <= dangerThresholdSec;

  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-mono font-bold tabular-nums shrink-0 ${
        isDanger
          ? 'bg-rose-500/15 border-rose-400/40 text-rose-400'
          : 'bg-[#D4AF37]/15 border-[#D4AF37]/40 text-[#F3E5AB]'
      }`}
    >
      <Clock className="w-3 h-3" />
      {mins}:{secs}
    </span>
  );
});

interface LockedOrderCountdownBannerProps {
  deadlineMs: number;
}

export const LockedOrderCountdownBanner = memo(function LockedOrderCountdownBanner({
  deadlineMs,
}: LockedOrderCountdownBannerProps) {
  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000))
  );

  useEffect(() => {
    const calcRemaining = () => Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));
    const initial = calcRemaining();
    setSecondsLeft(initial);
    if (initial === 0) return;

    const timer = window.setInterval(() => {
      const remaining = calcRemaining();
      setSecondsLeft(remaining);
      if (remaining === 0) {
        window.clearInterval(timer);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [deadlineMs]);

  const { mins, secs } = formatSeconds(secondsLeft);
  const isDanger = secondsLeft <= 60;

  return (
    <div
      className={`rounded-2xl p-3.5 border flex items-center justify-between gap-3 ${
        isDanger
          ? 'bg-rose-500/15 border-rose-400/40 text-rose-300'
          : 'bg-[#D4AF37]/10 border-[#D4AF37]/30 text-[#F3E5AB]'
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
            isDanger ? 'bg-rose-500/20 text-rose-400' : 'bg-[#D4AF37]/20 text-[#F3E5AB]'
          }`}
        >
          <Clock className={`w-5 h-5 ${isDanger ? 'animate-bounce' : 'animate-pulse'}`} />
        </div>
        <div className="min-w-0">
          <div className="text-xs font-bold text-white flex items-center gap-1.5">
            <span>10-Minute Payment Timer</span>
            {isDanger && (
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-rose-500 text-white font-black">
                EXPIRING
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-400 truncate">
            Pay &amp; submit UTR before 00:00 to lock earnings
          </p>
        </div>
      </div>
      <div className="text-right shrink-0">
        <span
          className={`text-xl font-mono font-black tabular-nums tracking-wider ${
            isDanger ? 'text-rose-400' : 'text-[#F3E5AB]'
          }`}
        >
          {mins}:{secs}
        </span>
        <div className="text-[10px] text-slate-400 uppercase font-semibold">Remaining</div>
      </div>
    </div>
  );
});

interface AppealUnlockCountdownPillProps {
  submittedAtMs: number;
  unlockWindowMs?: number;
}

export const AppealUnlockCountdownPill = memo(function AppealUnlockCountdownPill({
  submittedAtMs,
  unlockWindowMs = APPEAL_UNLOCK_MS,
}: AppealUnlockCountdownPillProps) {
  const [secondsLeft, setSecondsLeft] = useState(() => {
    const elapsed = Math.max(0, Date.now() - submittedAtMs);
    return Math.max(0, Math.ceil((unlockWindowMs - elapsed) / 1000));
  });

  useEffect(() => {
    const calcRemaining = () => {
      const elapsed = Math.max(0, Date.now() - submittedAtMs);
      return Math.max(0, Math.ceil((unlockWindowMs - elapsed) / 1000));
    };

    const initial = calcRemaining();
    setSecondsLeft(initial);
    if (initial === 0) return;

    const timer = window.setInterval(() => {
      const remaining = calcRemaining();
      setSecondsLeft(remaining);
      if (remaining === 0) {
        window.clearInterval(timer);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [submittedAtMs, unlockWindowMs]);

  const { mins, secs } = formatSeconds(secondsLeft);

  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md glass-inset text-[#F3E5AB] text-xs font-mono font-bold tabular-nums shrink-0">
      <Clock className="w-3 h-3" />
      {secondsLeft === 0 ? '00:00' : `${mins}:${secs}`}
    </span>
  );
});
