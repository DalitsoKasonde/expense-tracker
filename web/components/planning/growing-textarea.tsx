"use client";

import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { cn } from "@/lib/cn";

/** A text box as tall as what is in it, so a note scrolls with the page and not inside it. */
export function GrowingTextarea({ className, ...rest }: Omit<ComponentProps<"textarea">, "ref">) {
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const fit = () => {
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    // Text measured in the stand-in font can wrap where the real one does not.
    let gone = false;
    void document.fonts?.ready.then(() => { if (!gone) fit(); });
    return () => { gone = true; window.removeEventListener("resize", fit); };
  }, [rest.value]);
  return <textarea ref={box} rows={1} className={cn("control", className)} {...rest} />;
}
