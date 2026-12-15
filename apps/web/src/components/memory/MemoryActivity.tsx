import { MEMORY_ACTIVITY_DAYS, type MemoryDayCount } from "@t3tools/contracts";
import { part, plural, T, useGT } from "gt-react";
import { useState } from "react";

import { memoryActivity } from "./memoryModel";

const dayFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const formatDay = (day: string) => dayFormat.format(new Date(`${day}T00:00:00Z`));

/** How many memories agents saved each day over the 30 days up to `now`, when they were read. */
export function MemoryActivity(props: {
  readonly activity: ReadonlyArray<MemoryDayCount>;
  readonly project: string | null;
  readonly now: number;
}) {
  const gt = useGT();
  const days = memoryActivity(props.activity, props.project, MEMORY_ACTIVITY_DAYS, props.now);
  const [hovered, setHovered] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((day) => day.count));
  const total = days.reduce((sum, day) => sum + day.count, 0);
  const focus = hovered === null ? null : days[hovered];

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-medium">
          <T>Saved per day</T>
        </h2>
        <span className="text-xs text-muted-foreground tabular-nums">
          {focus
            ? gt`${{ day: formatDay(focus.day) }} · ${plural(
                { count: focus.count },
                {
                  one: part`${{ count: focus.count }} memory`,
                  other: part`${{ count: focus.count }} memories`,
                },
              )}`
            : gt`${{ total: total.toLocaleString() }} in the last ${{ days: MEMORY_ACTIVITY_DAYS }} days`}
        </span>
      </div>
      <div
        className="flex h-28 items-end gap-0.5 border-b"
        role="img"
        aria-label={gt`Memories saved per day, last ${{ days: MEMORY_ACTIVITY_DAYS }} days: ${{ total }} in total, at most ${{ max }} in a day`}
        onPointerLeave={() => setHovered(null)}
      >
        {days.map((day, index) => (
          // The whole column is the hover target, so empty days can be read too.
          <div
            key={day.day}
            className="flex h-full min-w-0 flex-1 items-end"
            onPointerEnter={() => setHovered(index)}
          >
            <div
              className={`w-full rounded-t-xs ${hovered === index ? "bg-foreground" : "bg-muted-foreground/60"}`}
              style={{ height: day.count === 0 ? 0 : `max(2px, ${(day.count / max) * 100}%)` }}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-3xs text-muted-foreground uppercase">
        <span>{days[0] ? formatDay(days[0].day) : ""}</span>
        <span>
          <T>Today</T>
        </span>
      </div>
    </section>
  );
}
