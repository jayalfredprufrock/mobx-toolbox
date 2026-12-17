import { observer } from "mobx-react-lite";
import React, { useCallback } from "react";
import type { LinkTo, NavigateOptions } from "../types";
import { splitTo } from "../util";
import { useRouter } from "./router";

/**
 * The host element's own props, minus the ones the link claims for itself — everything that passes
 * straight through to whatever `C` renders as.
 *
 * Deliberately not called `LinkProps`: these are the *element's* props, not the link's. The link's
 * own are {@link LinkPropsBase}, which is built from these.
 */
type PassthroughProps<C extends React.ElementType> = Omit<
  React.ComponentProps<C>,
  | "ref"
  | "exact"
  | "to"
  | "params"
  | "onClick"
  | "asChild"
  | "replace"
  | "state"
  | "search"
  | "preserveSearch"
>;

export type LinkPropsBase<
  C extends React.ElementType,
  I extends React.ElementType = C,
> = PassthroughProps<C> &
  // `replace`, `state`, `search` and `preserveSearch` — everything
  // `navigate()` takes beyond the destination itself, which `to` carries.
  // Derived rather than restated so a new navigate option reaches links
  // without a second edit.
  Omit<NavigateOptions<string>, "to"> & {
    exact?: boolean;
    ref?: React.Ref<React.ComponentRef<I>>;
    /**
     * Runs before the link navigates, and can cancel it with
     * `preventDefault()`. Declared here rather than inherited from `C` so the
     * signature stays the same whatever element the link renders as.
     */
    onClick?: (event: React.MouseEvent<HTMLElement>) => void;
  };

/**
 * One non-generic signature: `to` is a {@link LinkTo}: a static path, a `{ path, params }` pair or a same-origin `URL`.
 *
 * It used to be two overloads over sibling `to`/`params` props. Keeping the pair inside `to` is what
 * lets a destination be an ordinary value, and what keeps this cheap to check — see `LinkTo`.
 */
export interface LinkComponent<C extends React.ElementType, I extends React.ElementType = C> {
  (props: LinkPropsBase<C, I> & { to: LinkTo }): React.ReactNode;
}

// final thing to do is make sure refs still work in React 19

// this smooths over some of the awkwardness when extending this component
export const makeLinkComponent = <C extends React.ElementType, I extends React.ElementType = C>(
  C: C,
  baseProps?: Partial<PassthroughProps<C>> & {
    as?: I;
    onClick?: (event: React.MouseEvent<HTMLElement>) => void;
  },
) => {
  return observer(
    ({ to, exact, replace, state, search, preserveSearch, children, ...props }: any) => {
      const router = useRouter();
      const mergedProps = { ...baseProps, ...props };

      // the href carries `search`/`preserveSearch` too, so a cmd-click opens
      // the URL a plain click would have navigated to rather than a bare
      // pathname. `replace` and `state` have no equivalent — a new tab starts
      // its own history — and are dropped from it.
      if (props.role !== "link") {
        mergedProps.href = router.resolveHref({
          to,
          search,
          preserveSearch,
        });
      }

      // `any`: this file is compiled inside the consumer's program too, where `RoutePath` is their
      // union and a plain `string` is not one of its members
      if (
        to instanceof URL
          ? router.doesUrlMatch(to, exact)
          : router.doesPathMatch(splitTo(to).path as any, exact)
      ) {
        mergedProps["aria-current"] = "page";
      }

      const onClick = props.onClick ?? baseProps?.onClick;
      const hasHref = mergedProps.href !== undefined;

      mergedProps.onClick = useCallback(
        (event: React.MouseEvent<HTMLElement>) => {
          // a disabled link is inert: no navigation, no href, and no handler
          // — the same as a native disabled control
          if (props.disabled) {
            event.preventDefault();
            return;
          }

          // the caller's handler runs first and owns the decision: calling
          // preventDefault() cancels the navigation, and the href with it,
          // which is what a "confirm before leaving" handler wants
          onClick?.(event);
          if (event.defaultPrevented) return;

          // Let the browser have the ones it does better: cmd/ctrl-click opens
          // a new tab, shift a new window, alt downloads, middle-click a
          // background tab. The href is already correct, so the only thing
          // that broke these was cancelling the event. Only worth deferring to
          // when there is an href to follow — a link rendered as a button (or
          // with role="link") has none, so a modifier-click there navigates in
          // place rather than doing nothing at all.
          if (hasHref && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) {
            return;
          }

          // `button` is 0 for a primary click and for a keyboard-activated
          // one; a middle-click arrives as button 1 where it reaches click at
          // all (most browsers route it to auxclick, which is left untouched)
          if (hasHref && event.button !== 0) {
            return;
          }

          event.preventDefault();
          // a link click is fire-and-forget; the promise is for callers who
          // want to sequence work after the navigation lands
          void router.navigate({
            to,
            replace,
            state,
            search,
            preserveSearch,
          });
        },
        [router, to, replace, state, search, preserveSearch, props.disabled, onClick, hasHref],
      );

      return React.createElement(C, mergedProps, children);
    },
  ) as LinkComponent<C, I>;
};

//export const Link = makeLinkComponent('a');
