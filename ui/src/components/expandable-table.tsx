import { Fragment, ReactNode, useEffect, useLayoutEffect, useState } from "react";
import {
  columnVisibilityFeature, createSortedRowModel, flexRender,
  rowSelectionFeature, rowSortingFeature, sortFn_alphanumeric,
  sortFn_alphanumericCaseSensitive, sortFn_basic, sortFn_datetime,
  sortFn_text, sortFn_textCaseSensitive, tableFeatures, useTable,
  type SortingState, type RowData,
} from "@tanstack/react-table";
import { Box, Checkbox, Group, Table, Text } from "@mantine/core";
import type { DataTableProps } from "mogh_ui";

// Match mogh_ui's table features and storage key so existing column definitions,
// saved sorting and resource selection continue to work. Only this table needs
// sibling detail rows; the upstream DataTable does not expose a detail renderer.
const features = tableFeatures({
  rowSortingFeature, rowSelectionFeature, columnVisibilityFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    alphanumericCaseSensitive: sortFn_alphanumericCaseSensitive,
    basic: sortFn_basic, datetime: sortFn_datetime,
    text: sortFn_text, textCaseSensitive: sortFn_textCaseSensitive,
  },
});

type Props<T extends RowData> = Pick<DataTableProps<T>,
  "tableKey" | "columns" | "data" | "manualSorting" | "onSortingStateChange" | "selectOptions"
> & import("@mantine/core").BoxProps & {
  rowKey: (item: T) => string;
  renderDetails: (item: T) => ReactNode;
};

export default function ExpandableTable<T extends RowData>({
  tableKey, columns, data, manualSorting, onSortingStateChange,
  selectOptions, rowKey, renderDetails,
  mah = "max(150px, calc(100vh - 320px))", ...boxProps
}: Props<T>) {
  const [sorting, setSorting] = useState<SortingState>(() => {
    try { return JSON.parse(localStorage.getItem(`data-table-${tableKey}`) ?? "[]"); }
    catch { return []; }
  });
  const internalSelection = useState({});
  const [rowSelection, setRowSelection] = selectOptions?.state ?? internalSelection;
  const table = useTable({
    features, data, columns: columns.filter((c) => !!c),
    state: { sorting, rowSelection }, manualSorting,
    onSortingChange: setSorting, sortDescFirst: false,
    onRowSelectionChange: setRowSelection,
    getRowId: selectOptions?.selectKey ?? rowKey,
  });
  useEffect(() => {
    localStorage.setItem(`data-table-${tableKey}`, JSON.stringify(sorting));
  }, [sorting, tableKey]);
  useLayoutEffect(() => { onSortingStateChange?.(sorting); }, [sorting]);
  const rows = table.getRowModel().rows;
  const columnCount = table.getAllLeafColumns().length + (selectOptions ? 1 : 0);
  return (
    <Box p="lg" pt={0} className="bordered-light" bdrs="md" w="100%" mah={mah}
      style={{ overflow: "auto" }} {...boxProps}>
      <Table borderColor="accent-border" stickyHeader highlightOnHover={false}>
        <Table.Thead>
          {table.getHeaderGroups().map((group) => (
            <Table.Tr key={group.id}>
              {selectOptions && <Table.Th w={40}>
                <Checkbox color="Neutral" aria-label="Select all deployments"
                  checked={table.getIsAllRowsSelected()}
                  indeterminate={table.getIsSomeRowsSelected() && !table.getIsAllRowsSelected()}
                  onChange={() => table.toggleAllRowsSelected()} />
              </Table.Th>}
              {group.headers.map((header) => <Table.Th key={header.id} px="md">
                {flexRender(header.column.columnDef.header, header.getContext())}
              </Table.Th>)}
            </Table.Tr>
          ))}
        </Table.Thead>
        <Table.Tbody>
          {!rows.length && <Table.Tr><Table.Td colSpan={columnCount}>
            <Group justify="center" py="lg"><Text c="dimmed">No results</Text></Group>
          </Table.Td></Table.Tr>}
          {rows.map((row) => {
            const details = renderDetails(row.original);
            return <Fragment key={rowKey(row.original)}>
              <Table.Tr>
                {selectOptions && <Table.Td>
                  <Checkbox color="Neutral" aria-label={`Select ${row.id}`}
                    checked={row.getIsSelected()} onChange={() => row.toggleSelected()} />
                </Table.Td>}
                {row.getVisibleCells().map((cell) => <Table.Td key={cell.id} style={{ whiteSpace: "nowrap" }}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </Table.Td>)}
              </Table.Tr>
              {details && <Table.Tr><Table.Td colSpan={columnCount} p={0}>
                {details}
              </Table.Td></Table.Tr>}
            </Fragment>;
          })}
        </Table.Tbody>
      </Table>
    </Box>
  );
}
