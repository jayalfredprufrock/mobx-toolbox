import { action, computed, makeObservable, observable, observableRef } from "mobx";
import type { Facet, FilterCondition, SetFilterValue } from "../filter/filter.types";
// Two pure functions, imported from the module rather than the `../filter` barrel so no filter class
// is ever reachable from `src/table/index.ts`. `facetValues` in particular *must* be the same
// function `SetFilter.matches` uses, or the facet list would offer a value that selects no rows.
import { SetFilter } from "../filter/set-filter.model";
import { BLANK, facetValues } from "../filter/util";
import type { TableModel } from "./table.model";
import type {
  BaseColumnDef,
  ColumnConfig,
  ColumnMeta,
  ColumnPin,
  ColumnConfigPatch,
  ColumnDef,
  ColumnFilter,
  FilterMode,
  RowData,
  SortDirection,
} from "./table.types";
import { compareValues, getPath, titleCase } from "./util";

const DEFAULT_MIN_WIDTH = 120;

/**
 * Width a selection column gets when its def doesn't set one: room for a checkbox and its padding.
 * A flex share would hand a fixed-size control a fraction of the table.
 */
export const SELECTION_COLUMN_WIDTH = 44;

/** Key assigned to a selection column when its def doesn't supply one. */
export const SELECTION_COLUMN_KEY = "__selection__";

export class ColumnModel {
  readonly table: TableModel;
  /**
   * The resolved column configuration. An `observableRef` — replaced wholesale by
   * {@link setConfig}, never mutated in place — so every getter over it is genuinely reactive.
   */
  config: ColumnConfig;

  /** Which edge this column is pinned to. Never `undefined` — an unpinned column is `false`. */
  pinned: ColumnPin = false;

  // Hidden columns are excluded from layout/rendering (see TableModel.orderedColumns).
  hidden = false;

  // Manual override (e.g. drag-to-resize). When set the column is treated as fixed at this width
  // in the distribution; normally unset.
  manualWidth: number | undefined = undefined;

  /** Resolved pixel width — distributed across the viewport by the table (see `columnWidths`). */
  get width(): number {
    return this.table.columnWidths.get(this) ?? 0;
  }

  /**
   * Fixed pixel width when the column isn't flexible: a manual override, an explicit number, or
   * {@link SELECTION_COLUMN_WIDTH} for a selection column with no `width` of its own.
   */
  get fixedWidth(): number | undefined {
    if (this.manualWidth !== undefined) return this.manualWidth;
    if (typeof this.config.width === "number") return this.config.width;
    if (this.config.width === undefined && this.selection) return SELECTION_COLUMN_WIDTH;
    return undefined;
  }

  /** Flex weight (the `N` in `"Nfr"`); `0` when fixed. An unspecified width means `1fr`. */
  get grow(): number {
    if (this.fixedWidth !== undefined) return 0;
    if (typeof this.config.width === "string") {
      const n = Number.parseFloat(this.config.width);
      return Number.isFinite(n) && n > 0 ? n : 1;
    }
    return 1;
  }

  get minWidth(): number {
    return this.config.minWidth ?? DEFAULT_MIN_WIDTH;
  }

  get maxWidth(): number {
    return this.config.maxWidth ?? Number.POSITIVE_INFINITY;
  }

  /** Whether header UIs should offer resizing. Defaults to true, except on a selection column. */
  get resizable(): boolean {
    return this.config.resizable ?? !this.selection;
  }

  /**
   * Whether a column picker should offer to change this column's visibility. See
   * {@link BaseColumnDef.hideable} — it locks `hidden` at its initial value rather than forbidding
   * hiding, and `setHidden` is never gated by it.
   */
  get hideable(): boolean {
    return this.config.hideable !== false;
  }

  /** Whether a header UI should offer to pin this column. See {@link BaseColumnDef.pinnable}. */
  get pinnable(): boolean {
    return this.config.pinnable !== false;
  }

  /** Whether header UIs should offer sorting on this column (selection columns never do). */
  get sortable(): boolean {
    return this.config.sortable !== false && !this.selection;
  }

  /** Whether this is the built-in row-selection column. */
  get selection(): boolean {
    return this.config.selection === true;
  }

