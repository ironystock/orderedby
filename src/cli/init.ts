import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const INIT_TEMPLATES = ["minimal", "studio", "oss", "saas", "creator"] as const;
export type InitTemplate = (typeof INIT_TEMPLATES)[number];

export const DEPLOY_TARGETS = [
  "fly",
  "compose",
  "railway",
  "render",
  "systemd",
  "none",
] as const;
export type DeployTarget = (typeof DEPLOY_TARGETS)[number];

export const PUBLIC_SCHEMA_URL =
  "https://raw.githubusercontent.com/ironystock/orderedby/main/blueprint.schema.json";

export interface InitOptions {
  targetDir: string;
  template: InitTemplate;
  deployTarget: DeployTarget;
  name?: string;
  appName?: string;
  force?: boolean;
}

export interface InitResult {
  targetDir: string;
  template: InitTemplate;
  deployTarget: DeployTarget;
  blueprintPath: string;
  appName: string;
  created: string[];
  nextSteps: string[];
}

export function getPackageRoot(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  // Both src/cli/init.ts and dist/cli/init.js sit 2 levels below the package root.
  const candidate = path.resolve(thisDir, "..", "..");
  if (existsSync(path.join(candidate, "package.json"))) {
    return candidate;
  }
  return process.cwd();
}

export function slugifyIdentifier(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "my-server";
}

function isInsideDir(parentDir: string, childDir: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childDir));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function resolveSchemaRef(packageRoot: string, targetDir: string): string {
  const localSchema = path.join(packageRoot, "blueprint.schema.json");
  if (existsSync(localSchema) && isInsideDir(packageRoot, targetDir)) {
    return path.relative(targetDir, localSchema).split(path.sep).join("/");
  }
  return PUBLIC_SCHEMA_URL;
}

function getDeployTemplateFiles(deployTarget: DeployTarget): string[] {
  switch (deployTarget) {
    case "fly":
      return ["Dockerfile", "fly.toml"];
    case "compose":
      return ["Dockerfile", "docker-compose.yml"];
    case "railway":
      return ["Dockerfile", "railway.toml"];
    case "render":
      return ["Dockerfile", "render.yaml"];
    case "systemd":
      return ["orderedby.service", "orderedby.env.example"];
    case "none":
      return [];
  }
}

function buildNextSteps(
  displayDir: string,
  deployTarget: DeployTarget,
  appName: string,
): string[] {
  const bpRel = path.join(displayDir, "blueprint.json").split(path.sep).join("/");
  const steps = [
    `Edit ${bpRel} to match your brand, channels, roles, and panels.`,
    `Validate offline: npx orderedby validate ${bpRel}`,
    `Copy ${path.join(displayDir, ".env.example").split(path.sep).join("/")} to .env and fill in DISCORD_TOKEN, DISCORD_CLIENT_ID, and DISCORD_GUILD_ID.`,
    `Run preflight checks: npx orderedby doctor ${bpRel}`,
    `Preview & apply: npx orderedby plan ${bpRel} && npx orderedby apply ${bpRel}`,
  ];

  switch (deployTarget) {
    case "fly":
      steps.push(
        `Deploy on Fly.io (strictly 1 worker): flyctl apps create ${appName} && flyctl volumes create orderedby_state --region sjc --size 1 --app ${appName} --yes && flyctl deploy ${displayDir} --app ${appName} --ha=false`,
      );
      break;
    case "compose":
      steps.push(
        `Deploy with Docker Compose: cd ${displayDir} && docker compose up -d --build`,
      );
      break;
    case "railway":
      steps.push(
        `Deploy on Railway: point a worker service at ${displayDir}, attach a Volume at /data, and set DISCORD_* env vars (keep numReplicas = 1).`,
      );
      break;
    case "render":
      steps.push(
        `Deploy on Render: create a Background Worker from ${path.join(displayDir, "render.yaml").split(path.sep).join("/")} and configure DISCORD_* secret env vars.`,
      );
      break;
    case "systemd":
      steps.push(
        `Install systemd unit: follow the header comments in ${path.join(displayDir, "orderedby.service").split(path.sep).join("/")}.`,
      );
      break;
    case "none":
      break;
  }

  return steps;
}

