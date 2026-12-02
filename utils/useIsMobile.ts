import { useEffect, useState } from 'react';

/** Phone-width layout breakpoint, the same as Tailwind's `md` (768 px). */
export const MOBILE_QUERY = '(max-width: 767px)';

/** True while the window is phone-sized; follows rotation and window resizes. */
export const useIsMobile = (): boolean => {
    const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches);
    useEffect(() => {
        const mq = window.matchMedia(MOBILE_QUERY);
        const on = () => setIsMobile(mq.matches);
        on();
        mq.addEventListener('change', on);
        return () => mq.removeEventListener('change', on);
    }, []);
    return isMobile;
};
