/**
 * Runs the same commands as the 🚧 Code Quality GitHub Action
 * (`.github/workflows/pull_request_checks.yml`) and the 🔒 Security Audit
 * (`.github/workflows/audit.yml`) in parallel, with the option to view the logs
 * of the failed commands at the end.
 *
 * Runs with plain `node` (type stripping) and only imports Node built-ins.
 *
 * Usage: npm run checks [-- options]
 *
 * Options:
 *
 * - -v, --verbose: Display the output of all commands
 * - -f, --fix: Automatically fix issues when possible
 * - -h, --help: Display this help message
 *
 * Outside a terminal (CI, piped output, an agent) there is no spinner or prompt:
 * the output of failed and warning commands is printed, and the exit code is 1
 * when any check failed.
 */

import { spawn } from "node:child_process";
import * as readline from "node:readline";
import { createInterface } from "node:readline/promises";
import { parseArgs, styleText } from "node:util";

/** The status of a command execution. */
type Status = "LOADING" | "PASSED" | "WARNING" | "FAILED";

/** The details for the individual commands. */
type CommandDetails = {
  name: string;
  cmd: string;
};

/** The result of the individual commands. */
type CommandResult = {
  status: Status;
  output: string;
} & CommandDetails;

/** The status of the individual commands. */
type StatusMessage = {
  status: Status;
  message: string;
};

const HELP = `${styleText("bold", "Usage:")} npm run checks [-- options]

Runs the same commands as the 🚧 Code Quality and 🔒 Security Audit GitHub
Actions (.github/workflows) in parallel, with the option to view the logs of
any failed commands at the end.

${styleText("bold", "Options:")}
  -v, --verbose  display the output of all commands
  -f, --fix      automatically fix issues when possible
  -h, --help     display this help message

${styleText("bold", "Checks:")}
  TypeScript, ESLint, Tests, Build, Audit ${styleText("dim", "(commands adjust automatically with --fix)")}
`;

