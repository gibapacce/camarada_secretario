/** Mascote oficial do Camarada Ho Chi Miau usando os assets de apps/web/public. */
export function Mascot({
  size = 48,
  framed = false,
  className,
  alt = '',
}: {
  size?: number;
  framed?: boolean;
  className?: string;
  alt?: string;
}) {
  const classes = ['mascot', framed ? 'mascot-framed' : '', className ?? '']
    .filter(Boolean)
    .join(' ');

  return (
    <img
      src="/icon-192.png"
      srcSet="/icon-192.png 1x, /icon-512.png 2x"
      width={size}
      height={size}
      alt={alt}
      aria-hidden={alt === '' ? true : undefined}
      decoding="async"
      className={classes}
    />
  );
}
