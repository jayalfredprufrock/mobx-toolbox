/**
 * Type-level tests for `DotPath`, the column paths a row type allows. Passing `vp check` is the test.
 */
import * as T from "typebox";
import { makeModel } from "../model/make-model";
import { DiscriminatedUnion } from "../util/union-schema";
import type { ColumnsDef, DotPath } from "./table.types";

const SessionSchema = DiscriminatedUnion("kind", [
  T.Object({
    kind: T.Literal("IN_PERSON"),
    id: T.String(),
    location: T.Object({ city: T.String() }),
  }),
  T.Object({ kind: T.Literal("VIRTUAL"), id: T.String(), url: T.String() }),
]);

class Session extends makeModel(SessionSchema, { keys: ["id"] }) {
  get label(): string {
    return this.id;
  }
}

// A union model's `variant` is the instance again, so its paths never end. Typing columns over the
// whole model must still compile.
export const columns: ColumnsDef<Session> = [
  "id",
  "kind",
  "label",
  // a variant's fields are reachable through `variant`
  "variant.location.city",
  { key: "id", title: "ID" },
];

// Shallow paths are still offered and checked.
export const ok: DotPath<{ a: { b: { c: number } } }> = "a.b.c";
// @ts-expect-error not a path
export const bad: DotPath<{ a: { b: { c: number } } }> = "a.x";

type Deep = { a: { b: { c: { d: { e: { f: number } } } } } };
// five segments is the cap…
export const five: DotPath<Deep> = "a.b.c.d.e";
// @ts-expect-error …so a sixth is not offered
export const six: DotPath<Deep> = "a.b.c.d.e.f";

// Methods are not columns; getters are.
// @ts-expect-error a method
export const method: DotPath<Session> = "toJSON";
// @ts-expect-error a method on a nested model
export const nestedMethod: DotPath<Session> = "variant.setData";
export const getter: DotPath<Session> = "label";
// An optional field holding a function is still a function.
// @ts-expect-error an optional callback
export const optionalFn: DotPath<{ a: number; onClick?: () => void }> = "onClick";
