import { createInstallTabsHandler } from "../overview/install-command.tsx";
import { createScaffoldInstallRunners } from "../overview/public/install-runners.ts";

export const handler = createInstallTabsHandler(createScaffoldInstallRunners("my-remix-app"));
