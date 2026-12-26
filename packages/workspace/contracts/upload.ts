export const FILE_UPLOAD_LIMIT = 2 * 1024 * 1024 * 1024;
export const UPLOAD_CHUNK_BYTES = 768 * 1024;

type At = {
  id: string;
  folder: string;
  name: string;
  onConflict: 'refuse' | 'rename' | 'overwrite';
};

export type UploadPart = At &
  (
    | { entry?: undefined; base64: string; last: boolean }
    | { entry: 'begin'; directory: boolean; bytes: number }
    | { entry: 'append'; relative: string[]; base64: string; last: boolean }
    | { entry: 'directory'; relative: string[] }
    | { entry: 'commit' }
    | { entry: 'cancel' }
  );

export type UploadResult =
  | { ok: true; path: string }
  | {
      ok: false;
      error: string;
      code?: 'busy' | 'EEXIST' | 'offline' | 'access';
      destIsDir?: boolean;
    };

export type Upload = (part: UploadPart) => Promise<UploadResult>;