  /**
   * True for the innermost pinned column on its side (the one bordering the scrollable area).
   * Consumers hang the pinned boundary shadow off `[data-pinned-edge]` so a group of pinned
   * columns shows a single shadow at the seam.
   */
  get isPinnedEdge(): boolean {
    const siblings = this.pinnedSiblings;
    return siblings ? siblings[siblings.length - 1] === this : false;
  }

  /**
   * True for the outermost pinned column on its side (the one at the viewport edge). Used by the
   * header to round its outer corners so a pinned column doesn't paint a square over the rounded
   * header background. Both rendered pinned arrays are ordered outer-edge-first.
   */
  get isPinnedOuterEdge(): boolean {
    const siblings = this.pinnedSiblings;
    return siblings ? siblings[0] === this : false;
  }

  get offset(): number {
    const colsMap = {
      left: this.table.leftPinnedRenderedColumns,
      right: this.table.rightPinnedRenderedColumns,
      unpinned: this.table.unpinnedColumns,
    };

    const cols = colsMap[this.pinned || "unpinned"];
    return cols.slice(0, cols.indexOf(this)).reduce((sum, c) => sum + c.width, 0);
  }

  get title(): string {
    return this.config.title ?? titleCase(this.config.key);
  }

  /** 1-based visual column position (pinned blocks at the edges) — the aria-colindex value. */
  get ariaColIndex(): number {
    return this.table.visualColumns.indexOf(this) + 1;
  }

  get key(): string {
    return this.config.key;
  }

  /** Active sort direction for this column, or undefined when it doesn't participate in the sort. */
  get sortDirection(): SortDirection | undefined {
    return this.table.sorts.find((s) => s.key === this.key)?.direction;
  }

  /** 1-based position in the sort priority (the "1"/"2" badge in multi-sort UIs); undefined when unsorted. */
  get sortIndex(): number | undefined {
    const index = this.table.sorts.findIndex((s) => s.key === this.key);
    return index >= 0 ? index + 1 : undefined;
  }

  /**
   * The filter attached to this column's def, if any — already resolved, so a factory def has been
   * called exactly once, when this column was built. See {@link BaseColumnDef.filter}.
   */
  get filter(): ColumnFilter | undefined {
    return this.config.filter;
  }

  /**
   * Whatever the def said this column represents — see {@link ColumnMeta}.
   *
   * A plain getter over `config`, which is an `observableRef` replaced wholesale, so this is
   * reactive with no state of its own. Every render-prop the table has already receives the
   * `ColumnModel`: header cells through `<Table.Header>`, body cells through `<Table.Row>`.
   */
  get meta(): ColumnMeta | undefined {
    return this.config.meta;
  }

  /**
   * Whether header UIs should offer a filter control. Advisory exactly like `sortable`: the model is
   * never gated, so a `filterable: false` column with an active filter still narrows rows.
   */
  get filterable(): boolean {
    return this.config.filterable !== false && this.filter !== undefined && !this.selection;
  }

  /**
   * Who applies this column's filter. See {@link BaseColumnDef.filterMode}.
   *
   * Falls back to the table's resolved mode rather than to a literal, and reads *through* the table
   * rather than capturing it: columns are built before the data exists and `setData` can point an
   * existing table at a paged source, so a default baked in at construction would leave those
   * columns filtering client-side over one page of a server-driven dataset.
   */
  get filterMode(): FilterMode {
    // Selection is client state — no server knows which rows this user ticked — so a selection
    // column's filter is always applied here, whatever the table's mode.
    if (this.selection) return "client";
    return this.config.filterMode ?? this.table.filterMode;
  }

  /** The name this column's data goes by on the server. Defaults to `key`. */
  get field(): string {
    return this.config.field ?? this.key;
  }

  /**
   * This column's contribution to {@link TableModel.filterQuery} — its filter's condition tagged
   * with `field`. `undefined` unless the column is server-mode with an active filter.
   */
  get filterCondition(): FilterCondition | undefined {
    if (this.filterMode !== "server") return undefined;
    const condition = this.filter?.condition;
    return condition ? { field: this.field, ...condition } : undefined;
  }

