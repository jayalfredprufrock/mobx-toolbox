import { observable, runInAction } from "mobx";
import { describe, expect, test, vi } from "vite-plus/test";
import { TableModel } from "./table.model";

interface Item {
  id: number;
  team: string;
  score: number;
}

const items: Item[] = [
  { id: 1, team: "b", score: 10 },
  { id: 2, team: "a", score: 30 },
  { id: 3, team: "b", score: 20 },
];

const ids = (rows: readonly Item[]) => rows.map((r) => r.id);

describe("initialState", () => {
  test("sort and grouping are in place before anything renders", () => {
    const table = new TableModel<Item>({
      data: items,
      columns: [{ key: "team" }, { key: "score" }],
      initialState: { sorts: [{ key: "score", direction: "desc" }], groupBy: "team" },
    });
    expect(table.groupBy).toBe("team");
    expect(table.groups.map((g) => [g.key, ids(g.rows as Item[])])).toEqual([
      ["a", [2]],
      ["b", [3, 1]],
    ]);
    table.dispose();
  });

  test("does not report the starting arrangement to onStateChange", () => {
    const onStateChange = vi.fn();
    const table = new TableModel<Item>({
      data: items,
      initialState: { sorts: [{ key: "score", direction: "asc" }] },
      onStateChange,
    });
    expect(onStateChange).not.toHaveBeenCalled();
    table.setSort("score", "desc");
    expect(onStateChange).toHaveBeenCalledTimes(1);
    table.dispose();
  });

  test("column state lands on columns that appear after construction", () => {
    const source = observable.box<Item[] | undefined>(undefined);
    const table = new TableModel<Item>({
      data: () => source.get() ?? [],
      initialState: { columns: { score: { hidden: true, pinned: false } } },
    });
    runInAction(() => source.set(items));
    expect(table.column("score")?.hidden).toBe(true);
    table.dispose();
  });

  test("is a starting point: the user's next change wins", () => {
    const table = new TableModel<Item>({
      data: items,
      initialState: { sorts: [{ key: "score", direction: "asc" }] },
    });
    table.setSort("score", "desc");
    expect(ids(table.displayRows as Item[])).toEqual([2, 3, 1]);
    table.dispose();
  });
});
