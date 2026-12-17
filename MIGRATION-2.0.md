# Upgrade prompt: mobx-toolbox 2.0 — router destinations are one value, `to`

Hand this file to a coding agent working in your repository. It covers the one breaking change in
`@jayalfredprufrock/mobx-toolbox` 2.0: in the router, a destination's `params` move inside `to`.
Almost every occurrence is a compile error after upgrading; the one that is not is marked ⚠️.

Not on the latest 1.x yet? Work through `MIGRATION.md` first — it covers 1.0 and the changes that
shipped during 1.x.

---

## How to work through this

1. Upgrade, then run the type checker. Every link, `navigate()`, `resolveHref()`, `open()` and
   `redirect()` that passes `params` beside `to` fails to compile.
2. Rewrite each one as shown below. It is mechanical — don't restructure anything while doing it.
3. Check every `[REDIRECT]` by hand (⚠️ below); the compiler does not catch those.
4. Only then look at _Code that can now be deleted_, and propose those changes rather than applying
   them unasked.

---

## The change — `to` is a `LinkTo`; `params` moves inside it

A destination used to be two sibling fields, `to`
and `params`. It is now one value, `to`, typed `LinkTo`: a static path as a bare string, or a
`{ path, params }` pair for a path with `:params`. That holds everywhere a `to` goes — link
components, `navigate()`, `resolveHref()`, `open()`, `redirect()` and `[REDIRECT]` options.

```tsx
// before
<Link to="/users/:id" params={{ id }}>Profile</Link>
router.navigate({ to: "/users/:id", params: { id }, replace: true });
throw redirect({ to: "/org/:orgId", params: { orgId } });
[REDIRECT]: (route) => ({ to: "/org/:orgId/overview", params: { orgId: route.params.orgId } }),

// after
<Link to={{ path: "/users/:id", params: { id } }}>Profile</Link>
router.navigate({ to: { path: "/users/:id", params: { id } }, replace: true });
throw redirect({ to: { path: "/org/:orgId", params: { orgId } } });
[REDIRECT]: (route) => ({ to: { path: "/org/:orgId/overview", params: { orgId: route.params.orgId } } }),
```

Static destinations are unchanged: `to="/login"`, `navigate({ to: "/login" })`.

Find every one: search for `params=` on link components and `params:` beside a `to:`. A leftover
`params` beside `to` is a compile error on links, `navigate()`, `resolveHref()`, `open()` and
`redirect()`.

⚠️ **A `[REDIRECT]` function that still returns `{ to, params }` compiles.** `[REDIRECT]` targets
are checked structurally, not against the route tree, and the stale `params` slips through as an
extra property. It fails at runtime instead — the navigation renders the nearest `[ERROR]` with
`type: "REDIRECT"` ("Parameter ':x' not specified"). Check each `[REDIRECT]` by hand. The object
form (`[REDIRECT]: { to, params }`) is caught when `makeRoutes()` runs.

## What else stops compiling

- **`to: x as RoutePath`, or any `to` typed as several routes.** It used to skip the params check
  and throw at runtime for a dynamic route. A string `to` must now be a static path. Type the value
  as `LinkTo` and build it where the params are known.
- **Type arguments.** `HrefOptions<P>` / `NavigateOptions<P>` still take a path union, but it now
  defaults to `RoutePath` (was `string`) and narrows `to` rather than deriving a `params` field.
  With no argument they mean "any route", not "any string". `Redirect` is no longer generic — drop
  its type argument.
- **`WithToAndParams`** is gone. Use `LinkTo`.
- **Wrapper components with their own `to` + `params` props**, or a generic `P extends RoutePath`.
  Replace both props with one `to: LinkTo` and pass it straight through. A wrapper taking the link's
  whole prop set is `LinkPropsBase<"a"> & { to: LinkTo }`.

## Without a `MobxRouter` augmentation

Any string is now accepted as `to` — including one with
`:params` and nothing to fill them, which used to be a type error and is now only the runtime one.

---

## Why

A destination is an ordinary value. It can sit in an array, a prop or menu
data and be handed to a link or the router without a cast, still checked against its own route.
Link components have one signature instead of two overloads, so a mistake reports its cause
("Property 'params' is missing…") instead of "No overload matches this call".

---

## Code that can now be deleted (propose first)

- `navigate({ to, params } as any)`, `to={x as any}` and similar casts whose only job was passing a
  stored route target through — type the target as `LinkTo` and drop the cast.
- Props shaped `{ onClick: () => router.navigate(…) }` that only navigate — a `to: LinkTo` rendered
  as a link gives a real `href` (cmd-click, copy link) instead.
- `to: x as LinkTo` (or `as RoutePath`) casts of a concrete URL, typically a login `?redirect=`
  value. Since 2.x a `URL` is a destination: `new URL(x, location.origin)`, with an origin check
  and fallback because the value is untrusted (see the router README, "A concrete address").
  While there, consider storing `pathname + search` in `?redirect=` so the user's query survives
  login. A cast string with a `?` in it was a pathname containing `?`.
