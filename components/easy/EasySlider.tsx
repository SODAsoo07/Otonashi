import React, { useEffect, useRef, useState } from 'react';

interface EasySliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (v: number) => void;
  testId?: string;
}

/**
 * A slider that moves freely under the finger: the value is handed up at most every 150 ms while
 * dragging and once more on release, since each hand-up re-renders the whole screen (slow on phones).
 */
export const EasySlider: React.FC<EasySliderProps> = ({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
  testId,
}) => {
  const [draft, setDraft] = useState<number | null>(null);
  const latest = useRef(value);
  const timer = useRef<number | null>(null);
  const pending = useRef<((v: number) => void) | null>(null);

  if (timer.current === null && draft === null) latest.current = value;

  const commit = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const to = pending.current;
    pending.current = null;
    if (to) to(latest.current);
  };

  const flush = () => {
    commit();
    setDraft(null);
  };

  useEffect(() => {
    if (timer.current === null && pending.current === null) setDraft(null);
  }, [value]);

  useEffect(() => () => commit(), []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <label className="block space-y-1">
      <span className="flex items-center justify-between text-[11px] font-black text-slate-500">
        {label}
        <span className="font-mono text-slate-700">{display}</span>
      </span>
      <input
        data-testid={testId}
        type="range"
        min={min}
        max={max}
        step={step}
        value={draft ?? value}
        onChange={e => {
          const v = Number(e.target.value);
          latest.current = v;
          setDraft(v);
          if (!pending.current) pending.current = onChange;
          if (timer.current === null) {
            timer.current = window.setTimeout(() => {
              timer.current = null;
              const to = pending.current;
              pending.current = null;
              to?.(latest.current);
            }, 150);
          }
        }}
        onPointerUp={flush}
        onPointerCancel={flush}
        onTouchEnd={flush}
        onKeyUp={flush}
        onBlur={flush}
        className="h-1.5 w-full appearance-none rounded-full bg-slate-200 accent-indigo-500"
      />
    </label>
  );
};

export default EasySlider;
