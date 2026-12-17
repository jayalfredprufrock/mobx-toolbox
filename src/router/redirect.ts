import type { MatchState } from "./make-routes";
import type { NavigateOptions, RedirectOptions } from "./types";

export class Redirect {
  /**
   * @internal matched-prefix state, set when the matcher throws this for a
   * `[REDIRECT]` leaf. Used to render the error route if the redirect fails.
   */
  state?: MatchState;
  /** @internal level index of the guard that threw, for depth-aware bubbling */
  depth?: number;

  // the structural shape: a `[REDIRECT]` leaf builds one too, from a target no route tree checked
  constructor(readonly options: RedirectOptions | NavigateOptions<string>) {}
}

export const redirect = (options: NavigateOptions): Redirect => new Redirect(options);
