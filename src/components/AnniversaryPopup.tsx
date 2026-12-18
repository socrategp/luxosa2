import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, X } from 'lucide-react';
import { getAnniversaryUrl } from '../lib/anniversaryLink';

const premiumEase: [number, number, number, number] = [0.25, 0.1, 0, 1];
const SEEN_KEY = 'luxosa-anniversary-popup-seen';
const DEFAULT_DELAY_MS = 6000;
const SCROLL_KEYS = new Set([' ', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);
const POPUP_IMAGE = 'https://files.leadconnectorhq.com/file/6b1d8b6591afa8343500e380/07-un-pensiero-per-te.png';

interface AnniversaryPopupProps {
  delayMs?: number;
}

function wasSeen(): boolean {
  try {
    return sessionStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

function markSeen(): void {
  try {
    sessionStorage.setItem(SEEN_KEY, '1');
  } catch {
    // storage non disponibile: il popup può riapparire, nessun danno
  }
}

export default function AnniversaryPopup({ delayMs = DEFAULT_DELAY_MS }: AnniversaryPopupProps) {
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (wasSeen()) return;
    const timer = window.setTimeout(() => setOpen(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs]);

  const close = useCallback(() => {
    setOpen(false);
    markSeen();
  }, []);

  useEffect(() => {
    if (!open) return;
    const html = document.documentElement;
    const body = document.body;
    const previous = {
      htmlOverflow: html.style.overflow,
      bodyOverflow: body.style.overflow,
      htmlOverscroll: html.style.overscrollBehavior,
    };
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    html.style.overscrollBehavior = 'none';

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return close();
      const onControl = e.target instanceof Element && e.target.closest('a, button');
      if (SCROLL_KEYS.has(e.key) && !(e.key === ' ' && onControl)) e.preventDefault();
    };
    const blockScroll = (e: Event) => e.preventDefault();

    window.addEventListener('keydown', onKey);
    window.addEventListener('wheel', blockScroll, { passive: false });
    window.addEventListener('touchmove', blockScroll, { passive: false });
    closeRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', blockScroll);
      window.removeEventListener('touchmove', blockScroll);
      html.style.overflow = previous.htmlOverflow;
      body.style.overflow = previous.bodyOverflow;
      html.style.overscrollBehavior = previous.htmlOverscroll;
    };
  }, [open, close]);

  if (typeof document === 'undefined') return null;

  // Portal nel body: <main> ha transform/filter (animazione di pagina), che
  // renderebbe "fixed" relativo all'intera pagina invece che alla finestra.
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="anniversary-popup"
          role="dialog"
          aria-modal="true"
          aria-label="Un pensiero per Lei"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.6, ease: premiumEase }}
          className="fixed inset-0 z-[9998] flex items-center justify-center overflow-hidden overscroll-none touch-none p-4 md:p-8"
        >
          <div className="absolute inset-0 bg-deep/80 backdrop-blur-sm" onClick={close} />
          <motion.div
            initial={{ opacity: 0, y: 25 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 15 }}
            transition={{ duration: 1, ease: premiumEase }}
            className="relative flex flex-col w-[min(100%,480px,calc((100dvh-8rem)*0.8))] overflow-hidden bg-ivory border border-sand/60 [@media(orientation:landscape)_and_(max-height:500px)]:flex-row [@media(orientation:landscape)_and_(max-height:500px)]:w-auto [@media(orientation:landscape)_and_(max-height:500px)]:max-w-full [@media(orientation:landscape)_and_(max-height:500px)]:h-[calc(100dvh-2rem)]"
          >
            <button
              ref={closeRef}
              type="button"
              onClick={close}
              aria-label="Chiudi"
              className="absolute top-3 right-3 z-10 flex h-11 w-11 items-center justify-center bg-deep/50 text-ivory hover:bg-deep/80 transition-colors duration-500"
            >
              <X size={18} strokeWidth={1.4} />
            </button>

            <img src={POPUP_IMAGE} alt="Un pensiero per Lei" width={1080} height={1350} className="block w-full h-auto [@media(orientation:landscape)_and_(max-height:500px)]:w-auto [@media(orientation:landscape)_and_(max-height:500px)]:h-full [@media(orientation:landscape)_and_(max-height:500px)]:min-w-0" />
            <div className="p-4 md:p-5 [@media(orientation:landscape)_and_(max-height:500px)]:flex [@media(orientation:landscape)_and_(max-height:500px)]:w-[220px] [@media(orientation:landscape)_and_(max-height:500px)]:shrink-0 [@media(orientation:landscape)_and_(max-height:500px)]:items-center">
              <a
                href={getAnniversaryUrl()}
                target="_blank"
                rel="noopener"
                onClick={close}
                className="group flex min-h-[48px] w-full items-center justify-center gap-3 bg-charcoal text-ivory text-[12px] tracking-[0.2em] uppercase font-light px-6 py-4 hover:bg-deep transition-colors duration-500"
              >
                Gira la Ruota e Vinci
                <ArrowRight size={14} strokeWidth={1.5} className="transition-transform duration-500 group-hover:translate-x-1" />
              </a>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
