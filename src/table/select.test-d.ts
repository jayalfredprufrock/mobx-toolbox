import { expectTypeOf, test } from "vite-plus/test";
import { lazyArray, lazyPages } from "../lazy/lazy";
import type { UseTableConfig } from "./table.types";

type Row = { id: number; status: string };
const list = lazyArray<Row>(() => Promise.resolve([]));
const pages = lazyPages<Row>(() => Promise.resolve({ items: [], hasMore: false }));
const select = (rows: Row[]) => rows.filter((row) => row.status === "active");

test("select goes with a whole-list lazy, and nothing else", () => {
  expectTypeOf({ data: list, select }).toExtend<UseTableConfig<Row>>();
  expectTypeOf({ data: list }).toExtend<UseTableConfig<Row>>();
  expectTypeOf({ data: pages }).toExtend<UseTableConfig<Row>>();

  expectTypeOf({ data: pages, select }).not.toExtend<UseTableConfig<Row>>();
  expectTypeOf({ data: [] as Row[], select }).not.toExtend<UseTableConfig<Row>>();
  expectTypeOf({ data: () => [] as Row[], select }).not.toExtend<UseTableConfig<Row>>();
  expectTypeOf({ select }).not.toExtend<UseTableConfig<Row>>();
});

test("a lazy with select still takes no status props", () => {
  expectTypeOf({ data: list, select, loading: true }).not.toExtend<UseTableConfig<Row>>();
  expectTypeOf({ data: list, select, error: new Error() }).not.toExtend<UseTableConfig<Row>>();
});
