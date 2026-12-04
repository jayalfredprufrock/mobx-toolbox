/**
 * Type-level tests for `nested`: the field reads as the model, the payload stays the payload
 * everywhere data goes in or out, and a payload the model cannot be built from is rejected.
 */
import * as T from "typebox";
import { makeModel } from "./make-model";
import { DiscriminatedUnion } from "../util/union-schema";
import type { DotPath } from "../table/table.types";

const UserSchema = T.Object({ id: T.Number(), name: T.String() });
const SummarySchema = T.Object({ id: T.Number() });
const PostSchema = T.Object({
  id: T.Number(),
  author: UserSchema,
  editor: T.Optional(T.Union([UserSchema, T.Null()])),
  tags: T.Array(UserSchema),
});

class User extends makeModel(UserSchema, { keys: ["id"] }) {
  get shout() {
    return this.name.toUpperCase();
  }
}
class Post extends makeModel(PostSchema, {
  keys: ["id"],
  nested: { author: User, editor: User, tags: User },
}) {}

declare const post: Post;

// The field reads as the model — subclass members included.
const author: User = post.author;
const shout: string = post.author.shout;
const editor: User | null | undefined = post.editor;
// @ts-expect-error — optional and nullable survive the swap
const editorStrict: User = post.editor;
const tags: User[] = post.tags;

// Payloads in and out stay payloads.
post.setData({ id: 1, author: { id: 1, name: "a" }, tags: [] });
const json: { author: { id: number; name: string } } = post.toJSON();
// @ts-expect-error — toJSON gives the payload, not the model
const jsonShout: string = post.toJSON().author.shout;
new Post({ id: 1, author: { id: 1, name: "a" }, tags: [] });

// A nested field is not patchable.
// @ts-expect-error
post.updateData({ author: { id: 1, name: "b" } });
post.updateData({});

// An embedded summary cannot be nested as the full model.
makeModel(T.Object({ id: T.Number(), author: SummarySchema }), {
  keys: ["id"],
  nested: {
    // @ts-expect-error — `{ id }` is not a `User` payload; the error lands on this entry
    author: User,
  },
});
// …but can as a model of its own shape.
const Summary = makeModel(SummarySchema, { keys: ["id"] });
makeModel(T.Object({ id: T.Number(), author: SummarySchema }), {
  keys: ["id"],
  nested: { author: Summary },
});

// A model that nests nothing is unchanged.
const Plain = makeModel(UserSchema, { keys: ["id"] });
const plainName: string = new Plain({ id: 1, name: "a" }).name;

// Unions: the variant's nested field is the model once narrowed; toJSON stays the payload.
const ThingSchema = DiscriminatedUnion("kind", [
  T.Object({ kind: T.Literal("a"), id: T.Number(), owner: UserSchema }),
  T.Object({ kind: T.Literal("b"), id: T.Number() }),
]);
class Thing extends makeModel(ThingSchema, { keys: ["id"], nested: { owner: User } }) {}
declare const thing: Thing;
const owner: User | undefined = thing.as("a")?.owner;
switch (thing.variant.kind) {
  case "a": {
    const o: User = thing.variant.owner;
    void o;
  }
}
const thingJson = thing.as("a")?.toJSON();
// @ts-expect-error — payload, not model
void thingJson?.owner.shout;
// @ts-expect-error — not patchable once narrowed either
thing.as("a")?.updateData({ owner: { id: 1, name: "x" } });

// Table paths reach into the nested model.
const path: DotPath<Post> = "author.name";
const path2: DotPath<Post> = "author.shout";

void [author, shout, editor, editorStrict, tags, json, jsonShout, plainName, owner, path, path2];
