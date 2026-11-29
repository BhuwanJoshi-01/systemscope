/** Bumped whenever the shape or meaning of a scan changes, so old results are not misread. */
export const SCAN_VERSION = 1;

/** One language of the project, by non-blank lines. */
export interface ScanLanguage {
  /** A catalog id where there is one (`typescript`), otherwise a plain id (`shell`). */
  id: string;
  name: string;
  files: number;
  lines: number;
  /** Its share of all counted lines, from 0 to 1. */
  share: number;
}

/** Files the scan looked at, and why it left some unread. */
export interface ScanFiles {
  /** Files git (or the folder walk) listed. */
  listed: number;
  /** Files read and counted. */
  read: number;
  skipped: {
    /** Over the size limit. */
    tooLarge: number;
    binary: number;
    /** Dependencies kept in the repository, such as `vendor/` or `node_modules/`. */
    vendored: number;
    /** Build output or files marked as generated. */
    generated: number;
    /** Symbolic links are never followed: they could lead outside the project. */
    symlink: number;
  };
}

/**
 * What `systemscope scan` found in a project. Deterministic: the same files give the same
 * bytes, with no timestamps or absolute paths, so scans can be compared and committed.
 */
export interface ScanResult {
  scanVersion: number;
  /** How the files were listed: from git, which honours .gitignore, or by walking the folder. */
  source: 'git' | 'walk';
  files: ScanFiles;
  /** Most lines first. */
  languages: ScanLanguage[];
}
