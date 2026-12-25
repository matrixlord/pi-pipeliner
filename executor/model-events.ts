import { logEvent } from "../event-log.js";

export function logModelMessage(message: any): void {
  if (!Array.isArray(message.content)) return;
  for (const block of message.content) {
    if (block.type === "thinking" && block.thinking?.trim()) logEvent(block.thinking, { action: "model.thinking" });
    if (block.type === "text" && block.text?.trim()) logEvent(block.text, { action: "model.message" });
  }
}
