// Lazy components that the chat page and its surfaces share. The chat page holds this module, so a surface that
// uses one adds no wrapper code of its own, and the component itself loads when it is first drawn.
import { lazyChat } from "./lazyChat";
import "./lazyChat.css";

export const PluginFrame = lazyChat(async () => ({ default: (await import("../../plugin-frame")).PluginFrame }));
export const ControlApproval = lazyChat(async () => ({ default: (await import("../../ControlApproval")).ControlApproval }));
export const HealthChatCard = lazyChat(async () => ({ default: (await import("../../HealthChatCard")).HealthChatCard }));
