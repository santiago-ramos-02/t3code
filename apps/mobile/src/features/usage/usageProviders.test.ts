import { describe, expect, it } from "vite-plus/test";

import { providerColors } from "./providerColors";

describe("mobile usage provider presentation", () => {
  it.each(["light", "dark"] as const)("gives Pi its own color in the %s theme", (theme) => {
    const { pi, ...others } = providerColors(theme);

    expect(pi).toBeTruthy();
    expect(Object.values(others)).not.toContain(pi);
  });
});
