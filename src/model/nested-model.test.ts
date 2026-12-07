import { describe, expect, test } from "vite-plus/test";
import * as T from "typebox";
import { autorun, configure, onBecomeObserved } from "mobx";
import { makeModel } from "./make-model";
import { DiscriminatedUnion } from "../util/union-schema";

configure({ enforceActions: "always" });

const UserSchema = T.Object({ id: T.Number(), name: T.String(), bio: T.Optional(T.String()) });
const TagSchema = T.Object({ label: T.String() });
const PostSchema = T.Object({
  id: T.Number(),
  title: T.String(),
  author: UserSchema,
  editor: T.Union([UserSchema, T.Null()]),
  tags: T.Array(TagSchema),
});

class User extends makeModel(UserSchema, { keys: ["id"] }) {}
class Tag extends makeModel(TagSchema) {}
class Post extends makeModel(PostSchema, {
  keys: ["id"],
  nested: { author: User, editor: User, tags: Tag },
}) {}

const payload = (over: Partial<Record<string, any>> = {}) => ({
  id: 1,
  title: "T",
  author: { id: 9, name: "A" },
  editor: null,
  tags: [{ label: "x" }],
  ...over,
});

describe("nested models", () => {
  test("a nested field reads as its model, shared through the identity map", () => {
    const post = Post.instantiate(payload());
    expect(post.author).toBeInstanceOf(User);
    expect(post.author).toBe(User.peek({ id: 9 }));
    expect(post.editor).toBeNull();
    expect(post.tags[0]).toBeInstanceOf(Tag);
    expect(post.tags[0]!.label).toBe("x");
  });

  test("a reload updates the same nested instance, once", () => {
    const post = Post.instantiate(payload());
    const author = post.author;
    const seen: string[] = [];
    autorun(() => seen.push(post.author.name));
    Post.instantiate(payload({ author: { id: 9, name: "B" } }));
    expect(post.author).toBe(author);
    expect(seen).toEqual(["A", "B"]);
  });

  test("reads outside a reaction are cached", () => {
    const post = Post.instantiate(payload({ id: 2 }));
    expect(post.author).toBe(post.author);
    expect(post.tags).toBe(post.tags);
  });

  test("the nested model's own changes do not re-run the parent's computed", () => {
    const post = Post.instantiate(payload({ id: 3, author: { id: 30, name: "A" } }));
    const tags = post.tags;
    post.author.updateData({ name: "Z" });
    expect(post.tags).toBe(tags);
    expect(post.author.name).toBe("Z");
  });

  test("toJSON emits the embedded shape, current where the nested model knows better", () => {
    const post = Post.instantiate(payload({ id: 4, author: { id: 40, name: "A" } }));
    post.author.updateData({ name: "Edited", bio: "hi" });
    expect(post.toJSON()).toEqual({
      id: 4,
      title: "T",
      author: { id: 40, name: "Edited", bio: "hi" },
      editor: null,
      tags: [{ label: "x" }],
    });
  });

  test("an optional nested field that is absent reads undefined and stays out of toJSON", () => {
    const OptionalPost = makeModel(
      T.Object({
        id: T.Number(),
        author: T.Optional(UserSchema),
        tags: T.Optional(T.Array(TagSchema)),
      }),
      { keys: ["id"], nested: { author: User, tags: Tag } },
    );
    const post = OptionalPost.instantiate({ id: 1 });
    expect(post.author).toBeUndefined();
    expect(post.tags).toBeUndefined();
    expect(post.toJSON()).toEqual({ id: 1 });
    expect("author" in post.toJSON()).toBe(false);

    const seen: unknown[] = [];
    autorun(() => seen.push(post.author?.name));
    OptionalPost.instantiate({ id: 1, author: { id: 80, name: "A" } });
    expect(post.author).toBe(User.peek({ id: 80 }));
    OptionalPost.instantiate({ id: 1 });
    expect(post.author).toBeUndefined();
    expect(seen).toEqual([undefined, "A", undefined]);
    // Dropping the reference leaves the shared user as it was.
    expect(User.peek({ id: 80 })?.name).toBe("A");
  });

  test("updateData refuses a nested field", () => {
    const post = Post.instantiate(payload({ id: 5 }));
    expect(() => post.updateData({ author: { id: 1, name: "x" } } as any)).toThrow(/nested model/);
  });

  test("a misconfigured nested field throws when the class is built", () => {
    expect(() => makeModel(PostSchema, { keys: ["id"], nested: { nope: User } } as any)).toThrow(
      /not a field/,
    );
    expect(() =>
      makeModel(PostSchema, { keys: ["id"], nested: { author: undefined } } as any),
    ).toThrow(/import cycle/);
  });

  test("a union variant's nested field", () => {
    const S = DiscriminatedUnion("kind", [
      T.Object({ kind: T.Literal("a"), id: T.Number(), owner: UserSchema }),
      T.Object({ kind: T.Literal("b"), id: T.Number() }),
    ]);
    class Thing extends makeModel(S, { keys: ["id"], nested: { owner: User } }) {}
    const t = Thing.instantiate({ kind: "a", id: 1, owner: { id: 70, name: "O" } });
    expect(t.as("a")!.owner).toBe(User.peek({ id: 70 }));
    t.setData({ kind: "b", id: 1 });
    expect(t.toJSON()).toEqual({ kind: "b", id: 1 });
  });

  test("the nested model does not keep a subscription back to the parent", () => {
    const VUser = makeModel(T.Object({ id: T.Number(), v: T.Number() }), {
      keys: ["id"],
      versionKey: "v",
    });
    const P = makeModel(
      T.Object({ id: T.Number(), u: T.Object({ id: T.Number(), v: T.Number() }) }),
      {
        keys: ["id"],
        nested: { u: VUser },
      },
    );
    const p = P.instantiate({ id: 1, u: { id: 1, v: 1 } });
    let observed = false;
    onBecomeObserved(p.u, "v", () => (observed = true));
    void p.u;
    expect(observed).toBe(false);
  });
});
