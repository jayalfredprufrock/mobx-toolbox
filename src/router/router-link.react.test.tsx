// @vitest-environment happy-dom
import { createHashHistory, createMemoryHistory, type History, type MemoryHistory } from "history";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { makeLinkComponent } from "./components/link";
import { routerContext } from "./components/router";
import { makeRoutes } from "./make-routes";
import { RouterStore } from "./router.store";

const PageA = () => null;

const routes = makeRoutes()({
  index: PageA,
  about: PageA,
  users: {
    index: PageA,
    $id: PageA,
  },
});

const containers: HTMLElement[] = [];

afterEach(() => {
  for (const c of containers.splice(0)) c.remove();
});

const Link = makeLinkComponent("a");

// A prop the element type doesn't declare (`disabled` on an anchor) has to
// come in untyped here.
const LooseLink = Link as React.FC<any>;

const mount = async <H extends History = MemoryHistory>(
  node: (router: RouterStore) => React.ReactNode,
  initialPath = "/",
  history: H = createMemoryHistory({ initialEntries: [initialPath] }) as History as H,
) => {
  const router = new RouterStore({ history });
  await router.initialize(routes);

  const container = document.createElement("div");
  document.body.appendChild(container);
  containers.push(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<routerContext.Provider value={router}>{node(router)}</routerContext.Provider>);
  });

  const anchor = container.querySelector("a") as HTMLAnchorElement;
  return { router, history, container, anchor };
};

/** Dispatch a click the way a browser would, and report whether it was cancelled. */
const click = async (el: Element, init: MouseEventInit = {}) => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  await act(async () => {
    el.dispatchEvent(event);
  });
  return event;
};

describe("makeLinkComponent", () => {
  test("sets href and navigates on a plain click", async () => {
    const { anchor, history } = await mount(() => <Link to="/about">About</Link>);
    expect(anchor.getAttribute("href")).toBe("/about");

    const event = await click(anchor);
    expect(event.defaultPrevented).toBe(true);
    expect(history.location.pathname).toBe("/about");
  });

  // the href is what the browser follows on a cmd-click, so it has to be in
  // the history's own URL format — under a hash history, `#/about`
  test("formats the href for the history in use", async () => {
    const { anchor } = await mount(
      () => (
        <Link to="/about" search={{ q: "a" }}>
          About
        </Link>
      ),
      "/",
      createHashHistory(),
    );
    expect(anchor.getAttribute("href")).toBe("#/about?q=a");
  });

  test("resolves :params into href", async () => {
    const { anchor, history } = await mount(() => (
      <LooseLink to={{ path: "/users/:id", params: { id: "42" } }}>User</LooseLink>
    ));
    expect(anchor.getAttribute("href")).toBe("/users/42");

    await click(anchor);
    expect(history.location.pathname).toBe("/users/42");
  });

  test("replaces the history entry with `replace`", async () => {
    const { anchor, history } = await mount(() => (
      <LooseLink to="/about" replace>
        About
      </LooseLink>
    ));

    await click(anchor);
    expect(history.location.pathname).toBe("/about");
    // memory history starts at one entry; replacing keeps the count
    expect(history.index).toBe(0);
    // and the prop never reaches the DOM
    expect(anchor.hasAttribute("replace")).toBe(false);
  });

  test("passes `state` through to history", async () => {
    const { anchor, history } = await mount(() => (
      <LooseLink to="/about" state={{ from: "nav" }}>
        About
      </LooseLink>
    ));

    await click(anchor);
    expect(history.location.state).toEqual({ from: "nav" });
  });

  test("puts `search` on both the href and the navigation", async () => {
    const { anchor, history } = await mount(() => (
      <LooseLink to="/about" search={{ q: "hello" }}>
        About
      </LooseLink>
    ));
    expect(anchor.getAttribute("href")).toBe("/about?q=hello");

    await click(anchor);
    expect(history.location.search).toBe("?q=hello");
  });

  test("`preserveSearch` merges the current query into the href too", async () => {
    const { anchor, history } = await mount(
      () => (
        <LooseLink to="/about" search={{ q: "hello" }} preserveSearch>
          About
        </LooseLink>
      ),
      "/?tab=one",
    );
    expect(anchor.getAttribute("href")).toBe("/about?q=hello&tab=one");

    await click(anchor);
    expect(history.location.search).toBe("?q=hello&tab=one");
  });

  // a destination is an ordinary value: it can be built elsewhere and handed to `to`
  test("takes a stored { path, params } destination", async () => {
    const target = { path: "/users/:id", params: { id: "7" } };
    const { anchor, history } = await mount(() => (
      <Link to={target} search={{ tab: "a" }}>
        User
      </Link>
    ));
    expect(anchor.getAttribute("href")).toBe("/users/7?tab=a");

    await click(anchor);
    expect(history.location.pathname).toBe("/users/7");
    expect(history.location.search).toBe("?tab=a");
  });

  test("a { path, params } destination is active by its pattern", async () => {
    const { anchor } = await mount(
      () => <Link to={{ path: "/users/:id", params: { id: "7" } }}>User</Link>,
      "/users/7",
    );
    expect(anchor.getAttribute("aria-current")).toBe("page");
  });

  test("sets aria-current on the active path", async () => {
    const { anchor } = await mount(() => <Link to="/about">About</Link>, "/about");
    expect(anchor.getAttribute("aria-current")).toBe("page");
  });

  // The point of the whole exercise: the href is already correct, so the
  // browser opens the new tab/window itself as long as we don't cancel.
  for (const [name, init] of [
    ["cmd-click", { metaKey: true }],
    ["ctrl-click", { ctrlKey: true }],
    ["shift-click", { shiftKey: true }],
    ["alt-click", { altKey: true }],
    ["middle-click", { button: 1 }],
  ] as const) {
    test(`${name} leaves the event alone and does not navigate in place`, async () => {
      const { anchor, history } = await mount(() => <Link to="/about">About</Link>);

      const event = await click(anchor, init);
      expect(event.defaultPrevented).toBe(false);
      expect(history.location.pathname).toBe("/");
    });
  }

  test("a modifier click still navigates when there is no href to follow", async () => {
    // role="link" suppresses href — the browser has nothing to open, so
    // deferring to it would make the click do nothing at all
    const { anchor, history } = await mount(() => (
      <Link to="/about" role="link">
        About
      </Link>
    ));
    expect(anchor.getAttribute("href")).toBeNull();

    await click(anchor, { metaKey: true });
    expect(history.location.pathname).toBe("/about");
  });

  test("chains the caller's onClick instead of replacing it", async () => {
    const seen: string[] = [];
    const { anchor, history } = await mount(() => (
      <Link to="/about" onClick={() => seen.push("caller")}>
        About
      </Link>
    ));

    await click(anchor);
    expect(seen).toEqual(["caller"]);
    expect(history.location.pathname).toBe("/about");
  });

  test("a caller's preventDefault cancels the navigation", async () => {
    const { anchor, history } = await mount(() => (
      <Link to="/about" onClick={(e) => e.preventDefault()}>
        About
      </Link>
    ));

    const event = await click(anchor);
    expect(event.defaultPrevented).toBe(true);
    expect(history.location.pathname).toBe("/");
  });

  test("chains an onClick passed as a base prop", async () => {
    const seen: string[] = [];
    const BaseLink = makeLinkComponent("a", { onClick: () => seen.push("base") });
    const { anchor, history } = await mount(() => <BaseLink to="/about">About</BaseLink>);

    await click(anchor);
    expect(seen).toEqual(["base"]);
    expect(history.location.pathname).toBe("/about");
  });

  test("a disabled link is inert — no navigation, no href, no handler", async () => {
    const seen: string[] = [];
    const { anchor, history } = await mount(() => (
      <LooseLink to="/about" disabled onClick={() => seen.push("caller")}>
        About
      </LooseLink>
    ));

    const event = await click(anchor);
    expect(event.defaultPrevented).toBe(true);
    expect(history.location.pathname).toBe("/");
    expect(seen).toEqual([]);

    // including under a modifier, which would otherwise open a new tab
    const modified = await click(anchor, { metaKey: true });
    expect(modified.defaultPrevented).toBe(true);
    expect(history.location.pathname).toBe("/");
  });
});

