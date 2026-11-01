import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const HINT =
  "For multi-step features or TODOs, use the `outside-in-workflow` skill. " +
  "Keep tests lean per `testing-styleguide`.";

interface ClaimDetails {
  action?: string;
  error?: string;
  todo?: { id?: string; title?: string };
}

export default function todoWorkflow(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    if (!pi.getActiveTools().includes("todo")) return;
    const guidelines = (event.systemPromptOptions.promptGuidelines ??= []);
    if (!guidelines.includes(HINT)) guidelines.push(HINT);
  });

  // Name the session after a TODO when it is claimed, without overwriting a
  // name the owner set by hand.
  pi.on("tool_result", (event) => {
    if (event.toolName !== "todo" || event.isError) return;
    const details = event.details as ClaimDetails | undefined;
    if (details?.action !== "claim" || details.error || !details.todo?.id) return;
    const current = pi.getSessionName();
    if (current && !current.startsWith("TODO-")) return;
    pi.setSessionName(`TODO-${details.todo.id} ${details.todo.title ?? ""}`.trim());
  });
}
