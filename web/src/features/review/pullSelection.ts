import type { GithubRepo } from "@/core/commands";
import { createSignal } from "solid-js";

export type PullSelection = {
  folder: string;
  repo: GithubRepo;
  number: number;
};

declare global {
  interface WindowEventMap {
    "terax:open-github-item": CustomEvent<PullSelection>;
  }
}

export const [reviewPull, selectReviewPull] = createSignal<PullSelection>();

export function requestPullReview(selection: PullSelection) {
  window.dispatchEvent(
    new CustomEvent("terax:open-github-item", { detail: selection }),
  );
}
