import { useT } from '../i18n';

/**
 * Icon-only close control for dialogs. The × is universal, so the header does
 * not need a word for it; the accessible name still comes from the label.
 */
export function CloseIconButton({
  onClick,
  disabled = false,
  className = '',
}: {
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  const t = useT();
  return (
    <button
      type="button"
      className={`button button--ghost button--icon close-icon-button${className ? ` ${className}` : ''}`}
      aria-label={t('Close')}
      title={t('Close')}
      disabled={disabled}
      onClick={onClick}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
      </svg>
    </button>
  );
}
