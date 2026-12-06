"use client";
import { useRef, useState } from "react";
import { Camera, FileText, Mic } from "lucide-react";
import { cn } from "@/components/ui";

const SLIDES = [
  { icon: Camera, label: "Capture", body: "Turn your observations, photos and measurements into professional scopes of work, condition reports and punch lists." },
  { icon: Mic, label: "Dictate", body: "Speak as you walk. Your words are kept as originals and organized into scope items you review and approve." },
  { icon: FileText, label: "Report", body: "Produce a branded PDF before you leave the site, with every line traceable to the photo or note behind it." },
] as const;

/** Swipeable value statements with pagination dots (CSS scroll-snap; dots jump to a slide). */
export function WelcomeSlides() {
  const ref = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const onScroll = () => {
    const el = ref.current;
    if (!el || el.clientWidth === 0) return;
    setIndex(Math.round(el.scrollLeft / el.clientWidth));
  };
  const go = (i: number) => {
    const el = ref.current;
    if (el) el.scrollTo({ left: i * el.clientWidth, behavior: "smooth" });
    setIndex(i);
  };
  return (
    <div>
      <div
        ref={ref}
        onScroll={onScroll}
        className="-mx-6 flex snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        aria-roledescription="carousel"
        aria-label="What Scope does"
      >
        {SLIDES.map((s, i) => (
          <section key={s.label} className="w-full shrink-0 snap-center px-6" aria-roledescription="slide" aria-label={`${i + 1} of ${SLIDES.length}: ${s.label}`}>
            <p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.14em] text-brand">
              <s.icon className="size-4" aria-hidden /> {s.label}
            </p>
            <p className="mt-2 text-[17px] leading-relaxed text-text/85">{s.body}</p>
          </section>
        ))}
      </div>
      <div className="mt-5 flex justify-center gap-1" role="group" aria-label="Choose slide">
        {SLIDES.map((s, i) => (
          <button key={s.label} type="button" onClick={() => go(i)} aria-label={`Show ${s.label}`} aria-current={i === index ? "true" : undefined}
            className="flex size-7 items-center justify-center">
            <span className={cn("block h-2 rounded-full transition-all", i === index ? "w-5 bg-brand" : "w-2 bg-text/30")} />
          </button>
        ))}
      </div>
    </div>
  );
}
