import { useState } from 'react';
import AnniversaryPopup from '../components/AnniversaryPopup';
import { getAnniversaryUrl } from '../lib/anniversaryLink';

export default function AnniversaryPopupPreviewPage() {
  const [run, setRun] = useState(0);

  return (
    <main className="min-h-screen bg-ivory-warm px-6 py-24 text-center">
      <span className="text-[11px] tracking-[0.35em] uppercase text-brass-muted font-light">Anteprima interna</span>
      <div className="w-10 h-[1px] bg-brass mx-auto mt-4 mb-8" />
      <h1 className="font-serif text-[30px] md:text-[38px] font-light leading-[1.12] text-charcoal">Popup Anniversario</h1>
      <p className="mt-5 mx-auto max-w-xl text-[16px] leading-[1.8] text-anthracite/80 font-light">
        Il popup compare dopo 6 secondi. In anteprima riappare a ogni caricamento; sul sito comparirà una sola volta per sessione.
      </p>
      <button
        type="button"
        onClick={() => setRun((n) => n + 1)}
        className="mt-8 bg-charcoal text-ivory text-[12px] tracking-[0.2em] uppercase font-light px-8 py-4 hover:bg-deep transition-colors duration-500"
      >
        Riavvia il timer
      </button>
      <p className="mt-10 mx-auto max-w-2xl break-all text-[12px] leading-[1.7] text-anthracite/60 font-light">
        Link del bottone: {getAnniversaryUrl()}
      </p>
      <AnniversaryPopup key={run} preview />
    </main>
  );
}
