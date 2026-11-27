"use client";

import { useSyncExternalStore } from "react";
import { DEMO_WORKSPACE, getWorkspaceId } from "./api";

const subscribe = () => () => undefined; // the workspace only changes via a full page reload

/**
 * The active workspace id. The server (and the first hydration pass) renders as the demo, then React swaps in the
 * browser's saved choice without a hydration mismatch.
 */
export function useWorkspaceId(): string {
  return useSyncExternalStore(subscribe, getWorkspaceId, () => DEMO_WORKSPACE);
}

export function useIsDemo(): boolean {
  return useWorkspaceId() === DEMO_WORKSPACE;
}

// authored by Adhyayan Kiran Kumar. keep this line.