const { values: options } = parseArgs({
  options: {
    verbose: { type: "boolean", short: "v", default: false },
    fix: { type: "boolean", short: "f", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (options.help) {
  console.log(HELP);
  process.exit(0);
}

const isVerbose = options.verbose;
const shouldFix = options.fix;
const isInteractive = Boolean(process.stdout.isTTY && process.stdin.isTTY);

const STATUS_SYMBOLS: Record<Status, string> = {
  LOADING: "",
  PASSED: "✅",
  FAILED: "❌",
  WARNING: "🟠",
};

/**
 * The commands to run. Keep in sync with the 🚧 Code Quality
 * (`.github/workflows/pull_request_checks.yml`) and 🔒 Security Audit
 * (`.github/workflows/audit.yml`) GitHub Actions.
 */
const commands: CommandDetails[] = [
  { name: "TypeScript", cmd: "npm run ts:check" },
  { name: "ESLint", cmd: shouldFix ? "npm run format" : "npm run lint" },
  { name: "Tests", cmd: "npm test" },
  { name: "Build", cmd: "npm run build" },
  // Only advisories in `dependencies` fail CI; dev-only ones are a warning there.
  {
    name: "Audit",
    cmd: shouldFix ? "npm audit fix" : "npm audit --omit=dev",
  },
];

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_INTERVAL = 80;
let spinnerIndex = 0;

const commandCount = commands.length;
let hasRendered = false;

/** Renders the spinner and status messages for all commands. */
function renderSpinners(statuses: Record<string, StatusMessage>): void {
  if (hasRendered) {
    // Move cursor up to overwrite previous render
    readline.moveCursor(process.stdout, 0, -commandCount);
  }

  for (const [name, { status, message }] of Object.entries(statuses)) {
    const spinner =
      status === "LOADING"
        ? styleText("cyan", SPINNER_FRAMES[spinnerIndex] ?? "")
        : STATUS_SYMBOLS[status];

    readline.clearLine(process.stdout, 0);
    console.log(
      `${spinner} ${styleText("bold", name)} ${styleText("dim", message)}`,
    );
  }

  hasRendered = true;
}

/** Updates the status message for a command. */
function updateStatusMessage(
  statuses: Record<string, StatusMessage>,
  name: string,
  status: Status,
  startTime: number,
): void {
  const duration = ((performance.now() - startTime) / 1000).toFixed(2);
  statuses[name] = { status, message: `Ran in ${duration}s` };
}

/** Runs a command and returns its result. */
async function runCommand(
  command: CommandDetails,
  statuses: Record<string, StatusMessage>,
  startTime: number,
): Promise<CommandResult> {
  const [cmd, ...args] = command.cmd.split(" ");

  if (!cmd) {
    throw new Error(`Invalid command: ${command.cmd}`);
  }

  return new Promise<CommandResult>((resolve) => {
    const proc = spawn(cmd, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, FORCE_COLOR: isInteractive ? "1" : "0" },
    });
    let output = "";

    proc.stdout.on("data", (data: Buffer) => {
      output += data.toString();
    });

    proc.stderr.on("data", (data: Buffer) => {
      output += data.toString();
    });

    proc.on("close", (code: number | null) => {
      // npm's own config notices ("npm warn ...") aren't the check's warnings.
      const hasWarnings = output
        .split("\n")
        .some((line) => /warn/i.test(line) && !/^npm warn/i.test(line));
      const status: Status =
        code === 0 ? (hasWarnings ? "WARNING" : "PASSED") : "FAILED";

      updateStatusMessage(statuses, command.name, status, startTime);
      if (!isInteractive) {
        console.log(
          `${STATUS_SYMBOLS[status]} ${command.name} ${statuses[command.name]?.message}`,
        );
      }

      resolve({ ...command, status, output });
    });

    proc.on("error", (error: Error) => {
      updateStatusMessage(statuses, command.name, "FAILED", startTime);
      resolve({
        ...command,
        status: "FAILED",
        output: `Process error: ${error.message}`,
      });
    });
  });
}

/** Prints a summary of results. */
function printSummary(results: CommandResult[], startTime: number): void {
  const count = (status: Status) =>
    results.filter((r) => r.status === status).length;
  const totalTime = ((performance.now() - startTime) / 1000).toFixed(2);

  console.log(
    styleText(
      "bold",
      `\nSummary: ${styleText("green", `${count("PASSED")} Passed`)} | ${styleText(
        "yellow",
        `${count("WARNING")} Warnings`,
      )} | ${styleText("red", `${count("FAILED")} Failed`)} | ${styleText(
        "dim",
        `Total time: ${totalTime}s`,
      )}\n`,
    ),
  );
}

/** Asks a yes/no question, defaulting to yes. */
async function confirm(message: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(
    `${styleText("green", "?")} ${styleText("bold", message)} (Y/n) `,
  );
  rl.close();
  return !/^n/i.test(answer.trim());
}

/** Prints the output of each result, with a header per command. */
function printLogs(results: CommandResult[]): void {
  const separator = styleText("dim", "─".repeat(process.stdout.columns ?? 80));
  console.log();
  console.log(separator);

  for (const result of results) {
    const color =
      result.status === "FAILED"
        ? "red"
        : result.status === "WARNING"
          ? "yellow"
          : "green";

    console.log(
      `\n${styleText(["bold", color], `👇 ${result.cmd}`)} (${styleText("bold", result.name)})`,
    );

    if (result.output) {
      process.stdout.write(result.output);
    } else {
      console.log(styleText("dim", "No output available."));
    }

    console.log();
    console.log(separator);
  }
}

/** Main execution function. */
async function main(): Promise<void> {
  const statuses: Record<string, StatusMessage> = {};
  const startTime = performance.now();

  for (const command of commands) {
    statuses[command.name] = { status: "LOADING", message: "Running..." };
  }

  const interval = isInteractive
    ? setInterval(() => {
        spinnerIndex = (spinnerIndex + 1) % SPINNER_FRAMES.length;
        renderSpinners(statuses);
      }, SPINNER_INTERVAL)
    : undefined;

  const results = await Promise.all(
    commands.map((cmd) => runCommand(cmd, statuses, startTime)),
  );

  clearInterval(interval);
  if (isInteractive) {
    renderSpinners(statuses);
  }
  printSummary(results, startTime);

  const failedCommands = results.filter((result) => result.status === "FAILED");
  const logCommands = results.filter((result) => result.status !== "PASSED");
  process.exitCode = failedCommands.length > 0 ? 1 : 0;

  if (!isVerbose && logCommands.length === 0) {
    console.log(styleText(["bold", "green"], "Code checks passed!"));
    return;
  }

  const message =
    failedCommands.length > 0
      ? "Some checks failed. Display verbose (-v) output?"
      : "Some checks have warnings. Display verbose (-v) output?";

  const showLogs = isVerbose || !isInteractive || (await confirm(message));

  if (showLogs) {
    printLogs(isVerbose ? results : logCommands);
  }
}

main().catch((err: unknown) => {
  console.error(
    styleText("red", "Something went wrong running code-checks"),
    err,
  );
  process.exit(1);
});