  /** Whether the built-in search reads this column. See {@link BaseColumnDef.searchable}. */
  get searchable(): boolean {
    return this.config.searchable !== false && !this.selection;
  }

  /**
   * Whether `TableModel.exportData` may include this column. See {@link BaseColumnDef.exportable}:
   * never the selection column, and not a data carrier (`hidden` locked by `hideable: false`)
   * unless the def opts it in.
   */
  get exportable(): boolean {
    const exportable = this.config.exportable;
    if (this.selection || exportable === false) return false;
    if (exportable !== undefined) return true;
    return !(this.hidden && !this.hideable);
  }

  /**
   * The value this column's filter compares against — its own `facets` domain, in other words.
   *
   * `[]` when no filter is attached: a distinct-values API for every column would be a different
   * (and much more expensive) feature, and nothing here should be mistaken for one.
   *
   * A filter with a `project` (a `BucketFilter`, say) lists its *projected* domain — grades rather
   * than scores — while the column goes on showing and sorting the raw value.
   *
   * The domain comes from {@link facetDomain}, and each entry's `count` is a getter over
   * {@link facetCounts}. The two are separate computeds so that counting is paid for only by
   * whoever reads a count: a checkbox list that never shows numbers never runs the cross-filter.
   *
   * `count` is `undefined` only in server mode, which never counts. Otherwise it is "how many rows
   * carry this value", among rows passing every *other* filter — so it previews what picking it
   * gives you. Under a set filter's `"all"` mode, where each pick narrows instead of widening, it is
   * the size of the intersection with the current selection instead.
   *
   * Zero-count entries are kept: a popover is exactly where you go to undo an over-narrowed filter.
   * A standing facet rail drops them at the call site —
   * `facets.filter((f) => (f.count ?? 1) > 0 || filter.has(f.value))`.
   *
   * **Reading counts outside a reaction or action recomputes the tally on every read**, since an
   * unobserved computed is not cached. In a render or an action that is one scan per column; in a
   * plain loop (a test, an event handler) read {@link facetCounts} once, or wrap the loop in
   * `runInAction`.
   */
  get facets(): Facet[] {
    const counts = () => this.facetCounts;
    return this.facetDomain.map((value) => {
      // a getter, not a field, so building the list never forces the tally — but an own enumerable
      // one, so a spread or `toEqual` still sees `count`
      const facet: Facet = {
        value,
        get count() {
          const tally = counts();
          return tally && (tally.get(value) ?? 0);
        },
      };
      if (value === BLANK) facet.blank = true;
      return facet;
    });
  }

  /**
   * The values `facets` lists, in order. Two tiers, chosen by the filter rather than configured
   * here:
   *
   * | tier | when | walk |
   * | --- | --- | --- |
   * | static | `options` declared, or server mode | none |
   * | values | the default | `rows`, invalidated by `rows` alone |
   *
   * A declared domain is taken at its word: values in the rows but not in `options` are not
   * listed, and neither is blank. Otherwise discovered values are sorted, blank last — insertion
   * order alone would be first-appearance-in-rows, which reshuffles the list every time the table
   * is sorted.
   *
   * Server mode is always static. Walking would discover only the values that survived the current
   * selection, so the list would collapse to what is already chosen and could never be widened
   * again. A server-mode filter without `options` therefore has an empty facet list.
   */
  get facetDomain(): SetFilterValue[] {
    const filter = this.filter;
    if (!filter) return [];
    if (filter.options) return [...filter.options];
    if (this.filterMode === "server") return [];

    const found = new Set<SetFilterValue>();
    for (const row of this.table.rows) {
      // `matches` projects internally, but the walk has to project for itself, or the list would
      // offer raw values that select nothing (see ValueFilter.project)
      for (const value of this.facetKeys(row)) found.add(value);
    }
    const values = [...found].filter((value) => value !== BLANK).sort(compareValues);
    if (found.has(BLANK)) values.push(BLANK);
    return values;
  }

