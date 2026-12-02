// Source drafts are local until an explicit save. Missing files and read failures
// are separate states: an authentication failure is never evidence of absence.
export const normalizeSourcePath = (path: string) => path.trim().replace(/^(\.\/)+/, "");
export const safeSourcePath = (path: string) => {
  const normalized = normalizeSourcePath(path);
  return !!normalized && !normalized.startsWith("Failed at:") && !normalized.startsWith("/") && !/[\\\x00-\x1f]/.test(normalized) && !normalized.split("/").some(p => p === ".." || p === ".git" || p === "");
};
export const isMissingSourceFile = (file: { path: string; contents: string }, missing: string[]) => safeSourcePath(file.path) && (missing.some(p => normalizeSourcePath(p) === normalizeSourcePath(file.path)) || /No such file or directory \(os error 2\)/.test(file.contents));
export const isDockerfile = (path: string) => /(^|\/)(Dockerfile(?:\..*)?|.*\.dockerfile)$/i.test(path);
export type SourceKind = "compose" | "dockerfile" | "custom";
export type SourceFile = { path: string; kind: SourceKind; state: "loaded" | "missing" | "unavailable" | "draft" | "unchecked"; contents: string; detail?: string };
export const DOCKERFILE_TEMPLATE = `# Static website example. Place index.html in the build context.
FROM nginx:alpine
COPY index.html /usr/share/nginx/html/index.html
EXPOSE 80
`;
export const COMPOSE_TEMPLATE = `# Static website example. Add Dockerfile and index.html beside this file.
services:
  web:
    build:
      context: .
      dockerfile: Dockerfile
    ports:
      - "18080:80"
    restart: unless-stopped
`;
export const sourceTemplate = (kind: SourceKind) => kind === "compose" ? COMPOSE_TEMPLATE : kind === "dockerfile" ? DOCKERFILE_TEMPLATE : "";
export function sourceFiles({ composePaths, configPaths, contents, errors, missing, drafts }: {
  composePaths: string[]; configPaths: string[];
  contents: { path: string; contents: string }[];
  errors: { path: string; contents: string }[]; missing: string[];
  drafts: { path: string; kind: SourceKind }[];
}): SourceFile[] {
  const normalize = normalizeSourcePath;
  const compose = new Set(composePaths.map(normalize));
  const paths = [...new Set([...composePaths, ...configPaths, ...contents.map(f => f.path), ...errors.filter(f => safeSourcePath(f.path)).map(f => f.path), ...drafts.map(f => f.path)].map(normalize))];
  return paths.map(path => {
    const loaded = contents.find(f => normalize(f.path) === path);
    const failure = errors.find(f => normalize(f.path) === path);
    const draft = drafts.find(f => normalize(f.path) === path);
    const kind = compose.has(path) ? "compose" : draft?.kind ?? (isDockerfile(path) ? "dockerfile" : "custom");
    // Older cache entries may only contain an OS NotFound diagnostic.
    const absent = missing.some(p => normalize(p) === path) || !!failure && isMissingSourceFile(failure, missing);
    const state = loaded ? "loaded" : failure ? absent ? "missing" : "unavailable" : absent ? "missing" : draft ? "draft" : "unchecked";
    return { path, kind, state, contents: loaded?.contents ?? (state === "missing" || state === "draft" ? sourceTemplate(kind) : ""), detail: failure?.contents };
  });
}