export function initProject(options: InitOptions): InitResult {
  if (!INIT_TEMPLATES.includes(options.template)) {
    throw new Error(
      `Invalid template "${options.template}". Expected one of: ${INIT_TEMPLATES.join(", ")}`,
    );
  }
  if (!DEPLOY_TARGETS.includes(options.deployTarget)) {
    throw new Error(
      `Invalid deploy target "${options.deployTarget}". Expected one of: ${DEPLOY_TARGETS.join(", ")}`,
    );
  }

  const packageRoot = getPackageRoot();
  const absTargetDir = path.resolve(options.targetDir);

  const templateRelMap: Record<InitTemplate, string> = {
    minimal: path.join("configs", "example", "blueprint.json"),
    studio: path.join("configs", "studio-example", "blueprint.json"),
    oss: path.join("configs", "oss-example", "blueprint.json"),
    saas: path.join("configs", "saas-example", "blueprint.json"),
    creator: path.join("configs", "creator-example", "blueprint.json"),
  };
  const templatePath = path.join(packageRoot, templateRelMap[options.template]);
  if (!existsSync(templatePath)) {
    throw new Error(`Starter blueprint template not found at ${templatePath}`);
  }

  const blueprintJson = JSON.parse(readFileSync(templatePath, "utf8")) as Record<
    string,
    unknown
  >;

  const schemaRef = resolveSchemaRef(packageRoot, absTargetDir);
  blueprintJson.$schema = schemaRef;

  const customName = options.name?.trim();
  const slug = customName ? slugifyIdentifier(customName) : undefined;
  const appName =
    options.appName?.trim() || (slug ? `${slug}-discord-bot` : "my-orderedby-bot");

  if (customName && slug) {
    blueprintJson.id = slug;
    if (blueprintJson.brand && typeof blueprintJson.brand === "object") {
      (blueprintJson.brand as Record<string, unknown>).name = customName;
    }
    if (blueprintJson.server && typeof blueprintJson.server === "object") {
      (blueprintJson.server as Record<string, unknown>).name = customName;
    }
  }

  const plannedFiles = new Map<string, string>();
  plannedFiles.set("blueprint.json", `${JSON.stringify(blueprintJson, null, 2)}\n`);
  plannedFiles.set(path.join("assets", ".gitkeep"), "");
  plannedFiles.set(
    ".env.example",
    [
      "# Discord Bot Credentials (from https://discord.com/developers/applications)",
      "DISCORD_TOKEN=your-bot-token-here",
      "DISCORD_CLIENT_ID=your-application-client-id-here",
      "DISCORD_GUILD_ID=your-target-server-id-here",
      "",
      "# Blueprint & state paths for local CLI runs",
      "ORDEREDBY_BLUEPRINT=./blueprint.json",
      "# ORDEREDBY_STATE_FILE=./state/guild.json",
      "",
    ].join("\n"),
  );
  plannedFiles.set(
    ".gitignore",
    [".env", ".env.*", "!.env.example", "state/", "*.state.json", "*.tmp", ""].join("\n"),
  );

  for (const fileName of getDeployTemplateFiles(options.deployTarget)) {
    const srcPath = path.join(packageRoot, "deploy", options.deployTarget, fileName);
    if (!existsSync(srcPath)) {
      throw new Error(`Deploy template file missing: ${srcPath}`);
    }
    const content = readFileSync(srcPath, "utf8").replaceAll("my-orderedby-bot", appName);
    plannedFiles.set(fileName, content);
  }

  // Check collisions before writing any files so failures are atomic.
  if (!options.force) {
    const existing: string[] = [];
    for (const relPath of plannedFiles.keys()) {
      const fullPath = path.join(absTargetDir, relPath);
      if (existsSync(fullPath)) {
        existing.push(relPath.split(path.sep).join("/"));
      }
    }
    if (existing.length > 0) {
      throw new Error(
        `Refusing to overwrite existing file(s) in ${absTargetDir}: ${existing.join(", ")} (pass --force to overwrite)`,
      );
    }
  }

  const created: string[] = [];
  for (const [relPath, content] of plannedFiles.entries()) {
    const fullPath = path.join(absTargetDir, relPath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
    created.push(relPath.split(path.sep).join("/"));
  }

  const displayDir = (path.relative(process.cwd(), absTargetDir) || ".")
    .split(path.sep)
    .join("/");

  return {
    targetDir: absTargetDir,
    template: options.template,
    deployTarget: options.deployTarget,
    blueprintPath: path.join(absTargetDir, "blueprint.json"),
    appName,
    created,
    nextSteps: buildNextSteps(displayDir, options.deployTarget, appName),
  };
}

export function formatInitResult(result: InitResult): string {
  const lines: string[] = [
    `Initialized OrderedBy workspace in ${result.targetDir}`,
    `  Template: ${result.template} | Deploy target: ${result.deployTarget} | App: ${result.appName}`,
    "",
    "Created files:",
    ...result.created.map((f) => `  + ${f}`),
    "",
    "Next steps:",
    ...result.nextSteps.map((step, i) => `  ${i + 1}. ${step}`),
  ];
  return lines.join("\n");
}