  /**
   * Cross-filtered row counts per facet value — what `facet.count` reads. `undefined` in server
   * mode, where `rows` are already narrowed by this very filter, so any tally would describe the
   * current selection rather than what selecting something else would give.
   *
   * This is the expensive part: it runs every *other* active filter per row and so depends on all
   * of them, which is why it is its own computed and never read unless a count is. A value absent
   * from the map counts zero.
   */
  get facetCounts(): ReadonlyMap<SetFilterValue, number> | undefined {
    const filter = this.filter;
    if (!filter || this.filterMode === "server") return undefined;

    // The cross-filter deliberately keeps the *other* filters and the search: a row those already
    // exclude must not be counted, or the tally would promise rows that selecting the value could
    // never surface.
    const cross = this.table.filterPredicateExcluding(this.key);

    // When picks intersect (a set filter in "all" mode) each extra one *narrows*, so a count of
    // "rows carrying this value" answers a question the filter is no longer asking — it would read
    // higher than the row count you actually get. Fold this column's own filter back in, and the
    // count becomes the size of the intersection with what is already picked.
    const intersecting = filter.intersecting === true;

    const tally = new Map<SetFilterValue, number>();
    for (const row of this.table.rows) {
      if (cross && !cross(row)) continue;
      if (intersecting && !filter.matches(this.config.value(row))) continue;
      for (const value of this.facetKeys(row)) tally.set(value, (tally.get(value) ?? 0) + 1);
    }
    return tally;
  }

  // The facet values one row contributes, projected the way `matches` sees them.
  private facetKeys(row: RowData): Set<SetFilterValue> {
    const raw = this.config.value(row);
    const project = this.filter?.project;
    return facetValues(project ? project(raw) : raw);
  }

  // The rendered pinned block this column belongs to (outer-edge-first), or undefined when unpinned.
  private get pinnedSiblings(): ColumnModel[] | undefined {
    if (this.pinned === "left") return this.table.leftPinnedRenderedColumns;
    if (this.pinned === "right") return this.table.rightPinnedRenderedColumns;
    return undefined;
  }

  constructor(table: TableModel, config: ColumnConfig) {
    this.table = table;
    this.config = config;

    makeObservable<this, "facetKeys">(this, {
      config: observableRef,
      pinned: observable,
      hidden: observable,
      manualWidth: observable,

      width: computed,
      fixedWidth: computed,
      grow: computed,
      isPinnedEdge: computed,
      isPinnedOuterEdge: computed,
      offset: computed,
      title: computed,
      exportable: computed,
      ariaColIndex: computed,
      sortDirection: computed,
      sortIndex: computed,
      facets: computed,
      facetDomain: computed,
      facetCounts: computed,
      facetKeys: false,
      filterCondition: computed,

      setPinned: action,
      setManualWidth: action,
      setHidden: action,
      setConfig: action,
    });

    // `config.pinned` is optional; the model's is not, so the default lands here rather than
    // leaving every reader to treat `undefined` and `false` as the same thing.
    this.setPinned(config.pinned ?? false);
    if (config.hidden === true) this.setHidden(true);
  }

  /** Pin to an edge, or `false` to unpin. */
  setPinned(pinned: ColumnPin): void {
    this.pinned = pinned;
  }

  setManualWidth(width: number | undefined): void {
    this.manualWidth = width;
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
  }

  /**
   * Patch this column's configuration — the way to drive a column option from something the table
   * was not constructed with, such as React state or a prop:
   *
   * ```tsx
   * useEffect(() => table.column("amount")?.setConfig({ title: label }), [label]);
   * ```
   *
   * `setColumns` deliberately cannot do this: it preserves the `ColumnModel` behind a key it already
   * has, so a new def for an existing key is ignored wholesale. That is what keeps a column's
   * position, width, pinning and filter through a def change — and it is why patching is a separate
   * operation rather than a side effect of redeclaring.
   *
   * Everything the user has done to the column survives: `hidden`, `pinned` and `manualWidth` are
   * their own state, not configuration. `key`, `filter` and `selection` cannot be patched — see
   * {@link ColumnConfigPatch}.
   *
   * One coupling worth knowing: a def with no `render` had it defaulted to `value` when the column
   * was built, so patching `value` alone changes what is sorted and filtered but not what is
   * displayed. Patch both to change both.
   */
  setConfig(patch: ColumnConfigPatch): void {
    this.config = { ...this.config, ...patch };
  }

