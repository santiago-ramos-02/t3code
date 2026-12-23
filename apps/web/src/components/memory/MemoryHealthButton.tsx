import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { CircleCheckIcon, CircleXIcon, TriangleAlertIcon } from "lucide-react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

/**
 * Engram's own checkup: its version and an icon for how the checks went, with
 * each problem and what Engram suggests doing about it one click away.
 */
export function MemoryHealthButton(props: {
  readonly environmentId: EnvironmentId;
  readonly version: string | null;
}) {
  const health = useEnvironmentQuery(
    serverEnvironment.memoryHealth({ environmentId: props.environmentId, input: {} }),
  ).data;
  const gt = useGT();
  const version = props.version ? gt`Engram ${{ version: props.version }}` : gt`Engram`;
  const problems = health?.checks.filter((check) => check.result !== "ok") ?? [];
  const severe = problems.some((check) => check.result === "error" || check.result === "blocked");
  const icon =
    health === null ? null : severe ? (
      <CircleXIcon aria-hidden className="text-destructive" />
    ) : problems.length > 0 ? (
      <TriangleAlertIcon aria-hidden className="text-warning" />
    ) : (
      <CircleCheckIcon aria-hidden className="text-success" />
    );
  const status =
    health === null
      ? gt`Checking Engram…`
      : problems.length === 0
        ? gt`All of Engram's checks pass.`
        : gt`Engram checks with issues (${{ count: problems.length }})`;

  return (
    <Popover>
      <PopoverTrigger
        render={<Button size="xs" variant="ghost" aria-label={`${version}, ${status}`} />}
      >
        {icon}
        <span className="max-w-[min(14rem,60vw)] truncate">{version}</span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end">
        <div className="flex max-w-80 flex-col gap-3 text-sm wrap-anywhere">
          <p>{version}</p>
          <p className="font-medium">{status}</p>
          {problems.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {problems.map((check) => (
                <li key={check.id} className="flex flex-col gap-0.5">
                  <span>{check.message}</span>
                  {check.nextStep ? (
                    <span className="text-xs text-muted-foreground">{check.nextStep}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
