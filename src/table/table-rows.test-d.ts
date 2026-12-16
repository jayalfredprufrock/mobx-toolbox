import { expectTypeOf, test } from "vite-plus/test";
import { lazyArray, lazyPages } from "../lazy/lazy";
import { useTableContext } from "./table.context";
import { TableModel } from "./table.model";
import type { RowData } from "./table.types";
import { useTable } from "./use-table";

interface Person {
  id: number;
  name: string;
}
const people: Person[] = [];

test("useTable infers the row type from every shape of data", () => {
  expectTypeOf(useTable({ data: people })).toEqualTypeOf<TableModel<Person>>();
  expectTypeOf(useTable({ data: () => people })).toEqualTypeOf<TableModel<Person>>();
  expectTypeOf(useTable({ data: lazyArray(async () => people) })).toEqualTypeOf<
    TableModel<Person>
  >();
  expectTypeOf(
    useTable({ data: lazyPages(async () => ({ items: people, hasMore: false })) }),
  ).toEqualTypeOf<TableModel<Person>>();
});

test("useTable infers from the columns when there is no data yet", () => {
  const table = useTable({ columns: [{ key: "name", value: (p: Person) => p.name }] });
  expectTypeOf(table).toEqualTypeOf<TableModel<Person>>();
});

test("with nothing to infer from, rows are untyped as before", () => {
  expectTypeOf(useTable()).toEqualTypeOf<TableModel<RowData>>();
  expectTypeOf(useTableContext().selectedRows).toEqualTypeOf<any[]>();
});

test("rows read back typed", () => {
  const table = useTable({ data: people });
  expectTypeOf(table.selectedRows).toEqualTypeOf<Person[]>();
  expectTypeOf(table.displayRows).toEqualTypeOf<Person[]>();
  expectTypeOf(useTableContext<Person>().selectedRows).toEqualTypeOf<Person[]>();
});

test("data going in is checked; a row being looked up is not", () => {
  const table = useTable({ data: people });
  // @ts-expect-error — not a Person
  table.appendRows([{ id: 1 }]);
  // A row from <Table.Body>'s untyped render-prop is accepted as-is.
  const fromBody: RowData = {};
  table.toggleRow(fromBody);
});

test("a typed table goes anywhere a bare TableModel is expected", () => {
  const take = (_: TableModel) => {};
  take(useTable({ data: people }));
});
