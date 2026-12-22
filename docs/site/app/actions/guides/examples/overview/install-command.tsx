import type { AppContext } from "../../../../router.ts";
import { parseMarkdown, renderMarkdown } from "../../../../markdown.ts";
import { setMarkdownFallback } from "../markdown-fallback.ts";
import { createInstallRunners, type InstallRunner } from "./public/install-runners.ts";
import { InstallTabs } from "./public/install-tabs.tsx";

export function createInstallTabsHandler(runners: InstallRunner[]) {
  async function installHandler(context: AppContext) {
    let panels = await Promise.all(
      runners.map(async ({ value, label, script }) => ({
        value,
        label,
        html: await renderMarkdown(parseMarkdown(`\`\`\`sh\n${script}\n\`\`\`\n`).root),
      })),
    );

    return context.render(<InstallTabs panels={panels} />);
  }

  // Markdown has no tabs, so it shows the first runner, npm.
  setMarkdownFallback(installHandler, {
    markdown: `\`\`\`sh\n${runners[0].script}\n\`\`\``,
  });

  return installHandler;
}

export const handler = createInstallTabsHandler(createInstallRunners("my-app"));
