"use client";

import { useEffect, useState } from "react";
import { PhotoIcon } from "@/components/nav-icons";
import { PhotoButtons } from "@/components/planning/photo";
import { Button, DialogBase } from "@/components/ui";
import { greeting, longDate, planningDate, planningHour } from "@/lib/planning";
import { usePhoto } from "@/lib/use-photo";

const START = 6;
const END = 21;
const HOURS = [6, 9, 12, 15, 18, 21];

/** Where the sun is on the arc: a quadratic curve from one end of the day to the other. */
function sunAt(hour: number) {
  const t = Math.min(1, Math.max(0, (hour - START) / (END - START)));
  const from = [4, 84], top = [180, -52], to = [356, 84];
  const mix = (a: number[], b: number[]) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const bend = mix(from, top);
  return { bend, at: mix(bend, mix(top, to)) };
}

/** The top of Today: the date, a greeting, and how far through the day it is. */
export function DayHero({ name, summary, photoId }: { name?: string | null; summary: string; /** Undefined until it is known whether there is one. */ photoId?: string | null }) {
  const photo = usePhoto(photoId);
  const [choosing, setChoosing] = useState(false);
  // The server's clock and the device's can fall either side of noon, so the
  // time is only read once the page is on the device.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const hour = now ? planningHour(now) : START;
  const { bend, at } = sunAt(hour);
  const firstName = name?.trim().split(/\s+/)[0];

  return (
    <header className={`dayHero${photo ? " has-photo" : ""}`}>
      {photo ? <div className="dayPhoto" aria-hidden="true" style={{ backgroundImage: `url("${photo}")` }} /> : null}
      <div className="dayHeroInner">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{now ? longDate(planningDate(now)) : "\u00a0"}</p>
          <h1>{now ? greeting(hour) : "Hello"}{firstName ? `, ${firstName}` : ""}</h1>
          <p className="mt-1 text-sm">{summary}</p>
        </div>
        <div className="daySun" aria-hidden="true">
          <svg viewBox="0 0 360 92">
            <path d="M4 84Q180 -52 356 84" className="daySunAhead" />
            <path d={`M4 84Q${bend[0]} ${bend[1]} ${at[0]} ${at[1]}`} className="daySunPast" />
            <circle cx={at[0]} cy={at[1]} r="15" className="daySunGlow" />
            <circle cx={at[0]} cy={at[1]} r="10" className="daySunDisc" />
          </svg>
          <div>{HOURS.map((mark) => <span key={mark}>{String(mark).padStart(2, "0")}:00</span>)}</div>
        </div>
      </div>
      {photoId === undefined ? null : (
        <>
          <button type="button" className="dayPhotoButton" aria-label="Photo at the top of Today" title="Photo at the top of Today" onClick={() => setChoosing(true)}><PhotoIcon aria-hidden="true" /></button>
          <DialogBase open={choosing} title="Photo at the top of Today" description="Only you can see it. Without one, the sky is shown." onClose={() => setChoosing(false)}>
            <PhotoButtons path="/v1/today/photo" photoId={photoId} />
            <div className="formActions mt-6 justify-end"><Button variant="ghost" onClick={() => setChoosing(false)}>Close</Button></div>
          </DialogBase>
        </>
      )}
    </header>
  );
}
