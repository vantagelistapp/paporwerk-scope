import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/components/ui/cn";

/** Max-width content container used across all marketing pages. */
export function Container({ className, ...p }: ComponentProps<"div">) {
  return <div className={cn("mx-auto w-full max-w-6xl px-5 sm:px-8", className)} {...p} />;
}

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("text-xs font-semibold tracking-[0.16em] text-brand uppercase", className)}>{children}</p>;
}

/** A page section with optional eyebrow / title / intro. `id` supplies the heading id for aria-labelledby. */
export function MSection({
  id,
  eyebrow,
  title,
  intro,
  children,
  className,
  tone = "plain",
  align = "left",
}: {
  id: string;
  eyebrow?: ReactNode;
  title?: ReactNode;
  intro?: ReactNode;
  children?: ReactNode;
  className?: string;
  tone?: "plain" | "surface";
  align?: "left" | "center";
}) {
  return (
    <section
      aria-labelledby={title ? `${id}-title` : undefined}
      id={id}
      className={cn("scroll-mt-24 py-16 sm:py-24", tone === "surface" && "border-y border-border bg-surface", className)}
    >
      <Container>
        {title ? (
          <div className={cn("max-w-2xl", align === "center" && "mx-auto text-center")}>
            {eyebrow ? <Eyebrow className="mb-3">{eyebrow}</Eyebrow> : null}
            <h2 id={`${id}-title`} className="text-[28px] leading-tight font-semibold tracking-tight text-balance text-text sm:text-4xl">
              {title}
            </h2>
            {intro ? <p className="mt-4 text-[17px] leading-relaxed text-pretty text-muted">{intro}</p> : null}
          </div>
        ) : null}
        {children ? <div className={cn(title && "mt-10 sm:mt-14")}>{children}</div> : null}
      </Container>
    </section>
  );
}

/** Top-of-page hero for interior pages. Renders the page's single <h1>. */
export function PageIntro({ eyebrow, title, children }: { eyebrow?: ReactNode; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="border-b border-border">
      <Container className="py-14 sm:py-20">
        {eyebrow ? <Eyebrow className="mb-3">{eyebrow}</Eyebrow> : null}
        <h1 className="max-w-3xl text-[34px] leading-[1.1] font-semibold tracking-tight text-balance text-text sm:text-5xl">{title}</h1>
        {children ? <div className="mt-5 max-w-2xl text-[17px] leading-relaxed text-pretty text-muted sm:text-lg">{children}</div> : null}
      </Container>
    </div>
  );
}

/** Typography wrapper for long-form legal/explanatory copy (no typography plugin available). */
export function Prose({ className, ...p }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "max-w-3xl text-[16px] leading-relaxed text-text",
        "[&_h2]:mt-12 [&_h2]:mb-3 [&_h2]:scroll-mt-24 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight",
        "[&_h3]:mt-8 [&_h3]:mb-2 [&_h3]:text-base [&_h3]:font-semibold",
        "[&_p]:my-3 [&_p]:text-muted [&_li]:my-1.5 [&_li]:text-muted",
        "[&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-5",
        "[&_strong]:font-semibold [&_strong]:text-text",
        "[&_a]:font-medium [&_a]:text-brand [&_a]:underline [&_a]:underline-offset-2",
        className,
      )}
      {...p}
    />
  );
}

/** Small "fictional data" label used on every example and product mock. */
export function FictionalLabel({ className, children = "Fictional example data" }: { className?: string; children?: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border border-warning/30 bg-warning-soft px-2.5 py-0.5 text-[11px] font-semibold tracking-wide text-warning uppercase",
        className,
      )}
    >
      {children}
    </span>
  );
}
