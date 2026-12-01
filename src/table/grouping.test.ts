import { describe, expect, test, vi } from "vite-plus/test";
import { TableModel } from "./table.model";
import type { RowData, TableGroup } from "./table.types";

interface Session {
  id: number;
  day: string;
  time: number;
  host: string;
}

// days deliberately out of order, so grouping has to sort them
const sessions: Session[] = [
  { id: 1, day: "2026-12-01", time: 9, host: "b" },
  { id: 2, day: "2026-11-30", time: 13, host: "a" },
  { id: 3, day: "2026-12-01", time: 11, host: "a" },
  { id: 4, day: "2026-11-30", time: 9, host: "c" },
  { id: 5, day: "2026-12-03", time: 10, host: "a" },
];

const makeTable = (
  rows: RowData[] = sessions,
  config: Partial<ConstructorParameters<typeof TableModel>[0]> = {},
): TableModel => {
  const table = new TableModel({
    data: rows,
    columns: ["day", "time", "host"],
    rowHeight: 40,
    groupHeaderHeight: 20,
    rowOverscan: 0,
    ...config,
  });
  table.setWidth(600);
  table.setHeight(200);
  return table;
};

const ids = (rows: readonly RowData[]) => rows.map((r) => (r as Session).id);
const shape = (groups: TableGroup[]) => groups.map((g) => [g.key, g.start, ids(g.rows)]);

describe("grouping", () => {
  test("ungrouped by default: no groups, no header geometry", () => {
    const table = makeTable();
    expect(table.groupBy).toBeUndefined();
    expect(table.groups).toEqual([]);
    expect(table.virtualHeight).toBe(200);
    expect(table.ariaRowIndex(0)).toBe(2);
  });

  test("groups by key, sorting groups first and keeping source order within", () => {
    const table = makeTable();
    table.setGroupBy("day");
    expect(shape(table.groups)).toEqual([
      ["2026-11-30", 0, [2, 4]],
      ["2026-12-01", 2, [1, 3]],
      ["2026-12-03", 4, [5]],
    ]);
  });

  test("sorts order rows within each group", () => {
    const table = makeTable();
    table.setGroupBy("day");
    table.setSort("time", "asc");
    expect(ids(table.displayRows)).toEqual([4, 2, 1, 3, 5]);
  });

  test("a sort on the group column sets the group order and the order within", () => {
    const table = makeTable(sessions, {
      columns: [
        "time",
        {
          key: "at",
          value: (s: Session) => `${s.day}:${String(s.time).padStart(2, "0")}`,
          groupKey: (v: string) => v.slice(0, 10),
        },
      ],
    });
    table.setGroupBy("at");
    table.setSort("at", "desc");
    expect(table.groups.map((g) => g.key)).toEqual(["2026-12-03", "2026-12-01", "2026-11-30"]);
    expect(ids(table.displayRows)).toEqual([5, 3, 1, 2, 4]);
  });

  test("groupKey buckets values and is called once per row when sorting", () => {
    const groupKey = vi.fn((time: number) => (time < 12 ? "am" : "pm"));
    const table = makeTable(sessions, { columns: [{ key: "time", groupKey }] });
    table.setGroupBy("time");
    expect(shape(table.groups)).toEqual([
      ["am", 0, [1, 3, 4, 5]],
      ["pm", 4, [2]],
    ]);
    // one sort pass plus one grouping pass — never per comparison
    expect(groupKey).toHaveBeenCalledTimes(sessions.length * 2);
  });

  test("filtering regroups; headers are never rows", () => {
    const table = makeTable();
    table.setGroupBy("day");
    table.searchFilter.setText("2026-12-01");
    expect(shape(table.groups)).toEqual([["2026-12-01", 0, [1, 3]]]);
    table.searchFilter.setText("");
    table.selectAllRows();
    expect(table.selectedRows).toHaveLength(5);
    expect(table.exportData({ rows: "filtered" }).rows).toHaveLength(5);
  });

  test("an unknown column key is inert", () => {
    const table = makeTable();
    table.setGroupBy("nope");
    expect(table.groups).toEqual([]);
    expect(ids(table.displayRows)).toEqual([1, 2, 3, 4, 5]);
  });

  test("groupStartingAt marks only each group's first row", () => {
    const table = makeTable();
    table.setGroupBy("day");
    const starts = table.displayRows.map((r) => table.groupStartingAt(r)?.key);
    expect(starts).toEqual(["2026-11-30", undefined, "2026-12-01", undefined, "2026-12-03"]);
    table.setGroupBy();
    expect(table.groupStartingAt(table.displayRows[0]!)).toBeUndefined();
  });

  test("aria indexes count the header rows", () => {
    const table = makeTable();
    table.setGroupBy("day");
    // header(1) g0(2) r0(3) r1(4) g1(5) r2(6) r3(7) g2(8) r4(9)
    expect(table.ariaRowIndex(0, true)).toBe(2);
    expect([0, 1, 2, 3, 4].map((i) => table.ariaRowIndex(i))).toEqual([3, 4, 6, 7, 9]);
    expect(table.ariaRowIndex(2, true)).toBe(5);
    expect(table.ariaRowCount).toBe(9);
  });
});

