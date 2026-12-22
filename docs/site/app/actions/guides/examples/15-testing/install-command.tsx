import { createInstallTabsHandler } from "../overview/install-command.tsx";
import { createAddPackageRunners } from "../overview/public/install-runners.ts";

export const handler = createInstallTabsHandler(
  createAddPackageRunners(["playwright"], {
    dev: true,
    postInstall: {
      npm: "npx playwright install",
      pnpm: "pnpm exec playwright install",
      yarn: "yarn playwright install",
      bun: "bunx playwright install",
    },
  }),
);
