import { capitalised, dayName, dayScore, longDate, scoreOf, type PlannedDay } from "@/lib/planning";

/** How much of each of the last seven days was done. */
export function WeekBars({ days, today }: { days: PlannedDay[]; today: string }) {
  return (
    <ol className="weekBars">
      {days.slice(-7).map((day) => (
        <li key={day.date} className={day.date === today ? "is-today" : undefined} title={`${longDate(day.date)}: ${dayScore(day)}`}>
          <span className="weekBar"><span style={{ height: `${scoreOf([day]).percent ?? 0}%` }} /></span>
          <span>{dayName(day.date, today)}</span>
          <span className="sr-only">{capitalised(dayScore(day))}</span>
        </li>
      ))}
    </ol>
  );
}

export function TodayScore({ days, today }: { days: PlannedDay[]; today: string }) {
  const day = days.find(({ date }) => date === today);
  return day ? <p className="text-xs text-on-surface-soft">Today: {dayScore(day)}.</p> : null;
}
