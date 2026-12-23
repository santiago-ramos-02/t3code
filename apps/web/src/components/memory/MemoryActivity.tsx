import { MEMORY_ACTIVITY_DAYS, type MemoryDayCount } from "@t3tools/contracts/memory";
import { T, Var } from "gt-react";

import { memoryActivity } from "./memoryModel";

export function MemoryActivity(props: {
  readonly activity: ReadonlyArray<MemoryDayCount>;
  readonly project: string | null;
  readonly now: number;
}) {
  const days = memoryActivity(props.activity, props.project, MEMORY_ACTIVITY_DAYS, props.now);
  const total = days.reduce((sum, day) => sum + day.count, 0);
  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      <T>
        <Var>{total.toLocaleString()}</Var> saved in the last <Var>{MEMORY_ACTIVITY_DAYS}</Var> days
      </T>
    </span>
  );
}
