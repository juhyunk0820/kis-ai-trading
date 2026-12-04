// Data-only response from the archive Markdown lexer; neither client interprets HTML.
export type ArchiveRun = {
  text: string; bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; url?: string;
};
export type ArchiveBlock =
  | { type: "text" | "heading" | "code"; runs: ArchiveRun[]; depth?: number }
  | { type: "rule" }
  | { type: "quote"; blocks: ArchiveBlock[] }
  | { type: "list"; start: number | null; items: ArchiveBlock[][] }
  | { type: "table"; rows: ArchiveRun[][][] };
