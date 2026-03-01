import {
  Alert,
  Clipboard,
  LaunchProps,
  Toast,
  confirmAlert,
  getPreferenceValues,
  getSelectedText,
  showToast,
} from "@raycast/api";
import { exec } from "node:child_process";
import { promisify } from "node:util";

const execAsync = promisify(exec);
const MAX_OUTPUT_BUFFER = 10 * 1024 * 1024;
const NO_OUTPUT_MESSAGE = "(command completed with no output)";
const MAX_TOAST_COMMAND_LENGTH = 140;

type Preferences = {
  shellPath?: string;
};

type CommandArguments = {
  command?: string;
};

const riskyPatterns: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bsudo\b/i, reason: "uses elevated privileges (sudo)" },
  { pattern: /\brm\s+-[^\n]*[rf]/i, reason: "removes files/directories with force or recursive flags" },
  { pattern: /\bgit\s+reset\s+--hard\b/i, reason: "discards local git changes" },
  { pattern: /\bmkfs(?:\.\w+)?\b/i, reason: "formats a filesystem" },
  { pattern: /\bdd\b[^\n]*\bof=\/dev\//i, reason: "writes directly to a block device" },
];

function resolveShellPath(preferences: Preferences): string {
  const customShell = preferences.shellPath?.trim();
  if (customShell) {
    return customShell;
  }

  if (process.platform === "win32") {
    return process.env.ComSpec || "cmd.exe";
  }

  return process.env.SHELL || "/bin/zsh";
}

function getRiskReason(command: string): string | undefined {
  return riskyPatterns.find(({ pattern }) => pattern.test(command))?.reason;
}

function getOutputText(stdout?: string, stderr?: string, fallback?: string): string {
  const sections = [stdout?.trim(), stderr?.trim()].filter(Boolean);
  if (sections.length > 0) {
    return sections.join("\n\n");
  }
  return fallback || NO_OUTPUT_MESSAGE;
}

function formatCommandForToast(command: string): string {
  const compact = command.replace(/\s+/g, " ").trim();
  if (compact.length <= MAX_TOAST_COMMAND_LENGTH) {
    return compact;
  }

  return `${compact.slice(0, MAX_TOAST_COMMAND_LENGTH - 3)}...`;
}

async function getCommandInput(args: CommandArguments): Promise<string> {
  const fromArgument = args.command?.trim();
  if (fromArgument) {
    return fromArgument;
  }

  try {
    return (await getSelectedText()).trim();
  } catch {
    return ((await Clipboard.readText()) || "").trim();
  }
}

export default async function Command(props: LaunchProps<{ arguments: CommandArguments }>) {
  const command = await getCommandInput(props.arguments || {});
  const commandForToast = formatCommandForToast(command);

  if (!command) {
    await showToast({
      style: Toast.Style.Failure,
      title: "No command found",
      message: "Select text or copy a command to clipboard.",
    });
    return;
  }

  await Clipboard.copy(command);

  const riskReason = getRiskReason(command);
  if (riskReason) {
    const confirmed = await confirmAlert({
      title: "Potentially risky command",
      message: `Reason: ${riskReason}\n\n${command}`,
      primaryAction: {
        title: "Run Command",
        style: Alert.ActionStyle.Destructive,
      },
    });

    if (!confirmed) {
      await showToast({
        style: Toast.Style.Failure,
        title: `Canceled: \`${commandForToast}\``,
        message: "Canceled",
      });
      return;
    }
  }

  const shell = resolveShellPath(getPreferenceValues<Preferences>());
  const toast = await showToast({
    style: Toast.Style.Animated,
    title: `Running: \`${commandForToast}\``,
    message: "Running...",
  });

  try {
    const { stdout, stderr } = await execAsync(command, {
      shell,
      windowsHide: true,
      maxBuffer: MAX_OUTPUT_BUFFER,
    });

    const output = getOutputText(stdout, stderr);
    await Clipboard.copy(output);

    toast.style = Toast.Style.Success;
    toast.title = `Completed: \`${commandForToast}\``;
    toast.message = "Completed. Output copied to clipboard";
  } catch (error) {
    const execError = error as Error & { stdout?: string; stderr?: string };
    const output = getOutputText(execError.stdout, execError.stderr, execError.message);
    await Clipboard.copy(output);

    toast.style = Toast.Style.Failure;
    toast.title = `Failed: \`${commandForToast}\``;
    toast.message = "Failed. Error copied to clipboard";
  }
}