describe("makeLinkComponent with a URL", () => {
  const url = (path: string) => new URL(path, location.origin);

  test("href is the URL's pathname and query", async () => {
    const { anchor } = await mount(() => <Link to={url("/users/7?tab=x#h")}>u</Link>);
    expect(anchor.getAttribute("href")).toBe("/users/7?tab=x");
  });

  test("href goes through the hash history", async () => {
    const { anchor } = await mount(
      () => <Link to={url("/users/7?tab=x")}>u</Link>,
      "/",
      createHashHistory(),
    );
    expect(anchor.getAttribute("href")).toBe("#/users/7?tab=x");
  });

  test("clicking navigates to it", async () => {
    const { anchor, history } = await mount(() => <Link to={url("/users/7?tab=x")}>u</Link>);
    await click(anchor);
    expect(history.location.pathname).toBe("/users/7");
    expect(history.location.search).toBe("?tab=x");
  });

  test("aria-current compares the concrete pathname", async () => {
    const active = await mount(() => <Link to={url("/users/7")}>u</Link>, "/users/7");
    expect(active.anchor.getAttribute("aria-current")).toBe("page");
    const other = await mount(() => <Link to={url("/users/8")}>u</Link>, "/users/7");
    expect(other.anchor.getAttribute("aria-current")).toBeNull();
    const prefix = await mount(() => <Link to={url("/users/")}>u</Link>, "/users/7");
    expect(prefix.anchor.getAttribute("aria-current")).toBe("page");
    const exact = await mount(
      () => (
        <Link to={url("/users")} exact>
          u
        </Link>
      ),
      "/users/7",
    );
    expect(exact.anchor.getAttribute("aria-current")).toBeNull();
  });

  test("a ':' in the URL is literal, not a param", async () => {
    const { anchor } = await mount(() => <Link to={url("/users/:x")}>u</Link>, "/users/7");
    expect(anchor.getAttribute("aria-current")).toBeNull();
  });

  test("a cross-origin URL throws during render", async () => {
    const error = console.error;
    console.error = () => {};
    try {
      await expect(
        mount(() => <Link to={new URL("https://evil.test/users/7")}>u</Link>),
      ).rejects.toThrow("origin is not this app's");
    } finally {
      console.error = error;
    }
  });
});
