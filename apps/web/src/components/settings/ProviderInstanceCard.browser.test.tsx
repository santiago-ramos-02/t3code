import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { ProviderInstanceCard } from "./ProviderInstanceCard";
import { providerClients } from "./providerDriverMeta";

const driver = ProviderDriverKind.make("codex");

function provider(overrides: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-08-27T12:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("ProviderInstanceCard status check", () => {
  const piId = ProviderInstanceId.make("pi");
  const piDriver = ProviderDriverKind.make("pi");

  const piInstance = (enabled: boolean): ProviderInstanceConfig =>
    ({ driver: piDriver, enabled }) as ProviderInstanceConfig;

  const piSnapshot = (patch: Partial<ServerProvider> = {}): ServerProvider =>
    provider({
      instanceId: piId,
      driver: piDriver,
      version: "0.86.1",
      auth: { status: "unknown" },
      models: [
        {
          slug: "openrouter/anthropic/claude-sonnet-4",
          name: "openrouter/anthropic/claude-sonnet-4",
          isCustom: false,
          capabilities: null,
        },
      ],
      ...patch,
    });

  function piCard(options: {
    readonly instance?: ProviderInstanceConfig;
    readonly liveProvider?: ServerProvider | undefined;
    readonly mode?: "list" | "editor";
    readonly isChecking?: boolean;
    readonly onRefresh?: (() => void) | undefined;
    readonly onUpdate?: (next: ProviderInstanceConfig) => Promise<boolean>;
  }) {
    return (
      <ProviderInstanceCard
        instanceId={piId}
        instance={options.instance ?? piInstance(true)}
        driverOption={providerClients.get(piDriver)}
        liveProvider={options.liveProvider}
        mode={options.mode ?? "list"}
        onUpdate={options.onUpdate ?? (() => Promise.resolve(true))}
        hiddenModels={[]}
        favoriteModels={[]}
        modelOrder={[]}
        onHiddenModelsChange={() => undefined}
        onFavoriteModelsChange={() => undefined}
        onToggleFavorite={() => undefined}
        onModelOrderChange={() => undefined}
        {...(options.isChecking === undefined ? {} : { isChecking: options.isChecking })}
        {...(options.onRefresh === undefined ? {} : { onRefresh: options.onRefresh })}
      />
    );
  }

  it("writes the toggle through onUpdate so the panel can coordinate the refresh", async () => {
    const onUpdate = vi.fn(() => Promise.resolve(true));
    await using _screen = await render(piCard({ liveProvider: piSnapshot(), onUpdate }));
    await userEvent.click(page.getByRole("switch", { name: "Enable Pi" }));
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ enabled: false }));
  });

  it("shows an actionable retry when the provider needs attention", async () => {
    const onRefresh = vi.fn();
    await using _screen = await render(
      piCard({
        liveProvider: piSnapshot({ status: "error", message: "Probe failed." }),
        mode: "editor",
        onRefresh,
      }),
    );
    const retry = page.getByRole("button", { name: "Refresh status", exact: true });
    await expect.element(retry).toBeEnabled();
    await userEvent.click(retry);
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("disables the retry while a check is pending", async () => {
    await using screen = await render(
      piCard({
        liveProvider: undefined,
        mode: "editor",
        isChecking: true,
        onRefresh: vi.fn(),
      }),
    );
    expect(screen.container.textContent).toContain("Checking provider status");
    await expect
      .element(page.getByRole("button", { name: "Checking", exact: true }))
      .toBeDisabled();
  });
});
