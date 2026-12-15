import { T, useGT, Var } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

import { Button } from "../ui/button";

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

export function MemoryTimeline(props: {
  readonly times: readonly number[];
  readonly index: number;
  readonly onChange: (time: number | null) => void;
  readonly count: number;
  readonly windowSize: number | null;
}) {
  const gt = useGT();
  const { times, index, onChange, count } = props;
  const last = times.length - 1;
  const first = times[0];
  const current = times[index];
  const end = times[last];
  const scope = (
    <span className="text-xs tabular-nums ps-2 @xl:ps-0">
      {props.windowSize === count && index === last ? (
        <T>
          Latest <Var>{props.windowSize.toLocaleString()}</Var> memories
        </T>
      ) : props.windowSize !== null ? (
        <T>
          <Var>{count}</Var> of the latest <Var>{props.windowSize.toLocaleString()}</Var> memories
        </T>
      ) : (
        <T>
          Memories on map <Var>{count}</Var>
        </T>
      )}
    </span>
  );
  if (last < 1 || first === undefined || end === undefined) {
    return props.windowSize === null ? null : scope;
  }
  const label = timestamp.format(current ?? end);
  const seek = (step: number) => onChange(step === last ? null : (times[step] ?? null));
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-col gap-x-4 gap-y-1 @xl:flex-row @xl:items-center @xl:justify-between">
        <div className="flex min-w-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Previous change`}
            disabled={index <= 0}
            onClick={() => seek(index - 1)}
          >
            <ChevronLeftIcon />
          </Button>
          <span className="min-w-0 text-sm font-medium tabular-nums">{label}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Next change`}
            disabled={index >= last}
            onClick={() => seek(index + 1)}
          >
            <ChevronRightIcon />
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={index === last}
            onClick={() => onChange(null)}
          >
            <T>Latest</T>
          </Button>
        </div>
        {scope}
      </div>

      <div className="flex flex-col gap-1">
        <div className="relative flex h-8 items-center">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-2 flex items-center justify-between"
          >
            {Array.from({ length: Math.min(last + 1, 101) }, (_, tick) => (
              <span
                key={tick}
                className={`w-px ${tick % 10 === 0 ? "h-5" : "h-2.5"} ${tick / Math.min(last, 100) <= index / last ? "bg-foreground/50" : "bg-foreground/15"}`}
              />
            ))}
          </div>
          <input
            type="range"
            min={0}
            max={last}
            value={index}
            aria-label={gt`Memory timeline`}
            aria-valuetext={label}
            className="relative h-8 w-full cursor-ew-resize appearance-none bg-transparent accent-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:-mt-1.5 [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-background [&::-webkit-slider-thumb]:bg-foreground [&::-webkit-slider-thumb]:ring-1 [&::-webkit-slider-thumb]:ring-foreground"
            onChange={(event) => seek(event.currentTarget.valueAsNumber)}
          />
        </div>
        <div className="flex justify-between text-xs tabular-nums text-muted-foreground">
          <span>{date.format(first)}</span>
          <span>{date.format(end)}</span>
        </div>
      </div>
    </div>
  );
}
