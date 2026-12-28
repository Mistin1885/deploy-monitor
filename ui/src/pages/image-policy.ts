export type ImageRow = {
  id: string;
  tags: string[];
  created: number;
  size: number;
  projects: { id: string; name: string }[];
  in_use: boolean;
  retained: boolean;
  dangling: boolean;
};

// Shorten only Deploy Monitor's generated release references. Always
// retain the original Docker reference for requests and tag selection.
export function displayTag(tag: string) {
  return tag.replace(/-(\d{8})-[a-f0-9]{12}:r(\d+)$/, " · $1 · r$2");
}

export function imageStatus(row: ImageRow) {
  return row.in_use ? "In Use" : "Available";
}
export function canDelete(row: ImageRow) {
  return !row.in_use && !row.retained;
}

export function visibleImages(
  rows: ImageRow[],
  search: string,
  status: string | null,
) {
  const term = search.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (!status ||
        status === imageStatus(row) ||
        (status === "History" && row.retained) ||
        (status === "Dangling" && row.dangling)) &&
      [
        ...(row.tags.length ? row.tags.map(displayTag) : ["Untagged"]),
        ...row.projects.map((p) => p.name),
      ].some((value) => value.toLowerCase().includes(term)),
  );
}

export function validTargets(tags: string[]) {
  const normalized = tags.map((tag) =>
    tag
      .replace(/^(index\.)?docker\.io\//, "")
      .replace(/^library\/(?=[^/]+$)/, ""),
  );
  return (
    tags.length > 0 &&
    new Set(normalized).size === tags.length &&
    tags.every((tag) => /^[a-z0-9][a-z0-9._:/-]*:[\w][\w.-]{0,127}$/.test(tag))
  );
}
