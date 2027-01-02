"use client";

import { useState, type PointerEvent } from "react";
import { shortMoney } from "@/lib/budgets";
import { axisAmount, forecastChart, type Forecast } from "@/lib/forecast";
import { shortDate } from "@/lib/planning";

/** What there is to spend, day by day. The list under it says the same in words. */
export function ForecastChart({ forecast: { days, currency, date }, marked }: { forecast: Forecast; /** The day the page is about. */ marked: string }) {
  const [shown, setShown] = useState<number | null>(null);
  const { x, y, ticks, line, months } = forecastChart(days);
  const markedAt = days.findIndex(({ day }) => day === marked);
  const mark = days[markedAt];
  const look = shown === null ? undefined : days[shown];

  function point(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (width) setShown(Math.max(0, Math.min(days.length - 1, Math.round(((event.clientX - left) / width) * (days.length - 1)))));
  }

  return (
    <div>
      <p className="forecastLook">
        {look ? <>{look.day === date ? "Today" : shortDate(look.day, date)}: <strong className="tabular-nums">{shortMoney(look.balanceMinor, currency)}</strong></> : "Touch or point at the chart to see any day."}
      </p>
      <div className="forecastChart" role="img" aria-label={`Money to spend from ${shortDate(days[0]!.day, date)} to ${shortDate(days.at(-1)!.day, date)}. ${mark ? `Lowest on ${shortDate(mark.day, date)}, at ${shortMoney(mark.balanceMinor, currency)}.` : ""}`}>
        {ticks.map((tick) => (
          <div key={tick.minor} className={tick.minor ? "forecastGrid" : "forecastGrid is-zero"} style={{ top: `${tick.y}%` }}><span>{axisAmount(tick.minor)}</span></div>
        ))}
        {/* Stretched to fit, while the line keeps its width. */}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d={line} vectorEffect="non-scaling-stroke" /></svg>
        {look && shown !== null ? <div className="forecastCross" style={{ left: `${x(shown)}%` }} /> : null}
        {mark ? <span className={mark.balanceMinor < 0 ? "forecastDot is-short" : "forecastDot"} style={{ left: `${x(markedAt)}%`, top: `${y(mark.balanceMinor)}%` }} /> : null}
        {look && shown !== null ? <span className="forecastDot is-look" style={{ left: `${x(shown)}%`, top: `${y(look.balanceMinor)}%` }} /> : null}
        <span className="forecastMonth is-first" style={{ left: 0 }}>Today</span>
        {months.map((month) => <span key={month.day} className="forecastMonth" style={{ left: `${month.x}%` }}>{shortDate(month.day, date).replace(/^\w+ /, "")}</span>)}
        <div className="forecastTouch" onPointerMove={point} onPointerDown={point} onPointerLeave={() => setShown(null)} />
      </div>
    </div>
  );
}
