import React, { useEffect, useId, useMemo, useRef, useState } from 'react';

interface MultiSelectOption {
    value: string;
    label: string;
}

interface MultiSelectDropdownProps {
    options: MultiSelectOption[];
    selectedValues: string[];
    onChange: (nextValues: string[]) => void;
    placeholder: string;
    summaryLabel?: (count: number) => string;
    emptyLabel?: string;
    selectAllLabel?: string;
    clearLabel?: string;
    menuMaxHeightPx?: number;
    className?: string;
}

const MultiSelectDropdown: React.FC<MultiSelectDropdownProps> = ({
    options,
    selectedValues,
    onChange,
    placeholder,
    summaryLabel,
    emptyLabel = 'No options',
    selectAllLabel = 'Select all',
    clearLabel = 'Clear',
    menuMaxHeightPx = 220,
    className,
}) => {
    const [open, setOpen] = useState(false);
    const [openUpward, setOpenUpward] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    const rootRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const optionRefs = useRef<Array<HTMLLabelElement | null>>([]);
    const listboxId = useId();
    const selectedSet = useMemo(() => new Set(selectedValues), [selectedValues]);

    useEffect(() => {
        if (!open) return;
        const onClickAway = (e: PointerEvent) => {
            if (!rootRef.current) return;
            if (!rootRef.current.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
                triggerRef.current?.focus();
            }
        };
        window.addEventListener('pointerdown', onClickAway);
        window.addEventListener('keydown', onKeyDown, true);
        return () => {
            window.removeEventListener('pointerdown', onClickAway);
            window.removeEventListener('keydown', onKeyDown, true);
        };
    }, [open]);

    useEffect(() => {
        if (!open || !rootRef.current) return;
        const rect = rootRef.current.getBoundingClientRect();
        const bottomSpace = window.innerHeight - rect.bottom;
        const topSpace = rect.top;
        const estimatedMenu = Math.min(menuMaxHeightPx + 56, 320);
        setOpenUpward(bottomSpace < estimatedMenu && topSpace > bottomSpace);
        setActiveIndex(options.length > 0 ? 0 : -1);
    }, [open, menuMaxHeightPx, options.length]);

    useEffect(() => {
        if (!open || activeIndex < 0) return;
        optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
    }, [open, activeIndex]);

    const toggleValue = (value: string, checked: boolean) => {
        const next = new Set(selectedSet);
        if (checked) next.add(value);
        else next.delete(value);
        onChange(Array.from(next));
    };

    const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) {
                setOpen(true);
            } else if (options.length > 0) {
                setActiveIndex(prev => (e.key === 'ArrowDown' ? (prev + 1) % options.length : (prev - 1 + options.length) % options.length));
            }
        }
    };

    const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (options.length === 0) return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex(prev => (prev + 1) % options.length);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex(prev => (prev - 1 + options.length) % options.length);
        } else if (e.key === 'Home') {
            e.preventDefault();
            setActiveIndex(0);
        } else if (e.key === 'End') {
            e.preventDefault();
            setActiveIndex(options.length - 1);
        } else if ((e.key === 'Enter' || e.key === ' ') && activeIndex >= 0 && e.target === e.currentTarget) {
            e.preventDefault();
            const opt = options[activeIndex];
            if (opt) toggleValue(opt.value, !selectedSet.has(opt.value));
        }
    };

    return (
        <div ref={rootRef} className={`relative ${className ?? ''}`}>
            <button
                ref={triggerRef}
                onClick={() => setOpen(v => !v)}
                onKeyDown={handleTriggerKeyDown}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={open ? listboxId : undefined}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-700 text-left hover:border-indigo-300 hover:bg-indigo-50/40 focus:outline-none focus:ring-2 focus:ring-indigo-200 transition-all"
                type="button"
            >
                {selectedValues.length > 0
                    ? (summaryLabel ? summaryLabel(selectedValues.length) : `${selectedValues.length} selected`)
                    : placeholder}
            </button>
            {open && (
                <div className={`absolute z-30 w-full bg-white border border-slate-200 rounded-xl shadow-lg p-2 ${openUpward ? 'bottom-full mb-2' : 'top-full mt-2'}`}>
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
                        <button
                            type="button"
                            onClick={() => onChange(options.map(o => o.value))}
                            className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-bold whitespace-nowrap"
                        >
                            {selectAllLabel}
                        </button>
                        <button
                            type="button"
                            onClick={() => onChange([])}
                            className="px-2.5 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-500 rounded-lg text-[11px] font-bold whitespace-nowrap"
                        >
                            {clearLabel}
                        </button>
                    </div>
                    <div
                        id={listboxId}
                        role="listbox"
                        aria-multiselectable="true"
                        aria-activedescendant={activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined}
                        tabIndex={0}
                        onKeyDown={handleListKeyDown}
                        className="overflow-y-auto custom-scrollbar py-2 space-y-1 focus:outline-none"
                        style={{ maxHeight: `${menuMaxHeightPx}px` }}
                    >
                        {options.map((option, idx) => {
                            const checked = selectedSet.has(option.value);
                            const isActive = idx === activeIndex;
                            return (
                                <label
                                    key={option.value}
                                    id={`${listboxId}-opt-${idx}`}
                                    ref={el => { optionRefs.current[idx] = el; }}
                                    role="option"
                                    aria-selected={checked}
                                    onMouseEnter={() => setActiveIndex(idx)}
                                    className={`flex items-center gap-2 px-2 py-1.5 rounded-md border cursor-pointer transition-all ${checked ? 'bg-indigo-50 border-indigo-200 text-indigo-700' : 'bg-white border-slate-200 text-slate-600'} ${isActive ? 'ring-2 ring-indigo-200' : ''}`}
                                >
                                    <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={e => toggleValue(option.value, e.target.checked)}
                                        className="accent-indigo-500"
                                    />
                                    <span className="text-xs font-bold truncate">{option.label}</span>
                                </label>
                            );
                        })}
                        {options.length === 0 && <span className="block text-xs text-slate-400 py-2 text-center">{emptyLabel}</span>}
                    </div>
                </div>
            )}
        </div>
    );
};

export default MultiSelectDropdown;