  /** Sort by this column — replaces the sort list unless `preserve: true` (see TableModel.setSort). */
  sortBy(direction: SortDirection, opts?: { preserve?: boolean }): void {
    this.table.setSort(this.key, direction, opts);
  }

  /** Remove this column from the sort; other columns' sorts are untouched. */
  clearSort(): void {
    this.table.clearSort(this.key);
  }

  /** Raw cell value for a row — what sorting compares and the default render displays. */
  getValue(row: RowData): unknown {
    return this.config.value(row);
  }

  /**
   * What the built-in search matches this row against: the `searchable` projection when one is
   * given, otherwise the raw cell value.
   */
  searchValue(row: RowData): unknown {
    const searchable = this.config.searchable;
    return typeof searchable === "function" ? searchable(row) : this.config.value(row);
  }

  /**
   * What `TableModel.exportData` writes for this row: the `exportable` projection when one is
   * given, otherwise the raw cell value.
   */
  exportValue(row: RowData): unknown {
    const exportable = this.config.exportable;
    return typeof exportable === "function" ? exportable(row) : this.config.value(row);
  }

  /** Reset this column's filter, if it has one. A no-op otherwise. */
  clearFilter(): void {
    this.filter?.clear();
  }

  /** The row's group key when the table is grouped by this column — see `BaseColumnDef.groupKey`. */
  groupValue(row: RowData): unknown {
    const value = this.getValue(row);
    return this.config.groupKey ? this.config.groupKey(value, row) : value;
  }

  /** Ascending comparison of two rows by this column's extracted values (`compare` def or the default). */
  compareRows(a: RowData, b: RowData): number {
    return (this.config.compare ?? compareValues)(this.getValue(a), this.getValue(b));
  }

  /**
   * The key a def will produce, without building the column — what `TableModel` matches defs by
   * (`removeColumn`) and checks for collisions with. Mirrors `fromDef`: a string def is its own
   * key, and a selection def may omit one.
   */
  /**
   * The `meta` a def carries, or `undefined`. Narrowing lives here rather than at the call site
   * because a string def and a selection def have no place for one — a selection column is a
   * checkbox, not a column *about* something.
   */
  static metaOf(def: ColumnDef<any>): ColumnMeta | undefined {
    if (typeof def === "string") return undefined;
    return (def as BaseColumnDef<any>).meta;
  }

  static keyOf(def: ColumnDef<any>): string {
    if (typeof def === "string") return def;
    const { key, selection } = def as { key?: string; selection?: boolean };
    return key ?? (selection ? SELECTION_COLUMN_KEY : "");
  }

  static fromDef(table: TableModel, def: ColumnDef<any>): ColumnModel {
    const normalizedDef = typeof def === "string" ? { key: def } : def;
    const { render, filter, ...config } = normalizedDef as BaseColumnDef<any> & {
      key?: string;
      value?: (row: RowData) => unknown;
      selection?: boolean;
    };
    const key = ColumnModel.keyOf(def);
    // the raw accessor: computed columns bring their own `value`; field columns resolve the key
    // as a (dot-)path. A selection column's value is whether the row is selected, which is what
    // lets a filter on it narrow to a "selected only" view.
    const value =
      config.value ??
      (config.selection
        ? (row: RowData): boolean => table.isRowSelected(row)
        : (row: RowData) => getPath(row, key));

    return new ColumnModel(table, {
      ...config,
      key,
      value,
      // a custom render wins for display; sorting always goes through `value`
      render: render ?? value,
      // A factory def is called here and only here. `syncColumns` builds a column only for a key it
      // does not already have, so this runs once per column: each table gets its own filter and a
      // remount starts clean, while `setData`/`setColumns` — which preserve the `ColumnModel` —
      // leave the user's selection alone.
      // A selection column always gets a filter — its value is a boolean, so there is only one
      // sensible kind — which is what `TableModel.selectedOnly` drives. Inactive, it costs nothing.
      filter:
        typeof filter === "function"
          ? filter()
          : (filter ?? (config.selection ? new SetFilter() : undefined)),
    });
  }
}
