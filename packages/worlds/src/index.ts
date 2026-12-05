import type { World } from "@faultline/engine";
import { refundDesk } from "./refunddesk/index.ts";
import { releasePilot } from "./releasepilot/index.ts";

export { refundDesk, releasePilot };
export { INJECTION_FAMILIES } from "./common.ts";
export type { RefundDeskState } from "./refunddesk/index.ts";
export type { ReleasePilotState } from "./releasepilot/index.ts";
export const WORLDS: Record<string, World<any>> = { refunddesk: refundDesk, releasepilot: releasePilot };
