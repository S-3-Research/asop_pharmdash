"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** Keep the title visible while the description folds away with scrolling.
 * Retain the original layout height so shrinking the painted header cannot
 * change scrollTop or cause feedback loops near the collapse threshold.
 */
export function PageHeading({ title, children }: { title: string; children: ReactNode }) {
  const heading = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = heading.current;
    const scrollPanel = element?.closest("main");
    if (!element || !scrollPanel) return;
    const update = () => {
      const progress = Math.min(1, Math.max(0, scrollPanel.scrollTop / 64));
      const fullHeight = element.offsetHeight;
      const titleHeight = element.querySelector("h2")!.offsetHeight + 28;
      element.style.setProperty("--heading-visible-height", `${fullHeight - (fullHeight - titleHeight) * progress}px`);
      element.style.setProperty("--heading-description-opacity", String(1 - progress));
      element.style.setProperty("--heading-divider-opacity", String(progress));
      element.dataset.collapsed = String(progress === 1);
    };
    const measure = () => {
      element.style.setProperty("--panel-padding", getComputedStyle(scrollPanel).paddingTop);
      update();
    };
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    scrollPanel.addEventListener("scroll", update, { passive: true });
    measure();
    return () => { resize.disconnect(); scrollPanel.removeEventListener("scroll", update); };
  }, []);

  return <header ref={heading} data-collapsed="false"
    className="page-heading pointer-events-none sticky z-20 -mx-6 mb-4 px-6 pb-4 pt-3"
    style={{ top: "calc(0px - var(--panel-padding, 24px))" }}>
    <div aria-hidden="true" className="absolute inset-x-0 top-0 bg-[#f3f7f9]"
      style={{ height: "var(--heading-visible-height, 100%)" }}>
      <div className="absolute inset-x-0 bottom-0 h-px bg-slate-300"
        style={{ opacity: "var(--heading-divider-opacity, 0)" }} />
    </div>
    <h2 className="relative pointer-events-auto text-xl font-bold text-slate-800">{title}</h2>
    <p className="relative mt-1 text-sm text-slate-500"
      style={{ opacity: "var(--heading-description-opacity, 1)" }}>{children}</p>
  </header>;
}
