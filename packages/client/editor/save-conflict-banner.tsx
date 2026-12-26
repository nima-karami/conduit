import { IconWarning } from '../icons';
import { useSettings } from '../settings/settings';
import { AUTO_SAVE_COPY } from './auto-save-copy';
import { closeDocForPath, fileSaves } from './file-saves';

/** The file changed or went away under an edit: the person says which text wins. */
export function SaveConflictBanner({
  path,
  name,
  conflict,
}: {
  path: string;
  name: string;
  conflict: 'changed' | 'deleted' | null;
}) {
  const { settings } = useSettings();
  return (
    <div className="viewer__banner viewer__banner--warn" role="alert">
      <IconWarning size={14} />
      <span>
        {conflict === 'deleted'
          ? AUTO_SAVE_COPY.deletedOnDisk(name)
          : AUTO_SAVE_COPY.changedOnDisk(name, settings.autoSave)}
      </span>
      <div className="viewer__banner-actions">
        <button type="button" className="btn" onClick={() => void fileSaves.save(path, 'force')}>
          {AUTO_SAVE_COPY.overwrite}
        </button>
        {conflict === 'deleted' ? (
          <button type="button" className="btn" onClick={() => closeDocForPath(path)}>
            {AUTO_SAVE_COPY.close}
          </button>
        ) : (
          <button type="button" className="btn" onClick={() => fileSaves.reload(path)}>
            {AUTO_SAVE_COPY.reload}
          </button>
        )}
      </div>
    </div>
  );
}
