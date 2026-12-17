import { PAGE, REDIRECT } from "./symbols";
import type { Component, LazyComponent, Leaf, Obj, Page, Redirector } from "./types";

/**
 * Substitute a path pattern's `:params`. Throws when one has no value —
 * the right default for `navigate()` and `href`, where an unresolved path
 * is a bug rather than a state to render.
 *
 * Use {@link tryResolvePath} for a path you did not construct — resolving a
 * `level.pattern` against params that may not reach that deep, say.
 */
export const resolvePath = (to: string, params?: Obj): string => {
  return to.replaceAll(/:[^/]*/g, (segment) => {
    const value = params?.[segment.slice(1)];
    if (!value)
      throw new Error(`Unable to resolve route '${to}'. Parameter '${segment}' not specified.`);
    return value;
  });
};

/**
 * @internal The two spellings of a destination, as one: a bare string is a
 * path with no params.
 */
export const splitTo = (
  to: string | { path: string; params?: Obj<string> },
): { path: string; params?: Obj<string> } => (typeof to === "string" ? { path: to } : to);

/**
 * @internal A `URL` destination as an app location: its `pathname` and query.
 * The hash is dropped — string targets have no way to carry one either.
 *
 * Throws on a URL from another origin: it names a different site, which a
 * router can't navigate to, and a `?redirect=` value is attacker-controlled.
 * Without a `location` (SSR, a non-DOM test) there is no app origin to
 * compare against, and nothing for an open redirect to escape from.
 */
export const resolveUrl = (url: URL): { pathname: string; searchParams: URLSearchParams } => {
  const origin = globalThis.location?.origin;
  if (origin !== undefined && url.origin !== origin) {
    throw new Error(
      `Unable to navigate to '${url.href}': its origin is not this app's (${origin}). ` +
        "Check an untrusted URL's origin before navigating, and use a plain anchor for an external link.",
    );
  }
  // copied: merging `search` into it must not change the caller's URL
  return { pathname: url.pathname, searchParams: new URLSearchParams(url.searchParams) };
};

/**
 * {@link resolvePath} without the throw: `undefined` when any `:param` has
 * no value. The idiom for "link it if we can address it, otherwise render
 * it as plain text".
 */
export const tryResolvePath = (to: string, params?: Obj): string | undefined => {
  let resolved = true;
  const path = to.replaceAll(/:[^/]*/g, (segment) => {
    const value = params?.[segment.slice(1)];
    if (!value) {
      resolved = false;
      return segment;
    }
    return value;
  });
  return resolved ? path : undefined;
};

export const isComponent = (data: any): data is Component => {
  if (!data) return false;
  return (
    typeof data === "function" ||
    (typeof data === "object" && data["$$typeof"] === Symbol.for("react.memo"))
  );
};

export const isPage = (data: any): data is Page => {
  if (typeof data !== "object") return false;
  const symbols = Object.getOwnPropertySymbols(data);
  return symbols.includes(PAGE);
};

export const isRedirect = (data: any): data is Redirector => {
  if (typeof data !== "object") return false;
  const symbols = Object.getOwnPropertySymbols(data);
  return symbols.includes(REDIRECT);
};

export const isLeaf = (data: any): data is Leaf => {
  return isComponent(data) || isPage(data) || isRedirect(data);
};

export const isLazyComponent = (data: any): data is LazyComponent => {
  return typeof data === "function" && data.toString().startsWith("() => import(");
};
