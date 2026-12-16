export function ExpandChevron({ open }: { open: boolean }) {
  return (
    <svg
      className={open ? "spark-expand-icon is-open" : "spark-expand-icon"}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 4L10 8L6 12" />
    </svg>
  );
}
