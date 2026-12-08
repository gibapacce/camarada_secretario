export interface BackupTableSpec {
  name: string;
  order: string;
}

export interface ExcludedTableSpec {
  name: string;
  reason: string;
}

export interface BackupPhotoFailure {
  id: string;
  storage_path: string;
  status?: number;
  error?: string;
}

export interface BackupManifest {
  version: number;
  created_at: string;
  complete: boolean;
  tables: Record<string, number>;
  excluded_tables: ExcludedTableSpec[];
  photos: {
    included: boolean;
    expected: number;
    saved: number;
    failed: BackupPhotoFailure[];
  };
}

export const BACKUP_TABLES: BackupTableSpec[];
export const EXCLUDED_TABLES: ExcludedTableSpec[];

export function buildTableRestoreSql(table: string, paramPlaceholder?: string): string;

export function runBackup(options: {
  baseUrl: string;
  secretKey: string;
  outDir: string | URL;
  includePhotos?: boolean;
  fetchImpl?: typeof fetch;
  now?: Date;
  logError?: (message: string) => void;
}): Promise<{ dirUrl: URL; counts: Record<string, number>; manifest: BackupManifest }>;
