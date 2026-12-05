import { useT } from '../i18n';

export function ExperimentalBadge({ compact = false }: { compact?: boolean }) {
  const t = useT();
  return (
    <span className="experimental-badge" title={compact ? t('Experimental') : undefined}>
      {compact ? t('Beta') : t('Experimental')}
    </span>
  );
}
