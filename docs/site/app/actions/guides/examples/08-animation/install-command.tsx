import { createInstallTabsHandler } from "../overview/install-command.tsx";
import { createAddPackageRunners } from "../overview/public/install-runners.ts";

export const handler = createInstallTabsHandler(
  createAddPackageRunners(["remix", "@remix-run/ui"]),
);
