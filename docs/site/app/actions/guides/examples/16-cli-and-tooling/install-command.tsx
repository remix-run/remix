import { createInstallTabsHandler } from "../overview/install-command.tsx";
import { createInstallRunners } from "../overview/public/install-runners.ts";

export const handler = createInstallTabsHandler(createInstallRunners("record-store"));
