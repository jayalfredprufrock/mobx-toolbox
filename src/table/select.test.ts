import { describe, expect, test, vi } from "vite-plus/test";
import { autorun, observable, runInAction } from "mobx";
import { lazyArray, lazyPages } from "../lazy/lazy";
import { TableModel } from "./table.model";
import type { RowData } from "./table.types";

type Study = { id: number; status: string };

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// Plain objects made observable, so a row's `status` changing is something `select` can see.
const makeLazy = (initial: Study[]) => {
  let next = initial;
  const calls = { count: 0 };
  const lazy = lazyArray(() => {
    calls.count++;
    return Promise.resolve(next.map((row) => observable(row)));
  });
  return { lazy, calls, respondWith: (rows: Study[]) => (next = rows) };
};

const render = (table: TableModel) => autorun(() => void table.clientFilteredRows.length);
const ids = (table: TableModel) => table.rows.map((row) => (row as Study).id);
const active = (rows: RowData[]) => rows.filter((row) => (row as Study).status === "active");

const studies: Study[] = [
  { id: 1, status: "active" },
  { id: 2, status: "archived" },
  { id: 3, status: "active" },
];

describe("select", () => {
  test("narrows the lazy's rows, while the lazy still describes the request", async () => {
    const { lazy } = makeLazy(studies);
    const table = new TableModel({ data: lazy, select: active });
    const stop = render(table);

    expect(table.loading).toBe(true);
    await tick(10);

    expect(ids(table)).toEqual([1, 3]);
    expect(table.lazy).toBe(lazy);
    expect(table.loading).toBe(false);
    expect(table.error).toBeUndefined();
    stop();
  });

  test("a load that selects nothing is an empty result, not a load", async () => {
    const { lazy } = makeLazy([{ id: 2, status: "archived" }]);
    const table = new TableModel({ data: lazy, select: active });
    const stop = render(table);
    await tick(10);

    expect(table.rows).toEqual([]);
    expect(table.loading).toBe(false);
    stop();
  });

  test("re-runs on a reload, and on a row's field changing", async () => {
    const { lazy, respondWith } = makeLazy(studies);
    const table = new TableModel({ data: lazy, select: active });
    const stop = render(table);
    await tick(10);

    respondWith([...studies, { id: 4, status: "active" }]);
    await lazy.reload();
    expect(ids(table)).toEqual([1, 3, 4]);

    runInAction(() => ((lazy.value![0] as Study).status = "archived"));
    expect(ids(table)).toEqual([3, 4]);
    stop();
  });

  test("setSelect re-narrows, and removing it shows the whole list", async () => {
    const { lazy } = makeLazy(studies);
    const table = new TableModel({ data: lazy, select: active });
    const stop = render(table);
    await tick(10);

    table.setSelect((rows) => rows.filter((row) => (row as Study).status === "archived"));
    expect(ids(table)).toEqual([2]);

    table.setSelect(undefined);
    expect(ids(table)).toEqual([1, 2, 3]);
    stop();
  });

  test("follows a re-pointed lazy", async () => {
    const first = makeLazy(studies);
    const second = makeLazy([
      { id: 7, status: "active" },
      { id: 8, status: "archived" },
    ]);
    const table = new TableModel({ data: first.lazy, select: active });
    const stop = render(table);
    await tick(10);

    table.setData(second.lazy);
    await tick(10);
    expect(ids(table)).toEqual([7]);
    expect(table.lazy).toBe(second.lazy);
    stop();
  });

  test("a new selector with the same result changes nothing downstream", async () => {
    const { lazy } = makeLazy(studies);
    const table = new TableModel({
      data: lazy,
      select: active,
      getRowId: (row) => (row as Study).id,
    });
    const stop = render(table);
    await tick(10);

    table.selectedIds.add(1);
    const rows = table.rows;
    const applied = vi.fn();
    const watch = autorun(() => applied(table.rows));
    applied.mockClear();

    // What an unmemoised inline arrow does on every render.
    for (let i = 0; i < 5; i++) table.setSelect((all) => active(all));

    expect(applied).not.toHaveBeenCalled();
    expect(table.rows).toBe(rows);
    expect([...table.selectedIds]).toEqual([1]);
    watch();
    stop();
  });

  test("throws beside a paged lazy, an array or a getter", () => {
    const pages = lazyPages(() => Promise.resolve({ items: [], hasMore: false }));
    expect(() => new TableModel({ data: pages, select: active })).toThrow(/paged/);
    expect(() => new TableModel({ data: [], select: active })).toThrow(/needs a lazy/);
    expect(() => new TableModel({ data: () => [], select: active })).toThrow(/needs a lazy/);

    const table = new TableModel({ data: makeLazy(studies).lazy, select: active });
    expect(() => table.setData(pages)).toThrow(/paged/);
    expect(() => table.setData([])).toThrow(/needs a lazy/);

    const getter = new TableModel({ data: () => [] });
    expect(() => getter.setSelect(active)).toThrow(/needs a lazy/);
  });
});

describe("rows that rebuild to the same thing", () => {
  test("a getter returning an equal array doesn't re-apply it", () => {
    const source = observable({ rows: [{ id: 1 }, { id: 2 }], unrelated: 0 });
    const table = new TableModel({
      data: () => {
        void source.unrelated;
        return source.rows.filter(() => true);
      },
    });
    const stop = render(table);
    const rows = table.rows;

    runInAction(() => source.unrelated++);
    expect(table.rows).toBe(rows);

    runInAction(() => source.rows.push({ id: 3 }));
    expect(table.rows).toHaveLength(3);
    stop();
  });
});
