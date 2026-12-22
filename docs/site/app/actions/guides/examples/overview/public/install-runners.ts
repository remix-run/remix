// Commands for scaffolding or installing packages, one script per package manager.
export type InstallRunner = {
  value: string;
  label: string;
  script: string;
};

export function createInstallRunners(projectDirectory: string): InstallRunner[] {
  return [
    {
      value: "npm",
      label: "npm",
      script: `npx remix new ${projectDirectory}\ncd ${projectDirectory}\nnpm install\nnpm run dev`,
    },
    {
      value: "pnpm",
      label: "pnpm",
      script: `pnpm dlx remix new ${projectDirectory}\ncd ${projectDirectory}\npnpm install\npnpm dev`,
    },
    {
      value: "yarn",
      label: "Yarn",
      script: `yarn dlx remix new ${projectDirectory}\ncd ${projectDirectory}\nyarn install\nyarn dev`,
    },
    {
      value: "bun",
      label: "Bun",
      script: `bunx remix new ${projectDirectory}\ncd ${projectDirectory}\nbun install\nbun run dev`,
    },
  ];
}

export function createScaffoldInstallRunners(projectDirectory: string): InstallRunner[] {
  return createInstallRunners(projectDirectory).map((runner) => ({
    ...runner,
    script: runner.script.split("\n").slice(0, -1).join("\n"),
  }));
}

export interface AddPackageOptions {
  dev?: boolean;
  postInstall?: {
    npm: string;
    pnpm: string;
    yarn: string;
    bun: string;
  };
}

export function createAddPackageRunners(
  packages: string[],
  options?: AddPackageOptions,
): InstallRunner[] {
  let dev = options?.dev ?? false;
  let pkgList = packages.join(" ");
  let post = options?.postInstall;

  let withPost = (cmd: string, extra?: string) => (extra ? `${cmd}\n${extra}` : cmd);

  return [
    {
      value: "npm",
      label: "npm",
      script: withPost(`npm i ${dev ? "-D " : ""}${pkgList}`, post?.npm),
    },
    {
      value: "pnpm",
      label: "pnpm",
      script: withPost(`pnpm add ${dev ? "-D " : ""}${pkgList}`, post?.pnpm),
    },
    {
      value: "yarn",
      label: "Yarn",
      script: withPost(`yarn add ${dev ? "-D " : ""}${pkgList}`, post?.yarn),
    },
    {
      value: "bun",
      label: "Bun",
      script: withPost(`bun add ${dev ? "-D " : ""}${pkgList}`, post?.bun),
    },
  ];
}