describe("grouping geometry", () => {
  // rows 40, headers 20 — groups start at 0, 2, 4
  test("virtualHeight and blockOffset include the headers", () => {
    const table = makeTable();
    table.setGroupBy("day");
    expect(table.virtualHeight).toBe(5 * 40 + 3 * 20);
    expect(table.blockOffset(0)).toBe(0); // its own header is inside its block
    expect(table.blockOffset(1)).toBe(60);
    expect(table.blockOffset(2)).toBe(100);
    expect(table.blockOffset(3)).toBe(160);
    expect(table.blockOffset(4)).toBe(200);
  });

  test("the window maps offsets inside a header to the row below it", () => {
    const table = makeTable();
    table.setGroupBy("day");
    table.setHeight(10);
    const at = (y: number) => {
      table.setScroll(0, y);
      return table.firstRenderedIndex;
    };
    expect(at(0)).toBe(0);
    expect(at(59)).toBe(0);
    expect(at(60)).toBe(1);
    expect(at(100)).toBe(2); // group 2's header
    expect(at(119)).toBe(2);
    expect(at(159)).toBe(2);
    expect(at(160)).toBe(3);
    expect(at(205)).toBe(4);
  });

  test("headers and expansion panels compose", () => {
    const table = makeTable(sessions, { expansionHeight: 100 });
    table.setGroupBy("day");
    table.toggleRowExpanded(table.displayRows[2]!); // also a group start
    expect(table.virtualHeight).toBe(5 * 40 + 3 * 20 + 100);
    expect(table.blockOffset(3)).toBe(100 + 20 + 40 + 100);
    table.setHeight(10);
    table.setScroll(0, 250); // inside row 2's panel
    expect(table.firstRenderedIndex).toBe(2);
  });

  test("scrollToRow bottom-aligns the whole block", () => {
    const table = makeTable();
    table.setGroupBy("day");
    table.setHeight(50);
    table.scrollToRow(table.displayRows[2]!, "bottom");
    expect(table.scrollRequest).toEqual({ y: 100 + 20 + 40 - 50 });
  });
});

describe("grouping state and query", () => {
  test("round-trips through getState/applyState; empty string ungroups", () => {
    const table = makeTable();
    table.setGroupBy("day");
    const state = table.getState();
    expect(state.groupBy).toBe("day");

    const other = makeTable();
    other.applyState(state);
    expect(other.groupBy).toBe("day");
    other.applyState({ groupBy: "" });
    expect(other.groupBy).toBeUndefined();
    other.applyState({ search: "x" }); // absent leaves it alone
    other.setGroupBy("host");
    other.applyState({ search: "" });
    expect(other.groupBy).toBe("host");
  });

  test("onStateChange fires on regroup", () => {
    const onStateChange = vi.fn();
    const table = makeTable(sessions, { onStateChange });
    table.setGroupBy("day");
    expect(onStateChange.mock.lastCall?.[0]).toMatchObject({ groupBy: "day" });
  });

  test("manual sort mode: rows are runs in server order and groupBy goes out on the query", () => {
    const table = makeTable(sessions, { sortMode: "manual" });
    expect(table.query.groupBy).toBeUndefined();
    table.setGroupBy("day");
    expect(table.query.groupBy).toBe("day");
    // not reordered: a recurring key starts a new run
    expect(table.groups.map((g) => g.key)).toEqual([
      "2026-12-01",
      "2026-11-30",
      "2026-12-01",
      "2026-11-30",
      "2026-12-03",
    ]);
  });

  test("auto sort mode keeps groupBy off the query", () => {
    const table = makeTable();
    table.setGroupBy("day");
    expect(table.query.groupBy).toBeUndefined();
  });
});
